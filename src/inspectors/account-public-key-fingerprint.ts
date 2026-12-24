/**
 * ISSUE-337: Account Public Key Encoding and Identity Fingerprint Inspector
 *
 * Validates one or more Stellar account identifiers (G... Ed25519 public keys),
 * decodes them with the SDK's StrKey utilities, and derives a deterministic
 * identity fingerprint: the SHA-256 digest of the raw 32-byte public key.
 * Identifiers that decode to identical key bytes are grouped as duplicates.
 *
 * Secret seeds (S...) are rejected before any decoding and are never echoed.
 * This module is offline: it does not contact a network, check that the
 * account exists, or evaluate signers, weights, or authorization.
 */

import { createHash } from 'crypto';
import { StrKey } from '@stellar/stellar-sdk';

export const FINGERPRINT_ALGORITHM = 'sha256';

export type IdentityMatchKind = 'identical_encoding' | 'equivalent_encoding';

export interface AccountPublicKeyEntry {
  /** 1-based position in the supplied batch. */
  index: number;
  /**
   * Identifier as supplied, with surrounding whitespace removed. Secret-seed-like
   * inputs are replaced with a redacted marker and are never echoed.
   */
  identifier: string;
  valid: boolean;
  /** Canonical uppercase G... account ID, or null when invalid. */
  normalizedAccountId: string | null;
  /** Raw 32-byte Ed25519 public key as lowercase hex, or null when invalid. */
  publicKeyHex: string | null;
  /** SHA-256 of the raw public key bytes as lowercase hex, or null when invalid. */
  fingerprint: string | null;
  diagnostic: string;
}

export interface DuplicateIdentityGroup {
  fingerprint: string;
  normalizedAccountId: string;
  publicKeyHex: string;
  /** Batch positions of every entry that decodes to these key bytes. */
  indexes: number[];
  /** Distinct identifier strings within the group (after whitespace trimming). */
  encodings: string[];
  /**
   * identical_encoding: every member is the same string (exact encoded-string match).
   * equivalent_encoding: members decode to the same key but their strings differ.
   */
  matchKind: IdentityMatchKind;
}

export interface AccountPublicKeyFingerprintReport {
  fingerprintAlgorithm: typeof FINGERPRINT_ALGORITHM;
  fingerprintInput: 'ed25519-public-key-bytes';
  summary: {
    total: number;
    valid: number;
    invalid: number;
    uniquePublicKeys: number;
    duplicateGroupCount: number;
  };
  entries: AccountPublicKeyEntry[];
  /** Groups of two or more valid entries that decode to identical public key bytes. */
  duplicateGroups: DuplicateIdentityGroup[];
  boundaries: string[];
}

export interface AccountPublicKeyFingerprintResult {
  report: AccountPublicKeyFingerprintReport | null;
  error?: string;
}

const BOUNDARIES = [
  'The fingerprint is a SHA-256 digest of the 32 raw Ed25519 public key bytes. It identifies a key, not an account state, balance, or authorization.',
  'Only G... Ed25519 account IDs are accepted. Muxed (M...) and contract (C...) addresses are rejected rather than reduced to an underlying key.',
  'Input is trimmed and lowercase is normalized to canonical uppercase before StrKey validation. Checksums are still enforced.',
  'Validation is offline. A valid identifier does not prove that the account exists on any network.',
  'Secret seeds (S...) are rejected before decoding and are never displayed, logged, or included in JSON output.',
];

function redactSecretSeed(identifier: string): string {
  return `${identifier.charAt(0).toUpperCase()}[REDACTED]`;
}

function invalidEntry(
  index: number,
  identifier: string,
  diagnostic: string,
): AccountPublicKeyEntry {
  return {
    index,
    identifier,
    valid: false,
    normalizedAccountId: null,
    publicKeyHex: null,
    fingerprint: null,
    diagnostic,
  };
}

/** Lowercase-hex SHA-256 digest of the raw 32-byte Ed25519 public key. */
export function fingerprintPublicKey(publicKeyBytes: Uint8Array): string {
  return createHash(FINGERPRINT_ALGORITHM).update(publicKeyBytes).digest('hex');
}

