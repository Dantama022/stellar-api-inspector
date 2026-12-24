/**
 * Tests for the ISSUE-330 account signer key type and weight inspector.
 * Pure logic only — no network calls.
 */

import { Keypair, StrKey } from '@stellar/stellar-sdk';
import {
  buildSignerInspectionReport,
  classifySigner,
  crc16Xmodem,
  decodeSignedPayloadKey,
} from '../src/services/account-signer-inspection';
import { formatSignerInspectionReport } from '../src/output/account-signer-inspection-report';

const ACCOUNT = Keypair.random().publicKey();
const SIGNER_A = Keypair.random().publicKey();
const HASH = 'a'.repeat(64);
const PREAUTH = 'B'.repeat(64);

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Test-only strkey encoder for signed payload signers (version byte 15 << 3). */
function encodeSignedPayload(publicKey: string, payload: Buffer): string {
  const pub = Buffer.from(StrKey.decodeEd25519PublicKey(publicKey));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length);
  const padding = Buffer.alloc((4 - (payload.length % 4)) % 4);
  const body = Buffer.concat([Buffer.from([15 << 3]), pub, len, payload, padding]);
  const crc = crc16Xmodem(body);
  const raw = Buffer.concat([body, Buffer.from([crc & 0xff, (crc >> 8) & 0xff])]);

  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of raw) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31];
  return out;
}

function rawSigner(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { key: SIGNER_A, type: 'ed25519_public_key', weight: 1, ...overrides };
}

describe('crc16Xmodem', () => {
  it('matches the CRC-16/XMODEM check value', () => {
    expect(crc16Xmodem(Buffer.from('123456789', 'ascii'))).toBe(0x31c3);
  });
});

describe('classifySigner', () => {
  it('classifies and decodes an Ed25519 public key signer, agreeing with the SDK', () => {
    const s = classifySigner(rawSigner({ weight: 5 }), 0);
    expect(s.keyType).toBe('ed25519_public_key');
    expect(s.status).toBe('decoded');
    expect(s.weight).toBe(5);
    expect(s.decoded).toEqual({ kind: 'ed25519_public_key', publicKey: SIGNER_A });
    expect(StrKey.isValidEd25519PublicKey(SIGNER_A)).toBe(true);
    expect(s.issues).toEqual([]);
  });

  it('rejects a G-key declared as a hash type', () => {
    const s = classifySigner(rawSigner({ type: 'sha256_hash' }), 0);
    expect(s.keyType).toBe('sha256_hash');
    expect(s.status).toBe('malformed');
    expect(s.decoded).toBeNull();
  });

  it('identifies pre-authorized transaction hashes without reversing them', () => {
    const s = classifySigner({ key: PREAUTH, type: 'preauth_tx', weight: 2 }, 1);
    expect(s.keyType).toBe('preauth_tx');
    expect(s.status).toBe('decoded');
    expect(s.decoded).toEqual({ kind: 'preauth_tx', hashHex: PREAUTH.toLowerCase() });
  });

  it('identifies hash-X signers without reversing them', () => {
    const s = classifySigner({ key: HASH, type: 'sha256_hash', weight: 3 }, 2);
    expect(s.keyType).toBe('sha256_hash');
    expect(s.status).toBe('decoded');
    expect(s.decoded).toEqual({ kind: 'sha256_hash', hashHex: HASH });
  });

  it('flags hash signers whose key is not 32-byte hex', () => {
    const s = classifySigner({ key: 'abcd', type: 'preauth_tx', weight: 1 }, 0);
    expect(s.status).toBe('malformed');
    expect(s.issues.join(' ')).toMatch(/32-byte hex/);
  });

  it('decodes signed payload signers', () => {
    const payload = Buffer.from('hello!', 'utf8'); // 6 bytes, padded to 8 in the encoding
    const key = encodeSignedPayload(SIGNER_A, payload);
    expect(key.startsWith('P')).toBe(true);

    const s = classifySigner({ key, type: 'ed25519_signed_payload', weight: 4 }, 0);
    expect(s.keyType).toBe('ed25519_signed_payload');
    expect(s.status).toBe('decoded');
    expect(s.decoded).toEqual({
      kind: 'ed25519_signed_payload',
      publicKey: SIGNER_A,
      payloadHex: payload.toString('hex'),
      payloadLength: 6,
    });
  });

  it('decodes a 4-byte-aligned signed payload with no padding', () => {
    const payload = Buffer.from([1, 2, 3, 4]);
    expect(decodeSignedPayloadKey(encodeSignedPayload(SIGNER_A, payload))).toEqual({
      publicKey: SIGNER_A,
      payloadHex: '01020304',
      payloadLength: 4,
    });
  });

  it('rejects signed payload keys with a corrupted checksum', () => {
    const key = encodeSignedPayload(SIGNER_A, Buffer.from([9, 9, 9, 9]));
    // Change a character inside the public key region so the decoded bytes actually differ.
    const replacement = key[10] === 'A' ? 'B' : 'A';
    const corrupted = key.slice(0, 10) + replacement + key.slice(11);
    const s = classifySigner({ key: corrupted, type: 'ed25519_signed_payload', weight: 1 }, 0);
    expect(s.status).toBe('malformed');
    expect(decodeSignedPayloadKey(corrupted)).toBeNull();
  });

  it('reports unknown signer types without failing the entry', () => {
    const s = classifySigner({ key: 'XYZ', type: 'future_type', weight: 7 }, 3);
    expect(s.keyType).toBe('unknown');
    expect(s.status).toBe('unknown');
    expect(s.encodedKey).toBe('XYZ');
    expect(s.weight).toBe(7);
    expect(s.decoded).toBeNull();
  });

  it('reports missing or invalid weights', () => {
    const missing = classifySigner({ key: SIGNER_A, type: 'ed25519_public_key' }, 0);
    expect(missing.weight).toBeNull();
    expect(missing.issues).toContain('weight is missing.');

    const negative = classifySigner(rawSigner({ weight: -1 }), 0);
    expect(negative.weight).toBeNull();
    expect(negative.status).toBe('decoded');
    expect(negative.issues.join(' ')).toMatch(/weight is malformed/);
  });

  it('treats a non-object entry as malformed', () => {
    const s = classifySigner('oops', 0);
    expect(s.status).toBe('malformed');
    expect(s.keyType).toBe('unknown');
  });
});

