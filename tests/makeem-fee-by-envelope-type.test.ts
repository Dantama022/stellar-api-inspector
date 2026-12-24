import { analyzeFeeByEnvelopeType, formatFeeEnvelopeReport } from '../src/services/makeem-fee-by-envelope-type';

const input = { ledgers: [
  { sequence: 1, transactions: [
    { hash: 'a', envelopeType: 'tx', feeBid: 100, feeCharged: 100 },
    { hash: 'b', envelopeType: 'tx', feeBid: 300, feeCharged: '200' },
    { hash: 'c', envelopeType: 'fee_bump', feeBid: 1000, feeCharged: 700, innerFeeCharged: 100 },
    { hash: 'd', envelopeType: 'tx', feeBid: 500 },
    { hash: 'e', envelopeType: 'tx' },
    { hash: 'f', envelopeType: 'mystery', feeCharged: 5 },
    { hash: 'g', envelopeType: 'tx', feeCharged: 'x' },
  ] },
  { sequence: 2, transactions: [{ hash: 'h', envelopeType: 'tx', feeCharged: 600 }] },
] };

describe('fee by envelope type', () => {
  it('computes per-category stats and shares', () => {
    const r = analyzeFeeByEnvelopeType(input);
    expect(r.totalChargedFees).toBe(1600);
    const tx = r.categories.find((c) => c.envelopeType === 'tx')!;
    expect(tx).toMatchObject({ transactions: 3, totalChargedFees: 900, average: 300, median: 200, min: 100, max: 600, percentOfTotal: 56.25 });
    expect(r.categories.find((c) => c.envelopeType === 'fee_bump')!.percentOfTotal).toBe(43.75);
  });
  it('does not double count fee-bump nor confuse bids with charges', () => {
    const r = analyzeFeeByEnvelopeType(input);
    const fb = r.categories.find((c) => c.envelopeType === 'fee_bump')!;
    expect(fb.transactions).toBe(1);
    expect(fb.totalChargedFees).toBe(700);
    expect(fb.totalFeeBids).toBe(1000);
  });
  it('reports missing, ambiguous, unsupported and malformed data', () => {
    const kinds = analyzeFeeByEnvelopeType(input).issues.map((i) => i.kind);
    expect(kinds).toEqual(['ambiguous_fee', 'missing_charged_fee', 'unsupported_envelope', 'malformed']);
  });
  it('supports multi-ledger comparison and filtering', () => {
    expect(analyzeFeeByEnvelopeType(input).byLedger.map((b) => b.totalChargedFees)).toEqual([1000, 600]);
    expect(analyzeFeeByEnvelopeType(input, { envelopeTypes: ['fee_bump'] }).totalChargedFees).toBe(700);
    expect(analyzeFeeByEnvelopeType(input, { ledgers: [2] }).totalChargedFees).toBe(600);
  });
  it('formats deterministically', () => {
    const r = analyzeFeeByEnvelopeType(input);
    expect(formatFeeEnvelopeReport(r)).toBe(formatFeeEnvelopeReport(r));
  });
});
