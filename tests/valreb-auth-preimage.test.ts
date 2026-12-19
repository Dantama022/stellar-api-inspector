import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { inspectAuthPreimage } from '../src/services/valreb-auth-preimage';

function inner() {
  const kp = Keypair.random();
  return new TransactionBuilder(new Account(kp.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: kp.publicKey(), asset: Asset.native(), amount: '1' }))
    .setTimeout(0)
    .build();
}

describe('auth preimage inspector', () => {
  it('matches SDK hash and differs per network', () => {
    const tx = inner();
    const x = tx.toEnvelope().toXDR('base64');
    const a = inspectAuthPreimage(x, Networks.TESTNET);
    expect(a.sections[0].hashHex).toBe(tx.hash().toString('hex'));
    expect(inspectAuthPreimage(x, Networks.PUBLIC).sections[0].hashHex).not.toBe(a.sections[0].hashHex);
  });
  it('separates fee-bump outer and inner', () => {
    const tx = inner();
    const fb = TransactionBuilder.buildFeeBumpTransaction(Keypair.random(), '200', tx, Networks.TESTNET);
    const r = inspectAuthPreimage(fb.toEnvelope().toXDR('base64'), Networks.TESTNET);
    expect(r.sections.map((s) => s.scope)).toEqual(['fee-bump-outer', 'fee-bump-inner']);
    expect(r.sections[0].hashHex).toBe(fb.hash().toString('hex'));
    expect(r.sections[1].hashHex).toBe(tx.hash().toString('hex'));
  });
  it('errors on bad input or missing passphrase', () => {
    expect(() => inspectAuthPreimage('zzz', Networks.TESTNET)).toThrow(/Malformed/);
    expect(() => inspectAuthPreimage('zzz', '')).toThrow(/passphrase/);
  });
});
