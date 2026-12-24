import { randomBytes } from 'crypto';
import {
  Account,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { inspectSignatureHints } from '../src/inspectors/signature-hint-inspector';

/** SDK-derived expected hint: last four bytes of the raw Ed25519 public key. */
function sdkHint(keypair: Keypair): string {
  return keypair.rawPublicKey().subarray(-4).toString('hex');
}

/** Builds a valid G... key whose hint equals the given 4 bytes (for ambiguity cases). */
function keyWithHint(hint: Buffer): string {
  return StrKey.encodeEd25519PublicKey(Buffer.concat([randomBytes(28), hint]));
}

function innerTransaction(source: Keypair) {
  return new TransactionBuilder(new Account(source.publicKey(), '7'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: '20' }))
    .setTimeout(60)
    .build();
}

/** An ordinary envelope really signed by the given keypairs via the SDK. */
function signedEnvelope(signers: Keypair[]): string {
  const tx = innerTransaction(signers[0]);
  for (const signer of signers) tx.sign(signer);
  return tx.toEnvelope().toXDR('base64');
}

function decoratedSignature(hint: Buffer, length = 64): xdr.DecoratedSignature {
  return new xdr.DecoratedSignature({ hint, signature: Buffer.alloc(length, 0xab) });
}

function envelopeWithSignatures(signatures: xdr.DecoratedSignature[]): string {
  const tx = innerTransaction(Keypair.random());
  const envelope = tx.toEnvelope();
  envelope.v1().signatures(signatures);
  return envelope.toXDR('base64');
}

function feeBumpWithSignatures(
  outer: xdr.DecoratedSignature[],
  inner: xdr.DecoratedSignature[],
): string {
  const feeBump = TransactionBuilder.buildFeeBumpTransaction(
    Keypair.random(),
    '300',
    innerTransaction(Keypair.random()),
    Networks.TESTNET,
  );
  const envelope = feeBump.toEnvelope();
  envelope.feeBump().signatures(outer);
  envelope.feeBump().tx().innerTx().v1().signatures(inner);
  return envelope.toXDR('base64');
}

