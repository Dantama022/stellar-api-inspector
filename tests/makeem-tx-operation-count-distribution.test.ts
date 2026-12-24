import { analyzeOperationCounts, formatOperationCountReport } from '../src/services/makeem-tx-operation-count-distribution';

const input = { ledgers: [
  { sequence: 1, maxOperationsPerTx: 100, transactions: [
    { hash: 'a', operationCount: 1 }, { hash: 'b', operationCount: 1 }, { hash: 'c', operationCount: 3 },
    { hash: 'fb', envelopeType: 'fee_bump', operationCount: 90 }, { hash: 'bad' }, { hash: 'zero', operationCount: 0 },
  ] },
  { sequence: 2, transactions: [{ hash: 'd', operationCount: 2 }] },
] };

describe('operation count distribution', () => {
  it('computes frequency and stats; fee-bump counted once with inner count', () => {
    const r = analyzeOperationCounts(input);
    expect(r.totals.transactions).toBe(5);
    expect(r.frequency[0]).toEqual({ operationCount: 1, transactions: 2, percent: 40 });
    expect(r.stats).toEqual({ min: 1, max: 90, average: 19.4, median: 2 });
    expect(r.totals.multiOperationPercent).toBe(60);
  });
  it('reports malformed envelopes', () => {
    expect(analyzeOperationCounts(input).malformed.map((m) => m.hash)).toEqual(['bad', 'zero']);
  });
  it('uses protocol-aware limits and does not assume one', () => {
    expect(analyzeOperationCounts(input).nearLimit).toEqual([{ ledger: 1, hash: 'fb', operationCount: 90, limit: 100 }]);
    const none = analyzeOperationCounts({ ledgers: [input.ledgers[1]] });
    expect(none.limit.source).toBe('none');
    expect(none.nearLimit).toEqual([]);
    expect(analyzeOperationCounts(input, { maxOperations: 3 }).limit.source).toBe('option');
  });
  it('filters by count and hash, groups by ledger', () => {
    expect(analyzeOperationCounts(input, { counts: [1] }).totals.transactions).toBe(2);
    expect(analyzeOperationCounts(input, { hash: 'd' }).totals.transactions).toBe(1);
    expect(analyzeOperationCounts(input).byLedger).toHaveLength(2);
  });
  it('formats deterministically', () => {
    const r = analyzeOperationCounts(input);
    expect(formatOperationCountReport(r)).toBe(formatOperationCountReport(r));
  });
});
