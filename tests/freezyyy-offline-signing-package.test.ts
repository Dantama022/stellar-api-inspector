import { Account, Keypair, Networks, Operation, TransactionBuilder, BASE_FEE } from '@stellar/stellar-sdk';
import {
  createSigningPackage,
  importSignedEnvelope,
  validateSigningPackage,
} from '../src/services/freezyyy-offline-signing-package';

const kp = Keypair.random();
function build(): ReturnType<TransactionBuilder['build']> {
  return new TransactionBuilder(new Account(kp.publicKey(), '1'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: '10' }))
    .setTimeout(300)
    .build();
}

describe('freezyyy offline signing package', () => {
  it('creates a deterministic package with checksum', () => {
    const tx = build();
    const a = createSigningPackage(tx.toXDR(), 'testnet');
    const b = createSigningPackage(tx.toXDR(), 'testnet');
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(a.value.checksum).toBe(b.value.checksum);
      expect(a.value.transactionHash).toBe(tx.hash().toString('hex'));
      expect(a.value.readyForSubmission).toBe(false);
    }
  });

  it('hashes differ across network passphrases', () => {
    const xdr = build().toXDR();
    const t = createSigningPackage(xdr, 'testnet');
    const p = createSigningPackage(xdr, 'public');
    expect(t.ok && p.ok && t.value.transactionHash !== p.value.transactionHash).toBe(true);
  });

  it('rejects malformed XDR, secret keys and tampered packages', () => {
    expect(createSigningPackage('not-xdr').ok).toBe(false);
    expect(createSigningPackage(Keypair.random().secret()).ok).toBe(false);
    const pkg = createSigningPackage(build().toXDR(), 'testnet');
    if (!pkg.ok) throw new Error('setup');
    expect(validateSigningPackage({ ...pkg.value, fee: '999' }).ok).toBe(false);
    expect(validateSigningPackage({ ...pkg.value, formatVersion: 2 }).ok).toBe(false);
  });

  it('verifies a correctly signed envelope and reports unsigned ones', () => {
    const tx = build();
    const pkg = createSigningPackage(tx.toXDR(), 'testnet');
    if (!pkg.ok) throw new Error('setup');
    const unsigned = importSignedEnvelope(pkg.value, tx.toXDR());
    expect(unsigned.ok && unsigned.value.verified).toBe(false);
    tx.sign(kp);
    const signed = importSignedEnvelope(pkg.value, tx.toXDR());
    expect(signed.ok && signed.value.verified).toBe(true);
    expect(signed.ok && signed.value.submitted).toBe(false);
  });

  it('flags a signed envelope for a different transaction', () => {
    const pkg = createSigningPackage(build().toXDR(), 'testnet');
    if (!pkg.ok) throw new Error('setup');
    const other = new TransactionBuilder(new Account(kp.publicKey(), '5'), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.bumpSequence({ bumpTo: '20' }))
      .setTimeout(300)
      .build();
    other.sign(kp);
    const r = importSignedEnvelope(pkg.value, other.toXDR());
    expect(r.ok && r.value.hashMatchesPackage).toBe(false);
  });
});
