import { Command } from 'commander';
import fs from 'fs';
import { formatTxSetPhaseReport, inspectTransactionSetPhases } from '../../services/tx-set-phase-inspection';
import { exitCodeForError, reportFindings } from '../exit-codes';

function readInput(file: string): string {
  return file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8');
}

export function registerTxSetPhaseCommands(program: Command): void {
  program
    .command('inspect-tx-set-phases')
    .description('Inspect TransactionSet XDR phase, component and transaction structure (offline, read-only)')
    .argument('<file>', 'File with base64 TransactionSet XDR, or - for stdin')
    .option('--json', 'Output JSON')
    .action((file: string, options: { json?: boolean }) => {
      try {
        const r = inspectTransactionSetPhases(readInput(file));
        if (options.json) {
          process.stdout.write(JSON.stringify({ ok: true, data: r }, null, 2) + '\n');
        } else {
          process.stdout.write(formatTxSetPhaseReport(r) + '\n');
        }
        if (r.issues.length > 0) reportFindings('error');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (options.json) process.stdout.write(JSON.stringify({ ok: false, error: { message } }, null, 2) + '\n');
        else process.stderr.write(`Error: ${message}\n`);
        process.exitCode = exitCodeForError(err);
      }
    });
}