function inspectIdentifier(rawIdentifier: string, index: number): AccountPublicKeyEntry {
  const identifier = rawIdentifier.trim();
  if (identifier.length === 0) {
    return invalidEntry(index, '', 'Identifier is empty. Supply a 56-character G... account ID.');
  }

  const candidate = identifier.toUpperCase();

  if (StrKey.isValidEd25519PublicKey(candidate)) {
    const publicKeyBytes = StrKey.decodeEd25519PublicKey(candidate);
    const normalizedNote =
      candidate === identifier ? '' : ' Normalized from lowercase input before validation.';
    return {
      index,
      identifier,
      valid: true,
      normalizedAccountId: candidate,
      publicKeyHex: Buffer.from(publicKeyBytes).toString('hex'),
      fingerprint: fingerprintPublicKey(publicKeyBytes),
      diagnostic: `Valid Ed25519 public key (G...).${normalizedNote}`,
    };
  }

  // Checked before any decode. An S-prefixed value is redacted even when malformed,
  // so a mistyped secret is never echoed back.
  if (StrKey.isValidEd25519SecretSeed(candidate)) {
    return invalidEntry(
      index,
      redactSecretSeed(identifier),
      'Rejected: value is a secret seed (S...), not a public key. Secret key material is never decoded or displayed. Supply the G... account ID instead; if this seed was exposed, rotate the key.',
    );
  }
  if (candidate.startsWith('S')) {
    return invalidEntry(
      index,
      redactSecretSeed(identifier),
      'Rejected: value starts with "S", the secret seed prefix, and is not a valid account ID. It is not decoded or displayed. Supply the G... account ID instead.',
    );
  }

  if (StrKey.isValidMed25519PublicKey(candidate)) {
    return invalidEntry(
      index,
      identifier,
      'Muxed account (M...) is not accepted. Its muxed ID makes it a different identifier from the underlying key. Supply the G... account ID instead.',
    );
  }

  if (StrKey.isValidContract(candidate)) {
    return invalidEntry(
      index,
      identifier,
      'Contract address (C...) is not an Ed25519 public key and cannot be fingerprinted as one. Supply a G... account ID.',
    );
  }

  let reason: string;
  if (candidate.length !== 56) {
    reason = `length is ${candidate.length}, expected 56 characters`;
  } else if (!candidate.startsWith('G')) {
    reason = `prefix is "${candidate.charAt(0)}" (unsupported StrKey version), expected "G"`;
  } else {
    reason = 'checksum or base32 encoding is invalid (check for copy or transcription errors)';
  }
  return invalidEntry(index, identifier, `Not a valid account ID: ${reason}.`);
}

function buildDuplicateGroups(entries: AccountPublicKeyEntry[]): DuplicateIdentityGroup[] {
  const byFingerprint = new Map<string, AccountPublicKeyEntry[]>();
  for (const entry of entries) {
    if (!entry.valid || entry.fingerprint === null) continue;
    byFingerprint.set(entry.fingerprint, [...(byFingerprint.get(entry.fingerprint) ?? []), entry]);
  }

  const groups: DuplicateIdentityGroup[] = [];
  for (const [fingerprint, members] of byFingerprint) {
    if (members.length < 2) continue;
    const encodings = [...new Set(members.map((member) => member.identifier))];
    groups.push({
      fingerprint,
      normalizedAccountId: members[0].normalizedAccountId as string,
      publicKeyHex: members[0].publicKeyHex as string,
      indexes: members.map((member) => member.index),
      encodings,
      matchKind: encodings.length === 1 ? 'identical_encoding' : 'equivalent_encoding',
    });
  }
  return groups;
}

/**
 * Fingerprints a batch of account identifiers. Invalid entries are reported
 * individually and do not stop the batch. Returns an error only when no
 * identifiers were supplied.
 */
export function inspectAccountPublicKeyFingerprints(
  identifiers: string[],
): AccountPublicKeyFingerprintResult {
  if (identifiers.length === 0) {
    return { report: null, error: 'At least one account identifier is required' };
  }

  const entries = identifiers.map((identifier, position) =>
    inspectIdentifier(identifier, position + 1),
  );
  const duplicateGroups = buildDuplicateGroups(entries);
  const valid = entries.filter((entry) => entry.valid).length;

  return {
    report: {
      fingerprintAlgorithm: FINGERPRINT_ALGORITHM,
      fingerprintInput: 'ed25519-public-key-bytes',
      summary: {
        total: entries.length,
        valid,
        invalid: entries.length - valid,
        uniquePublicKeys: new Set(entries.filter((e) => e.valid).map((e) => e.fingerprint)).size,
        duplicateGroupCount: duplicateGroups.length,
      },
      entries,
      duplicateGroups,
      boundaries: BOUNDARIES,
    },
  };
}
