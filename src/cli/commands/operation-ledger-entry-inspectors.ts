/**
 * CLI commands for the operation and ledger entry inspectors
 * (ISSUE-347, ISSUE-348, ISSUE-349, ISSUE-350).
 */

import { Command } from 'commander';
import fs from 'fs';
import { outputJsonError } from '../../output/json';
import {
  formatLedgerEntrySponsorship,
  inspectLedgerEntrySponsorship,
  parseLedgerEntryInputs,
} from '../../services/ledger-entry-sponsorship';
import {
  formatLedgerKeyPreimage,
  inspectLedgerKeyPreimage,
} from '../../services/ledger-key-preimage';
import {
  formatOperationExtensions,
  inspectOperationExtensions,
} from '../../services/operation-extension-inspection';
import {
  formatOperationSources,
  resolveOperationSources,
} from '../../services/operation-source-resolution';

/** Reads a file, stdin ('-'), or returns the argument itself when it is inline XDR. */
function readInput(input: string): string {
  if (input === '-') return fs.readFileSync(0, 'utf8');
  if (fs.existsSync(input)) return fs.readFileSync(input, 'utf8');
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(input)) return input;
  throw new Error(`Input is neither a readable file nor inline XDR: ${input}`);
}

/** Prints a report. Exits with code 1 on errors or when `isComplete` rejects the report. */
function run<T>(
  json: boolean | undefined,
  inspect: () => T,
  format: (report: T) => string,
  isComplete: (report: T) => boolean,
): void {
  try {
    const report = inspect();
    const text = json ? JSON.stringify({ ok: true, data: report }, null, 2) : format(report);
    process.stdout.write(text + '\n');
    if (!isComplete(report)) process.exitCode = 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (json) outputJsonError(message);
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = 1;
  }
}

export function registerOperationLedgerEntryInspectorCommands(program: Command): void {
  program
    .command('tx-op-source-accounts <input>')
    .description('Resolve the effective source account of each operation offline (ISSUE-347)')
    .option('-j, --json', 'Output raw JSON')
    .action((input: string, options: { json?: boolean }) =>
      run(
        options.json,
        () => resolveOperationSources(readInput(input)),
        formatOperationSources,
        (r) => r.summary.unresolved === 0,
      ),
    );

  program
    .command('tx-op-extensions <input>')
    .description('Inspect operation extension and sponsorship metadata offline (ISSUE-348)')
    .option('-j, --json', 'Output raw JSON')
    .action((input: string, options: { json?: boolean }) =>
      run(
        options.json,
        () => inspectOperationExtensions(readInput(input)),
        formatOperationExtensions,
        (r) => r.decoded === 'full',
      ),
    );

  program
    .command('ledger-entry-sponsorship <inputs...>')
    .description('Inspect sponsorship metadata on ledger entries offline (ISSUE-349)')
    .option('-j, --json', 'Output raw JSON')
    .action((inputs: string[], options: { json?: boolean }) =>
      run(
        options.json,
        () =>
          inspectLedgerEntrySponsorship(
            inputs.flatMap((input, i) => {
              const isFile = input !== '-' && fs.existsSync(input);
              const label = input === '-' ? 'stdin' : isFile ? input : `argument ${i + 1}`;
              return parseLedgerEntryInputs(readInput(input), label);
            }),
          ),
        formatLedgerEntrySponsorship,
        (r) => r.summary.unsupported === 0 && r.summary.malformed === 0,
      ),
    );

  program
    .command('ledger-key-preimage <input>')
    .description('Explain the identity encoded in a ledger key offline (ISSUE-350)')
    .option('-j, --json', 'Output raw JSON')
    .action((input: string, options: { json?: boolean }) =>
      run(
        options.json,
        () => inspectLedgerKeyPreimage(readInput(input)),
        formatLedgerKeyPreimage,
        (r) => r.status === 'decoded',
      ),
    );
}
