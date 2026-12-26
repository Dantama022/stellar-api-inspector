/** Helpers for decoding XDR text and classifying Stellar SDK decoding errors. */

export const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

/** Decodes base64 or hexadecimal XDR text into bytes. Whitespace is ignored. */
export function decodeXdrText(input: string, label: string): Buffer {
  const text = input.replace(/\s+/g, '');
  if (text.length === 0) throw new Error(`${label} is empty.`);
  if (/^[0-9a-fA-F]+$/.test(text) && text.length % 2 === 0) return Buffer.from(text, 'hex');
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return Buffer.from(text, 'base64');
  throw new Error(`${label} is not valid base64 or hexadecimal XDR.`);
}

/** Static decoding interface shared by the SDK's generated XDR classes. */
export interface XdrDecoder<T> {
  fromXDR(input: Buffer, format?: 'raw'): T;
}

/**
 * Name of an XDR enum member, or null when the installed SDK does not define the value.
 * The SDK typings omit fromXDR on enums, so callers pass the enum class untyped.
 */
export function enumMemberName(enumType: unknown, value: number): string | null {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  try {
    return (enumType as XdrDecoder<{ name: string }>).fromXDR(bytes).name;
  } catch {
    return null;
  }
}

export interface UnsupportedVariant {
  /** Enum name when the SDK reports one, or null for integer-switched unions. */
  enumName: string | null;
  value: number;
}

/**
 * Recognizes SDK errors raised for a discriminant it does not define. Implausible values are
 * treated as corrupt data, not as a newer protocol variant, and return null.
 */
export function unsupportedVariant(err: unknown): UnsupportedVariant | null {
  const match = /Bad union switch: (-?\d+)|unknown (\w+) member for value (-?\d+)/.exec(
    errorMessage(err),
  );
  if (!match) return null;
  const value = Number(match[1] ?? match[3]);
  return value >= 0 && value <= 255 ? { enumName: match[2] ?? null, value } : null;
}
