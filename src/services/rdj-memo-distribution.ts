import { createHash } from 'crypto';
import { DecodedLedger, pct } from './rdj-ledger-tx-core';

export type MemoValueMode = 'fingerprint' | 'redacted' | 'raw';
export interface MemoDistributionOptions {
  /** Default "fingerprint": raw memo values are never exposed unless "raw" is explicitly requested. */
  valueMode?: MemoValueMode;
  memoType?: string;
  top?: number;
}
export interface LedgerMemoReport {
  ledger: number;
  totalTransactions: number;
  withoutMemo: number;
  withoutMemoPercent: number;
  withMemo: number;
  withMemoPercent: number;
  emptyMemo: number;
  populatedMemo: number;
  types: { type: string; count: number; percent: number }[];
  values: { value: string; type: string; count: number }[];
  unresolved: { index: number; reason: string }[];
}
export interface MemoDistributionReport {
  valueMode: MemoValueMode;
  ledgers: LedgerMemoReport[];
  comparison: { ledger: number; withMemoPercent: number; deltaFromPrevious: number | null }[];
}

export function fingerprintMemo(type: string, value: string): string {
  return 'fp:' + createHash('sha256').update(`${type}:${value}`).digest('hex').slice(0, 16);
}
export function redactMemo(value: string): string {
  return value.length === 0 ? '(empty)' : `${'*'.repeat(Math.min(value.length, 8))} (${value.length} chars)`;
}

export function analyzeMemoDistribution(ledgers: DecodedLedger[], opts: MemoDistributionOptions = {}): MemoDistributionReport {
  const mode = opts.valueMode ?? 'fingerprint';
  const reports: LedgerMemoReport[] = ledgers.map((l) => {
    const txs = opts.memoType ? l.txs.filter((t) => t.memoType === opts.memoType) : l.txs;
    const types = new Map<string, number>();
    const values = new Map<string, { value: string; type: string; count: number }>();
    let empty = 0;
    let populated = 0;
    for (const t of txs) {
      types.set(t.memoType, (types.get(t.memoType) ?? 0) + 1);
      if (t.memoType === 'none' || t.memoValue === null) continue;
      if (t.memoValue === '') empty++;
      else populated++;
      const shown = mode === 'raw' ? t.memoValue : mode === 'redacted' ? redactMemo(t.memoValue) : fingerprintMemo(t.memoType, t.memoValue);
      const key = `${t.memoType}|${mode === 'redacted' ? fingerprintMemo(t.memoType, t.memoValue) : shown}`;
      const e = values.get(key) ?? { value: shown, type: t.memoType, count: 0 };
      e.count++;
      values.set(key, e);
    }
    const none = types.get('none') ?? 0;
    let vals = [...values.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
    if (opts.top !== undefined) vals = vals.slice(0, opts.top);
    return {
      ledger: l.ledger,
      totalTransactions: txs.length,
      withoutMemo: none,
      withoutMemoPercent: pct(none, txs.length),
      withMemo: txs.length - none,
      withMemoPercent: pct(txs.length - none, txs.length),
      emptyMemo: empty,
      populatedMemo: populated,
      types: [...types.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([type, count]) => ({ type, count, percent: pct(count, txs.length) })),
      values: vals,
      unresolved: l.unresolved.map((u) => ({ index: u.index, reason: u.reason })),
    };
  });
  return {
    valueMode: mode,
    ledgers: reports,
    comparison: reports.map((r, i) => ({ ledger: r.ledger, withMemoPercent: r.withMemoPercent, deltaFromPrevious: i ? Math.round((r.withMemoPercent - reports[i - 1].withMemoPercent) * 100) / 100 : null })),
  };
}

export function formatMemoDistribution(r: MemoDistributionReport): string {
  const out = [`Memo distribution (values: ${r.valueMode})`];
  for (const l of r.ledgers) {
    out.push(`Ledger ${l.ledger}: ${l.totalTransactions} tx, no memo ${l.withoutMemo} (${l.withoutMemoPercent}%), with memo ${l.withMemo} (${l.withMemoPercent}%), empty ${l.emptyMemo}, populated ${l.populatedMemo}`);
    for (const t of l.types) out.push(`  ${t.type}: ${t.count} (${t.percent}%)`);
    for (const v of l.values) out.push(`  value ${v.type} ${v.value}: ${v.count}`);
    for (const u of l.unresolved) out.push(`  unresolved #${u.index}: ${u.reason}`);
  }
  return out.join('\n');
}
