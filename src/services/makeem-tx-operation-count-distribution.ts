import { LedgerInput, median, round, toInt } from './makeem-ledger-tx-input';

export interface OpCountOptions {
  maxOperations?: number; // explicit protocol limit; overrides artifact value
  nearLimitPercent?: number; // default 80
  counts?: number[];
  hash?: string;
}

export interface OpCountReport {
  totals: { transactions: number; multiOperation: number; multiOperationPercent: number; malformed: number };
  stats: { min: number; max: number; average: number; median: number } | null;
  frequency: Array<{ operationCount: number; transactions: number; percent: number }>;
  byLedger: Array<{ sequence: number | null; transactions: number; average: number | null; limit: number | null }>;
  limit: { source: 'option' | 'artifact' | 'none'; note: string };
  nearLimit: Array<{ ledger: number | null; hash: string | null; operationCount: number; limit: number }>;
  malformed: Array<{ ledger: number | null; index: number; hash: string | null; reason: string }>;
}

export function analyzeOperationCounts(input: LedgerInput, opts: OpCountOptions = {}): OpCountReport {
  const pct = opts.nearLimitPercent ?? 80;
  const freq = new Map<number, number>();
  const all: number[] = [];
  const malformed: OpCountReport['malformed'] = [];
  const nearLimit: OpCountReport['nearLimit'] = [];
  const byLedger: OpCountReport['byLedger'] = [];
  let usedOption = false, usedArtifact = false;

  for (const l of input.ledgers) {
    const seq = typeof l.sequence === 'number' ? l.sequence : null;
    const limit = opts.maxOperations ?? toInt(l.maxOperationsPerTx);
    if (limit !== null) { if (opts.maxOperations !== undefined) usedOption = true; else usedArtifact = true; }
    const lc: number[] = [];
    (l.transactions ?? []).forEach((t, index) => {
      const hash = t?.hash ?? null;
      // Fee-bump records carry the inner transaction's operationCount; the wrapper is one ledger transaction.
      const n = toInt(t?.operationCount);
      if (n === null || n < 1) {
        malformed.push({ ledger: seq, index, hash, reason: 'operation count missing or invalid' });
        return;
      }
      if (opts.counts?.length && !opts.counts.includes(n)) return;
      if (opts.hash && hash !== opts.hash) return;
      all.push(n); lc.push(n);
      freq.set(n, (freq.get(n) ?? 0) + 1);
      if (limit !== null && limit > 0 && n >= (limit * pct) / 100) nearLimit.push({ ledger: seq, hash, operationCount: n, limit });
    });
    byLedger.push({ sequence: seq, transactions: lc.length, average: lc.length ? round(lc.reduce((a, b) => a + b, 0) / lc.length) : null, limit: limit ?? null });
  }

  const total = all.length;
  const multi = all.filter((n) => n > 1).length;
  return {
    totals: { transactions: total, multiOperation: multi, multiOperationPercent: total ? round((multi / total) * 100) : 0, malformed: malformed.length },
    stats: total ? { min: Math.min(...all), max: Math.max(...all), average: round(all.reduce((a, b) => a + b, 0) / total), median: median(all) as number } : null,
    frequency: [...freq.entries()].sort((a, b) => a[0] - b[0]).map(([operationCount, transactions]) => ({ operationCount, transactions, percent: round((transactions / total) * 100) })),
    byLedger,
    limit: usedOption
      ? { source: 'option', note: 'Limit supplied via --max-operations.' }
      : usedArtifact
        ? { source: 'artifact', note: 'Limit taken from ledger artifact maxOperationsPerTx.' }
        : { source: 'none', note: 'No protocol limit supplied; near-limit detection skipped (no limit is assumed).' },
    nearLimit,
    malformed,
  };
}

export function formatOperationCountReport(r: OpCountReport): string {
  const L = [
    'Transaction Operation Count Distribution',
    `Transactions: ${r.totals.transactions} | multi-operation: ${r.totals.multiOperation} (${r.totals.multiOperationPercent}%) | malformed: ${r.totals.malformed}`,
  ];
  if (r.stats) L.push(`min ${r.stats.min} | max ${r.stats.max} | avg ${r.stats.average} | median ${r.stats.median}`);
  L.push(...r.frequency.map((f) => `  ${f.operationCount} op(s): ${f.transactions} (${f.percent}%)`));
  for (const b of r.byLedger) L.push(`Ledger ${b.sequence ?? 'unknown'}: ${b.transactions} tx, avg ${b.average ?? 'n/a'}`);
  L.push(`Limit: ${r.limit.note}`);
  for (const n of r.nearLimit) L.push(`Near limit: ledger ${n.ledger ?? 'unknown'} ${n.hash ?? '(no hash)'} ${n.operationCount}/${n.limit}`);
  for (const m of r.malformed) L.push(`Malformed: ledger ${m.ledger ?? 'unknown'} #${m.index}: ${m.reason}`);
  return L.join('\n');
}
