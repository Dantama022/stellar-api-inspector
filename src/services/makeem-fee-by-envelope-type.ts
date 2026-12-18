import { LedgerInput, median, round, toInt } from './makeem-ledger-tx-input';

const TYPES = ['tx_v0', 'tx', 'fee_bump'];

export interface FeeEnvelopeOptions {
  envelopeTypes?: string[];
  ledgers?: number[];
}

export interface CategoryStat {
  envelopeType: string;
  transactions: number;
  totalChargedFees: number;
  average: number;
  median: number;
  min: number;
  max: number;
  percentOfTotal: number;
  totalFeeBids: number;
}

export interface FeeEnvelopeReport {
  totalChargedFees: number;
  categories: CategoryStat[];
  byLedger: Array<{ sequence: number | null; totalChargedFees: number; categories: Record<string, { transactions: number; totalChargedFees: number }> }>;
  issues: Array<{ ledger: number | null; index: number; hash: string | null; kind: 'missing_charged_fee' | 'ambiguous_fee' | 'unsupported_envelope' | 'malformed'; detail: string }>;
  rules: string[];
}

export function analyzeFeeByEnvelopeType(input: LedgerInput, opts: FeeEnvelopeOptions = {}): FeeEnvelopeReport {
  const fees = new Map<string, number[]>();
  const bids = new Map<string, number>();
  const issues: FeeEnvelopeReport['issues'] = [];
  const byLedger: FeeEnvelopeReport['byLedger'] = [];

  for (const l of input.ledgers) {
    const seq = typeof l.sequence === 'number' ? l.sequence : null;
    if (opts.ledgers?.length && (seq === null || !opts.ledgers.includes(seq))) continue;
    const row = { sequence: seq, totalChargedFees: 0, categories: {} as Record<string, { transactions: number; totalChargedFees: number }> };
    (l.transactions ?? []).forEach((t, index) => {
      const hash = t?.hash ?? null;
      const add = (kind: FeeEnvelopeReport['issues'][number]['kind'], detail: string) => issues.push({ ledger: seq, index, hash, kind, detail });
      if (!t || typeof t !== 'object') return add('malformed', 'transaction record is not an object');
      const type = t.envelopeType;
      if (typeof type !== 'string' || !TYPES.includes(type)) return add('unsupported_envelope', `unsupported envelope type: ${String(type)}`);
      if (opts.envelopeTypes?.length && !opts.envelopeTypes.includes(type)) return;
      const bid = toInt(t.feeBid);
      const charged = toInt(t.feeCharged);
      if (t.feeCharged !== undefined && charged === null) return add('malformed', 'feeCharged is not a non-negative integer');
      if (charged === null) {
        add(bid !== null ? 'ambiguous_fee' : 'missing_charged_fee',
          bid !== null ? 'only a fee bid is present; fee bids are not treated as charged fees' : 'no charged fee available');
        return;
      }
      // Fee-bump: a record is one ledger transaction; only the outer charged fee is counted (inner fee ignored).
      const list = fees.get(type) ?? [];
      list.push(charged);
      fees.set(type, list);
      if (bid !== null) bids.set(type, (bids.get(type) ?? 0) + bid);
      row.totalChargedFees += charged;
      const c = row.categories[type] ?? { transactions: 0, totalChargedFees: 0 };
      c.transactions++; c.totalChargedFees += charged;
      row.categories[type] = c;
    });
    byLedger.push(row);
  }

  let grand = 0;
  for (const v of fees.values()) grand += v.reduce((a, b) => a + b, 0);
  const categories: CategoryStat[] = [...fees.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([envelopeType, v]) => {
    const total = v.reduce((a, b) => a + b, 0);
    return {
      envelopeType, transactions: v.length, totalChargedFees: total, average: round(total / v.length), median: median(v) as number,
      min: Math.min(...v), max: Math.max(...v), percentOfTotal: grand ? round((total / grand) * 100) : 0, totalFeeBids: bids.get(envelopeType) ?? 0,
    };
  });
  return {
    totalChargedFees: grand, categories, byLedger, issues,
    rules: [
      'Fees are in stroops. Only feeCharged (from the transaction result) is counted; feeBid is reported separately and never used as a charged amount.',
      'Fee-bump transactions are counted once, using the outer charged fee; inner fee values are not added.',
      'Transactions without a usable charged fee are excluded from statistics and listed in issues.',
    ],
  };
}

export function formatFeeEnvelopeReport(r: FeeEnvelopeReport): string {
  const L = ['Fee Distribution by Envelope Type', `Total charged fees: ${r.totalChargedFees}`];
  for (const c of r.categories) {
    L.push(`  ${c.envelopeType}: ${c.transactions} tx, total ${c.totalChargedFees} (${c.percentOfTotal}%), avg ${c.average}, median ${c.median}, min ${c.min}, max ${c.max}, bids ${c.totalFeeBids}`);
  }
  for (const b of r.byLedger) L.push(`Ledger ${b.sequence ?? 'unknown'}: ${b.totalChargedFees}`);
  for (const i of r.issues) L.push(`Issue [${i.kind}] ledger ${i.ledger ?? 'unknown'} #${i.index}: ${i.detail}`);
  L.push(...r.rules);
  return L.join('\n');
}
