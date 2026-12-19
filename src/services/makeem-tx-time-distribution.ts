import { LedgerInput, round } from './makeem-ledger-tx-input';

export interface TimeOptions {
  intervalSeconds?: number; // default 3600
  timeZone?: string; // display only
  ledgerFrom?: number;
  ledgerTo?: number;
  from?: number; // unix seconds, UTC
  to?: number;
}

export interface Bucket { startUtc: string; startDisplay: string; startUnix: number; transactions: number; ledgers: number }

export interface TimeReport {
  intervalSeconds: number;
  timeZone: string;
  totals: { ledgers: number; transactions: number; buckets: number; averagePerBucket: number };
  buckets: Bucket[];
  peak: Bucket | null;
  low: Bucket | null;
  gaps: Array<{ afterLedger: number; beforeLedger: number; missing: number }>;
  invalid: Array<{ index: number; sequence: number | null; reason: string }>;
  notes: string[];
}

function display(unix: number, tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' }).format(new Date(unix * 1000)) + ` ${tz}`;
  } catch {
    throw new Error(`Invalid time zone: ${tz}`);
  }
}

export function analyzeTimeDistribution(input: LedgerInput, opts: TimeOptions = {}): TimeReport {
  const interval = opts.intervalSeconds && opts.intervalSeconds > 0 ? Math.floor(opts.intervalSeconds) : 3600;
  const tz = opts.timeZone ?? 'UTC';
  display(0, tz);
  const map = new Map<number, { tx: number; ledgers: number }>();
  const invalid: TimeReport['invalid'] = [];
  const seqs: number[] = [];
  let ledgers = 0, txs = 0;

  input.ledgers.forEach((l, index) => {
    const seq = typeof l.sequence === 'number' ? l.sequence : null;
    if (seq !== null) {
      if ((opts.ledgerFrom !== undefined && seq < opts.ledgerFrom) || (opts.ledgerTo !== undefined && seq > opts.ledgerTo)) return;
    }
    const ct = typeof l.closeTime === 'string' && /^\d+$/.test(l.closeTime) ? Number(l.closeTime) : l.closeTime;
    if (typeof ct !== 'number' || !Number.isFinite(ct) || ct <= 0) {
      invalid.push({ index, sequence: seq, reason: 'missing or invalid ledger closeTime' });
      return;
    }
    if ((opts.from !== undefined && ct < opts.from) || (opts.to !== undefined && ct > opts.to)) return;
    if (seq !== null) seqs.push(seq);
    const start = Math.floor(ct / interval) * interval;
    const e = map.get(start) ?? { tx: 0, ledgers: 0 };
    const n = l.transactions?.length ?? 0;
    e.tx += n; e.ledgers++;
    map.set(start, e);
    ledgers++; txs += n;
  });

  const buckets: Bucket[] = [...map.entries()].sort((a, b) => a[0] - b[0]).map(([s, e]) => ({
    startUnix: s, startUtc: new Date(s * 1000).toISOString(), startDisplay: display(s, tz), transactions: e.tx, ledgers: e.ledgers,
  }));
  let peak: Bucket | null = null, low: Bucket | null = null;
  for (const b of buckets) {
    if (!peak || b.transactions > peak.transactions) peak = b;
    if (!low || b.transactions < low.transactions) low = b;
  }
  const sorted = [...new Set(seqs)].sort((a, b) => a - b);
  const gaps: TimeReport['gaps'] = [];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - sorted[i - 1] > 1) gaps.push({ afterLedger: sorted[i - 1], beforeLedger: sorted[i], missing: sorted[i] - sorted[i - 1] - 1 });
  }
  return {
    intervalSeconds: interval, timeZone: tz,
    totals: { ledgers, transactions: txs, buckets: buckets.length, averagePerBucket: buckets.length ? round(txs / buckets.length) : 0 },
    buckets, peak, low, gaps, invalid,
    notes: [
      'Times are ledger close times (UTC internally), i.e. when a transaction was included in a ledger. They are NOT transaction submission times.',
      'Results describe only the supplied ledgers and must not be read as network-wide behavior.',
      `Display time zone (${tz}) does not affect bucketing, which is always UTC.`,
    ],
  };
}

export function formatTimeReport(r: TimeReport): string {
  const L = [
    'Transaction Ledger-Inclusion Time Distribution',
    `Interval: ${r.intervalSeconds}s | Display zone: ${r.timeZone}`,
    `Ledgers: ${r.totals.ledgers} | Transactions: ${r.totals.transactions} | Buckets: ${r.totals.buckets} | Avg/bucket: ${r.totals.averagePerBucket}`,
    ...r.buckets.map((b) => `  ${b.startUtc} (${b.startDisplay}): ${b.transactions} tx in ${b.ledgers} ledgers`),
  ];
  if (r.peak) L.push(`Peak: ${r.peak.startUtc} (${r.peak.transactions})`);
  if (r.low) L.push(`Low: ${r.low.startUtc} (${r.low.transactions})`);
  for (const g of r.gaps) L.push(`Gap: ${g.missing} ledger(s) missing between ${g.afterLedger} and ${g.beforeLedger}`);
  for (const i of r.invalid) L.push(`Invalid: ledger #${i.index} (seq ${i.sequence ?? 'unknown'}): ${i.reason}`);
  L.push(...r.notes);
  return L.join('\n');
}
