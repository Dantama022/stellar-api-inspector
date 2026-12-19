import { analyzeResultCodes, formatResultCodeReport } from '../src/services/makeem-result-code-distribution';
import { parseLedgerInput } from '../src/services/makeem-ledger-tx-input';

const input = parseLedgerInput(JSON.stringify({ ledgers: [
  { sequence: 1, transactions: [
    { hash: 'a', resultCode: 'txSUCCESS', operationResultCodes: ['opINNER', 'opBAD_AUTH'] },
    { hash: 'b', resultCode: 'txFAILED' },
    { hash: 'c', resultCode: 'txWEIRD' },
    { hash: 'd' },
  ] },
  { sequence: 2, transactions: [{ hash: 'e', resultCode: 'txSUCCESS' }] },
] }));

describe('result code distribution', () => {
  it('counts success, failure, unknown and incomplete', () => {
    const r = analyzeResultCodes(input);
    expect(r.totals).toEqual({ transactions: 4, successful: 2, unsuccessful: 1, unknown: 1, incomplete: 1 });
    expect(r.codes.find((c) => c.code === 'txSUCCESS')?.percent).toBe(50);
    expect(r.codes.find((c) => c.code === 'txWEIRD')?.category).toBe('unknown');
  });
  it('keeps operation-level results separate', () => {
    expect(analyzeResultCodes(input).operationLevel.transactionsSucceededWithFailedOperations).toBe(1);
  });
  it('filters and groups by ledger', () => {
    const r = analyzeResultCodes(input, { ledgers: [2], includeHashes: true });
    expect(r.byLedger).toHaveLength(1);
    expect(r.codes[0].hashes).toEqual(['e']);
    expect(analyzeResultCodes(input, { codes: ['txFAILED'] }).totals.transactions).toBe(1);
  });
  it('rejects malformed input and formats deterministically', () => {
    expect(() => parseLedgerInput('{')).toThrow();
    expect(() => parseLedgerInput('{}')).toThrow();
    const r = analyzeResultCodes(input);
    expect(formatResultCodeReport(r)).toBe(formatResultCodeReport(r));
  });
});
