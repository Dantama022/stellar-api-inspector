import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  SignerKey,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  AccountInput,
  crossReferenceExtraSigners,
  formatExtraSignerReport,
  parseEnvelopeInput,
} from '../src/services/extra-signer-cross-reference';

const source = Keypair.random();
const other = Keypair.random();
const HASH = Buffer.alloc(32, 9);
const PREAUTH = StrKey.encodePreAuthTx(HASH);
const HASHX = StrKey.encodeSha256Hash(HASH);
const PAYLOAD = SignerKey.encodeSignerKey(
  xdr.SignerKey.signerKeyTypeEd25519SignedPayload(
    new xdr.SignerKeyEd25519SignedPayload({
      ed25519: other.rawPublicKey(),
      payload: Buffer.from('hello!!!'),
    }),
  ),
);

function transaction(extraSigners?: string[]) {
  const builder = new TransactionBuilder(new Account(source.publicKey(), '1'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({ destination: other.publicKey(), asset: Asset.native(), amount: '1' }),
    )
    .setTimeout(0);
  if (extraSigners) builder.setExtraSigners(extraSigners);
  return builder.build();
}
const envelope = (extraSigners?: string[]) => transaction(extraSigners).toEnvelope().toXDR('base64');

const master = { key: source.publicKey(), type: 'ed25519_public_key', weight: 1 };
const account = (...signers: unknown[]) => ({
  response: { id: source.publicKey(), signers: [master, ...signers] },
});

describe('extra signer cross-reference', () => {
  it('reports transactions without extra signers', () => {
    const r = crossReferenceExtraSigners(envelope(), account());
    expect(r.requiredSigners).toEqual([]);
    expect(r.sourceAccount).toBe(source.publicKey());
    expect(r.notes[0]).toBe('The transaction requires no extra signers.');
  });

  it('matches one signer and reports another as missing', () => {
    const r = crossReferenceExtraSigners(
      envelope([other.publicKey(), HASHX]),
      account({ key: other.publicKey(), type: 'ed25519_public_key', weight: 5 }),
    );
    expect(r.preconditionType).toBe('v2');
    expect(r.requiredSigners.map((s) => s.result)).toEqual(['matched', 'missing']);
    expect(r.requiredSigners[0].matchingSignerIndexes).toEqual([1]);
    expect(r.summary).toEqual({ matched: 1, missing: 1, ambiguous: 0, inconclusive: 0 });
  });

  it.each([
    ['pre-authorized transaction', PREAUTH, 'preauth_tx'],
    ['hash-X', HASHX, 'sha256_hash'],
    ['signed payload', PAYLOAD, 'ed25519_signed_payload'],
  ])('matches %s signers', (_name, key, type) => {
    const r = crossReferenceExtraSigners(envelope([key]), account({ key, type, weight: 1 }));
    expect(r.requiredSigners[0]).toMatchObject({ type, key, result: 'matched' });
  });

  it('interprets hexadecimal hashes using the declared type', () => {
    const key = HASH.toString('hex');
    const signers = account({ key, type: 'preauth_tx', weight: 1 });
    expect(crossReferenceExtraSigners(envelope([PREAUTH]), signers).summary.matched).toBe(1);
    expect(crossReferenceExtraSigners(envelope([HASHX]), signers).summary.missing).toBe(1);
  });

  it('does not match a signed payload to its plain public key', () => {
    const r = crossReferenceExtraSigners(
      envelope([PAYLOAD]),
      account({ key: other.publicKey(), type: 'ed25519_public_key', weight: 1 }),
    );
    expect(r.requiredSigners[0].result).toBe('missing');
    expect(r.requiredSigners[0].reason).toContain('separate Ed25519 signer');
  });

  it('reports duplicate entries and conflicting types as ambiguous', () => {
    const entry = { key: HASHX, type: 'sha256_hash', weight: 1 };
    const duplicate = crossReferenceExtraSigners(envelope([HASHX]), account(entry, entry));
    expect(duplicate.requiredSigners[0].result).toBe('ambiguous');
    const conflict = crossReferenceExtraSigners(
      envelope([HASHX]),
      account({ ...entry, type: 'preauth_tx' }),
    );
    expect(conflict.requiredSigners[0].result).toBe('ambiguous');
    expect(conflict.observedSigners[1].status).toBe('type-conflict');
  });

  it('is inconclusive when an entry uses an unsupported representation', () => {
    const r = crossReferenceExtraSigners(envelope([HASHX]), account({ key: 'Zfuture', type: 'new' }));
    expect(r.requiredSigners[0].result).toBe('inconclusive');
    expect(r.observedSigners[1].status).toBe('unsupported');
  });

  it.each<[string, AccountInput]>([
    ['unavailable data', { unavailable: 'offline' }],
    ['a non-object response', { response: [] }],
    ['a response without signers', { response: { id: source.publicKey() } }],
    ['another account', { response: { id: other.publicKey(), signers: [master] } }],
  ])('is inconclusive for %s', (_name, input) => {
    const r = crossReferenceExtraSigners(envelope([HASHX]), input);
    expect(r.accountData.status).toBe('unavailable');
    expect(r.observedSigners).toEqual([]);
    expect(r.requiredSigners[0].result).toBe('inconclusive');
  });

  it('applies results only to the inspected snapshot', () => {
    const current = account({ key: HASHX, type: 'sha256_hash', weight: 1 });
    expect(crossReferenceExtraSigners(envelope([HASHX]), current).summary.matched).toBe(1);
    const outdated = crossReferenceExtraSigners(envelope([HASHX]), account());
    expect(outdated.summary.missing).toBe(1);
    expect(outdated.notes.join(' ')).toContain('Account signers can change');
  });

  it('inspects the inner transaction of a fee bump', () => {
    const inner = transaction([HASHX]);
    inner.sign(source);
    const bump = TransactionBuilder.buildFeeBumpTransaction(other, '500', inner, Networks.TESTNET);
    const r = crossReferenceExtraSigners(bump.toEnvelope().toXDR('base64'), account());
    expect(r.feeBump).toBe(true);
    expect(r.sourceAccount).toBe(source.publicKey());
    expect(r.requiredSigners).toHaveLength(1);
    expect(r.attachedSignatureCount).toBe(1);
  });

  it('keeps signer configuration separate from signatures', () => {
    const r = crossReferenceExtraSigners(
      envelope([HASHX]),
      account({ key: HASHX, type: 'sha256_hash', weight: 1 }),
    );
    expect(r.attachedSignatureCount).toBe(0);
    expect(r.signaturesVerified).toBe(false);
    const text = formatExtraSignerReport(r);
    expect(text).toContain('[matched] sha256_hash');
    expect(text).toContain('Attached signatures: 0 (not verified)');
  });

  it('reads saved transaction responses and rejects malformed input', () => {
    const xdrText = envelope([HASHX]);
    expect(parseEnvelopeInput(JSON.stringify({ envelope_xdr: xdrText }))).toBe(xdrText);
    expect(() => parseEnvelopeInput('{}')).toThrow(/envelope_xdr/);
    expect(() => parseEnvelopeInput('{bad')).toThrow(/not valid JSON/);
    expect(() => crossReferenceExtraSigners('AAAA', account())).toThrow(/Malformed/);
    expect(() => crossReferenceExtraSigners('***', account())).toThrow(/not valid base64/);
  });
});
