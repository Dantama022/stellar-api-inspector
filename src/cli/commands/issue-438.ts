/**
 * CLI commands for ISSUE-438: Stellar Core Database Query Latency and
 * Slow Query Diagnostics.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import { runDbQueryLatencyAnalysis } from '../../services/stellar-core-db-query-latency';
import { formatDbQueryLatencyReport } from '../../output/stellar-core-db-query-latency-report';
import { ExitCode, exitCodeForError, reportFindings } from '../exit-codes';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emit(data: unknown, options: { json?: boolean; output?: string }, text: string): void {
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

function readJsonFile(filePath: string, json?: boolean): unknown {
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
    return JSON.parse(content);
  } catch (err) {
    return fail(
      `Invalid JSON in '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerIssue438Commands(program: Command): void {
  program
    .command('core-db-query-latency')
    .description(
      'Analyze Stellar Core database query latency and identify slow query patterns (ISSUE-438)',
    )
    .option(
      '--records <path>',
      'JSON file containing an array of query statistics records (e.g. exported from pg_stat_statements)',
    )
    .option(
      '--slow-threshold <ms>',
      'Mean execution time in milliseconds above which a query is flagged as slow (default: 100)',
      '100',
    )
    .option(
      '--high-freq-threshold <n>',
      'Call count above which a query is considered frequently executed (default: 1000)',
      '1000',
    )
    .option(
      '--top-slow <n>',
      'Number of slowest queries to highlight in the report (default: 10)',
      '10',
    )
    .option(
      '--top-frequent <n>',
      'Number of most-frequently-called queries to highlight (default: 10)',
      '10',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        records?: string;
        slowThreshold?: string;
        highFreqThreshold?: string;
        topSlow?: string;
        topFrequent?: string;
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        if (!options.records) {
          fail(
            'Provide --records <path> pointing to a JSON file with query statistics.',
            options.json,
          );
        }

        try {
          const records = readJsonFile(options.records!, options.json) as unknown[];
          if (!Array.isArray(records)) {
            fail('The --records file must contain a JSON array.', options.json);
          }

          const report = runDbQueryLatencyAnalysis({
            records: records as any[],
            slowQueryThresholdMs: options.slowThreshold
              ? parseFloat(options.slowThreshold)
              : undefined,
            highFrequencyThreshold: options.highFreqThreshold
              ? parseInt(options.highFreqThreshold, 10)
              : undefined,
            topSlowCount: options.topSlow ? parseInt(options.topSlow, 10) : undefined,
            topFrequentCount: options.topFrequent ? parseInt(options.topFrequent, 10) : undefined,
          });

          emit(report, options, formatDbQueryLatencyReport(report));

          if (report.summary.warningCount > 0 || report.summary.errorCount > 0) {
            reportFindings(report.summary.errorCount > 0 ? 'error' : 'warning');
          }
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }
      },
    );
}
