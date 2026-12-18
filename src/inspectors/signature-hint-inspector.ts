import { StrKey, xdr } from '@stellar/stellar-sdk';
import { isStrictBase64 } from './fee-bump';

/**
 * ISSUE-338: Decorated signature hint inspector.
 *
 * A signature hint is the last four bytes of the signing Ed25519 public key
 * (the same derivation Stellar Core and the SDK use). It is a short, non-unique
 * identifier: several keys can share a hint, and a matching hint says nothing
 * about whether the signature bytes are valid. This module extracts hints from
 * a TransactionEnvelope and optionally compares them with supplied signer
 * public keys. It never verifies signature bytes, never proves signer identity,
 * never evaluates thresholds, and never signs or submits anything.
 */

export type SignatureHintLayer = 'fee_bump_outer' | 'transaction';

export type SignerHintStatus = 'matched' | 'ambiguous' | 'unmatched';

export interface SignerHintComparison {
  status: SignerHintStatus;
  /** Supplied signer public keys whose hint equals this signature's hint. */
  candidateSigners: string[];
  /** True when another signature in the same collection carries the same hint. */
  duplicateInCollection: boolean;
}

export interface SignatureHintEntry {
  index: number;
  /** Exact 4 hint bytes as lowercase hex, unaltered. */
  hint: string;
  /** Length of the raw signature bytes (Ed25519 signatures are 64 bytes). */
  signatureBytes: number;
  /** Null when no signer public keys were supplied. */
  comparison: SignerHintComparison | null;
}

export interface SignatureHintCollection {
  layer: SignatureHintLayer;
  signatureCount: number;
  signatures: SignatureHintEntry[];
}

export interface DuplicateHintGroup {
  layer: SignatureHintLayer;
  hint: string;
  indexes: number[];
}

export interface AmbiguousSignerHintGroup {
  hint: string;
  signers: string[];
}

export interface SignerHintComparisonSummary {
  suppliedSignerCount: number;
  matchedCount: number;
  ambiguousCount: number;
  unmatchedCount: number;
  /** Signer public keys that share a hint with another supplied signer key. */
  ambiguousSignerHints: AmbiguousSignerHintGroup[];
  /** Hints that appear more than once within a single signature collection. */
  duplicateHints: DuplicateHintGroup[];
}

export interface SignatureHintInspection {
  envelopeType: 'transaction' | 'transaction_v0' | 'fee_bump';
  /** Fee-bump outer collection; null for ordinary and V0 envelopes. */
  outer: SignatureHintCollection | null;
  /**
   * Transaction-level collection. For fee-bump envelopes this is the inner
   * transaction's signatures; for ordinary envelopes it is the only collection.
   */
  inner: SignatureHintCollection;
  totalSignatureCount: number;
  /** Null when no signer public keys were supplied. */
  comparison: SignerHintComparisonSummary | null;
  /** Always 'not_performed': hint matching is not cryptographic verification. */
  signatureVerification: 'not_performed';
  diagnostics: string[];
  boundaries: string[];
}

export type SignatureHintInspectionResult =
  | { inspection: SignatureHintInspection; error?: undefined }
  | { inspection: null; error: string };

export const SIGNATURE_HINT_BOUNDARIES: string[] = [
  'A signature hint is the last four bytes of a public key; it is a short identifier, not a unique signer identity.',
  'Hint matching is not cryptographic signature verification: signature bytes are not verified against any key.',
  'A matched hint does not prove that a signature is valid or that the signer authorized the transaction.',
  'Several keys can share one hint; ambiguous matches are reported rather than resolved to a single signer.',
  'Signer weights and thresholds are not evaluated, and authorization preimages are not inspected.',
];

function hintHex(signature: xdr.DecoratedSignature): string {
  return signature.hint().toString('hex');
}

/** Derives the expected hint for an Ed25519 public key (last 4 bytes of the key). */
function expectedHintForSigner(publicKey: string): string {
  return StrKey.decodeEd25519PublicKey(publicKey).subarray(-4).toString('hex');
}

function collectHints(
  layer: SignatureHintLayer,
  signatures: xdr.DecoratedSignature[],
  signerHints: Map<string, string[]> | null,
): SignatureHintCollection {
  const hintCounts = new Map<string, number>();
  const entries: SignatureHintEntry[] = signatures.map((signature, index) => {
    const hint = hintHex(signature);
    hintCounts.set(hint, (hintCounts.get(hint) ?? 0) + 1);
    return {
      index,
      hint,
      signatureBytes: signature.signature().length,
      comparison: null,
    };
  });

  if (signerHints) {
    for (const entry of entries) {
      const candidateSigners = signerHints.get(entry.hint) ?? [];
      const status: SignerHintStatus =
        candidateSigners.length === 0
          ? 'unmatched'
          : candidateSigners.length === 1
            ? 'matched'
            : 'ambiguous';
      entry.comparison = {
        status,
        candidateSigners: [...candidateSigners],
        duplicateInCollection: (hintCounts.get(entry.hint) ?? 0) > 1,
      };
    }
  }

  return {
    layer,
    signatureCount: entries.length,
    signatures: entries,
  };
}

function duplicateGroups(collection: SignatureHintCollection): DuplicateHintGroup[] {
  const indexesByHint = new Map<string, number[]>();
  for (const entry of collection.signatures) {
    const indexes = indexesByHint.get(entry.hint) ?? [];
    indexes.push(entry.index);
    indexesByHint.set(entry.hint, indexes);
  }
  return [...indexesByHint.entries()]
    .filter(([, indexes]) => indexes.length > 1)
    .map(([hint, indexes]) => ({ layer: collection.layer, hint, indexes }));
}

