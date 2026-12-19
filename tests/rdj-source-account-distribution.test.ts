import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { decodeLedgers } from '../src/services/rdj-ledger-tx-core';
import { analyzeSourceActivity } from '../src/services/rdj-source-account-distribution';

const a = Keypair.random().publicKey();
const b = Keypair.random().publicKey();
const payer = Keypair.random();

function tx(src: string, opSrc?: string) {
  return new TransactionBuilder(new Account(src, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: b, asset: Asset.native(), amount: '1', source: opSrc }))
    .setTimeout(0)
    .build();
}
const x = (t: ReturnType<typeof tx>) => t.toEnvelope().toXDR('base64');

describe('source account activity', () => {
  it('counts per account with percentages and separate operation counts', () => {
    const l = decodeLedgers([{ ledger: 1, transactions: [x(tx(a)), x(tx(a, b)), x(tx(b))] }], Networks.TESTNET);
    const r = analyzeSourceActivity(l);
    const sa = r.ledgers[0].accounts.find((s) => s.account === a)!;
    expect([sa.transactions, sa.transactionPercent, sa.operations]).toEqual([2, 66.67, 1]);
    expect(analyzeSourceActivity(l, { top: 1 }).ledgers[0].accounts).toHaveLength(1);
  });
  it('does not treat fee-bump payer as a source', () => {
    const fb = TransactionBuilder.buildFeeBumpTransaction(payer, '200', tx(a), Networks.TESTNET);
    const r = analyzeSourceActivity(decodeLedgers([{ ledger: 1, transactions: [fb.toEnvelope().toXDR('base64')] }], Networks.TESTNET));
    const p = r.ledgers[0].accounts.find((s) => s.account === payer.publicKey())!;
    expect(p.transactions).toBe(0);
    expect(p.feeBumpFeePayerCount).toBe(1);
  });
  it('reports changes across ledgers and malformed entries', () => {
    const l = decodeLedgers([{ ledger: 1, transactions: [x(tx(a)), 'bad'] }, { ledger: 2, transactions: [x(tx(a)), x(tx(a))] }], Networks.TESTNET);
    const r = analyzeSourceActivity(l, { account: a });
    expect(r.ledgers[0].unresolved).toHaveLength(1);
    expect(r.changes[0].delta).toBe(1);
  });
});
