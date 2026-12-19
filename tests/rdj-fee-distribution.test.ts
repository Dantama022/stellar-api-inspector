import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { decodeLedgers } from '../src/services/rdj-ledger-tx-core';
import { analyzeFeeDistribution } from '../src/services/rdj-fee-distribution';

const a = Keypair.random().publicKey();
const b = Keypair.random().publicKey();
const payer = Keypair.random();

function tx(fee: string) {
  return new TransactionBuilder(new Account(a, '1'), { fee, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: b, asset: Asset.native(), amount: '1' }))
    .setTimeout(0)
    .build();
}
const x = (fee: string) => tx(fee).toEnvelope().toXDR('base64');

describe('ledger fee distribution', () => {
  it('computes stats from charged fees and flags large contributors', () => {
    const l = decodeLedgers([{ ledger: 1, transactions: [{ envelope: x('100'), feeCharged: 100 }, { envelope: x('200'), feeCharged: 200 }, { envelope: x('900'), feeCharged: 900 }] }], Networks.TESTNET);
    const r = analyzeFeeDistribution(l, { outlierThresholdPercent: 50 });
    expect(r.basis).toBe('charged');
    const g = r.ledgers[0];
    expect([g.min, g.max, g.median, g.totalChargedFees]).toEqual([100, 900, 200, 1200]);
    expect(g.outliers).toHaveLength(1);
    expect(g.ranges.map((q) => q.count)).toEqual([0, 3, 0, 0]);
  });
  it('counts fee-bump once and falls back to bids without charged fees', () => {
    const fb = TransactionBuilder.buildFeeBumpTransaction(payer, '400', tx('100'), Networks.TESTNET);
    const r = analyzeFeeDistribution(decodeLedgers([{ ledger: 2, transactions: [fb.toEnvelope().toXDR('base64')] }], Networks.TESTNET));
    expect(r.basis).toBe('bid');
    expect(r.ledgers[0].transactionCount).toBe(1);
    expect(r.ledgers[0].totalFeeBids).toBe(400);
    expect(r.ledgers[0].chargedFeeUnavailableCount).toBe(1);
  });
  it('reports malformed entries and compares ledgers', () => {
    const r = analyzeFeeDistribution(decodeLedgers([{ ledger: 1, transactions: [x('100'), 'bad'] }, { ledger: 2, transactions: [x('300')] }], Networks.TESTNET));
    expect(r.ledgers[0].unresolved).toHaveLength(1);
    expect(r.comparison[1].deltaMeanFromPrevious).toBe(200);
  });
});
