/**
 * CLI commands for ISSUE-403: Payment Integration Test Scenario Generator.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import {
  ScenarioFixture,
  checkScenariosOnNetwork,
  generatePaymentScenarios,
  validateScenarioConfig,
  validateScenarioFixture,
} from '../../services/payment-scenario-generator';

function fail(message: string, json?: boolean): never {
  if (json) {
    process.stdout.write(JSON.stringify({ ok: false, error: message, code: 1 }, null, 2) + '\n');
  } else {
    process.stderr.write(`Error: ${message}\n`);
  }
  process.exit(1);
}

function readJson(filePath: string, json?: boolean): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    return fail(
      `Unable to read '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json,
    );
  }
}

function formatFixture(fixture: ScenarioFixture): string {
  const lines = [chalk.bold('Payment Test Scenarios'), `  Seed: ${fixture.seed}`, ''];
  for (const s of fixture.scenarios) {
    const expected = s.expected
      ? `expect ${s.expected.outcome}${s.expected.resultCode ? ` (${s.expected.resultCode})` : ''}`
      : chalk.red(`rejected locally: ${s.local.error}`);
    const asset = s.payment.asset.type === 'native' ? 'XLM' : s.payment.asset.code;
    lines.push(
      `  [${s.category}] ${s.id}: ${s.payment.amount} ${asset}, memo ${s.payment.memo.type} → ${expected}`,
    );
  }
  const { total, valid, boundary, invalid } = fixture.summary;
  lines.push(
    '',
    `  ${total} scenario(s): ${valid} valid, ${boundary} boundary, ${invalid} invalid`,
    '  Expected outcomes are configured expectations, not network results.',
  );
  return lines.join('\n');
}

export function registerIssue403Commands(program: Command): void {
  const cmd = program
    .command('payment-scenarios')
    .description('Generate repeatable payment integration test scenarios (ISSUE-403)');

  cmd
    .command('generate')
    .description('Generate scenarios from a configuration file; never signs or submits')
    .requiredOption('-c, --config <path>', 'Scenario configuration (JSON)')
    .option('--seed <seed>', 'Override the configured random seed')
    .option('-o, --output <path>', 'Write the JSON fixture to this file')
    .option('-j, --json', 'Print the JSON fixture to stdout')
    .action((options: { config: string; seed?: string; output?: string; json?: boolean }) => {
      const config = readJson(options.config, options.json) as any;
      if (config && typeof config === 'object' && options.seed !== undefined) {
        config.seed = options.seed;
      }
      const errors = validateScenarioConfig(config);
      if (errors.length > 0) fail(`Invalid configuration:\n- ${errors.join('\n- ')}`, options.json);

      const fixture = generatePaymentScenarios(config);
      const json = JSON.stringify(fixture, null, 2);
      if (options.output) {
        fs.writeFileSync(options.output, json + '\n', 'utf8');
        process.stderr.write(
          chalk.green(`[SUCCESS] ${fixture.summary.total} scenarios saved to ${options.output}\n`),
        );
      }
      if (options.json)
        process.stdout.write(JSON.stringify({ ok: true, data: fixture }, null, 2) + '\n');
      else if (!options.output) process.stdout.write(formatFixture(fixture) + '\n');
    });

  cmd
    .command('validate')
    .description('Validate a generated scenario fixture against the schema')
    .requiredOption('-f, --fixture <path>', 'Scenario fixture (JSON)')
    .option('-j, --json', 'Output raw JSON')
    .action((options: { fixture: string; json?: boolean }) => {
      const errors = validateScenarioFixture(readJson(options.fixture, options.json));
      if (options.json) {
        process.stdout.write(
          JSON.stringify({ ok: true, data: { valid: errors.length === 0, errors } }, null, 2) +
            '\n',
        );
      } else {
        process.stdout.write(
          errors.length === 0
            ? chalk.green('Fixture is valid.\n')
            : chalk.red(`Fixture is invalid:\n- ${errors.join('\n- ')}\n`),
        );
      }
      if (errors.length > 0) process.exitCode = 1;
    });

  cmd
    .command('check-network')
    .description(
      'Read-only check of scenario ledger assumptions on a test network (no signing or submission)',
    )
    .requiredOption('-f, --fixture <path>', 'Scenario fixture (JSON)')
    .requiredOption('--horizon <url>', 'Test network Horizon URL (public network is refused)')
    .option('-j, --json', 'Output raw JSON')
    .action(async (options: { fixture: string; horizon: string; json?: boolean }) => {
      const fixture = readJson(options.fixture, options.json) as ScenarioFixture;
      const errors = validateScenarioFixture(fixture);
      if (errors.length > 0) fail(`Invalid fixture:\n- ${errors.join('\n- ')}`, options.json);
      try {
        const observations = await checkScenariosOnNetwork(fixture, {
          horizonUrl: options.horizon,
        });
        if (options.json) {
          process.stdout.write(JSON.stringify({ ok: true, data: observations }, null, 2) + '\n');
        } else {
          for (const o of observations) {
            const state = o.error
              ? chalk.yellow(`lookup failed: ${o.error}`)
              : `destination ${o.destinationExists ? 'exists' : 'missing'}, trustline ${o.trustline ?? 'unknown'}`;
            const verdict =
              o.assumptionsHold === null
                ? ''
                : o.assumptionsHold
                  ? chalk.green(' ✓')
                  : chalk.red(' ✗ assumptions do not hold');
            process.stdout.write(`  ${o.scenarioId}: ${state}${verdict}\n`);
          }
        }
        if (observations.some((o) => o.assumptionsHold === false)) process.exitCode = 1;
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err), options.json);
      }
    });
}
