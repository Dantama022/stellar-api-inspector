import { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { compareEstimates, estimateTransactionFee, fetchFeeStatsObservation, stroopsToXlm } from '../src/services/freezyyy-fee-estimator';

function envelope(ops: number): string {
  const b = new TransactionBuilder(new Account(Keypair.random().publicKey(), '1'), { fee: String(100 * ops), networkPassphrase: Networks.TESTNET });
  for (let i = 0; i < ops; i++) b.addOperation(Operation.bumpSequence({ bumpTo: String(10 + i) }));
  return b.setTimeout(30).build().toXDR();
}

describe('freezyyy fee estimator', () => {
  it('computes classic minimum by operation count', () => {
    expect(estimateTransactionFee('a', envelope(1)).totalMinimumStroops).toBe('100');
    const e = estimateTransactionFee('b', envelope(3), { baseFee: 200 });
    expect(e.totalMinimumStroops).toBe('600');
    expect(e.declaredFeeSufficient).toBe(false);
    expect(BASE_FEE).toBe('100');
  });
  it('converts stroops to XLM', () => {
    expect(stroopsToXlm(10_000_000)).toBe('1.0000000');
    expect(stroopsToXlm(100)).toBe('0.0000100');
  });
  it('reports invalid envelopes and bad base fee', () => {
    expect(estimateTransactionFee('x', 'zzz').kind).toBe('invalid');
    expect(estimateTransactionFee('x', envelope(1), { baseFee: 0 }).missingInputs.length).toBe(1);
  });
  it('orders comparisons by cost', () => {
    const list = compareEstimates([estimateTransactionFee('big', envelope(3)), estimateTransactionFee('small', envelope(1))]);
    expect(list[0]).toContain('small');
  });
  it('handles malformed fee stats and keeps observations separate', async () => {
    const bad = (async () => ({ ok: true, json: async () => ({ fee_charged: { p50: 'x' } }) })) as unknown as typeof fetch;
    const obs = await fetchFeeStatsObservation('http://h', bad);
    expect(obs?.p50).toBeNull();
    const e = estimateTransactionFee('o', envelope(1), { observed: obs ?? undefined });
    expect(e.totalMinimumStroops).toBe('100');
    expect(e.disclaimer).toContain('no fee guarantees inclusion');
  });
});