describe('signature hint inspector (ISSUE-338)', () => {
  describe('hint extraction', () => {
    it('extracts hints that match the SDK-derived signer hints for an ordinary envelope', () => {
      const signers = [Keypair.random(), Keypair.random(), Keypair.random()];
      const result = inspectSignatureHints(signedEnvelope(signers));
      expect(result.error).toBeUndefined();
      const inspection = result.inspection!;
      expect(inspection.envelopeType).toBe('transaction');
      expect(inspection.outer).toBeNull();
      expect(inspection.totalSignatureCount).toBe(3);
      expect(inspection.inner.signatures.map((s) => s.hint)).toEqual(signers.map(sdkHint));
      expect(inspection.inner.signatures.map((s) => s.index)).toEqual([0, 1, 2]);
      expect(inspection.inner.signatures.every((s) => s.signatureBytes === 64)).toBe(true);
      expect(inspection.comparison).toBeNull();
    });

    it('displays hint bytes exactly as stored, without reordering or trimming', () => {
      const result = inspectSignatureHints(
        envelopeWithSignatures([decoratedSignature(Buffer.from([0x01, 0x02, 0x00, 0xff]))]),
      );
      expect(result.inspection!.inner.signatures[0].hint).toBe('010200ff');
    });

    it('reports zero signatures for an envelope without signatures', () => {
      const result = inspectSignatureHints(envelopeWithSignatures([]));
      expect(result.inspection!.inner.signatureCount).toBe(0);
      expect(result.inspection!.inner.signatures).toEqual([]);
    });

    it('keeps fee-bump outer and inner signature collections separate', () => {
      const outerSigner = Keypair.random();
      const innerSigner = Keypair.random();
      const feeBump = TransactionBuilder.buildFeeBumpTransaction(
        outerSigner,
        '300',
        innerTransaction(innerSigner),
        Networks.TESTNET,
      );
      feeBump.sign(outerSigner);
      feeBump.innerTransaction.sign(innerSigner);
      const b64 = feeBump.toEnvelope().toXDR('base64');

      const inspection = inspectSignatureHints(b64).inspection!;
      expect(inspection.envelopeType).toBe('fee_bump');
      expect(inspection.outer!.layer).toBe('fee_bump_outer');
      expect(inspection.outer!.signatures.map((s) => s.hint)).toEqual([sdkHint(outerSigner)]);
      expect(inspection.inner.layer).toBe('transaction');
      expect(inspection.inner.signatures.map((s) => s.hint)).toEqual([sdkHint(innerSigner)]);
      expect(inspection.totalSignatureCount).toBe(2);
    });

    it('reports empty outer and inner fee-bump collections independently', () => {
      const inspection = inspectSignatureHints(
        feeBumpWithSignatures([decoratedSignature(Buffer.from([1, 2, 3, 4]))], []),
      ).inspection!;
      expect(inspection.outer!.signatureCount).toBe(1);
      expect(inspection.inner.signatureCount).toBe(0);
      expect(inspection.totalSignatureCount).toBe(1);
    });

    it('never reports hint matching as signature verification', () => {
      const inspection = inspectSignatureHints(signedEnvelope([Keypair.random()])).inspection!;
      expect(inspection.signatureVerification).toBe('not_performed');
      expect(inspection.boundaries.join(' ')).toMatch(/not cryptographic signature verification/);
      expect(inspection.boundaries.join(' ')).toMatch(/does not prove/);
    });
  });

  describe('signer comparison', () => {
    it('reports a matched hint when exactly one supplied signer shares it', () => {
      const signer = Keypair.random();
      const other = Keypair.random();
      const inspection = inspectSignatureHints(signedEnvelope([signer]), [
        signer.publicKey(),
        other.publicKey(),
      ]).inspection!;
      const entry = inspection.inner.signatures[0];
      expect(entry.comparison).toEqual({
        status: 'matched',
        candidateSigners: [signer.publicKey()],
        duplicateInCollection: false,
      });
      expect(inspection.comparison!.matchedCount).toBe(1);
      expect(inspection.comparison!.unmatchedCount).toBe(0);
    });

    it('reports unmatched hints when no supplied signer shares them', () => {
      const inspection = inspectSignatureHints(signedEnvelope([Keypair.random()]), [
        Keypair.random().publicKey(),
      ]).inspection!;
      expect(inspection.inner.signatures[0].comparison!.status).toBe('unmatched');
      expect(inspection.inner.signatures[0].comparison!.candidateSigners).toEqual([]);
      expect(inspection.comparison!.unmatchedCount).toBe(1);
    });

    it('reports ambiguous matches and supplied signers that share a hint without choosing one', () => {
      const hint = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
      const first = keyWithHint(hint);
      const second = keyWithHint(hint);
      const envelope = envelopeWithSignatures([decoratedSignature(hint)]);
      const inspection = inspectSignatureHints(envelope, [first, second]).inspection!;
      const entry = inspection.inner.signatures[0];
      expect(entry.comparison!.status).toBe('ambiguous');
      expect(entry.comparison!.candidateSigners).toEqual([first, second]);
      expect(inspection.comparison!.ambiguousCount).toBe(1);
      expect(inspection.comparison!.ambiguousSignerHints).toEqual([
        { hint: 'deadbeef', signers: [first, second] },
      ]);
      expect(inspection.diagnostics.join(' ')).toMatch(/cannot identify one of them/);
    });

    it('deduplicates repeated signer keys before comparison', () => {
      const signer = Keypair.random();
      const inspection = inspectSignatureHints(signedEnvelope([signer]), [
        signer.publicKey(),
        signer.publicKey(),
      ]).inspection!;
      expect(inspection.comparison!.suppliedSignerCount).toBe(1);
      expect(inspection.inner.signatures[0].comparison!.status).toBe('matched');
    });

    it('flags duplicate hints within a collection without assuming a unique signer', () => {
      const hint = Buffer.from([1, 1, 1, 1]);
      const envelope = envelopeWithSignatures([
        decoratedSignature(hint),
        decoratedSignature(Buffer.from([2, 2, 2, 2])),
        decoratedSignature(hint),
      ]);
      const signer = keyWithHint(hint);
      const inspection = inspectSignatureHints(envelope, [signer]).inspection!;
      expect(inspection.comparison!.duplicateHints).toEqual([
        { layer: 'transaction', hint: '01010101', indexes: [0, 2] },
      ]);
      expect(inspection.inner.signatures[0].comparison).toEqual({
        status: 'matched',
        candidateSigners: [signer],
        duplicateInCollection: true,
      });
      expect(inspection.inner.signatures[1].comparison!.duplicateInCollection).toBe(false);
      expect(inspection.diagnostics.join(' ')).toMatch(/share signature hint 01010101/);
    });

    it('compares fee-bump outer and inner hints against the same supplied signers', () => {
      const outerSigner = Keypair.random();
      const innerSigner = Keypair.random();
      const feeBump = TransactionBuilder.buildFeeBumpTransaction(
        outerSigner,
        '300',
        innerTransaction(innerSigner),
        Networks.TESTNET,
      );
      feeBump.sign(outerSigner);
      feeBump.innerTransaction.sign(innerSigner);
      const b64 = feeBump.toEnvelope().toXDR('base64');

      const inspection = inspectSignatureHints(b64, [
        outerSigner.publicKey(),
        innerSigner.publicKey(),
      ]).inspection!;
      expect(inspection.outer!.signatures[0].comparison!.candidateSigners).toEqual([
        outerSigner.publicKey(),
      ]);
      expect(inspection.inner.signatures[0].comparison!.candidateSigners).toEqual([
        innerSigner.publicKey(),
      ]);
      expect(inspection.comparison!.matchedCount).toBe(2);
    });
  });

  describe('input errors', () => {
    it('rejects empty input with an actionable message', () => {
      expect(inspectSignatureHints('   ')).toEqual({
        inspection: null,
        error: 'Transaction envelope XDR is required',
      });
    });

    it('rejects non-base64 input', () => {
      const result = inspectSignatureHints('not base64!!');
      expect(result.inspection).toBeNull();
      expect(result.error).toMatch(/not valid base64/);
    });

    it('rejects truncated XDR with a malformed-envelope error', () => {
      const truncated = signedEnvelope([Keypair.random()]).slice(0, 24);
      const result = inspectSignatureHints(truncated);
      expect(result.inspection).toBeNull();
      expect(result.error).toMatch(/Malformed or truncated transaction envelope XDR/);
    });

    it('rejects an invalid signer key without echoing the supplied value', () => {
      const secret = Keypair.random().secret();
      const result = inspectSignatureHints(signedEnvelope([Keypair.random()]), [secret]);
      expect(result.inspection).toBeNull();
      expect(result.error).toMatch(/Invalid signer public key at position 1/);
      expect(result.error).not.toContain(secret);
    });

    it('rejects a muxed account where a signer public key is expected', () => {
      const muxed = StrKey.encodeMed25519PublicKey(
        Buffer.concat([Keypair.random().rawPublicKey(), Buffer.alloc(8, 1)]),
      );
      const result = inspectSignatureHints(signedEnvelope([Keypair.random()]), [muxed]);
      expect(result.error).toMatch(/Invalid signer public key/);
    });
  });
});
