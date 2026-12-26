/**
 * ISSUE-345: Ledger header previous-ledger hash reference inspector.
 *
 * Extracts one header's previousLedgerHash field and optionally compares it with an expected
 * value. It does not verify a hash chain (see ledger-hash-chain).
 */

import { decodeLedgerHeader, normalizeHash } from './ledger-header-reference';

const ZERO_HASH = '0'.repeat(64);

export interface PreviousLedgerHashReport {
  xdrType: 'LedgerHeader' | 'LedgerHeaderHistoryEntry';
  ledgerSequence: number;
  ledgerVersion: number;
  previousLedgerHash: string;
  /** all-zero: the field is encoded but does not identify a preceding ledger. */
  referenceState: 'present' | 'all-zero';
  expectedHash: string | null;
  comparison: 'match' | 'mismatch' | 'not-requested';
  notes: string[];
}

export function inspectPreviousLedgerHash(
  headerXdr: string,
  expectedHash?: string,
): PreviousLedgerHashReport {
  const expected =
    expectedHash === undefined
      ? null
      : normalizeHash(expectedHash, 'Expected previous-ledger hash');
  const header = decodeLedgerHeader(headerXdr);

  const referenceState = header.previousLedgerHash === ZERO_HASH ? 'all-zero' : 'present';
  const notes = [
    'Field-level check only: it does not verify the hash chain, ledger authenticity or network consensus.',
  ];
  if (referenceState === 'all-zero') {
    notes.push('The encoded reference is all zeros and does not identify a preceding ledger.');
  }

  return {
    xdrType: header.xdrType,
    ledgerSequence: header.ledgerSequence,
    ledgerVersion: header.ledgerVersion,
    previousLedgerHash: header.previousLedgerHash,
    referenceState,
    expectedHash: expected,
    comparison:
      expected === null
        ? 'not-requested'
        : expected === header.previousLedgerHash
          ? 'match'
          : 'mismatch',
    notes,
  };
}

export function formatPreviousLedgerHash(r: PreviousLedgerHashReport): string {
  const lines = [
    'Ledger Header Previous Ledger Hash',
    `XDR type: ${r.xdrType}`,
    `Ledger sequence: ${r.ledgerSequence}`,
    `Protocol version: ${r.ledgerVersion}`,
    `Previous ledger hash: ${r.previousLedgerHash}`,
    `Reference state: ${r.referenceState}`,
  ];
  if (r.expectedHash !== null) lines.push(`Expected hash: ${r.expectedHash}`);
  lines.push(`Comparison: ${r.comparison}`, ...r.notes.map((n) => `Note: ${n}`));
  return lines.join('\n');
}
