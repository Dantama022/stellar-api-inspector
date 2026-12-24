/**
 * ISSUE-330: Account signer key type and weight inspector.
 *
 * Classifies each signer on a Stellar account (Ed25519 public key, pre-authorized
 * transaction hash, hash-X, signed payload), reports its encoded key and weight, and
 * decodes the supported representations into metadata. Read-only.
 *
 * Scope limits:
 * - No threshold, quorum, or signer-change analysis (see signer-threshold-audit and
 *   sep30-quorum-audit).
 * - Pre-authorized and hash-X values are shown as hex and are never reversed or matched
 *   against any transaction or preimage.
 * - No secret key material is requested, parsed, displayed, or logged.
 *
 * Live (Horizon) and offline (saved account response) inspection share one parser, so
 * equivalent account data produces the same signer entries.
 */

import { Horizon, StrKey } from '@stellar/stellar-sdk';
import { normalizeHorizonUrl } from '../utils/urls';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SignerKeyType =
  | 'ed25519_public_key'
  | 'preauth_tx'
  | 'sha256_hash'
  | 'ed25519_signed_payload'
  | 'unknown';

/**
 * decoded:   the declared type and the encoded key agree and the key was decoded.
 * unknown:   the declared type is not one this tool classifies; the key is reported as-is.
 * malformed: the declared type is recognised but the encoded key is invalid for it.
 */
export type SignerStatus = 'decoded' | 'unknown' | 'malformed';

export type DecodedSignerMetadata =
  | { kind: 'ed25519_public_key'; publicKey: string }
  | { kind: 'preauth_tx'; hashHex: string }
  | { kind: 'sha256_hash'; hashHex: string }
  | {
      kind: 'ed25519_signed_payload';
      publicKey: string;
      payloadHex: string;
      payloadLength: number;
    };

export interface SignerEntry {
  /** Position in the account response's signers array */
  index: number;
  /** Type string exactly as reported by Horizon, or null when absent */
  declaredType: string | null;
  /** Classified key type */
  keyType: SignerKeyType;
  /** Key exactly as reported by Horizon, or null when absent */
  encodedKey: string | null;
  /** Signer weight, or null when missing or invalid */
  weight: number | null;
  /** Sponsoring account, when Horizon reports one */
  sponsor: string | null;
  status: SignerStatus;
  decoded: DecodedSignerMetadata | null;
  issues: string[];
}

export type SignerDiagnosticSeverity = 'error' | 'warning' | 'info';

export interface SignerDiagnostic {
  code: string;
  severity: SignerDiagnosticSeverity;
  message: string;
}

export type SignerReportStatus = 'ok' | 'warning' | 'error' | 'inconclusive';

export interface SignerInspectionReport {
  accountId: string;
  source: 'horizon' | 'file';
  horizonUrl: string | null;
  generatedAt: string;
  status: SignerReportStatus;
  signerCount: number;
  countsByKeyType: Record<SignerKeyType, number>;
  signers: SignerEntry[];
  diagnostics: SignerDiagnostic[];
  scopeNote: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Signer weights are unsigned 32-bit integers in the ledger format. */
const UINT32_MAX = 4294967295;

/** Strkey version byte for signed payload signers (15 << 3, which encodes to a leading 'P'). */
const SIGNED_PAYLOAD_VERSION_BYTE = 15 << 3;
/** Signed payload extra data is between 1 and 64 bytes. */
const SIGNED_PAYLOAD_MAX_LENGTH = 64;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const KEY_TYPES: readonly SignerKeyType[] = [
  'ed25519_public_key',
  'preauth_tx',
  'sha256_hash',
  'ed25519_signed_payload',
  'unknown',
];

const SCOPE_NOTE =
  'Signer keys and weights come from the supplied or live account response. Hash-based signers (pre-authorized transaction and hash-X) are shown as the hash value only; the transaction or preimage they commit to cannot be recovered from the hash and is not checked. Weights are shown as configured and are not evaluated against account thresholds.';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates a Stellar account ID (G-address). */
export function isValidAccountId(accountId: string): boolean {
  return StrKey.isValidEd25519PublicKey(accountId);
}

function emptyCounts(): Record<SignerKeyType, number> {
  return Object.fromEntries(KEY_TYPES.map((t) => [t, 0])) as Record<SignerKeyType, number>;
}

/** RFC 4648 base32 decode without padding. Returns null on any character outside the alphabet. */
function base32Decode(input: string): Uint8Array | null {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of input) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) return null;
    buffer = ((buffer << 5) | idx) & 0xffffff;
    bits += 5;
    if (bits >= 8) {
      out.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

/** CRC-16/XMODEM, as used by Stellar strkey checksums. Exported for tests. */
export function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    let code = (crc >>> 8) & 0xff;
    code ^= byte;
    code ^= code >>> 4;
    crc = (crc << 8) & 0xffff;
    crc ^= (code << 12) & 0xffff;
    crc ^= (code << 5) & 0xffff;
    crc ^= code & 0xffff;
  }
  return crc;
}

