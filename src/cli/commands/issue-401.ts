/**
 * CLI command for ISSUE-401: Transaction Construction Preflight Validator.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { runTransactionPreflight } from '../../services/transaction-preflight';
import { formatTransactionPreflightReport } from '../../output/transaction-preflight-report';

function fail(message: string, json?: boolean): never {
  if (json) {
    process.stdout.write(JSON.stringify({ ok: false, error: message, code: 1 }, null, 2) + '\n');
  } else {
    process.stderr.write(`Error: ${message}\n`);
  }
  process.exit(1);
}

/**
 * Read a transaction input file: raw base64 XDR, or JSON with an `xdr` or
 * `envelope_xdr` field (the shape Horizon and most tooling export).
 */
export function readTransactionInputFile(filePath: string): string {
  const content = fs.readFileSync(filePath, 'utf8').trim();
  if (!content.startsWith('{')) return content;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    throw new Error(
      `Invalid JSON in '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const xdr = parsed.xdr ?? parsed.envelope_xdr;
  if (typeof xdr !== 'string') {
    throw new Error(`'${filePath}' must contain an "xdr" or "envelope_xdr" string field.`);
  }
  return xdr;
}

export function registerIssue401Commands(program: Command): void {
  program
    .command('tx-preflight [xdr]')
    .description(
      'Validate a locally constructed transaction before signing or submission; never signs or submits (ISSUE-401)',
    )
    .option('-f, --file <path>', 'Read the transaction from a file (base64 XDR or JSON with "xdr")')
    .option('-n, --network <passphrase>', 'Network passphrase or alias', 'testnet')
    .option('--horizon <url>', 'Enable read-only network checks against this Horizon server')
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      async (
        xdrArg: string | undefined,
        options: {
          file?: string;
          network: string;
          horizon?: string;
          json?: boolean;
          output?: string;
        },
      ) => {
        if (xdrArg && options.file)
          fail('Provide either an XDR argument or --file, not both.', options.json);
        let xdr = xdrArg;
        if (options.file) {
          try {
            xdr = readTransactionInputFile(options.file);
          } catch (err) {
            fail(err instanceof Error ? err.message : String(err), options.json);
          }
        }
        if (!xdr) fail('Provide a transaction XDR argument or --file <path>.', options.json);

        const report = await runTransactionPreflight({
          xdr,
          networkPassphrase: options.network,
          horizonUrl: options.horizon,
        });

        const out = options.json
          ? JSON.stringify({ ok: true, data: report }, null, 2)
          : formatTransactionPreflightReport(report);
        if (options.output) {
          fs.writeFileSync(options.output, out.replace(/\u001b\[[0-9;]*m/g, ''), 'utf8');
          process.stderr.write(chalk.green(`[SUCCESS] Output saved to ${options.output}\n`));
        } else {
          process.stdout.write(out + '\n');
        }
        if (!report.valid) process.exitCode = 1;
      },
    );
}
