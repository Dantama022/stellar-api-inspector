/** CLI commands for ISSUE-397: local Stellar integration test environment. */

import { randomBytes } from 'crypto';
import fs from 'fs';
import { Command } from 'commander';
import { formatRunReport, formatServices } from '../../output/local-net-report';
import { loadConfig, LocalNetConfigError } from '../../services/local-net/config';
import {
  DEFAULT_INSTANCE,
  LocalNetError,
  removeNetwork,
  startNetwork,
  validateInstance,
} from '../../services/local-net/docker';
import { checkServices, ServiceStatus } from '../../services/local-net/probe';
import {
  EXIT_CODES,
  RunReport,
  runIntegrationTests,
  selectScenarios,
} from '../../services/local-net/runner';
import { SCENARIOS } from '../../services/local-net/scenarios';

interface CommonOptions {
  config?: string;
  json?: boolean;
  output?: string;
}

const CONFIG_EXIT_CODE = 2;

function log(message: string): void {
  process.stderr.write(`${message}\n`);
}

/** Exit once stdout is flushed; a pipe would otherwise truncate long JSON. */
function finish(text: string, exitCode: number): Promise<never> {
  return new Promise(() => {
    process.stdout.write(`${text}\n`, () => process.exit(exitCode));
  });
}

function emit(data: unknown, text: string, options: CommonOptions, code: number): Promise<never> {
  const out = options.json ? JSON.stringify({ ok: true, data }, null, 2) : text;
  if (!options.output) return finish(out, code);
  // eslint-disable-next-line no-control-regex
  fs.writeFileSync(options.output, out.replace(/\u001b\[[0-9;]*m/g, '') + '\n', 'utf8');
  log(`Output saved to ${options.output}`);
  process.exit(code);
}

/**
 * Run a command with an abort signal tied to SIGINT/SIGTERM, and report errors
 * consistently. Repeated signals are ignored so cleanup always completes
 * (npm forwards Ctrl+C, which makes duplicates common).
 */
async function execute(
  options: CommonOptions,
  action: (signal: AbortSignal) => Promise<unknown>,
): Promise<void> {
  const controller = new AbortController();
  const onSignal = () => {
    if (!controller.signal.aborted) log('Interrupted, cleaning up...');
    controller.abort(new Error('interrupted'));
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    await action(controller.signal);
  } catch (err) {
    let code = 1;
    if (controller.signal.aborted) code = EXIT_CODES.incomplete;
    else if (err instanceof LocalNetConfigError) code = CONFIG_EXIT_CODE;
    else if (err instanceof LocalNetError) code = EXIT_CODES['missing-dependencies'];

    const message = controller.signal.aborted
      ? 'Interrupted'
      : err instanceof Error
        ? err.message
        : String(err);
    const { guidance, services = [] } =
      err instanceof LocalNetError ? err : { guidance: undefined, services: [] };
    if (options.json) {
      await finish(
        JSON.stringify({ ok: false, error: message, code, guidance, services }, null, 2),
        code,
      );
    }
    log(`Error: ${message}`);
    if (services.length > 0) log(formatServices(services));
    if (guidance) log(`→ ${guidance}`);
    process.exit(code);
  }
}

function withCommonOptions(command: Command): Command {
  return command
    .option('-c, --config <path>', 'Local network configuration file (JSON)')
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file');
}

function servicesExitCode(services: ServiceStatus[]): number {
  if (services.some((s) => s.state === 'wrong-network')) return EXIT_CODES['wrong-network'];
  if (services.some((s) => s.state === 'unavailable')) return EXIT_CODES['missing-dependencies'];
  return 0;
}

export function registerLocalNetCommands(program: Command): void {
  const localNet = program
    .command('local-net')
    .description('Run integration tests against a local Stellar network (ISSUE-397)');

  withCommonOptions(
    localNet
      .command('check')
      .description('Check whether the required local services are available'),
  ).action((options: CommonOptions) =>
    execute(options, async () => {
      const services = await checkServices(loadConfig(options.config));
      const code = servicesExitCode(services);
      await emit({ target: 'local-network', services }, formatServices(services), options, code);
    }),
  );

  withCommonOptions(
    localNet
      .command('up')
      .description('Start a local network in Docker and wait until it is ready')
      .option('--instance <name>', 'Name of the managed network', DEFAULT_INSTANCE),
  ).action((options: CommonOptions & { instance: string }) =>
    execute(options, async (signal) => {
      const config = loadConfig(options.config);
      const services = await startNetwork(config, options.instance, { signal, log });
      const data = { target: 'local-network', instance: options.instance, services };
      await emit(data, formatServices(services), options, 0);
    }),
  );

  localNet
    .command('down')
    .description('Remove local networks started by this tool, and nothing else')
    .option('--instance <name>', 'Name of the managed network', DEFAULT_INSTANCE)
    .option('--all', 'Remove every network started by this tool')
    .option('-j, --json', 'Output raw JSON')
    .action((options: CommonOptions & { instance: string; all?: boolean }) =>
      execute(options, async () => {
        validateInstance(options.instance);
        const removed = await removeNetwork(options.all ? 'all' : options.instance);
        const text = removed.length ? `Removed ${removed.join(', ')}` : 'Nothing to remove';
        await emit({ removed }, text, options, 0);
      }),
    );

  withCommonOptions(
    localNet
      .command('test')
      .description('Run the integration scenarios against the configured local endpoints')
      .option('--managed', 'Start a disposable network for this run and remove it afterwards')
      .option(
        '-s, --scenario <id...>',
        `Run only these scenarios (${SCENARIOS.map((s) => s.id).join(', ')})`,
      )
      .option('--seed <text>', 'Derive the test accounts from this seed (default: random)'),
  ).action((options: CommonOptions & { managed?: boolean; scenario?: string[]; seed?: string }) =>
    execute(options, async (signal) => {
      const config = loadConfig(options.config);
      const scenarios = selectScenarios(options.scenario);
      const run = () =>
        runIntegrationTests(config, {
          seed: options.seed,
          signal,
          scenarios,
          onScenario: (result) => log(`${result.id}: ${result.status}`),
        });

      let report: RunReport;
      if (options.managed) {
        const instance = `run-${randomBytes(4).toString('hex')}`;
        await startNetwork(config, instance, { signal, log });
        let cleanup: RunReport['cleanup'] = { removed: [] };
        try {
          report = await run();
        } finally {
          try {
            cleanup = { removed: await removeNetwork(instance) };
          } catch (err) {
            cleanup.error = err instanceof Error ? err.message : String(err);
            log(`Cleanup failed: ${cleanup.error}`);
          }
        }
        report.cleanup = cleanup;
      } else {
        report = await run();
      }
      const code = EXIT_CODES[report.outcome] || (report.cleanup?.error ? 1 : 0);
      await emit(report, formatRunReport(report), options, code);
    }),
  );
}
