import { xdr } from '@stellar/stellar-sdk';
import { isStrictBase64 } from './fee-bump';

/**
 * ISSUE-340: Structural inventory of decorated signatures in a TransactionEnvelope.
 *
 * This is a purely structural, offline inspection. It counts and measures the
 * DecoratedSignature entries carried by the envelope. It never verifies signature
 * bytes, never matches signature hints to accounts, never evaluates signer
 * thresholds, and never inspects authorization preimages. A non-empty inventory
 * does not establish authorization readiness.
 */

/** Stellar's XDR limits a transaction to at most 20 decorated signatures. */
export const LARGE_SIGNATURE_COLLECTION_THRESHOLD = 10;

export type SignatureCollectionLayer = 'fee_bump_outer' | 'transaction';

export interface SignatureEntry {
  index: number;
  /** Length of the raw signature bytes (Ed25519 signatures are 64 bytes). */
  signatureBytes: number;
  /** Length of the base64 encoding of the raw signature bytes. */
  base64Length: number;
}

export interface SignatureCollectionInventory {
  layer: SignatureCollectionLayer;
  signatureCount: number;
  empty: boolean;
  unusuallyLarge: boolean;
  signatures: SignatureEntry[];
}

export interface EnvelopeSignatureInventory {
  envelopeType: 'transaction' | 'transaction_v0' | 'fee_bump';
  /** Fee-bump outer collection; null for ordinary and V0 envelopes. */
  outer: SignatureCollectionInventory | null;
  /**
   * Transaction-level collection. For fee-bump envelopes this is the inner
   * transaction's signatures; for ordinary envelopes it is the only collection.
   */
  inner: SignatureCollectionInventory;
  totalSignatureCount: number;
  diagnostics: string[];
  boundaries: string[];
}

export type EnvelopeSignatureInventoryResult =
  | { inventory: EnvelopeSignatureInventory; error?: undefined }
  | { inventory: null; error: string };

export const SIGNATURE_INVENTORY_BOUNDARIES: string[] = [
  'Counts and measures decorated signatures only; signature bytes are not cryptographically verified.',
  'Signature hints are not matched to accounts or signers.',
  'Signer weights and thresholds are not evaluated.',
  'Authorization preimages are not inspected.',
  'A signature count does not establish whether the transaction is authorized or ready for submission.',
];

function inventoryCollection(
  layer: SignatureCollectionLayer,
  signatures: xdr.DecoratedSignature[],
): SignatureCollectionInventory {
  const entries: SignatureEntry[] = signatures.map((signature, index) => {
    const raw = signature.signature();
    return {
      index,
      signatureBytes: raw.length,
      base64Length: raw.toString('base64').length,
    };
  });

  return {
    layer,
    signatureCount: entries.length,
    empty: entries.length === 0,
    unusuallyLarge: entries.length > LARGE_SIGNATURE_COLLECTION_THRESHOLD,
    signatures: entries,
  };
}

function collectionDiagnostics(collection: SignatureCollectionInventory): string[] {
  const label = collection.layer === 'fee_bump_outer' ? 'Fee-bump outer' : 'Transaction';
  const diagnostics: string[] = [];
  if (collection.empty) {
    diagnostics.push(`${label} signature collection is empty.`);
  }
  if (collection.unusuallyLarge) {
    diagnostics.push(
      `${label} signature collection holds ${collection.signatureCount} signatures, which is unusually large; this is reported for review and does not by itself make the envelope invalid.`,
    );
  }
  return diagnostics;
}

export function inventoryEnvelopeSignatures(
  suppliedXdr: string,
): EnvelopeSignatureInventoryResult {
  const rawXdr = suppliedXdr.trim();
  if (!rawXdr) return { inventory: null, error: 'Transaction envelope XDR is required' };
  if (!isStrictBase64(rawXdr)) {
    return {
      inventory: null,
      error: 'Invalid base64 transaction envelope XDR: input is not valid base64',
    };
  }

  let envelope: xdr.TransactionEnvelope;
  try {
    envelope = xdr.TransactionEnvelope.fromXDR(Buffer.from(rawXdr, 'base64'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      inventory: null,
      error: `Malformed or truncated transaction envelope XDR: ${message}`,
    };
  }

  const envelopeType = envelope.switch();
  let inventory: EnvelopeSignatureInventory;
  try {
    if (envelopeType === xdr.EnvelopeType.envelopeTypeTxFeeBump()) {
      const feeBump = envelope.feeBump();
      const outer = inventoryCollection('fee_bump_outer', feeBump.signatures());
      const inner = inventoryCollection(
        'transaction',
        feeBump.tx().innerTx().v1().signatures(),
      );
      inventory = {
        envelopeType: 'fee_bump',
        outer,
        inner,
        totalSignatureCount: outer.signatureCount + inner.signatureCount,
        diagnostics: [...collectionDiagnostics(outer), ...collectionDiagnostics(inner)],
        boundaries: SIGNATURE_INVENTORY_BOUNDARIES,
      };
    } else if (envelopeType === xdr.EnvelopeType.envelopeTypeTx()) {
      const inner = inventoryCollection('transaction', envelope.v1().signatures());
      inventory = {
        envelopeType: 'transaction',
        outer: null,
        inner,
        totalSignatureCount: inner.signatureCount,
        diagnostics: collectionDiagnostics(inner),
        boundaries: SIGNATURE_INVENTORY_BOUNDARIES,
      };
    } else if (envelopeType === xdr.EnvelopeType.envelopeTypeTxV0()) {
      const inner = inventoryCollection('transaction', envelope.v0().signatures());
      inventory = {
        envelopeType: 'transaction_v0',
        outer: null,
        inner,
        totalSignatureCount: inner.signatureCount,
        diagnostics: collectionDiagnostics(inner),
        boundaries: SIGNATURE_INVENTORY_BOUNDARIES,
      };
    } else {
      return {
        inventory: null,
        error: `Unsupported transaction envelope type: ${envelopeType.name}`,
      };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { inventory: null, error: `Invalid transaction envelope structure: ${message}` };
  }

  return { inventory };
}
