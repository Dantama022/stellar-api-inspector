import { Command } from 'commander';
import { loadLedgerInput } from '../../services/makeem-ledger-tx-input';
import { analyzeResultCodes, formatResultCodeReport } from '../../services/makeem-result-code-distribution';
import { analyzeTimeDistribution, formatTimeReport } from '../../services/makeem-tx-time-distribution';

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

  program
    .command('ledger-tx-time-distribution <file>')
    .description('Report transaction counts by ledger close-time interval (inclusion time, not submission time)')
    .option('--interval <seconds>', 'Interval size in seconds (3600 hourly, 86400 daily)', '3600')
    .option('--tz <zone>', 'IANA time zone for display only', 'UTC')
    .option('--ledger-from <seq>', 'Minimum ledger sequence')
    .option('--ledger-to <seq>', 'Maximum ledger sequence')
    .option('--from <unix>', 'Minimum close time (unix seconds, UTC)')
    .option('--to <unix>', 'Maximum close time (unix seconds, UTC)')
    .option('-j, --json', 'Output raw JSON')
    .action((file: string, o: { interval: string; tz: string; ledgerFrom?: string; ledgerTo?: string; from?: string; to?: string; json?: boolean }) => {
      const n = (v?: string): number | undefined => (v === undefined ? undefined : parseInt(v, 10));
      const r = analyzeTimeDistribution(loadLedgerInput(file), {
        intervalSeconds: n(o.interval), timeZone: o.tz, ledgerFrom: n(o.ledgerFrom), ledgerTo: n(o.ledgerTo), from: n(o.from), to: n(o.to),
      });
      emit(r, o.json, formatTimeReport(r));
    });
}
