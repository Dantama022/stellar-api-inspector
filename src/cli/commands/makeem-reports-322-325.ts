import { Command } from 'commander';
import { loadLedgerInput } from '../../services/makeem-ledger-tx-input';
import { analyzeResultCodes, formatResultCodeReport } from '../../services/makeem-result-code-distribution';
import { analyzeTimeDistribution, formatTimeReport } from '../../services/makeem-tx-time-distribution';
import { analyzeOperationCounts, formatOperationCountReport } from '../../services/makeem-tx-operation-count-distribution';
import { analyzeFeeByEnvelopeType, formatFeeEnvelopeReport } from '../../services/makeem-fee-by-envelope-type';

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

  program
    .command('ledger-tx-operation-count-distribution <file>')
    .description('Report distribution of operations per transaction (fee-bump uses inner operation count)')
    .option('--max-operations <n>', 'Protocol operation-count limit (otherwise taken from artifact; none assumed)')
    .option('--near-limit-percent <n>', 'Percent of limit considered near-limit', '80')
    .option('--count <counts>', 'Comma-separated operation counts to include')
    .option('--hash <hash>', 'Only this transaction hash')
    .option('-j, --json', 'Output raw JSON')
    .action((file: string, o: { maxOperations?: string; nearLimitPercent: string; count?: string; hash?: string; json?: boolean }) => {
      const r = analyzeOperationCounts(loadLedgerInput(file), {
        maxOperations: o.maxOperations ? parseInt(o.maxOperations, 10) : undefined,
        nearLimitPercent: parseInt(o.nearLimitPercent, 10) || 80,
        counts: nums(o.count),
        hash: o.hash,
      });
      emit(r, o.json, formatOperationCountReport(r));
    });

  program
    .command('ledger-tx-fee-by-envelope-type <file>')
    .description('Compare charged fee distributions across transaction envelope types (fee-bumps counted once)')
    .option('--type <types>', 'Comma-separated envelope types (tx_v0, tx, fee_bump)')
    .option('--ledger <seqs>', 'Comma-separated ledger sequences to include')
    .option('-j, --json', 'Output raw JSON')
    .action((file: string, o: { type?: string; ledger?: string; json?: boolean }) => {
      const r = analyzeFeeByEnvelopeType(loadLedgerInput(file), { envelopeTypes: o.type?.split(','), ledgers: nums(o.ledger) });
      emit(r, o.json, formatFeeEnvelopeReport(r));
    });
}
