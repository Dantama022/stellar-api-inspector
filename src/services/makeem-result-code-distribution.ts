import { LedgerInput } from './makeem-ledger-tx-input';
import { round } from './makeem-ledger-tx-input';

// Transaction-level result codes from Stellar XDR TransactionResultCode.
const KNOWN_CODES = new Set([
  'txFEE_BUMP_INNER_SUCCESS', 'txSUCCESS', 'txFAILED', 'txTOO_EARLY', 'txTOO_LATE', 'txMISSING_OPERATION',
  'txBAD_SEQ', 'txBAD_AUTH', 'txINSUFFICIENT_BALANCE', 'txNO_ACCOUNT', 'txINSUFFICIENT_FEE', 'txBAD_AUTH_EXTRA',
  'txINTERNAL_ERROR', 'txNOT_SUPPORTED', 'txFEE_BUMP_INNER_FAILED', 'txBAD_SPONSORSHIP', 'txBAD_MIN_SEQ_AGE_OR_GAP',
  'txMALFORMED', 'txSOROBAN_INVALID',
]);
const SUCCESS_CODES = new Set(['txSUCCESS', 'txFEE_BUMP_INNER_SUCCESS']);

export interface ResultCodeOptions {
  codes?: string[];
  ledgers?: number[];
  includeHashes?: boolean;
}

export interface CodeStat {
  code: string;
  category: 'success' | 'failure' | 'unknown';
  count: number;
  percent: number;
  hashes?: string[];
}

export interface ResultCodeReport {
  totals: { transactions: number; successful: number; unsuccessful: number; unknown: number; incomplete: number };
  codes: CodeStat[];
  byLedger: Array<{ sequence: number | null; transactions: number; successful: number; unsuccessful: number; codes: Record<string, number> }>;
  operationLevel: { transactionsSucceededWithFailedOperations: number; note: string };
  incomplete: Array<{ ledger: number | null; index: number; reason: string }>;
}

export function analyzeResultCodes(input: LedgerInput, opts: ResultCodeOptions = {}): ResultCodeReport {
  const counts = new Map<string, { count: number; hashes: string[] }>();
  const incomplete: ResultCodeReport['incomplete'] = [];
  const byLedger: ResultCodeReport['byLedger'] = [];
  let total = 0, ok = 0, bad = 0, unknown = 0, mixed = 0;

  for (const l of input.ledgers) {
    const seq = typeof l.sequence === 'number' ? l.sequence : null;
    if (opts.ledgers?.length && (seq === null || !opts.ledgers.includes(seq))) continue;
    const row = { sequence: seq, transactions: 0, successful: 0, unsuccessful: 0, codes: {} as Record<string, number> };
    (l.transactions ?? []).forEach((t, index) => {
      if (typeof t?.resultCode !== 'string' || !t.resultCode) {
        incomplete.push({ ledger: seq, index, reason: 'missing transaction-level resultCode' });
        return;
      }
      if (opts.codes?.length && !opts.codes.includes(t.resultCode)) return;
      total++; row.transactions++;
      row.codes[t.resultCode] = (row.codes[t.resultCode] ?? 0) + 1;
      const e = counts.get(t.resultCode) ?? { count: 0, hashes: [] };
      e.count++;
      if (opts.includeHashes && t.hash) e.hashes.push(t.hash);
      counts.set(t.resultCode, e);
      if (SUCCESS_CODES.has(t.resultCode)) {
        ok++; row.successful++;
        if (t.operationResultCodes?.some((c) => typeof c === 'string' && !/SUCCESS$/.test(c))) mixed++;
      } else if (KNOWN_CODES.has(t.resultCode)) { bad++; row.unsuccessful++; }
      else { unknown++; }
    });
    byLedger.push(row);
  }

  const codes: CodeStat[] = [...counts.entries()]
    .map(([code, e]) => ({
      code,
      category: (SUCCESS_CODES.has(code) ? 'success' : KNOWN_CODES.has(code) ? 'failure' : 'unknown') as CodeStat['category'],
      count: e.count,
      percent: total ? round((e.count / total) * 100) : 0,
      ...(opts.includeHashes ? { hashes: e.hashes } : {}),
    }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));

  return {
    totals: { transactions: total, successful: ok, unsuccessful: bad, unknown, incomplete: incomplete.length },
    codes,
    byLedger,
    operationLevel: {
      transactionsSucceededWithFailedOperations: mixed,
      note: 'Operation-level results are reported separately and never counted in transaction-level totals.',
    },
    incomplete,
  };
}

export function formatResultCodeReport(r: ResultCodeReport): string {
  const L = [
    'Transaction Result Code Distribution',
    `Transactions: ${r.totals.transactions} (success ${r.totals.successful}, failure ${r.totals.unsuccessful}, unknown ${r.totals.unknown}, incomplete ${r.totals.incomplete})`,
    '',
    ...r.codes.map((c) => `  ${c.code} [${c.category}]: ${c.count} (${c.percent}%)${c.hashes?.length ? ' ' + c.hashes.join(',') : ''}`),
    '',
    `Succeeded at transaction level with failed operations: ${r.operationLevel.transactionsSucceededWithFailedOperations}`,
    r.operationLevel.note,
  ];
  for (const b of r.byLedger) L.push(`Ledger ${b.sequence ?? 'unknown'}: ${b.transactions} tx, ${b.successful} ok, ${b.unsuccessful} failed`);
  for (const i of r.incomplete) L.push(`Incomplete: ledger ${i.ledger ?? 'unknown'} #${i.index}: ${i.reason}`);
  return L.join('\n');
}
