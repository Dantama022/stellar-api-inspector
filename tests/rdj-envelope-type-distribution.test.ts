import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { decodeLedgers } from '../src/services/rdj-ledger-tx-core';
import { analyzeEnvelopeTypes } from '../src/services/rdj-envelope-type-distribution';

const a = Keypair.random().publicKey();
const b = Keypair.random().publicKey();
const payer = Keypair.random();

function tx() {
  return new TransactionBuilder(new Account(a, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: b, asset: Asset.native(), amount: '1' }))
    .setTimeout(0)
    .build();
}
const fb = () => TransactionBuilder.buildFeeBumpTransaction(payer, '200', tx(), Networks.TESTNET).toEnvelope().toXDR('base64');
const plain = () => tx().toEnvelope().toXDR('base64');
const run = (txs: string[], opts = {}) => analyzeEnvelopeTypes(decodeLedgers([{ ledger: 1, transactions: txs }], Networks.TESTNET), opts);

describe('envelope type distribution', () => {
  it('classifies outer and inner types without double counting', () => {
    const l = run([plain(), plain(), fb()]).ledgers[0];
    expect(l.totalTransactions).toBe(3);
    expect(l.outer.find((o) => o.type === 'envelopeTypeTx')).toMatchObject({ count: 2, percent: 66.67 });
    expect(l.outer.find((o) => o.type === 'envelopeTypeTxFeeBump')!.count).toBe(1);
    expect(l.inner).toEqual([{ type: 'envelopeTypeTx', count: 1, percent: 100 }]);
  });
  it('filters by type, includes hashes, reports malformed input', () => {
    const l = run([plain(), fb(), 'bad'], { envelopeType: 'envelopeTypeTxFeeBump', includeHashes: true }).ledgers[0];
    expect(l.totalTransactions).toBe(1);
    expect(l.outer[0].hashes).toHaveLength(1);
    expect(l.unresolved).toHaveLength(1);
  });
  it('compares multiple ledgers', () => {
    const r = analyzeEnvelopeTypes(decodeLedgers([{ ledger: 1, transactions: [plain()] }, { ledger: 2, transactions: [fb()] }], Networks.TESTNET));
    expect(r.comparison.find((c) => c.type === 'envelopeTypeTx')!.counts).toEqual({ '1': 1, '2': 0 });
  });
});
