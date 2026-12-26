/**
 * CLI commands for ISSUE-431:
 * Stellar Core Ledger State Verification Against Trusted Network Checkpoints.
 *
 * All commands are strictly read-only and diagnostic.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { outputJsonError } from '../../output/json';
import {
  runLedgerStateVerification,
  LedgerHeaderObservation,
  LedgerCheckpointReference,
} from '../../services/stellar-core-ledger-state-verification';
import { formatLedgerStateVerificationReport } from '../../output/stellar-core-ledger-state-verification-report';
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

export function registerIssue431Commands(program: Command): void {
  program
    .command('core-ledger-state-verify')
    .description(
      'Verify Stellar Core ledger header observations against trusted network checkpoints (ISSUE-431). ' +
        'Accepts local ledger header observations and compares them against a Horizon endpoint, ' +
        'a checkpoint file, or explicitly supplied expected values.',
    )
    .requiredOption(
      '--observations <path>',
      'JSON file containing an array of ledger header observation objects ' +
        '(each with at minimum: sequence, and one or more of ledgerHash, previousLedgerHash, txSetHash, closeTime)',
    )
    .option(
      '--horizon-url <url>',
      'URL of a trusted Horizon endpoint to fetch reference ledger data',
    )
    .option(
      '--checkpoint-file <path>',
      'JSON file containing an array of trusted LedgerCheckpointReference objects',
    )
    .option(
      '--expected <path>',
      'JSON file containing an array of explicitly expected LedgerCheckpointReference objects ' +
        '(highest priority; overrides checkpoint-file and horizon-url for matching sequences)',
    )
    .option(
      '--trusted-network-passphrase <passphrase>',
      'Network passphrase of the trusted reference endpoint, used to flag incompatible network configurations',
    )
    .option('--timeout <ms>', 'Horizon request timeout in milliseconds', '10000')
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      async (options: {
        observations: string;
        horizonUrl?: string;
        checkpointFile?: string;
        expected?: string;
        trustedNetworkPassphrase?: string;
        timeout: string;
        json?: boolean;
        output?: string;
      }) => {
        const observations = readJsonFile<LedgerHeaderObservation[]>(
          options.observations,
          options.json,
        );
        if (!Array.isArray(observations)) {
          fail('--observations file must contain a JSON array.', options.json);
        }

        const checkpointReferences = options.checkpointFile
          ? readJsonFile<LedgerCheckpointReference[]>(options.checkpointFile, options.json)
          : undefined;

        if (checkpointReferences !== undefined && !Array.isArray(checkpointReferences)) {
          fail('--checkpoint-file must contain a JSON array.', options.json);
        }

        const explicitExpected = options.expected
          ? readJsonFile<LedgerCheckpointReference[]>(options.expected, options.json)
          : undefined;

        if (explicitExpected !== undefined && !Array.isArray(explicitExpected)) {
          fail('--expected must contain a JSON array.', options.json);
        }

        try {
          const report = await runLedgerStateVerification({
            observations,
            horizonUrl: options.horizonUrl,
            checkpointReferences: checkpointReferences ?? undefined,
            explicitExpected: explicitExpected ?? undefined,
            trustedNetworkPassphrase: options.trustedNetworkPassphrase,
            timeoutMs: parseInt(options.timeout, 10),
          });

          emit(report, options, formatLedgerStateVerificationReport(report));

          if (report.summary.errorCount > 0) reportFindings('error');
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }
      },
    );
}
