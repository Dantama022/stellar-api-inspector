import { Command } from 'commander';
import fs from 'fs';
import {
  assessTransactionPortability,
  formatTransactionPortabilityReport,
} from '../../services/transaction-portability';

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function readEnvelope(value: string): string {
  if (fs.existsSync(value) && fs.statSync(value).isFile()) {
    const contents = fs.readFileSync(value, 'utf8').trim();
    if (!contents) throw new Error('Transaction envelope file is empty.');
    return contents;
  }
  return value.trim();
}

export function registerIssue540Commands(program: Command): void {
  program
    .command('transaction-portability <xdr-or-file>')
    .description('Assess a transaction envelope for use on another Stellar network')
    .requiredOption('--source-passphrase <passphrase>', 'Source network passphrase')
    .requiredOption('--target-passphrase <passphrase>', 'Target network passphrase')
    .option('--signer <publicKey>', 'Known transaction signer public key', collect, [])
    .option('--target-account-sequence <sequence>', 'Current target account sequence')
    .option('--now <unix-seconds>', 'Target network time for evaluating time bounds')
    .option('--json', 'Output JSON')
    .action(
      (
        input: string,
        options: {
          sourcePassphrase: string;
          targetPassphrase: string;
          signer: string[];
          targetAccountSequence?: string;
          now?: string;
          json?: boolean;
        },
      ) => {
        try {
          const report = assessTransactionPortability({
            envelopeXdr: readEnvelope(input),
            sourcePassphrase: options.sourcePassphrase,
            targetPassphrase: options.targetPassphrase,
            knownSigners: options.signer,
            targetAccountSequence: options.targetAccountSequence,
            nowUnixSeconds: options.now === undefined ? undefined : Number(options.now),
          });
          process.stdout.write(
            options.json
              ? `${JSON.stringify(report, null, 2)}\n`
              : `${formatTransactionPortabilityReport(report)}\n`,
          );
        } catch (error) {
          process.stderr.write(
            `Error: ${error instanceof Error ? error.message : String(error)}\n`,
          );
          process.exitCode = 1;
        }
      },
    );
}
