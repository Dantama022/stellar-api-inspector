/**
 * CLI commands for ISSUE-439: Stellar Core Ledger State Archive Export and
 * Offline Verification Bundle.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import { runLedgerArchiveExport } from '../../services/stellar-core-ledger-archive-export';
import { formatLedgerArchiveExportReport } from '../../output/stellar-core-ledger-archive-export-report';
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

export function registerIssue439Commands(program: Command): void {
  program
    .command('core-ledger-archive-export')
    .description(
      'Create a portable offline verification bundle from selected Stellar Core ledger artifacts (ISSUE-439)',
    )
    .requiredOption(
      '--first-ledger <n>',
      'First ledger sequence number in the export range (inclusive)',
    )
    .requiredOption(
      '--last-ledger <n>',
      'Last ledger sequence number in the export range (inclusive)',
    )
    .option(
      '--headers <path>',
      'JSON file containing an array of ledger header artifacts',
    )
    .option(
      '--tx-sets <path>',
      'JSON file containing an array of transaction set artifacts',
    )
    .option(
      '--tx-result-sets <path>',
      'JSON file containing an array of transaction result set artifacts',
    )
    .option(
      '--close-meta <path>',
      'JSON file containing an array of ledger close metadata artifacts',
    )
    .option(
      '--network-passphrase <passphrase>',
      'Network passphrase for the source node (included in bundle manifest)',
    )
    .option('--core-version <version>', 'Stellar Core version of the source node')
    .option('--node-label <label>', 'Label or hostname of the source node')
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        firstLedger: string;
        lastLedger: string;
        headers?: string;
        txSets?: string;
        txResultSets?: string;
        closeMeta?: string;
        networkPassphrase?: string;
        coreVersion?: string;
        nodeLabel?: string;
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        const firstLedger = parseInt(options.firstLedger, 10);
        const lastLedger = parseInt(options.lastLedger, 10);

        if (isNaN(firstLedger) || isNaN(lastLedger)) {
          fail('--first-ledger and --last-ledger must be integers.', options.json);
        }

        try {
          const headers = options.headers
            ? (readJsonFile(options.headers, options.json) as any[])
            : undefined;
          const txSets = options.txSets
            ? (readJsonFile(options.txSets, options.json) as any[])
            : undefined;
          const txResultSets = options.txResultSets
            ? (readJsonFile(options.txResultSets, options.json) as any[])
            : undefined;
          const closeMeta = options.closeMeta
            ? (readJsonFile(options.closeMeta, options.json) as any[])
            : undefined;

          const report = runLedgerArchiveExport({
            ledgerRange: { first: firstLedger, last: lastLedger },
            source: {
              networkPassphrase: options.networkPassphrase,
              coreVersion: options.coreVersion,
              nodeLabel: options.nodeLabel,
              exportedAt: new Date().toISOString(),
            },
            headers,
            txSets,
            txResultSets,
            closeMeta,
          });

          emit(report, options, formatLedgerArchiveExportReport(report));

          if (report.summary.errorCount > 0) {
            reportFindings('error');
          } else if (report.summary.warningCount > 0) {
            reportFindings('warning');
          }
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }
      },
    );
}
