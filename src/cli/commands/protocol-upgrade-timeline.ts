/**
 * ISSUE-336: CLI command for ledger header protocol upgrade timelines.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { outputJsonError } from '../../output/json';
import {
  DEFAULT_PROTOCOL_TIMELINE_MAX_RANGE,
  ProtocolReleaseDataset,
  ProtocolUpgradeTimelineReport,
  inspectProtocolUpgradeTimelineOffline,
  inspectProtocolUpgradeTimelineOnline,
  loadProtocolReleaseDataset,
} from '../../services/protocol-upgrade-timeline';
import { formatProtocolUpgradeTimeline } from '../../output/protocol-upgrade-timeline-report';
import { ExitCode, exitCodeForError } from '../exit-codes';

function fail(message: string, json?: boolean, exitCode: number = ExitCode.INVALID_INPUT): never {
  if (json) outputJsonError(message, exitCode);
  process.stderr.write(`${chalk.red(message)}\n`);
  process.exit(exitCode);
}

function parseSequence(value: string, label: string, json?: boolean): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n)) {
    fail(`${label} must be a non-negative integer ledger sequence.`, json);
  }
  return n;
}

export function registerProtocolUpgradeTimelineCommands(program: Command): void {
  program
    .command('protocol-upgrade-timeline <start> <end>')
    .description(
      'Report protocol-version transitions recorded in ledger headers across a ledger range (ISSUE-336)',
    )
    .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
    .option('-i, --input <path>', 'Offline exported ledger header records (JSON file, or - for stdin); skips Horizon')
    .option(
      '--max-range <n>',
      'Maximum number of ledgers allowed in the requested range',
      String(DEFAULT_PROTOCOL_TIMELINE_MAX_RANGE),
    )
    .option(
      '--release-metadata <path>',
      'Optional local protocol release reference dataset (JSON) used to enrich transitions',
    )
    .option('-j, --json', 'Output raw JSON envelope')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      async (
        startArg: string,
        endArg: string,
        options: {
          horizon: string;
          input?: string;
          maxRange: string;
          releaseMetadata?: string;
          json?: boolean;
          output?: string;
        },
      ) => {
        const start = parseSequence(startArg, 'start', options.json);
        const end = parseSequence(endArg, 'end', options.json);
        const maxRange = parseSequence(options.maxRange, '--max-range', options.json);

        let releaseDataset: ProtocolReleaseDataset | null = null;
        if (options.releaseMetadata) {
          try {
            releaseDataset = loadProtocolReleaseDataset(options.releaseMetadata);
          } catch (err) {
            fail((err as Error).message, options.json, exitCodeForError(err));
          }
        }

        let report: ProtocolUpgradeTimelineReport;
        try {
          report = options.input
            ? inspectProtocolUpgradeTimelineOffline(options.input, start, end, { maxRange, releaseDataset })
            : await inspectProtocolUpgradeTimelineOnline(options.horizon, start, end, { maxRange, releaseDataset });
        } catch (err) {
          fail((err as Error).message, options.json, exitCodeForError(err));
        }

        const out = options.json
          ? JSON.stringify({ ok: true, data: report }, null, 2)
          : formatProtocolUpgradeTimeline(report);
        if (options.output) {
          // eslint-disable-next-line no-control-regex
          fs.writeFileSync(options.output, out.replace(/\u001b\[[0-9;]*m/g, ''), 'utf8');
          process.stderr.write(chalk.green(`[SUCCESS] Output saved to ${options.output}\n`));
        } else {
          process.stdout.write(out + '\n');
        }
      },
    );
}
