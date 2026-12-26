/**
 * Shared decoding helpers for the ledger reference inspectors (ISSUE-343, ISSUE-345, ISSUE-346).
 */

import { hash, xdr } from '@stellar/stellar-sdk';

export interface DecodedLedgerHeader {
  /** XDR structure the input was decoded from. */
  xdrType: 'LedgerHeader' | 'LedgerHeaderHistoryEntry';
  ledgerSequence: number;
  ledgerVersion: number;
  previousLedgerHash: string;
  /** SHA-256 of the LedgerHeader XDR, computed with the Stellar SDK. */
  calculatedHash: string;
  /** Hash stored next to the header in a LedgerHeaderHistoryEntry, otherwise null. */
  recordedHash: string | null;
}

/** Decodes base64 or hexadecimal XDR text into bytes. Whitespace is ignored. */
export function decodeXdrText(input: string, label: string): Buffer {
  const text = input.replace(/\s+/g, '');
  if (text.length === 0) throw new Error(`${label} is empty.`);
  if (/^[0-9a-fA-F]+$/.test(text) && text.length % 2 === 0) return Buffer.from(text, 'hex');
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return Buffer.from(text, 'base64');
  throw new Error(`${label} is not valid base64 or hexadecimal XDR.`);
}

/** Validates a 32-byte hexadecimal hash and returns it in lowercase. */
export function normalizeHash(value: string, label: string): string {
  const text = value.trim();
  if (!/^[0-9a-fA-F]*$/.test(text)) {
    throw new Error(`${label} must contain only hexadecimal characters.`);
  }
  if (text.length !== 64) {
    throw new Error(
      `${label} must be 64 hexadecimal characters (32 bytes); received ${text.length}.`,
    );
  }
  return text.toLowerCase();
}

/** Decodes a LedgerHeader, or the header inside a LedgerHeaderHistoryEntry. */
export function decodeLedgerHeader(input: string, label = 'Ledger header XDR'): DecodedLedgerHeader {
  const bytes = decodeXdrText(input, label);

  let header: xdr.LedgerHeader;
  let xdrType: DecodedLedgerHeader['xdrType'] = 'LedgerHeader';
  let recordedHash: string | null = null;
  try {
    header = xdr.LedgerHeader.fromXDR(bytes);
  } catch (headerError) {
    try {
      const entry = xdr.LedgerHeaderHistoryEntry.fromXDR(bytes);
      header = entry.header();
      xdrType = 'LedgerHeaderHistoryEntry';
      recordedHash = entry.hash().toString('hex');
    } catch {
      const reason = headerError instanceof Error ? headerError.message : String(headerError);
      throw new Error(
        `${label} could not be decoded as LedgerHeader or LedgerHeaderHistoryEntry (malformed, truncated or unsupported): ${reason}`,
      );
    }
  }

  return {
    xdrType,
    ledgerSequence: header.ledgerSeq(),
    ledgerVersion: header.ledgerVersion(),
    previousLedgerHash: header.previousLedgerHash().toString('hex'),
    calculatedHash: hash(header.toXDR()).toString('hex'),
    recordedHash,
  };
}
