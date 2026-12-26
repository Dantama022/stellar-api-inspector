/**
 * ISSUE-346: Transaction set previous-ledger reference inspector.
 *
 * Extracts previousLedgerHash from legacy TransactionSet and GeneralizedTransactionSet v1 XDR
 * and optionally compares it with an expected hash.
 */

import { xdr } from '@stellar/stellar-sdk';
import { decodeXdrText, normalizeHash } from './ledger-header-reference';

export interface TxSetPreviousLedgerReport {
  format: 'legacy' | 'generalized' | 'unsupported';
  xdrType: 'TransactionSet' | 'GeneralizedTransactionSet';
  /** GeneralizedTransactionSet discriminant; 0 denotes the legacy, unversioned structure. */
  version: number;
  /**
   * full: the whole set was decoded. reference-only: the set uses a variant the SDK cannot
   * decode, so only the leading version and hash were read. none: nothing was extracted.
   */
  decoded: 'full' | 'reference-only' | 'none';
  /** Path of the field in the decoded XDR structure, or null when unavailable. */
  referenceField: string | null;
  previousLedgerHash: string | null;
  expectedHash: string | null;
  comparison: 'match' | 'mismatch' | 'unavailable' | 'not-requested';
  notes: string[];
}

/** Leading int32 values treated as a version rather than as the first bytes of a legacy hash. */
const MAX_PLAUSIBLE_VERSION = 255;
/** Encoded size of the version (4), hash (32) and phase count (4). */
const GENERALIZED_PREFIX_LENGTH = 40;

type Extracted = Omit<TxSetPreviousLedgerReport, 'expectedHash' | 'comparison'>;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function extractReference(bytes: Buffer): Extracted {
  const notes = [
    'The hash identifies a ledger context only; no ledger sequence number is inferred from it.',
  ];
  const version = bytes.length >= GENERALIZED_PREFIX_LENGTH ? bytes.readInt32BE(0) : null;

  if (version === 1) {
    const generalized = {
      format: 'generalized',
      xdrType: 'GeneralizedTransactionSet',
      version,
      referenceField: 'v1TxSet.previousLedgerHash',
      notes,
    } as const;
    try {
      const set = xdr.GeneralizedTransactionSet.fromXDR(bytes);
      const previousLedgerHash = set.v1TxSet().previousLedgerHash().toString('hex');
      return { ...generalized, decoded: 'full', previousLedgerHash };
    } catch (err) {
      // The SDK raises this for union variants it does not define, such as newer phase types.
      // The v1 layout still fixes the hash directly after the version.
      if (messageOf(err).startsWith('Bad union switch') && bytes.length % 4 === 0) {
        notes.push(
          `The rest of the set was not decoded or validated because it uses a variant this SDK does not support (${messageOf(err)}).`,
        );
        return {
          ...generalized,
          decoded: 'reference-only',
          previousLedgerHash: bytes.subarray(4, 36).toString('hex'),
        };
      }
    }
  }

  let legacyError: unknown;
  try {
    const set = xdr.TransactionSet.fromXDR(bytes);
    return {
      format: 'legacy',
      xdrType: 'TransactionSet',
      version: 0,
      decoded: 'full',
      referenceField: 'previousLedgerHash',
      previousLedgerHash: set.previousLedgerHash().toString('hex'),
      notes,
    };
  } catch (err) {
    legacyError = err;
  }

  if (version !== null && version > 1 && version <= MAX_PLAUSIBLE_VERSION) {
    notes.push(
      `Input looks like GeneralizedTransactionSet version ${version}, which is not supported; no reference was extracted.`,
    );
    return {
      format: 'unsupported',
      xdrType: 'GeneralizedTransactionSet',
      version,
      decoded: 'none',
      referenceField: null,
      previousLedgerHash: null,
      notes,
    };
  }
  throw new Error(
    `Transaction set XDR could not be decoded as TransactionSet or GeneralizedTransactionSet (malformed or truncated): ${messageOf(legacyError)}`,
  );
}

export function inspectTxSetPreviousLedger(
  txSetXdr: string,
  expectedHash?: string,
): TxSetPreviousLedgerReport {
  const expected =
    expectedHash === undefined
      ? null
      : normalizeHash(expectedHash, 'Expected previous-ledger hash');
  const extracted = extractReference(decodeXdrText(txSetXdr, 'Transaction set XDR'));

  let comparison: TxSetPreviousLedgerReport['comparison'];
  if (extracted.previousLedgerHash === null) comparison = 'unavailable';
  else if (expected === null) comparison = 'not-requested';
  else comparison = expected === extracted.previousLedgerHash ? 'match' : 'mismatch';

  return { ...extracted, expectedHash: expected, comparison };
}

export function formatTxSetPreviousLedger(r: TxSetPreviousLedgerReport): string {
  const lines = [
    'Transaction Set Previous Ledger Reference',
    `Format: ${r.format} (${r.xdrType}, version ${r.version})`,
    `Decoded: ${r.decoded}`,
    `Reference field: ${r.referenceField ?? 'unavailable'}`,
    `Previous ledger hash: ${r.previousLedgerHash ?? 'unavailable'}`,
  ];
  if (r.expectedHash !== null) lines.push(`Expected hash: ${r.expectedHash}`);
  lines.push(`Comparison: ${r.comparison}`, ...r.notes.map((n) => `Note: ${n}`));
  return lines.join('\n');
}
