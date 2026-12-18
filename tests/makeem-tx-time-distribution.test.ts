import { analyzeTimeDistribution, formatTimeReport } from '../src/services/makeem-tx-time-distribution';

const tx = (n: number) => Array.from({ length: n }, () => ({}));
const input = { ledgers: [
  { sequence: 1, closeTime: 3600, transactions: tx(2) },
  { sequence: 2, closeTime: 3605, transactions: tx(3) },
  { sequence: 5, closeTime: 7300, transactions: tx(1) },
  { sequence: 6, closeTime: 'bad' as unknown as number, transactions: tx(1) },
] };

describe('tx time distribution', () => {
  it('buckets hourly in UTC and finds peak/low', () => {
    const r = analyzeTimeDistribution(input);
    expect(r.buckets.map((b) => b.transactions)).toEqual([5, 1]);
    expect(r.peak?.startUnix).toBe(3600);
    expect(r.low?.startUnix).toBe(7200);
    expect(r.totals.averagePerBucket).toBe(3);
  });
  it('supports custom intervals and filters', () => {
    expect(analyzeTimeDistribution(input, { intervalSeconds: 60 }).buckets).toHaveLength(2);
    expect(analyzeTimeDistribution(input, { ledgerFrom: 5 }).totals.transactions).toBe(1);
    expect(analyzeTimeDistribution(input, { from: 7000 }).totals.ledgers).toBe(1);
  });
  it('reports gaps and invalid timestamps', () => {
    const r = analyzeTimeDistribution(input);
    expect(r.gaps).toEqual([{ afterLedger: 2, beforeLedger: 5, missing: 2 }]);
    expect(r.invalid).toHaveLength(1);
  });
  it('display zone does not change aggregation and notes deny submission time', () => {
    const a = analyzeTimeDistribution(input);
    const b = analyzeTimeDistribution(input, { timeZone: 'Africa/Lagos' });
    expect(b.buckets.map((x) => x.startUnix)).toEqual(a.buckets.map((x) => x.startUnix));
    expect(formatTimeReport(b)).toContain('NOT transaction submission times');
    expect(() => analyzeTimeDistribution(input, { timeZone: 'Nope/Zone' })).toThrow();
  });
  it('handles empty input', () => {
    expect(analyzeTimeDistribution({ ledgers: [] }).peak).toBeNull();
  });
});
