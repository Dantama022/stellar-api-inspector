import { DecodedLedger, DecodedTx, pct } from './rdj-ledger-tx-core';

export interface FeeRange { label: string; min: number; max: number | null; count: number }
export interface LedgerFeeReport {
  ledger: number;
  transactionCount: number;
  feePayingTransactionCount: number;
  /** Total of charged fees; only transactions with a known charged fee contribute. */
  totalChargedFees: number;
  chargedFeeUnavailableCount: number;
  totalFeeBids: number;
  min: number | null;
  max: number | null;
  mean: number | null;
  median: number | null;
  ranges: FeeRange[];
  outliers: { hash: string; fee: number; sharePercent: number }[];
  transactions: { hash: string; isFeeBump: boolean; feeBid: number; feeCharged: number | null; sharePercent: number | null }[];
  unresolved: { index: number; reason: string }[];
}
export interface FeeDistributionOptions {
  /** Ascending range boundaries (stroops); default 100,1000,10000. */
  boundaries?: number[];
  /** Share of total fees (percent) above which a tx is flagged; default 25. */
  outlierThresholdPercent?: number;
  hash?: string;
}
export interface FeeDistributionReport {
  basis: 'charged' | 'bid';
  ledgers: LedgerFeeReport[];
  comparison: { ledger: number; totalFees: number; mean: number | null; median: number | null; deltaMeanFromPrevious: number | null }[];
}

function median(v: number[]): number | null {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Fee-bump transactions count once, using the outer envelope. Statistics use charged fees when every
 * transaction has one; otherwise they fall back to fee bids and `basis` is "bid". Missing charged fees are
 * never treated as zero.
 */
export function analyzeFeeDistribution(ledgers: DecodedLedger[], opts: FeeDistributionOptions = {}): FeeDistributionReport {
  const bounds = [...(opts.boundaries ?? [100, 1000, 10000])].sort((a, b) => a - b);
  const threshold = opts.outlierThresholdPercent ?? 25;
  const useCharged = ledgers.some((l) => l.txs.some((t) => t.feeCharged !== null)) && ledgers.every((l) => l.txs.every((t) => t.feeCharged !== null));
  const reports: LedgerFeeReport[] = ledgers.map((l) => {
    const txs: DecodedTx[] = opts.hash ? l.txs.filter((t) => t.hash === opts.hash) : l.txs;
    const val = (t: DecodedTx): number | null => (useCharged ? t.feeCharged : t.feeBid);
    const vals = txs.map(val).filter((v): v is number => v !== null);
    const total = vals.reduce((a, b) => a + b, 0);
    const ranges: FeeRange[] = [];
    let lo = 0;
    for (const b of bounds) { ranges.push({ label: `${lo}-${b - 1}`, min: lo, max: b - 1, count: 0 }); lo = b; }
    ranges.push({ label: `${lo}+`, min: lo, max: null, count: 0 });
    for (const v of vals) ranges.find((r) => v >= r.min && (r.max === null || v <= r.max))!.count++;
    const rows = txs.map((t) => {
      const v = val(t);
      return { hash: t.hash, isFeeBump: t.isFeeBump, feeBid: t.feeBid, feeCharged: t.feeCharged, sharePercent: v === null ? null : pct(v, total) };
    });
    return {
      ledger: l.ledger,
      transactionCount: txs.length,
      feePayingTransactionCount: vals.filter((v) => v > 0).length,
      totalChargedFees: txs.reduce((a, t) => a + (t.feeCharged ?? 0), 0),
      chargedFeeUnavailableCount: txs.filter((t) => t.feeCharged === null).length,
      totalFeeBids: txs.reduce((a, t) => a + t.feeBid, 0),
      min: vals.length ? Math.min(...vals) : null,
      max: vals.length ? Math.max(...vals) : null,
      mean: vals.length ? Math.round((total / vals.length) * 100) / 100 : null,
      median: median(vals),
      ranges,
      outliers: rows.filter((r) => r.sharePercent !== null && r.sharePercent >= threshold).map((r) => ({ hash: r.hash, fee: (useCharged ? r.feeCharged : r.feeBid) as number, sharePercent: r.sharePercent as number })),
      transactions: rows,
      unresolved: l.unresolved.map((u) => ({ index: u.index, reason: u.reason })),
    };
  });
  return {
    basis: useCharged ? 'charged' : 'bid',
    ledgers: reports,
    comparison: reports.map((r, i) => ({
      ledger: r.ledger,
      totalFees: useCharged ? r.totalChargedFees : r.totalFeeBids,
      mean: r.mean,
      median: r.median,
      deltaMeanFromPrevious: i > 0 && r.mean !== null && reports[i - 1].mean !== null ? Math.round((r.mean - (reports[i - 1].mean as number)) * 100) / 100 : null,
    })),
  };
}

export function formatFeeDistribution(r: FeeDistributionReport): string {
  const out = [`Ledger fee distribution (basis: ${r.basis === 'charged' ? 'charged fees' : 'fee bids; charged fees unavailable'})`];
  for (const l of r.ledgers) {
    out.push(`Ledger ${l.ledger}: ${l.transactionCount} tx (${l.feePayingTransactionCount} fee-paying)`);
    out.push(`  total charged=${l.totalChargedFees} (unavailable for ${l.chargedFeeUnavailableCount}), total bids=${l.totalFeeBids}`);
    out.push(`  min=${l.min} max=${l.max} mean=${l.mean} median=${l.median}`);
    for (const g of l.ranges) out.push(`  range ${g.label}: ${g.count}`);
    for (const o of l.outliers) out.push(`  large contributor ${o.hash}: ${o.fee} (${o.sharePercent}%)`);
    for (const u of l.unresolved) out.push(`  unresolved #${u.index}: ${u.reason}`);
  }
  return out.join('\n');
}
