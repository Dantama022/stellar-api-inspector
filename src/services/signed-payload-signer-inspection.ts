/**
 * ISSUE-334: Ed25519 signed-payload signer inspection and validation (read-only).
 *
 * Validates the P... strkey encoding and the SignerKeyEd25519SignedPayload XDR
 * structure (CAP-0040 payload bounds). Never evaluates weights, thresholds,
 * signatures, or private keys, and never executes or trusts payload bytes.
 */
import { StrKey, xdr } from '@stellar/stellar-sdk';

export const SIGNED_PAYLOAD_SIGNER_TYPE = 'ed25519_signed_payload';
/** XDR `opaque payload<64>` in SignerKeyEd25519SignedPayload. */
export const SIGNED_PAYLOAD_MAX_BYTES = 64;
/** Ed25519 public key (32 bytes) followed by a 4-byte big-endian payload length. */
const SIGNED_PAYLOAD_HEADER_BYTES = 36;

export interface SignedPayloadFinding {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
}

export interface SignedPayloadSignerReport {
  source:
    | { type: 'strkey' }
    | { type: 'account_response'; accountId: string | null; signerIndex: number };
  /** The original representation, preserved as provided. */
  encoded: {
    strkey: string;
    /** Raw XDR body of SignerKeyEd25519SignedPayload (hex), or null if undecodable. */
    rawHex: string | null;
    rawBase64: string | null;
    byteLength: number | null;
  };
  /** Values interpreted from the encoded body; null when not established. */
  decoded: {
    signerType: typeof SIGNED_PAYLOAD_SIGNER_TYPE | null;
    ed25519PublicKey: string | null;
    ed25519PublicKeyHex: string | null;
    payloadLength: number | null;
    payloadHex: string | null;
    payloadBase64: string | null;
    /** Readable text only when every character is printable; otherwise null. Data, not instructions. */
    payloadText: string | null;
    payloadIsPrintable: boolean;
  };
  validation: {
    valid: boolean;
    status: 'valid' | 'invalid' | 'error';
    findings: SignedPayloadFinding[];
  };
}

const PRINTABLE_TEXT = /^[\p{L}\p{N}\p{P}\p{S}\p{Zs}]+$/u;

function emptyReport(
  strkey: string,
  source: SignedPayloadSignerReport['source'],
  findings: SignedPayloadFinding[],
  status: SignedPayloadSignerReport['validation']['status'] = 'error',
): SignedPayloadSignerReport {
  return {
    source,
    encoded: { strkey, rawHex: null, rawBase64: null, byteLength: null },
    decoded: {
      signerType: null,
      ed25519PublicKey: null,
      ed25519PublicKeyHex: null,
      payloadLength: null,
      payloadHex: null,
      payloadBase64: null,
      payloadText: null,
      payloadIsPrintable: false,
    },
    validation: { valid: false, status, findings },
  };
}

