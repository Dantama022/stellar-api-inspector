/**
 * CLI commands for ISSUE-437: Stellar Core Ledger Transaction Set and
 * Execution Load Distribution Analysis.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import { runLedgerLoadDistributionAnalysis } from '../../services/stellar-core-ledger-load-distribution';
import { formatLedgerLoadDistributionReport } from '../../output/stellar-core-ledger-load-distribution-report';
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

export function registerIssue437Commands(program: Command): void {
  program
    .command('core-ledger-load')
    .description(
      'Analyze transaction set and execution load distribution across Stellar Core ledgers (ISSUE-437)',
    )
    .option(
      '--ledgers <path>',
      'JSON file containing an array of ledger load records (each with "ledgerSeq" and "transactions")',
    )
    .option(
      '--percentiles <values>',
      'Comma-separated percentile values to compute (default: 25,50,75,90,99)',
      '25,50,75,90,99',
    )
    .option(
      '--high-tx-threshold <n>',
      'Transaction count above which a ledger is flagged as high-load (auto-derived from p99 if omitted)',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        ledgers?: string;
        percentiles?: string;
        highTxThreshold?: string;
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        if (!options.ledgers) {
          fail(
            'Provide --ledgers <path> pointing to a JSON file with ledger load records.',
            options.json,
          );
        }

        try {
          const ledgers = readJsonFile(options.ledgers!, options.json) as unknown[];
          if (!Array.isArray(ledgers)) {
            fail('The --ledgers file must contain a JSON array.', options.json);
          }

          const percentiles = options.percentiles
            ? options.percentiles
                .split(',')
                .map((s) => parseInt(s.trim(), 10))
                .filter((n) => !isNaN(n) && n >= 0 && n <= 100)
            : undefined;

          const report = runLedgerLoadDistributionAnalysis({
            ledgers: ledgers as any[],
            percentiles,
            highTxCountThreshold: options.highTxThreshold
              ? parseInt(options.highTxThreshold, 10)
              : undefined,
          });

          emit(report, options, formatLedgerLoadDistributionReport(report));

          if (report.summary.warningCount > 0 || report.summary.errorCount > 0) {
            reportFindings(report.summary.errorCount > 0 ? 'error' : 'warning');
          }
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }
      },
    );
}
