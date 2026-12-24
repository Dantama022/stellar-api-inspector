import { xdr } from '@stellar/stellar-sdk';
import { decodeTransactionEnvelope } from '../inspectors/decode';

/**
 * ISSUE-341: Stellar account sequence number encoding inspection (offline, read-only).
 *
 * Shows the exact decimal value, its 64-bit two's-complement hex form, and the XDR `int64` bytes
 * (big-endian, 8 bytes) of a sequence number. Values are handled as BigInt throughout; nothing is
 * converted through a floating-point number. Byte encoding is delegated to the SDK's XDR types.
 */

export const INT64_MIN = -(2n ** 63n);
export const INT64_MAX = 2n ** 63n - 1n;
const UINT64_MODULUS = 2n ** 64n;
const JS_MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export type SequenceNumberSource = 'input' | 'account-response' | 'transaction-envelope';

export interface SequenceNumberEncoding {
  source: SequenceNumberSource;
  /** Where the value was found, e.g. the JSON field or the envelope kind. */
  sourceDetail: string;
  /** Application-level integer as the SDK exposes it: a decimal string. */
  sdk: { type: 'decimal-string'; value: string };
  /** Raw XDR representation of the same value: a signed 64-bit `int64`. */
  xdr: {
    type: 'int64';
    byteLength: 8;
    byteOrder: 'big-endian';
    encoding: 'two-complement';
    bytesHex: string;
    bytesBase64: string;
    /** True when decoding the emitted bytes with the SDK yields the same decimal value. */
    roundTrip: boolean;
  };
  /** 64-bit two's-complement hex, always 0x followed by 16 digits. */
  hex: string;
  negative: boolean;
  /** True when the value is within Number.MIN_SAFE_INTEGER..MAX_SAFE_INTEGER; consumers must still use strings. */
  withinJsSafeInteger: boolean;
  warnings: string[];
}

export interface SequenceNumberInputs {
  /** Decimal or 0x-prefixed hexadecimal literal. */
  value?: string;
  /** Horizon account response JSON text, read from its `sequence` field. */
  accountJson?: string;
  /** Base64 TransactionEnvelope XDR, read from the transaction's sequence number. */
  envelopeXdr?: string;
}

/**
 * Parses a sequence number literal into a BigInt.
 *
 * - Decimal: optional leading `-`, then `0` or a digit string without leading zeros.
 * - Hexadecimal: `0x` followed by 1 to 16 digits, read as the 64-bit two's-complement bit pattern
 *   (so `0xffffffffffffffff` is -1). This matches the bytes printed for the value.
 *
 * Throws when the literal is malformed or outside the signed 64-bit range.
 */
export function parseSequenceNumber(input: string): bigint {
  if (typeof input !== 'string' || input.length === 0) {
    throw new Error('Sequence number is empty.');
  }

  if (/^0x/i.test(input)) {
    const digits = input.slice(2);
    if (!/^[0-9a-fA-F]+$/.test(digits)) {
      throw new Error(`Malformed hexadecimal sequence number "${input}": expected 0x followed by hex digits.`);
    }
    if (digits.length > 16) {
      throw new Error(
        `Hexadecimal sequence number "${input}" has ${digits.length} digits; a signed 64-bit value takes at most 16.`,
      );
    }
    const unsigned = BigInt(`0x${digits}`);
    return unsigned > INT64_MAX ? unsigned - UINT64_MODULUS : unsigned;
  }

  if (!/^-?(0|[1-9][0-9]*)$/.test(input)) {
    throw new Error(
      `Malformed decimal sequence number "${input}": expected an integer without leading zeros or separators.`,
    );
  }

  const value = BigInt(input);
  assertInt64Range(value, input);
  return value;
}

function assertInt64Range(value: bigint, label: string): void {
  if (value < INT64_MIN || value > INT64_MAX) {
    throw new Error(
      `Sequence number ${label} is outside the signed 64-bit range [${INT64_MIN}, ${INT64_MAX}].`,
    );
  }
}

/** Encodes a BigInt as an XDR int64 using the SDK's XDR type and returns the 8 bytes. */
function encodeInt64(value: bigint): Buffer {
  return Buffer.from(xdr.Int64.toXDR(value));
}

/** Decodes 8 XDR int64 bytes with the SDK and returns the decimal string. */
function decodeInt64(bytes: Buffer): string {
  return xdr.Int64.fromXDR(bytes).toString();
}

