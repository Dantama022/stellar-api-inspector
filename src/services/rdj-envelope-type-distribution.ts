import { DecodedLedger, pct } from './rdj-ledger-tx-core';

export interface EnvelopeTypeCount { type: string; count: number; percent: number; hashes?: string[] }
export interface LedgerEnvelopeReport {
  ledger: number;
  /** Ledger transactions: each fee-bump counts once; inner envelopes are not counted here. */
  totalTransactions: number;
  outer: EnvelopeTypeCount[];
  /** Inner envelope types of fee-bump transactions; informational only, not additional transactions. */
  inner: EnvelopeTypeCount[];
  feeBumpCount: number;
  unresolved: { index: number; reason: string }[];
}
export interface EnvelopeDistributionReport {
  ledgers: LedgerEnvelopeReport[];
  comparison: { type: string; counts: Record<string, number> }[];
}

function tally(items: { type: string; hash: string }[], denominator: number, hashes: boolean): EnvelopeTypeCount[] {
  const m = new Map<string, string[]>();
  for (const i of items) m.set(i.type, [...(m.get(i.type) ?? []), i.hash]);
  return [...m.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([type, h]) => ({ type, count: h.length, percent: pct(h.length, denominator), ...(hashes ? { hashes: h } : {}) }));
}

/** Envelope types are XDR EnvelopeType names (envelopeTypeTxV0, envelopeTypeTx, envelopeTypeTxFeeBump), not operation types. */
export function analyzeEnvelopeTypes(
  ledgers: DecodedLedger[],
  opts: { envelopeType?: string; includeHashes?: boolean } = {},
): EnvelopeDistributionReport {
  const reports: LedgerEnvelopeReport[] = ledgers.map((l) => {
    const txs = opts.envelopeType ? l.txs.filter((t) => t.outerType === opts.envelopeType) : l.txs;
    const fb = txs.filter((t) => t.isFeeBump);
    return {
      ledger: l.ledger,
      totalTransactions: txs.length,
      outer: tally(txs.map((t) => ({ type: t.outerType, hash: t.hash })), txs.length, !!opts.includeHashes),
      inner: tally(fb.map((t) => ({ type: t.innerType ?? 'unknown', hash: t.hash })), fb.length, !!opts.includeHashes),
      feeBumpCount: fb.length,
      unresolved: l.unresolved.map((u) => ({ index: u.index, reason: u.reason })),
    };
  });
  const types = [...new Set(reports.flatMap((r) => r.outer.map((o) => o.type)))].sort();
  return {
    ledgers: reports,
    comparison: types.map((type) => ({ type, counts: Object.fromEntries(reports.map((r) => [String(r.ledger), r.outer.find((o) => o.type === type)?.count ?? 0])) })),
  };
}

export function formatEnvelopeTypes(r: EnvelopeDistributionReport): string {
  const out = ['Transaction envelope type distribution'];
  for (const l of r.ledgers) {
    out.push(`Ledger ${l.ledger}: ${l.totalTransactions} tx (${l.feeBumpCount} fee-bump)`);
    for (const o of l.outer) out.push(`  outer ${o.type}: ${o.count} (${o.percent}%)${o.hashes ? ' ' + o.hashes.join(',') : ''}`);
    for (const i of l.inner) out.push(`  inner ${i.type}: ${i.count} (${i.percent}% of fee-bump)`);
    for (const u of l.unresolved) out.push(`  unresolved #${u.index}: ${u.reason}`);
  }
  return out.join('\n');
}
