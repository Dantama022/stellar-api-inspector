import { xdr } from '@stellar/stellar-sdk';
import {
  formatPreviousLedgerHash,
  inspectPreviousLedgerHash,
} from '../src/services/ledger-previous-hash';
import { LEDGER_A, header, historyEntry } from './ledger-reference-fixtures';

describe('ledger previous hash inspector', () => {
  it('extracts the reference reported by Horizon and decoded by the SDK', () => {
    const r = inspectPreviousLedgerHash(LEDGER_A.header_xdr);
    const decoded = xdr.LedgerHeader.fromXDR(LEDGER_A.header_xdr, 'base64');
    expect(r.ledgerSequence).toBe(LEDGER_A.sequence);
    expect(r.previousLedgerHash).toBe(LEDGER_A.prev_hash);
    expect(r.previousLedgerHash).toBe(decoded.previousLedgerHash().toString('hex'));
    expect(r.referenceState).toBe('present');
    expect(r.comparison).toBe('not-requested');
  });

  it('accepts hexadecimal XDR and history entries', () => {
    const hex = Buffer.from(LEDGER_A.header_xdr, 'base64').toString('hex');
    expect(inspectPreviousLedgerHash(hex).previousLedgerHash).toBe(LEDGER_A.prev_hash);

    const entry = inspectPreviousLedgerHash(historyEntry(LEDGER_A.hash, LEDGER_A.header_xdr));
    expect(entry.xdrType).toBe('LedgerHeaderHistoryEntry');
    expect(entry.previousLedgerHash).toBe(LEDGER_A.prev_hash);
  });

  it('compares with an expected hash, ignoring case', () => {
    const match = inspectPreviousLedgerHash(LEDGER_A.header_xdr, LEDGER_A.prev_hash.toUpperCase());
    expect(match.comparison).toBe('match');
    expect(match.expectedHash).toBe(LEDGER_A.prev_hash);
    expect(inspectPreviousLedgerHash(LEDGER_A.header_xdr, 'ab'.repeat(32)).comparison).toBe(
      'mismatch',
    );
  });

  it('identifies an all-zero reference', () => {
    const r = inspectPreviousLedgerHash(header(1, '00'.repeat(32)));
    expect(r.referenceState).toBe('all-zero');
    expect(r.previousLedgerHash).toBe('00'.repeat(32));
  });

  it('rejects invalid expected hashes', () => {
    expect(() => inspectPreviousLedgerHash(LEDGER_A.header_xdr, 'zz'.repeat(32))).toThrow(
      /hexadecimal characters/,
    );
    expect(() => inspectPreviousLedgerHash(LEDGER_A.header_xdr, 'abcd')).toThrow(/received 4/);
    expect(() => inspectPreviousLedgerHash(LEDGER_A.header_xdr, '')).toThrow(/received 0/);
  });

  it('rejects empty, malformed and truncated XDR', () => {
    const truncated = Buffer.from(LEDGER_A.header_xdr, 'base64').subarray(0, 60);
    expect(() => inspectPreviousLedgerHash(' ')).toThrow(/empty/);
    expect(() => inspectPreviousLedgerHash('***')).toThrow(/not valid base64/);
    expect(() => inspectPreviousLedgerHash(truncated.toString('base64'))).toThrow(
      /could not be decoded/,
    );
  });

  it('formats a readable report', () => {
    const text = formatPreviousLedgerHash(
      inspectPreviousLedgerHash(LEDGER_A.header_xdr, LEDGER_A.prev_hash),
    );
    expect(text).toContain(`Previous ledger hash: ${LEDGER_A.prev_hash}`);
    expect(text).toContain('Comparison: match');
    expect(text).toContain('does not verify the hash chain');
  });
});