function buildEncoding(
  value: bigint,
  source: SequenceNumberSource,
  sourceDetail: string,
  warnings: string[],
): SequenceNumberEncoding {
  const bytes = encodeInt64(value);
  const decimal = value.toString();
  const negative = value < 0n;
  if (negative) {
    warnings.push(
      'Negative value: representable as int64, but not expected as an account sequence number on the ledger.',
    );
  }
  const withinJsSafeInteger = value >= -JS_MAX_SAFE && value <= JS_MAX_SAFE;
  if (!withinJsSafeInteger) {
    warnings.push(
      'Outside the JavaScript safe integer range: a Number would lose precision. Use the decimal string.',
    );
  }
  const unsigned = negative ? value + UINT64_MODULUS : value;
  return {
    source,
    sourceDetail,
    sdk: { type: 'decimal-string', value: decimal },
    xdr: {
      type: 'int64',
      byteLength: 8,
      byteOrder: 'big-endian',
      encoding: 'two-complement',
      bytesHex: bytes.toString('hex'),
      bytesBase64: bytes.toString('base64'),
      roundTrip: decodeInt64(bytes) === decimal,
    },
    hex: `0x${unsigned.toString(16).padStart(16, '0')}`,
    negative,
    withinJsSafeInteger,
    warnings,
  };
}

/**
 * Reads the `sequence` field of a Horizon account response. Horizon returns it as a decimal
 * string. A JSON number is accepted only when it is a safe integer, because JSON.parse cannot
 * preserve larger values.
 */
export function extractSequenceFromAccountResponse(json: string): {
  value: bigint;
  warnings: string[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('Account response is not valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Account response must be a JSON object.');
  }
  const raw = (parsed as Record<string, unknown>).sequence;
  if (raw === undefined) {
    throw new Error('Account response has no "sequence" field.');
  }
  if (typeof raw === 'string') {
    return { value: parseSequenceNumber(raw), warnings: [] };
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) {
    return {
      value: BigInt(raw),
      warnings: ['"sequence" is a JSON number; Horizon encodes it as a string.'],
    };
  }
  throw new Error(
    '"sequence" must be a decimal string. A JSON number cannot hold every 64-bit value without precision loss.',
  );
}

/**
 * Reads the sequence number of a base64 TransactionEnvelope. For a fee bump envelope, the source
 * account sequence is the inner transaction's sequence, which is what is returned.
 */
export function extractSequenceFromEnvelope(envelopeXdr: string): {
  value: bigint;
  sourceDetail: string;
} {
  const { decoded, error } = decodeTransactionEnvelope(envelopeXdr);
  if (!decoded) {
    throw new Error(error ?? 'Failed to decode transaction envelope XDR.');
  }
  const sourceDetail =
    decoded.type === 'fee_bump' ? 'fee-bump inner transaction sequence' : 'transaction sequence';
  return { value: parseSequenceNumber(decoded.sequenceNumber), sourceDetail };
}

/**
 * Inspects exactly one sequence number source. Supplying zero or several sources is an error.
 */
export function inspectSequenceNumber(inputs: SequenceNumberInputs): SequenceNumberEncoding {
  const provided = [inputs.value, inputs.accountJson, inputs.envelopeXdr].filter(
    (v) => v !== undefined,
  );
  if (provided.length !== 1) {
    throw new Error('Provide exactly one of: a sequence number, --account-json, or --envelope.');
  }

  if (inputs.value !== undefined) {
    const kind = /^0x/i.test(inputs.value) ? 'hexadecimal literal' : 'decimal literal';
    return buildEncoding(parseSequenceNumber(inputs.value), 'input', kind, []);
  }

  if (inputs.accountJson !== undefined) {
    const { value, warnings } = extractSequenceFromAccountResponse(inputs.accountJson);
    return buildEncoding(value, 'account-response', 'sequence', warnings);
  }

  const { value, sourceDetail } = extractSequenceFromEnvelope(inputs.envelopeXdr as string);
  return buildEncoding(value, 'transaction-envelope', sourceDetail, []);
}

export function formatSequenceNumberEncoding(r: SequenceNumberEncoding): string {
  const lines = [
    'Sequence Number Encoding',
    `Source:             ${r.source} (${r.sourceDetail})`,
    `SDK integer:        ${r.sdk.value}  [${r.sdk.type}, application-level]`,
    `Hex (64-bit):       ${r.hex}`,
    `XDR int64 bytes:    ${r.xdr.bytesHex.match(/../g)?.join(' ') ?? r.xdr.bytesHex}  [${r.xdr.byteOrder}, ${r.xdr.encoding}, raw XDR]`,
    `XDR base64:         ${r.xdr.bytesBase64}`,
    `Round-trip decode:  ${r.xdr.roundTrip ? 'ok' : 'MISMATCH'}`,
    `JS safe integer:    ${r.withinJsSafeInteger ? 'yes' : 'no'}`,
  ];
  if (r.warnings.length > 0) {
    lines.push('', 'Warnings:');
    for (const w of r.warnings) lines.push(`  - ${w}`);
  }
  return lines.join('\n');
}
