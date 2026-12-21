/**
 * CLI commands for the ledger reference and extra signer inspectors
 * (ISSUE-343, ISSUE-344, ISSUE-345, ISSUE-346).
 */

import { Command } from 'commander';
import fs from 'fs';
import { outputJsonError } from '../../output/json';
import { fetchAccountSignerResponse } from '../../services/account-signer-inspection';
import {
  AccountInput,
  crossReferenceExtraSigners,
  extractExtraSigners,
  formatExtraSignerReport,
  parseEnvelopeInput,
} from '../../services/extra-signer-cross-reference';
import {
  formatLedgerHashChain,
  inspectLedgerHashChain,
  parseLedgerHeaderInputs,
} from '../../services/ledger-hash-chain';
import {
  formatPreviousLedgerHash,
  inspectPreviousLedgerHash,
} from '../../services/ledger-previous-hash';
import {
  formatTxSetPreviousLedger,
  inspectTxSetPreviousLedger,
} from '../../services/tx-set-previous-ledger';
import { validateHorizonUrl } from '../../utils/urls';

/** Reads a file, stdin ('-'), or returns the argument itself when it is inline XDR. */
function readInput(input: string): string {
  if (input === '-') return fs.readFileSync(0, 'utf8');
  if (fs.existsSync(input)) return fs.readFileSync(input, 'utf8');
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(input)) return input;
  throw new Error(`Input is neither a readable file nor inline XDR: ${input}`);
}

/** Prints a report. Exits with code 1 on errors or when `isClean` rejects the report. */
async function run<T>(
  json: boolean | undefined,
  inspect: () => T | Promise<T>,
  format: (report: T) => string,
  isClean: (report: T) => boolean,
): Promise<void> {
  try {
    const report = await inspect();
    const text = json ? JSON.stringify({ ok: true, data: report }, null, 2) : format(report);
    process.stdout.write(text + '\n');
    if (!isClean(report)) process.exitCode = 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (json) outputJsonError(message);
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = 1;
  }
}

async function loadAccount(
  sourceAccount: string,
  options: { accountFile?: string; horizonUrl?: string },
): Promise<AccountInput> {
  if (options.accountFile) {
    const content = fs.readFileSync(options.accountFile, 'utf8');
    try {
      return { response: JSON.parse(content) };
    } catch (err) {
      throw new Error(
        `Account response is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (options.horizonUrl) {
    try {
      return { response: await fetchAccountSignerResponse(options.horizonUrl, sourceAccount) };
    } catch (err) {
      return {
        unavailable: `Account could not be loaded from Horizon: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return { unavailable: 'No account data was supplied.' };
}

export function registerLedgerReferenceInspectorCommands(program: Command): void {
  program
    .command('ledger-hash-chain <inputs...>')
    .description('Verify parent-hash continuity between ledger headers offline (ISSUE-343)')
    .option('--starting-hash <hex>', 'Expected previous-ledger hash of the lowest supplied ledger')
    .option('-j, --json', 'Output raw JSON')
    .action((inputs: string[], options: { startingHash?: string; json?: boolean }) =>
      run(
        options.json,
        () => {
          const headers = inputs.flatMap((input, i) => {
            const isFile = input !== '-' && fs.existsSync(input);
            const label = input === '-' ? 'stdin' : isFile ? input : `argument ${i + 1}`;
            return parseLedgerHeaderInputs(readInput(input), label);
          });
          return inspectLedgerHashChain(headers, options.startingHash);
        },
        formatLedgerHashChain,
        (r) => r.status === 'verified',
      ),
    );

  program
    .command('ledger-previous-hash <input>')
    .description("Inspect one ledger header's previous-ledger hash offline (ISSUE-345)")
    .option('--expected-hash <hex>', 'Expected previous-ledger hash')
    .option('-j, --json', 'Output raw JSON')
    .action((input: string, options: { expectedHash?: string; json?: boolean }) =>
      run(
        options.json,
        () => inspectPreviousLedgerHash(readInput(input), options.expectedHash),
        formatPreviousLedgerHash,
        (r) => r.comparison !== 'mismatch',
      ),
    );

  program
    .command('tx-set-previous-ledger <input>')
    .description("Inspect a transaction set's previous-ledger reference offline (ISSUE-346)")
    .option('--expected-hash <hex>', 'Expected previous-ledger hash')
    .option('-j, --json', 'Output raw JSON')
    .action((input: string, options: { expectedHash?: string; json?: boolean }) =>
      run(
        options.json,
        () => inspectTxSetPreviousLedger(readInput(input), options.expectedHash),
        formatTxSetPreviousLedger,
        (r) => r.comparison !== 'mismatch' && r.comparison !== 'unavailable',
      ),
    );

  program
    .command('tx-extra-signers <input>')
    .description(
      'Compare extra signers required by a transaction with its source account signers (ISSUE-344)',
    )
    .option('--account-file <path>', 'Saved Horizon account response (offline)')
    .option('--horizon-url <url>', 'Horizon endpoint used to load the source account')
    .option('-j, --json', 'Output raw JSON')
    .action(
      (input: string, options: { accountFile?: string; horizonUrl?: string; json?: boolean }) =>
        run(
          options.json,
          async () => {
            if (options.accountFile && options.horizonUrl) {
              throw new Error('Use either --account-file or --horizon-url, not both.');
            }
            if (options.horizonUrl) {
              const check = validateHorizonUrl(options.horizonUrl);
              if (!check.valid) throw new Error(check.error);
            }
            const envelope = parseEnvelopeInput(readInput(input));
            const { sourceAccount } = extractExtraSigners(envelope);
            return crossReferenceExtraSigners(envelope, await loadAccount(sourceAccount, options));
          },
          formatExtraSignerReport,
          (r) => r.summary.ambiguous === 0 && r.summary.inconclusive === 0,
        ),
    );
}
