import { Command, Option } from 'commander';
import fs from 'fs';
import { formatTxSlaPrometheus, formatTxSlaReport } from '../../output/tx-sla-report';
import {
  parseSlaTimestamp,
  parseSlaWindow,
  parseTxObservations,
  parseTxSlaConfig,
} from '../../services/tx-sla-config';
import { monitorTransactionSla } from '../../services/tx-sla-monitor';
import { validateHorizonUrl } from '../../utils/urls';

/** Distinct from 1, which means that monitoring itself could not run. */
export const SLA_VIOLATION_EXIT_CODE = 2;

interface Options {
  config: string;
  observations: string;
  horizon?: string;
  windowStart?: string;
  windowEnd?: string;
  asOf?: string;
  format: 'text' | 'json' | 'prometheus';
  json?: boolean;
  output?: string;
}

function readJson(path: string): unknown {
  const content = fs.readFileSync(path, 'utf8');
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`Invalid JSON in '${path}': ${(error as Error).message}`);
  }
}

async function run(options: Options, format: Options['format']): Promise<void> {
  if (options.horizon !== undefined) {
    const validation = validateHorizonUrl(options.horizon);
    if (!validation.valid) throw new Error(validation.error);
  }
  let asOf: Date | undefined;
  if (options.asOf !== undefined) {
    const parsed = parseSlaTimestamp(options.asOf);
    if (parsed === null) throw new Error('--as-of must be ISO-8601 with a timezone');
    asOf = new Date(parsed);
  }
  const overridesWindow = options.windowStart !== undefined || options.windowEnd !== undefined;
  const report = await monitorTransactionSla({
    config: parseTxSlaConfig(readJson(options.config)),
    observations: parseTxObservations(readJson(options.observations)),
    horizonUrl: options.horizon,
    window: overridesWindow
      ? parseSlaWindow(
          { start: options.windowStart, end: options.windowEnd },
          '--window-start/--window-end',
        )
      : undefined,
    asOf,
  });

  let rendered: string;
  if (format === 'json') rendered = `${JSON.stringify({ ok: true, data: report }, null, 2)}\n`;
  else if (format === 'prometheus') rendered = formatTxSlaPrometheus(report);
  else rendered = formatTxSlaReport(report);

  if (options.output) {
    // eslint-disable-next-line no-control-regex
    fs.writeFileSync(options.output, rendered.replace(/\u001b\[[0-9;]*m/g, ''), 'utf8');
    process.stderr.write(`Report saved to ${options.output}\n`);
  } else process.stdout.write(rendered);
  if (report.status === 'violated') process.exitCode = SLA_VIOLATION_EXIT_CODE;
}

export function registerTxSlaMonitorCommands(program: Command): void {
  program
    .command('tx-sla-monitor')
    .description('Evaluate transaction processing against your own SLA objectives (read-only)')
    .requiredOption('-c, --config <path>', 'SLA configuration JSON file')
    .requiredOption('--observations <path>', 'Transaction observations JSON file')
    .option('-h, --horizon <url>', 'Horizon endpoint used to look up inclusion and results')
    .option('--window-start <time>', 'Override every window: start (ISO-8601 with timezone)')
    .option('--window-end <time>', 'Override every window: end (ISO-8601 with timezone)')
    .option('--as-of <time>', 'Evaluation time (default: now)')
    .addOption(
      new Option('-f, --format <format>', 'Report format')
        .choices(['text', 'json', 'prometheus'])
        .default('text'),
    )
    .option('-j, --json', 'Same as --format json')
    .option('-o, --output <path>', 'Save the report to a file')
    .action(async (options: Options) => {
      const format = options.json ? 'json' : options.format;
      try {
        await run(options, format);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (format === 'json') {
          const envelope = { ok: false, error: message, code: 1 };
          process.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
        } else process.stderr.write(`Error: ${message}\n`);
        process.exitCode = 1;
      }
    });
}