/** Inspect a single signed-payload strkey (P...). */
export function inspectSignedPayloadStrkey(
  strkey: string,
  source: SignedPayloadSignerReport['source'] = { type: 'strkey' },
): SignedPayloadSignerReport {
  const input = (strkey ?? '').trim();
  const findings: SignedPayloadFinding[] = [];
  const error = (code: string, message: string) => findings.push({ severity: 'error', code, message });

  if (!input) {
    error('EMPTY_INPUT', 'No signed-payload signer supplied.');
    return emptyReport(input, source, findings);
  }
  if (!input.startsWith('P')) {
    const kind = /^[GXTMC]/.test(input) ? ' It is a different signer or account strkey type.' : '';
    error(
      'UNSUPPORTED_REPRESENTATION',
      `Input does not start with "P"; only ed25519 signed-payload signers (P...) are supported.${kind}`,
    );
    return emptyReport(input, source, findings);
  }

  let raw: Buffer;
  try {
    raw = Buffer.from(StrKey.decodeSignedPayload(input));
  } catch (e) {
    error(
      'INVALID_STRKEY',
      `Not a valid signed-payload strkey (base32, version byte, or checksum): ${e instanceof Error ? e.message : String(e)}`,
    );
    return emptyReport(input, source, findings);
  }

  const report = emptyReport(input, source, findings, 'valid');
  report.encoded.rawHex = raw.toString('hex');
  report.encoded.rawBase64 = raw.toString('base64');
  report.encoded.byteLength = raw.length;
  report.decoded.signerType = SIGNED_PAYLOAD_SIGNER_TYPE;

  if (raw.length < SIGNED_PAYLOAD_HEADER_BYTES) {
    error(
      'MALFORMED_PAYLOAD_ENCODING',
      `Encoded body is ${raw.length} bytes; at least ${SIGNED_PAYLOAD_HEADER_BYTES} bytes are required (32-byte Ed25519 key + 4-byte payload length).`,
    );
    return finalize(report);
  }

  const keyBytes = raw.subarray(0, 32);
  report.decoded.ed25519PublicKey = StrKey.encodeEd25519PublicKey(keyBytes);
  report.decoded.ed25519PublicKeyHex = keyBytes.toString('hex');

  const declaredLength = raw.readUInt32BE(32);
  report.decoded.payloadLength = declaredLength;
  if (declaredLength > SIGNED_PAYLOAD_MAX_BYTES) {
    error(
      'PAYLOAD_TOO_LONG',
      `Payload is ${declaredLength} bytes; the protocol limit is ${SIGNED_PAYLOAD_MAX_BYTES} bytes.`,
    );
    report.decoded.payloadLength = null;
    return finalize(report);
  }
  if (declaredLength === 0) {
    error('EMPTY_PAYLOAD', 'Payload is empty; a signed-payload signer requires at least 1 byte.');
  }

  const paddedLength = declaredLength + ((4 - (declaredLength % 4)) % 4);
  if (raw.length !== SIGNED_PAYLOAD_HEADER_BYTES + paddedLength) {
    error(
      'LENGTH_MISMATCH',
      `Encoded body is ${raw.length} bytes but the declared payload length ${declaredLength} requires ${SIGNED_PAYLOAD_HEADER_BYTES + paddedLength} bytes (including XDR padding).`,
    );
    return finalize(report);
  }

  const payload = raw.subarray(SIGNED_PAYLOAD_HEADER_BYTES, SIGNED_PAYLOAD_HEADER_BYTES + declaredLength);
  const padding = raw.subarray(SIGNED_PAYLOAD_HEADER_BYTES + declaredLength);
  if (padding.some((b) => b !== 0)) {
    error('NONZERO_PADDING', 'XDR padding bytes after the payload must be zero.');
  }

  // Structural check against the SDK's XDR definition, and exact re-encoding.
  try {
    const parsed = xdr.SignerKeyEd25519SignedPayload.fromXDR(raw);
    const reencoded = Buffer.from(parsed.toXDR('raw') as unknown as Uint8Array);
    if (!reencoded.equals(raw)) {
      error('INVALID_XDR', 'Body does not re-encode to identical bytes under the SignerKeyEd25519SignedPayload XDR definition.');
    }
  } catch (e) {
    error('INVALID_XDR', `Body is not valid SignerKeyEd25519SignedPayload XDR: ${e instanceof Error ? e.message : String(e)}`);
  }

  report.decoded.payloadHex = payload.toString('hex');
  report.decoded.payloadBase64 = payload.toString('base64');
  if (declaredLength > 0) {
    const text = payload.toString('utf8');
    const roundTrips = Buffer.from(text, 'utf8').equals(payload);
    if (roundTrips && PRINTABLE_TEXT.test(text)) {
      report.decoded.payloadText = text;
      report.decoded.payloadIsPrintable = true;
      findings.push({
        severity: 'info',
        code: 'PRINTABLE_PAYLOAD',
        message: 'Payload is printable text, shown for reading only. It is opaque signer data and is not executed or trusted.',
      });
    } else {
      findings.push({
        severity: 'info',
        code: 'BINARY_PAYLOAD',
        message: 'Payload contains non-printable or non-UTF-8 bytes; use the hex or base64 fields.',
      });
    }
  }

  return finalize(report);
}

function finalize(report: SignedPayloadSignerReport): SignedPayloadSignerReport {
  const hasError = report.validation.findings.some((f) => f.severity === 'error');
  report.validation.valid = !hasError;
  report.validation.status = hasError ? 'invalid' : 'valid';
  return report;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Inspect signed-payload signers from raw input text. Accepts a P... strkey,
 * a Horizon account response JSON object, a signer array, or a single signer object.
 * Always returns at least one report so that output stays machine-readable.
 */
export function inspectSignedPayloadSigners(input: string): SignedPayloadSignerReport[] {
  const text = (input ?? '').trim();
  if (!text) return [inspectSignedPayloadStrkey('')];
  if (!text.startsWith('{') && !text.startsWith('[')) return [inspectSignedPayloadStrkey(text)];

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return [
      emptyReport(text, { type: 'strkey' }, [
        { severity: 'error', code: 'INVALID_JSON', message: `Input is not valid JSON: ${(e as Error).message}` },
      ]),
    ];
  }

  let accountId: string | null = null;
  let entries: unknown[];
  if (Array.isArray(parsed)) {
    entries = parsed;
  } else if (isRecord(parsed) && Array.isArray(parsed.signers)) {
    accountId = typeof parsed.account_id === 'string' ? parsed.account_id : typeof parsed.id === 'string' ? parsed.id : null;
    entries = parsed.signers;
  } else if (isRecord(parsed)) {
    entries = [parsed];
  } else {
    entries = [];
  }

  const reports: SignedPayloadSignerReport[] = [];
  entries.forEach((entry, signerIndex) => {
    if (!isRecord(entry)) return;
    const key = typeof entry.key === 'string' ? entry.key : '';
    const isSignedPayload = entry.type === SIGNED_PAYLOAD_SIGNER_TYPE || key.startsWith('P');
    if (!isSignedPayload) return;
    const source = { type: 'account_response' as const, accountId, signerIndex };
    if (!key) {
      reports.push(
        emptyReport('', source, [
          { severity: 'error', code: 'MISSING_KEY', message: 'Signed-payload signer entry has no "key" field.' },
        ]),
      );
      return;
    }
    reports.push(inspectSignedPayloadStrkey(key, source));
  });

  if (reports.length === 0) {
    reports.push(
      emptyReport(text.slice(0, 80), { type: 'strkey' }, [
        {
          severity: 'error',
          code: 'NO_SIGNED_PAYLOAD_SIGNER',
          message: 'No signed-payload signer entries were found in the input.',
        },
      ]),
    );
  }
  return reports;
}
