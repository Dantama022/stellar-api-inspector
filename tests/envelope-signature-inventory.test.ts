import {
  Account,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  inventoryEnvelopeSignatures,
  LARGE_SIGNATURE_COLLECTION_THRESHOLD,
} from '../src/inspectors/envelope-signature-inventory';

function decoratedSignature(hintByte: number, length: number): xdr.DecoratedSignature {
  return new xdr.DecoratedSignature({
    hint: Buffer.alloc(4, hintByte),
    signature: Buffer.alloc(length, 0xab),
  });
}

function ordinaryEnvelope(signatures: xdr.DecoratedSignature[]): {
  xdr: string;
  envelope: xdr.TransactionEnvelope;
} {
  const source = Keypair.random();
  const tx = new TransactionBuilder(new Account(source.publicKey(), '7'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: '20' }))
    .setTimeout(60)
    .build();
  const envelope = tx.toEnvelope();
  envelope.v1().signatures(signatures);
  return { xdr: envelope.toXDR('base64'), envelope };
}

function feeBumpEnvelope(
  outerSignatures: xdr.DecoratedSignature[],
  innerSignatures: xdr.DecoratedSignature[],
): { xdr: string; envelope: xdr.TransactionEnvelope } {
  const source = Keypair.random();
  const inner = new TransactionBuilder(new Account(source.publicKey(), '7'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: '20' }))
    .setTimeout(60)
    .build();
  const feeBump = TransactionBuilder.buildFeeBumpTransaction(
    Keypair.random(),
    '300',
    inner,
    Networks.TESTNET,
  );
  const envelope = feeBump.toEnvelope();
  envelope.feeBump().signatures(outerSignatures);
  envelope.feeBump().tx().innerTx().v1().signatures(innerSignatures);
  return { xdr: envelope.toXDR('base64'), envelope };
}

describe('envelope signature structure inventory (ISSUE-340)', () => {
  it('reports zero signatures explicitly for an ordinary envelope', () => {
    const { xdr: b64 } = ordinaryEnvelope([]);
    const result = inventoryEnvelopeSignatures(b64);
    expect(result.error).toBeUndefined();
    const inventory = result.inventory!;
    expect(inventory.envelopeType).toBe('transaction');
    expect(inventory.outer).toBeNull();
    expect(inventory.inner.layer).toBe('transaction');
    expect(inventory.inner.signatureCount).toBe(0);
    expect(inventory.inner.empty).toBe(true);
    expect(inventory.totalSignatureCount).toBe(0);
    expect(inventory.diagnostics.join(' ')).toMatch(/empty/);
  });

  it('counts one and multiple signatures in ordinary envelopes against the SDK structure', () => {
    for (const count of [1, 3]) {
      const sigs = Array.from({ length: count }, (_, i) => decoratedSignature(i, 64));
      const { xdr: b64, envelope } = ordinaryEnvelope(sigs);
      const inventory = inventoryEnvelopeSignatures(b64).inventory!;
      expect(inventory.inner.signatureCount).toBe(envelope.v1().signatures().length);
      expect(inventory.totalSignatureCount).toBe(count);
      expect(inventory.inner.empty).toBe(false);
      expect(inventory.inner.signatures.map((s) => s.index)).toEqual(
        Array.from({ length: count }, (_, i) => i),
      );
    }
  });

  it('separates fee-bump outer and inner signature collections with different counts', () => {
    const { xdr: b64, envelope } = feeBumpEnvelope(
      [decoratedSignature(1, 64), decoratedSignature(2, 64)],
      [decoratedSignature(3, 64)],
    );
    const inventory = inventoryEnvelopeSignatures(b64).inventory!;
    expect(inventory.envelopeType).toBe('fee_bump');
    expect(inventory.outer).not.toBeNull();
    expect(inventory.outer!.layer).toBe('fee_bump_outer');
    expect(inventory.outer!.signatureCount).toBe(envelope.feeBump().signatures().length);
    expect(inventory.inner.layer).toBe('transaction');
    expect(inventory.inner.signatureCount).toBe(
      envelope.feeBump().tx().innerTx().v1().signatures().length,
    );
    expect(inventory.outer!.signatureCount).toBe(2);
    expect(inventory.inner.signatureCount).toBe(1);
    expect(inventory.totalSignatureCount).toBe(3);
  });

  it('reports an empty outer fee-bump collection explicitly', () => {
    const { xdr: b64 } = feeBumpEnvelope([], [decoratedSignature(1, 64)]);
    const inventory = inventoryEnvelopeSignatures(b64).inventory!;
    expect(inventory.outer!.empty).toBe(true);
    expect(inventory.outer!.signatureCount).toBe(0);
    expect(inventory.inner.empty).toBe(false);
    expect(inventory.diagnostics.join(' ')).toMatch(/Fee-bump outer signature collection is empty/);
  });

  it('reports indexes and encoded lengths for signatures of different lengths', () => {
    const sigs = [decoratedSignature(1, 64), decoratedSignature(2, 32), decoratedSignature(3, 1)];
    const { xdr: b64 } = ordinaryEnvelope(sigs);
    const entries = inventoryEnvelopeSignatures(b64).inventory!.inner.signatures;
    expect(entries).toEqual([
      { index: 0, signatureBytes: 64, base64Length: Buffer.alloc(64).toString('base64').length },
      { index: 1, signatureBytes: 32, base64Length: Buffer.alloc(32).toString('base64').length },
      { index: 2, signatureBytes: 1, base64Length: Buffer.alloc(1).toString('base64').length },
    ]);
  });

  it('flags unusually large collections without marking the envelope invalid', () => {
    const count = LARGE_SIGNATURE_COLLECTION_THRESHOLD + 1;
    const sigs = Array.from({ length: count }, (_, i) => decoratedSignature(i, 64));
    const result = inventoryEnvelopeSignatures(ordinaryEnvelope(sigs).xdr);
    expect(result.error).toBeUndefined();
    expect(result.inventory!.inner.unusuallyLarge).toBe(true);
    expect(result.inventory!.diagnostics.join(' ')).toMatch(/unusually large/);
  });

  it('does not verify signature bytes: garbage signatures are still counted', () => {
    const { xdr: b64 } = ordinaryEnvelope([decoratedSignature(0, 64)]);
    const inventory = inventoryEnvelopeSignatures(b64).inventory!;
    expect(inventory.inner.signatureCount).toBe(1);
    expect(inventory.boundaries.join(' ')).toMatch(/not cryptographically verified/);
    expect(inventory.boundaries.join(' ')).toMatch(/does not establish/);
  });

  it('rejects empty, non-base64, malformed, and truncated input with actionable errors', () => {
    expect(inventoryEnvelopeSignatures('   ').error).toMatch(/XDR is required/);
    expect(inventoryEnvelopeSignatures('not base64!!').error).toMatch(/not valid base64/);

    const { xdr: b64 } = ordinaryEnvelope([decoratedSignature(0, 64)]);
    const truncated = b64.slice(0, b64.length - 8);
    const truncatedResult = inventoryEnvelopeSignatures(truncated);
    expect(truncatedResult.inventory).toBeNull();
    expect(truncatedResult.error).toMatch(/Malformed or truncated/);

    const garbage = Buffer.from([0, 0, 0, 99, 1, 2, 3, 4]).toString('base64');
    const garbageResult = inventoryEnvelopeSignatures(garbage);
    expect(garbageResult.inventory).toBeNull();
    expect(garbageResult.error).toBeDefined();
  });
});
