import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { analyzeOperationSources } from '../src/services/valreb-op-source-distribution';

const a = Keypair.random().publicKey();
const b = Keypair.random().publicKey();
const payer = Keypair.random();

function tx() {
  return new TransactionBuilder(new Account(a, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: b, asset: Asset.native(), amount: '1' }))
    .addOperation(Operation.payment({ destination: a, asset: Asset.native(), amount: '1', source: b }))
    .setTimeout(0)
    .build();
}

describe('operation source distribution', () => {
  it('resolves inherited and explicit sources with percentages', () => {
    const r = analyzeOperationSources([{ ledger: 1, transactions: [tx().toEnvelope().toXDR('base64')] }], Networks.TESTNET);
    const sa = r.combined.sources.find((s) => s.account === a)!;
    const sb = r.combined.sources.find((s) => s.account === b)!;
    expect([sa.inheritedOperations, sb.explicitOperations]).toEqual([1, 1]);
    expect(sa.percentage).toBe(50);
    expect(sa.transactions).toBe(1);
  });
  it('does not attribute fee-bump payer', () => {
    const fb = TransactionBuilder.buildFeeBumpTransaction(payer, '200', tx(), Networks.TESTNET);
    const r = analyzeOperationSources([{ ledger: 2, transactions: [fb.toEnvelope().toXDR('base64')] }], Networks.TESTNET);
    expect(r.combined.sources.some((s) => s.account === payer.publicKey())).toBe(false);
  });
  it('reports malformed envelopes and supports filters', () => {
    const x = tx().toEnvelope().toXDR('base64');
    const r = analyzeOperationSources([{ ledger: 1, transactions: [x, 'bad'] }, { ledger: 2, transactions: [x] }], Networks.TESTNET, { ledger: 1, account: a });
    expect(r.unresolved).toHaveLength(1);
    expect(r.ledgers).toHaveLength(1);
    expect(r.combined.sources).toHaveLength(1);
  });
});
