import { Command } from 'commander';
import fs from 'fs';
import {
  formatSequenceNumberEncoding,
  inspectSequenceNumber,
} from '../../services/sequence-number-encoding';
import { exitCodeForError } from '../exit-codes';

function readInput(file: string): string {
  return file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8');
}

export function registerSequenceNumberEncodingCommands(program: Command): void {
  program
    .command('inspect-sequence-number')
    .description(
      'Show the exact decimal, 64-bit hex and XDR int64 bytes of a sequence number (offline, read-only)',
    )
    .argument('[value]', 'Sequence number: signed decimal, or 0x-prefixed 64-bit hex')
    .option('--account-json <file>', 'Horizon account response JSON file, or - for stdin')
    .option('--envelope <xdr>', 'Base64 TransactionEnvelope XDR')
    .option('--json', 'Output JSON (large integers as strings)')
    .action(
      (
        value: string | undefined,
        options: { accountJson?: string; envelope?: string; json?: boolean },
      ) => {
        try {
          const accountJson =
            options.accountJson !== undefined ? readInput(options.accountJson) : undefined;
          const r = inspectSequenceNumber({ value, accountJson, envelopeXdr: options.envelope });
          if (options.json) {
            process.stdout.write(JSON.stringify({ ok: true, data: r }, null, 2) + '\n');
          } else {
            process.stdout.write(formatSequenceNumberEncoding(r) + '\n');
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (options.json) process.stdout.write(JSON.stringify({ ok: false, error: { message } }, null, 2) + '\n');
          else process.stderr.write(`Error: ${message}\n`);
          process.exitCode = exitCodeForError(err);
        }
      },
    );
}
