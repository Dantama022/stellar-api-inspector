/**
 * CLI commands for ISSUE-429:
 * Stellar Core Ledger Close Processing Duration Analysis.
 *
 * All commands are strictly read-only and diagnostic.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { outputJsonError } from '../../output/json';
import {
  runLedgerCloseDurationAnalysis,
  LedgerCloseObservation,
} from '../../services/stellar-core-ledger-close-duration';
import { formatLedgerCloseDurationReport } from '../../output/stellar-core-ledger-close-duration-report';
import { ExitCode, exitCodeForError, reportFindings } from '../exit-codes';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emit(
  data: unknown,
  options: { json?: boolean; output?: string },
  text: string,
): void {
  const out = options.json ? JSON.stringify({ ok: true, data }, null, 2) : text;
  if (options.output) {
    // eslint-disable-next-line no-control-regex
    fs.writeFileSync(options.output, out.replace(/\u001b\[[0-9;]*m/g, ''), 'utf8');
    process.stderr.write(chalk.green(`[SUCCESS] Output saved to ${options.output}\n`));
  } else {
    process.stdout.write(out + '\n');
  }
}

function fail(message: string, json?: boolean, exitCode: number = ExitCode.INVALID_INPUT): never {
  if (json) outputJsonError(message, exitCode);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(exitCode);
}

function readJsonFile<T>(filePath: string, json?: boolean): T {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return fail(
      `Unable to read file '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
  try {
    return JSON.parse(content) as T;
  } catch (err) {
    return fail(
      `Invalid JSON in '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
}

// ---------------------------------------------------------------------------
// Command registration
// ---------------------------------------------------------------------------

export function registerIssue429Commands(program: Command): void {
  program
    .command('core-ledger-close-duration')
    .description(
      'Analyze Stellar Core ledger close processing duration (ISSUE-429). ' +
        'Accepts caller-supplied ledger close observations that include the actual ' +
        'processingDurationMs field (from stellar_core_ledger_close_duration_seconds or equivalent). ' +
        'Reports distribution statistics, slow closes, performance spikes, and trend direction. ' +
        'The difference between consecutive close timestamps is never used as a proxy for processing duration.',
    )
    .requiredOption(
      '--observations <path>',
      'JSON file containing an array of ledger close observation objects. ' +
        'Each object must have at minimum a "sequence" field. ' +
        'Set "processingDurationMs" to the actual Stellar Core processing duration in milliseconds. ' +
        'Set "closeTimestamp" (ISO-8601 or Unix epoch seconds) for time-range display.',
    )
    .option(
      '--slow-threshold <ms>',
      'Processing duration in milliseconds above which a close is flagged as unusually slow',
      '5000',
    )
    .option(
      '--spike-std-devs <n>',
      'Number of standard deviations above the mean required to flag a close as a performance spike',
      '3',
    )
    .option(
      '--histogram-buckets <ms...>',
      'Lower bounds for histogram buckets in milliseconds (space-separated). ' +
        'An implicit ≥ last-bucket catch-all is always added. ' +
        'Default: 0 500 1000 2000 5000 10000',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        observations: string;
        slowThreshold: string;
        spikeStdDevs: string;
        histogramBuckets?: string[];
        json?: boolean;
        output?: string;
      }) => {
        const observations = readJsonFile<LedgerCloseObservation[]>(
          options.observations,
          options.json,
        );
        if (!Array.isArray(observations)) {
          fail('--observations file must contain a JSON array.', options.json);
        }

        const slowThresholdMs = parseFloat(options.slowThreshold);
        if (isNaN(slowThresholdMs) || slowThresholdMs <= 0) {
          fail('--slow-threshold must be a positive number.', options.json);
        }

        const spikeStdDevs = parseFloat(options.spikeStdDevs);
        if (isNaN(spikeStdDevs) || spikeStdDevs <= 0) {
          fail('--spike-std-devs must be a positive number.', options.json);
        }

        let histogramBuckets: number[] | undefined;
        if (options.histogramBuckets) {
          histogramBuckets = options.histogramBuckets
            .map((v) => parseFloat(v))
            .filter((n) => !isNaN(n));
          if (histogramBuckets.length === 0) {
            fail('--histogram-buckets must contain at least one valid number.', options.json);
          }
        }

        try {
          const report = runLedgerCloseDurationAnalysis({
            observations,
            slowCloseThresholdMs: slowThresholdMs,
            spikeStdDevThreshold: spikeStdDevs,
            histogramBucketBoundariesMs: histogramBuckets,
          });

          emit(report, options, formatLedgerCloseDurationReport(report));

          if (report.summary.errorCount > 0) reportFindings('error');
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }
      },
    );
}