describe('buildSignerInspectionReport', () => {
  it('summarises a mixed account and counts each key type', () => {
    const payloadKey = encodeSignedPayload(SIGNER_A, Buffer.from([1, 2, 3, 4]));
    const report = buildSignerInspectionReport({
      accountId: ACCOUNT,
      source: 'file',
      horizonUrl: null,
      current: {
        id: ACCOUNT,
        signers: [
          rawSigner({ weight: 1 }),
          { key: PREAUTH, type: 'preauth_tx', weight: 2 },
          { key: HASH, type: 'sha256_hash', weight: 3 },
          { key: payloadKey, type: 'ed25519_signed_payload', weight: 4 },
          { key: 'zzz', type: 'future_type', weight: 5 },
        ],
      },
    });
    expect(report.signerCount).toBe(5);
    expect(report.countsByKeyType).toEqual({
      ed25519_public_key: 1,
      preauth_tx: 1,
      sha256_hash: 1,
      ed25519_signed_payload: 1,
      unknown: 1,
    });
    expect(report.status).toBe('warning');
    expect(report.diagnostics.map((d) => d.code)).toEqual(['signer_unknown_type']);
  });

  it('is an error when a signer key is malformed, but still lists other signers', () => {
    const report = buildSignerInspectionReport({
      accountId: ACCOUNT,
      source: 'file',
      horizonUrl: null,
      current: { id: ACCOUNT, signers: [rawSigner(), { key: 'bad', type: 'ed25519_public_key', weight: 1 }] },
    });
    expect(report.status).toBe('error');
    expect(report.signers.map((s) => s.status)).toEqual(['decoded', 'malformed']);
    expect(report.diagnostics.map((d) => d.code)).toEqual(['signer_malformed']);
  });

  it('is inconclusive when the account could not be loaded', () => {
    const report = buildSignerInspectionReport({
      accountId: ACCOUNT,
      source: 'horizon',
      horizonUrl: 'https://example.invalid',
      current: null,
      currentError: 'network down',
    });
    expect(report.status).toBe('inconclusive');
    expect(report.signers).toEqual([]);
    expect(report.diagnostics[0].code).toBe('account_unavailable');
  });

  it('is inconclusive when the signers array is missing', () => {
    const report = buildSignerInspectionReport({
      accountId: ACCOUNT,
      source: 'file',
      horizonUrl: null,
      current: { id: ACCOUNT },
    });
    expect(report.status).toBe('inconclusive');
    expect(report.diagnostics.map((d) => d.code)).toEqual(['signers_missing']);
  });

  it('flags a response that describes a different account', () => {
    const report = buildSignerInspectionReport({
      accountId: ACCOUNT,
      source: 'file',
      horizonUrl: null,
      current: { id: SIGNER_A, signers: [rawSigner()] },
    });
    expect(report.diagnostics.map((d) => d.code)).toContain('account_mismatch');
    expect(report.status).toBe('error');
  });

  it('produces the same signer entries for equivalent online and offline data', () => {
    const data = { id: ACCOUNT, signers: [rawSigner({ weight: 9 }), { key: HASH, type: 'sha256_hash', weight: 1 }] };
    const offline = buildSignerInspectionReport({
      accountId: ACCOUNT,
      source: 'file',
      horizonUrl: null,
      current: JSON.parse(JSON.stringify(data)),
    });
    const online = buildSignerInspectionReport({
      accountId: ACCOUNT,
      source: 'horizon',
      horizonUrl: 'https://horizon.example',
      current: { id: data.id, signers: data.signers },
    });
    expect(offline.signers).toEqual(online.signers);
    expect(offline.countsByKeyType).toEqual(online.countsByKeyType);
    expect(offline.status).toBe(online.status);
  });
});

describe('formatSignerInspectionReport', () => {
  it('renders key types, encoded keys and weights', () => {
    const report = buildSignerInspectionReport({
      accountId: ACCOUNT,
      source: 'file',
      horizonUrl: null,
      current: { id: ACCOUNT, signers: [rawSigner({ weight: 6 }), { key: 'unknown-key', type: 'future', weight: 2 }] },
    });
    const text = formatSignerInspectionReport(report);
    expect(text).toContain('ed25519_public_key');
    expect(text).toContain(SIGNER_A);
    expect(text).toContain('unknown (future)');
    expect(text).toContain('unknown-key');
    expect(text).toContain('Signers by Key Type');
  });
});
