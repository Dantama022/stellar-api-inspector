/**
 * Tests for the account public key fingerprint inspector (ISSUE-337).
 */

import { createHash } from 'crypto';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import {
  fingerprintPublicKey,
  inspectAccountPublicKeyFingerprints,
} from '../src/inspectors/account-public-key-fingerprint';

function expectedFingerprint(accountId: string): string {
  // Independent derivation: node's SHA-256 over the raw key bytes from the SDK.
  return createHash('sha256').update(Keypair.fromPublicKey(accountId).rawPublicKey()).digest('hex');
}

function flipLastCharacter(value: string): string {
  const last = value.charAt(value.length - 1);
  return value.slice(0, -1) + (last === 'A' ? 'B' : 'A');
}

const KEY_A = Keypair.random().publicKey();
const KEY_B = Keypair.random().publicKey();

describe('inspectAccountPublicKeyFingerprints', () => {
  it('returns an error when no identifiers are supplied', () => {
    const result = inspectAccountPublicKeyFingerprints([]);
    expect(result.report).toBeNull();
    expect(result.error).toMatch(/At least one account identifier/);
  });

  it('decodes a valid G-address into its raw public key bytes and canonical form', () => {
    const { report } = inspectAccountPublicKeyFingerprints([KEY_A]);
    const entry = report!.entries[0];
    expect(entry.valid).toBe(true);
    expect(entry.identifier).toBe(KEY_A);
    expect(entry.normalizedAccountId).toBe(KEY_A);
    expect(entry.publicKeyHex).toBe(
      Buffer.from(Keypair.fromPublicKey(KEY_A).rawPublicKey()).toString('hex'),
    );
    expect(entry.publicKeyHex).toHaveLength(64);
  });

  it('produces a SHA-256 fingerprint matching an independently computed digest', () => {
    const { report } = inspectAccountPublicKeyFingerprints([KEY_A, KEY_B]);
    expect(report!.entries[0].fingerprint).toBe(expectedFingerprint(KEY_A));
    expect(report!.entries[1].fingerprint).toBe(expectedFingerprint(KEY_B));
    expect(report!.fingerprintAlgorithm).toBe('sha256');
  });

  it('is deterministic across repeated executions', () => {
    const first = inspectAccountPublicKeyFingerprints([KEY_A]).report!.entries[0].fingerprint;
    for (let i = 0; i < 5; i++) {
      const again = inspectAccountPublicKeyFingerprints([KEY_A]).report!.entries[0].fingerprint;
      expect(again).toBe(first);
    }
    expect(fingerprintPublicKey(Keypair.fromPublicKey(KEY_A).rawPublicKey())).toBe(first);
  });

  it('gives different fingerprints for different public keys', () => {
    const { report } = inspectAccountPublicKeyFingerprints([KEY_A, KEY_B]);
    expect(report!.entries[0].fingerprint).not.toBe(report!.entries[1].fingerprint);
    expect(report!.summary.uniquePublicKeys).toBe(2);
    expect(report!.duplicateGroups).toHaveLength(0);
  });

  it('treats lowercase and whitespace-padded input as an equivalent encoding of the same key', () => {
    const { report } = inspectAccountPublicKeyFingerprints([KEY_A, `  ${KEY_A.toLowerCase()}\n`]);
    const [first, second] = report!.entries;
    expect(second.valid).toBe(true);
    expect(second.normalizedAccountId).toBe(KEY_A);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(second.diagnostic).toMatch(/Normalized from lowercase/);

    expect(report!.duplicateGroups).toHaveLength(1);
    expect(report!.duplicateGroups[0].matchKind).toBe('equivalent_encoding');
    expect(report!.duplicateGroups[0].encodings).toHaveLength(2);
  });

  it('identifies repeated identical identifiers as an exact encoded-string match', () => {
    const { report } = inspectAccountPublicKeyFingerprints([KEY_A, KEY_B, KEY_A, KEY_A]);
    expect(report!.summary.uniquePublicKeys).toBe(2);
    expect(report!.summary.duplicateGroupCount).toBe(1);
    const [group] = report!.duplicateGroups;
    expect(group.indexes).toEqual([1, 3, 4]);
    expect(group.matchKind).toBe('identical_encoding');
    expect(group.encodings).toEqual([KEY_A]);
    expect(group.fingerprint).toBe(expectedFingerprint(KEY_A));
  });

  it('reports malformed Base32 input with a length, prefix, or checksum diagnostic', () => {
    const badBase32 = 'G' + '1'.repeat(55);
    const { report } = inspectAccountPublicKeyFingerprints([badBase32]);
    const entry = report!.entries[0];
    expect(entry.valid).toBe(false);
    expect(entry.fingerprint).toBeNull();
    expect(entry.publicKeyHex).toBeNull();
    expect(entry.diagnostic).toMatch(/checksum or base32 encoding is invalid/);
  });

  it('rejects an identifier with an invalid checksum', () => {
    const corrupted = flipLastCharacter(KEY_A);
    const { report } = inspectAccountPublicKeyFingerprints([corrupted]);
    expect(report!.entries[0].valid).toBe(false);
    expect(report!.entries[0].diagnostic).toMatch(/checksum or base32 encoding is invalid/);
  });

  it('reports wrong length and wrong prefix diagnostics', () => {
    const { report } = inspectAccountPublicKeyFingerprints([
      KEY_A.slice(0, 40),
      'T' + KEY_A.slice(1),
    ]);
    expect(report!.entries[0].diagnostic).toMatch(/length is 40, expected 56/);
    expect(report!.entries[1].diagnostic).toMatch(/prefix is "T".*expected "G"/);
  });

  it('rejects contract and muxed identifiers as unsupported StrKey versions', () => {
    const contract = StrKey.encodeContract(Buffer.alloc(32, 3));
    const muxed = StrKey.encodeMed25519PublicKey(
      Buffer.concat([Buffer.alloc(32, 7), Buffer.from([0, 0, 0, 0, 0, 0, 0, 1])]),
    );
    const { report } = inspectAccountPublicKeyFingerprints([contract, muxed]);
    expect(report!.entries[0].valid).toBe(false);
    expect(report!.entries[0].diagnostic).toMatch(/Contract address \(C\.\.\.\)/);
    expect(report!.entries[1].valid).toBe(false);
    expect(report!.entries[1].diagnostic).toMatch(/Muxed account \(M\.\.\.\)/);
    expect(report!.entries[1].fingerprint).toBeNull();
  });

  it('rejects an empty identifier with an actionable message', () => {
    const { report } = inspectAccountPublicKeyFingerprints(['   ']);
    expect(report!.entries[0].valid).toBe(false);
    expect(report!.entries[0].diagnostic).toMatch(/Identifier is empty/);
  });

  it('rejects valid secret seeds without decoding or displaying the secret', () => {
    const seed = Keypair.random().secret();
    const { report } = inspectAccountPublicKeyFingerprints([seed]);
    const entry = report!.entries[0];
    expect(entry.valid).toBe(false);
    expect(entry.publicKeyHex).toBeNull();
    expect(entry.fingerprint).toBeNull();
    expect(entry.identifier).toBe('S[REDACTED]');
    expect(entry.diagnostic).toMatch(/secret seed/);
    expect(JSON.stringify(report)).not.toContain(seed);
    expect(JSON.stringify(report)).not.toContain(seed.slice(1));
  });

  it('redacts malformed S-prefixed values so a mistyped secret is never echoed', () => {
    const mistyped = 'S' + 'A'.repeat(20);
    const { report } = inspectAccountPublicKeyFingerprints([mistyped]);
    expect(report!.entries[0].valid).toBe(false);
    expect(report!.entries[0].identifier).toBe('S[REDACTED]');
    expect(JSON.stringify(report)).not.toContain(mistyped);
  });

  it('reports mixed valid and invalid batches per entry without aborting', () => {
    const seed = Keypair.random().secret();
    const { report } = inspectAccountPublicKeyFingerprints([KEY_A, 'bogus', seed, KEY_A]);
    expect(report!.summary).toEqual({
      total: 4,
      valid: 2,
      invalid: 2,
      uniquePublicKeys: 1,
      duplicateGroupCount: 1,
    });
    expect(report!.entries.map((entry) => entry.valid)).toEqual([true, false, false, true]);
    expect(report!.duplicateGroups[0].indexes).toEqual([1, 4]);
  });

  it('includes boundary statements about the fingerprint scope', () => {
    const { report } = inspectAccountPublicKeyFingerprints([KEY_A]);
    expect(report!.boundaries.join(' ')).toMatch(/SHA-256/);
    expect(report!.boundaries.join(' ')).toMatch(/Secret seeds/);
  });
});