/**
 * Decodes a signed payload signer key (strkey 'P...'). The payload is an Ed25519 public
 * key followed by length-prefixed, zero-padded extra data. Returns null when the strkey
 * is malformed, the checksum fails, or the layout is invalid. No secret material is involved.
 */
export function decodeSignedPayloadKey(
  key: string,
): { publicKey: string; payloadHex: string; payloadLength: number } | null {
  if (!/^P[A-Z2-7]+$/.test(key)) return null;
  const raw = base32Decode(key);
  // version (1) + public key (32) + length (4) + checksum (2) is the minimum.
  if (!raw || raw.length < 1 + 32 + 4 + 2) return null;

  const body = raw.subarray(0, raw.length - 2);
  const checksum = raw[raw.length - 2] | (raw[raw.length - 1] << 8);
  if (crc16Xmodem(body) !== checksum) return null;
  if (body[0] !== SIGNED_PAYLOAD_VERSION_BYTE) return null;

  const publicKeyBytes = body.subarray(1, 33);
  const payloadLength = ((body[33] << 24) | (body[34] << 16) | (body[35] << 8) | body[36]) >>> 0;
  if (payloadLength < 1 || payloadLength > SIGNED_PAYLOAD_MAX_LENGTH) return null;

  const padded = body.subarray(37);
  const paddedLength = (payloadLength + 3) & ~3;
  if (padded.length !== paddedLength) return null;
  // Padding bytes must be zero.
  for (let i = payloadLength; i < paddedLength; i++) {
    if (padded[i] !== 0) return null;
  }

  return {
    publicKey: StrKey.encodeEd25519PublicKey(Buffer.from(publicKeyBytes)),
    payloadHex: Buffer.from(padded.subarray(0, payloadLength)).toString('hex'),
    payloadLength,
  };
}

const HASH_HEX_PATTERN = /^[0-9a-fA-F]{64}$/;

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

function classifyDeclaredType(declared: string): SignerKeyType {
  switch (declared) {
    case 'ed25519_public_key':
    case 'preauth_tx':
    case 'sha256_hash':
    case 'ed25519_signed_payload':
      return declared;
    default:
      return 'unknown';
  }
}

function parseWeight(value: unknown, issues: string[]): number | null {
  if (value === undefined) {
    issues.push('weight is missing.');
    return null;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > UINT32_MAX) {
    issues.push(`weight is malformed: ${JSON.stringify(value)}`);
    return null;
  }
  return value;
}

