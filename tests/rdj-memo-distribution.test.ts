import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { decodeLedgers } from '../src/services/rdj-ledger-tx-core';
import { analyzeMemoDistribution, fingerprintMemo } from '../src/services/rdj-memo-distribution';

const a = Keypair.random().publicKey();
const b = Keypair.random().publicKey();

function x(memo?: Memo) {
  const t = new TransactionBuilder(new Account(a, '1'), { fee: '100', networkPassphrase: Networks.TESTNET, memo })
    .addOperation(Operation.payment({ destination: b, asset: Asset.native(), amount: '1' }))
    .setTimeout(0)
    .build();
  return t.toEnvelope().toXDR('base64');
}
const run = (txs: string[], opts = {}) => analyzeMemoDistribution(decodeLedgers([{ ledger: 1, transactions: txs }], Networks.TESTNET), opts);

describe('memo distribution', () => {
  it('counts types and with/without memo', () => {
    const r = run([x(), Memo.text('hi'), Memo.id('7'), Memo.hash('aa'.repeat(32)), Memo.return('bb'.repeat(32)), Memo.text('')].map((m) => (typeof m === 'string' ? m : x(m))));
    const l = r.ledgers[0];
    expect(l.withoutMemo).toBe(1);
    expect(l.withMemo).toBe(5);
    expect(l.types.map((t) => t.type).sort()).toEqual(['hash', 'id', 'none', 'return', 'text']);
    expect(l.emptyMemo).toBe(1);
  });
  it('never exposes raw values by default and fingerprints are stable', () => {
    const e = x(Memo.text('secret-ref'));
    const r = run([e, e]);
    expect(JSON.stringify(r)).not.toContain('secret-ref');
    expect(r.ledgers[0].values[0]).toEqual({ value: fingerprintMemo('text', 'secret-ref'), type: 'text', count: 2 });
    expect(JSON.stringify(run([e], { valueMode: 'redacted' }))).not.toContain('secret-ref');
    expect(run([e], { valueMode: 'raw' }).ledgers[0].values[0].value).toBe('secret-ref');
  });
  it('filters by type and reports malformed entries', () => {
    const r = run([x(Memo.id('1')), x(), 'bad'], { memoType: 'id' });
    expect(r.ledgers[0].totalTransactions).toBe(1);
    expect(r.ledgers[0].unresolved).toHaveLength(1);
  });
});
