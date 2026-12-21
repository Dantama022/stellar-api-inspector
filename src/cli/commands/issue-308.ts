/**
 * ISSUE-308: Stellar Core Ledger Transaction Inclusion and Processing Attribution Report
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import {
  reportLedgerTxInclusion,
  LedgerTxInclusionInput,
  TxRecord,
  TxResultRecord,
} from '../../services/ledger-tx-inclusion-report';
import { formatLedgerTxInclusionReport } from '../../output/ledger-tx-inclusion-report';
import { ExitCode, exitCodeForError, reportFindings } from '../exit-codes';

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
  process.stderr.write(`${message}\n`);
  process.exit(exitCode);
}

function readJsonFile(filePath: string, label: string, json?: boolean): unknown {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    fail(
      `Unable to read ${label} '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    fail(
      `Invalid JSON in ${label} '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
}

export function registerIssue308Commands(program: Command): void {
  program
    .command('ledger-tx-inclusion-report')
    .description(
      'Attribute ledger transactions to their transaction set and processing results (ISSUE-308)',
    )
    .requiredOption(
      '--tx-set-file <path>',
      'JSON file containing the transaction set records (array of TxRecord objects)',
    )
    .option(
      '--results-file <path>',
      'JSON file containing transaction processing result records (array of TxResultRecord objects)',
    )
    .option('--ledger-sequence <n>', 'Ledger sequence number for context reporting')
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        txSetFile: string;
        resultsFile?: string;
        ledgerSequence?: string;
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        const rawSet = readJsonFile(options.txSetFile, 'transaction set file', options.json);
        const transactionSet: TxRecord[] = Array.isArray(rawSet)
          ? (rawSet as TxRecord[])
          : ([rawSet] as TxRecord[]);

        let results: TxResultRecord[] = [];
        if (options.resultsFile) {
          const rawResults = readJsonFile(options.resultsFile, 'results file', options.json);
          results = Array.isArray(rawResults)
            ? (rawResults as TxResultRecord[])
            : ([rawResults] as TxResultRecord[]);
        }

        const ledgerSequence = options.ledgerSequence
          ? parseInt(options.ledgerSequence, 10)
          : undefined;

        if (ledgerSequence !== undefined && !Number.isFinite(ledgerSequence)) {
          fail('--ledger-sequence must be a valid integer.', options.json);
        }

        let report;
        try {
          const input: LedgerTxInclusionInput = { ledgerSequence, transactionSet, results };
          report = reportLedgerTxInclusion(input);
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }

        emit(report, options, formatLedgerTxInclusionReport(report));

        if (report.status === 'failed') reportFindings('error');
      },
    );
}
