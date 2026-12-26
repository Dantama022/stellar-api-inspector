/**
 * CLI commands for ISSUE-428:
 * Soroban RPC Ledger State Snapshot Export and Reproducibility Manifest.
 *
 * All commands are strictly read-only and diagnostic.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { outputJsonError } from '../../output/json';
import {
  runSorobanLedgerSnapshotExport,
  LedgerKeyInput,
} from '../../services/soroban-ledger-snapshot-export';
import { formatSorobanLedgerSnapshotReport } from '../../output/soroban-ledger-snapshot-export-report';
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

export function registerIssue428Commands(program: Command): void {
  program
    .command('soroban-ledger-snapshot')
    .description(
      'Export selected Soroban ledger entries into a reproducible snapshot package (ISSUE-428). ' +
        'Retrieves entries via getLedgerEntries, packages them with metadata (network identity, ' +
        'ledger sequence, observation timestamp), and generates SHA-256 hashes of all artifacts ' +
        'so the snapshot can be verified offline. ' +
        'Unavailable entries are explicitly identified. ' +
        'The snapshot covers only the requested keys and does not represent a complete ledger state.',
    )
    .requiredOption(
      '--rpc-url <url>',
      'URL of the Soroban RPC endpoint (e.g. https://soroban-testnet.stellar.org)',
    )
    .option(
      '--keys <xdr...>',
      'One or more base64 XDR-encoded LedgerKey values to retrieve (space-separated)',
    )
    .option(
      '--keys-file <path>',
      'JSON file containing an array of ledger key inputs. ' +
        'Each item may be a plain XDR base64 string, or an object with { "xdr": "...", "label": "..." }',
    )
    .option(
      '--expected-network-passphrase <passphrase>',
      'Expected network passphrase. If the RPC reports a different passphrase, the export is aborted.',
    )
    .option('--timeout <ms>', 'Per-request timeout in milliseconds', '10000')
    .option(
      '--snapshot-output <path>',
      'Save the raw snapshot JSON to this file (in addition to the standard report output)',
    )
    .option('-j, --json', 'Output raw JSON report')
    .option('-o, --output <path>', 'Save report output to file')
    .action(
      async (options: {
        rpcUrl: string;
        keys?: string[];
        keysFile?: string;
        expectedNetworkPassphrase?: string;
        timeout: string;
        snapshotOutput?: string;
        json?: boolean;
        output?: string;
      }) => {
        if (!options.keys && !options.keysFile) {
          fail(
            'Provide at least one of --keys <xdr...> or --keys-file <path>.',
            options.json,
          );
        }

        const keyInputs: LedgerKeyInput[] = [];

        if (options.keysFile) {
          const loaded = readJsonFile<LedgerKeyInput | LedgerKeyInput[]>(
            options.keysFile,
            options.json,
          );
          if (Array.isArray(loaded)) {
            keyInputs.push(...loaded);
          } else {
            keyInputs.push(loaded);
          }
        }

        if (options.keys) {
          keyInputs.push(...options.keys);
        }

        if (keyInputs.length === 0) {
          fail('No ledger keys to export after parsing --keys and --keys-file.', options.json);
        }

        try {
          const report = await runSorobanLedgerSnapshotExport({
            rpcUrl: options.rpcUrl,
            keys: keyInputs,
            expectedNetworkPassphrase: options.expectedNetworkPassphrase,
            timeoutMs: parseInt(options.timeout, 10),
          });

          // Optionally save the raw snapshot JSON to a separate file
          if (options.snapshotOutput) {
            fs.writeFileSync(
              options.snapshotOutput,
              JSON.stringify(report.snapshot, null, 2),
              'utf8',
            );
            process.stderr.write(
              chalk.green(`[SUCCESS] Snapshot saved to ${options.snapshotOutput}\n`),
            );
          }

          emit(report, options, formatSorobanLedgerSnapshotReport(report));

          if (report.summary.errorCount > 0) reportFindings('error');
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }
      },
    );
}