function summarizeComparison(
  signers: string[],
  signerHints: Map<string, string[]>,
  collections: SignatureHintCollection[],
): SignerHintComparisonSummary {
  const entries = collections.flatMap((collection) => collection.signatures);
  const statuses = entries.map((entry) => entry.comparison?.status);
  return {
    suppliedSignerCount: signers.length,
    matchedCount: statuses.filter((status) => status === 'matched').length,
    ambiguousCount: statuses.filter((status) => status === 'ambiguous').length,
    unmatchedCount: statuses.filter((status) => status === 'unmatched').length,
    ambiguousSignerHints: [...signerHints.entries()]
      .filter(([, keys]) => keys.length > 1)
      .map(([hint, keys]) => ({ hint, signers: [...keys] })),
    duplicateHints: collections.flatMap(duplicateGroups),
  };
}

/** Validates and de-duplicates supplied signer public keys, grouping them by hint. */
function indexSigners(
  signers: string[],
): { signerHints: Map<string, string[]>; uniqueSigners: string[]; error?: string } {
  const uniqueSigners: string[] = [];
  const signerHints = new Map<string, string[]>();
  for (const [position, rawSigner] of signers.entries()) {
    const signer = rawSigner.trim();
    // Never echo the supplied value: an invalid entry may be a secret seed.
    if (!StrKey.isValidEd25519PublicKey(signer)) {
      return {
        signerHints,
        uniqueSigners,
        error: `Invalid signer public key at position ${position + 1}: expected a G... Ed25519 account ID (secret seeds and muxed accounts are not accepted)`,
      };
    }
    if (uniqueSigners.includes(signer)) continue;
    uniqueSigners.push(signer);
    const hint = expectedHintForSigner(signer);
    signerHints.set(hint, [...(signerHints.get(hint) ?? []), signer]);
  }
  return { signerHints, uniqueSigners };
}

export function inspectSignatureHints(
  suppliedXdr: string,
  signerPublicKeys: string[] = [],
): SignatureHintInspectionResult {
  const rawXdr = suppliedXdr.trim();
  if (!rawXdr) return { inspection: null, error: 'Transaction envelope XDR is required' };
  if (!isStrictBase64(rawXdr)) {
    return {
      inspection: null,
      error: 'Invalid base64 transaction envelope XDR: input is not valid base64',
    };
  }

  const indexed = indexSigners(signerPublicKeys);
  if (indexed.error) return { inspection: null, error: indexed.error };
  const compare = signerPublicKeys.length > 0;

  let envelope: xdr.TransactionEnvelope;
  try {
    envelope = xdr.TransactionEnvelope.fromXDR(Buffer.from(rawXdr, 'base64'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      inspection: null,
      error: `Malformed or truncated transaction envelope XDR: ${message}`,
    };
  }

  const signerHints = indexed.signerHints;
  const envelopeType = envelope.switch();
  let inspection: SignatureHintInspection;
  try {
    const diagnostics: string[] = [];
    if (envelopeType === xdr.EnvelopeType.envelopeTypeTxFeeBump()) {
      const feeBump = envelope.feeBump();
      const outer = collectHints(
        'fee_bump_outer',
        feeBump.signatures(),
        compare ? signerHints : null,
      );
      const inner = collectHints(
        'transaction',
        feeBump.tx().innerTx().v1().signatures(),
        compare ? signerHints : null,
      );
      inspection = {
        envelopeType: 'fee_bump',
        outer,
        inner,
        totalSignatureCount: outer.signatureCount + inner.signatureCount,
        comparison: compare
          ? summarizeComparison(indexed.uniqueSigners, signerHints, [outer, inner])
          : null,
        signatureVerification: 'not_performed',
        diagnostics,
        boundaries: SIGNATURE_HINT_BOUNDARIES,
      };
    } else if (
      envelopeType === xdr.EnvelopeType.envelopeTypeTx() ||
      envelopeType === xdr.EnvelopeType.envelopeTypeTxV0()
    ) {
      const isV0 = envelopeType === xdr.EnvelopeType.envelopeTypeTxV0();
      const signatures = isV0 ? envelope.v0().signatures() : envelope.v1().signatures();
      const inner = collectHints('transaction', signatures, compare ? signerHints : null);
      inspection = {
        envelopeType: isV0 ? 'transaction_v0' : 'transaction',
        outer: null,
        inner,
        totalSignatureCount: inner.signatureCount,
        comparison: compare ? summarizeComparison(indexed.uniqueSigners, signerHints, [inner]) : null,
        signatureVerification: 'not_performed',
        diagnostics,
        boundaries: SIGNATURE_HINT_BOUNDARIES,
      };
    } else {
      return {
        inspection: null,
        error: `Unsupported transaction envelope type: ${envelopeType.name}`,
      };
    }

    if (inspection.comparison) {
      const { ambiguousSignerHints, duplicateHints } = inspection.comparison;
      for (const group of ambiguousSignerHints) {
        diagnostics.push(
          `Supplied signers ${group.signers.join(', ')} share signature hint ${group.hint}; a matching hint cannot identify one of them.`,
        );
      }
      for (const group of duplicateHints) {
        const label = group.layer === 'fee_bump_outer' ? 'Fee-bump outer' : 'Transaction';
        diagnostics.push(
          `${label} signatures ${group.indexes.join(', ')} share signature hint ${group.hint}.`,
        );
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { inspection: null, error: `Invalid transaction envelope structure: ${message}` };
  }

  return { inspection };
}