/** Classifies one raw signer entry. Never throws; problems are recorded in `issues`. */
export function classifySigner(raw: unknown, index: number): SignerEntry {
  const issues: string[] = [];

  if (!isRecord(raw)) {
    return {
      index,
      declaredType: null,
      keyType: 'unknown',
      encodedKey: null,
      weight: null,
      sponsor: null,
      status: 'malformed',
      decoded: null,
      issues: ['signer entry is not an object.'],
    };
  }

  const declaredType = typeof raw.type === 'string' ? raw.type : null;
  if (declaredType === null) issues.push('type is missing or not a string.');

  const encodedKey = typeof raw.key === 'string' ? raw.key : null;
  if (encodedKey === null) issues.push('key is missing or not a string.');

  const sponsor = typeof raw.sponsor === 'string' ? raw.sponsor : null;
  const weight = parseWeight(raw.weight, issues);

  const keyType: SignerKeyType = declaredType === null ? 'unknown' : classifyDeclaredType(declaredType);
  let status: SignerStatus;
  let decoded: DecodedSignerMetadata | null = null;

  if (declaredType === null) {
    status = 'malformed';
  } else if (keyType === 'unknown') {
    // Unsupported representations are reported as-is and do not fail the inspection.
    status = 'unknown';
    issues.push(`signer type "${declaredType}" is not supported by this inspector; key reported as-is.`);
  } else if (encodedKey === null) {
    status = 'malformed';
  } else {
    switch (keyType) {
      case 'ed25519_public_key':
        if (StrKey.isValidEd25519PublicKey(encodedKey)) {
          decoded = { kind: 'ed25519_public_key', publicKey: encodedKey };
        } else {
          issues.push('key is not a valid Ed25519 public key (G...) for this signer type.');
        }
        break;
      case 'preauth_tx':
        if (HASH_HEX_PATTERN.test(encodedKey)) {
          decoded = { kind: 'preauth_tx', hashHex: encodedKey.toLowerCase() };
        } else {
          issues.push('key is not a 32-byte hex hash for this signer type.');
        }
        break;
      case 'sha256_hash':
        if (HASH_HEX_PATTERN.test(encodedKey)) {
          decoded = { kind: 'sha256_hash', hashHex: encodedKey.toLowerCase() };
        } else {
          issues.push('key is not a 32-byte hex hash for this signer type.');
        }
        break;
      case 'ed25519_signed_payload': {
        const payload = decodeSignedPayloadKey(encodedKey);
        if (payload) {
          decoded = { kind: 'ed25519_signed_payload', ...payload };
        } else {
          issues.push('key is not a valid signed payload strkey (P...) for this signer type.');
        }
        break;
      }
    }
    status = decoded ? 'decoded' : 'malformed';
  }

  return { index, declaredType, keyType, encodedKey, weight, sponsor, status, decoded, issues };
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

/**
 * Loads an account through the Horizon SDK and returns the fields used by this inspector.
 * Signers are read defensively: they are not declared identically on every SDK response type.
 */
export async function fetchAccountSignerResponse(
  horizonUrl: string,
  accountId: string,
): Promise<{ id: string; signers: unknown }> {
  const server = new Horizon.Server(normalizeHorizonUrl(horizonUrl));
  const account = await server.loadAccount(accountId);
  const fields = account as unknown as Record<string, unknown>;
  return { id: account.id, signers: fields.signers };
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export function buildSignerInspectionReport(input: {
  accountId: string;
  source: 'horizon' | 'file';
  horizonUrl: string | null;
  current: unknown;
  currentError?: string;
}): SignerInspectionReport {
  const diagnostics: SignerDiagnostic[] = [];

  const finish = (status: SignerReportStatus, signers: SignerEntry[]): SignerInspectionReport => {
    const countsByKeyType = emptyCounts();
    for (const s of signers) {
      countsByKeyType[s.keyType] += 1;
    }
    return {
      accountId: input.accountId,
      source: input.source,
      horizonUrl: input.horizonUrl,
      generatedAt: new Date().toISOString(),
      status,
      signerCount: signers.length,
      countsByKeyType,
      signers,
      diagnostics,
      scopeNote: SCOPE_NOTE,
    };
  };

  if (input.currentError !== undefined) {
    diagnostics.push({
      code: 'account_unavailable',
      severity: 'error',
      message: `Account could not be loaded: ${input.currentError}`,
    });
    return finish('inconclusive', []);
  }

  if (!isRecord(input.current)) {
    diagnostics.push({
      code: 'account_response_invalid',
      severity: 'error',
      message: 'Account response is not a JSON object; no signers can be read.',
    });
    return finish('inconclusive', []);
  }

  if (typeof input.current.id === 'string' && input.current.id !== input.accountId) {
    diagnostics.push({
      code: 'account_mismatch',
      severity: 'error',
      message: `Account response describes ${input.current.id}, not ${input.accountId}.`,
    });
  }

  if (!Array.isArray(input.current.signers)) {
    diagnostics.push({
      code: 'signers_missing',
      severity: 'error',
      message: 'Account response has no signers array; no signers can be read.',
    });
    return finish('inconclusive', []);
  }

  const signers = input.current.signers.map((raw, index) => classifySigner(raw, index));

  for (const s of signers) {
    if (s.status === 'malformed') {
      diagnostics.push({
        code: 'signer_malformed',
        severity: 'error',
        message: `Signer #${s.index}: ${s.issues.join(' ')}`,
      });
    } else if (s.status === 'unknown') {
      diagnostics.push({
        code: 'signer_unknown_type',
        severity: 'warning',
        message: `Signer #${s.index}: ${s.issues.join(' ')}`,
      });
    }
  }

  if (signers.length === 0) {
    diagnostics.push({
      code: 'no_signers',
      severity: 'info',
      message: 'Account response lists no signers.',
    });
  }

  const hasError = diagnostics.some((d) => d.severity === 'error');
  const hasWarning = diagnostics.some((d) => d.severity === 'warning');
  const status: SignerReportStatus = hasError ? 'error' : hasWarning ? 'warning' : 'ok';
  return finish(status, signers);
}
