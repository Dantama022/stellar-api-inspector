import { Command } from 'commander';
import { loadLedgerInput } from '../../services/makeem-ledger-tx-input';
import { analyzeResultCodes, formatResultCodeReport } from '../../services/makeem-result-code-distribution';

function emit(data: unknown, json: boolean | undefined, text: string): void {
  process.stdout.write((json ? JSON.stringify({ ok: true, data }, null, 2) : text) + '\n');
}

const nums = (v?: string): number[] | undefined =>
  v ? v.split(',').map((x) => parseInt(x, 10)).filter((n) => !Number.isNaN(n)) : undefined;

export function registerMakeemReports322325Commands(program: Command): void {
  program
    .command('ledger-tx-result-code-distribution <file>')
    .description('Report transaction-level result code distribution from a ledger artifact JSON file (read-only)')
    .option('--code <codes>', 'Comma-separated result codes to include')
    .option('--ledger <seqs>', 'Comma-separated ledger sequences to include')
    .option('--hashes', 'Include transaction hashes per result code')
    .option('-j, --json', 'Output raw JSON')
    .action((file: string, o: { code?: string; ledger?: string; hashes?: boolean; json?: boolean }) => {
      const r = analyzeResultCodes(loadLedgerInput(file), { codes: o.code?.split(','), ledgers: nums(o.ledger), includeHashes: o.hashes });
      emit(r, o.json, formatResultCodeReport(r));
    });
}
