import { StrKey } from '@stellar/stellar-sdk';

export interface StrKeyInspection {
  input: string;
  valid: boolean;
  sensitive: boolean;
  type?: string;
  versionPrefix?: string;
  payloadLength?: number;
  payloadHex?: string;
  error?: string;
}

interface Kind {
  type: string;
  len: number;
  decode: (s: string) => Buffer | Uint8Array;
}

const KINDS: Record<string, Kind> = {
  G: { type: 'account public key (ed25519)', len: 32, decode: (s) => StrKey.decodeEd25519PublicKey(s) },
  M: { type: 'muxed account', len: 40, decode: (s) => StrKey.decodeMed25519PublicKey(s) },
  T: { type: 'pre-auth transaction hash', len: 32, decode: (s) => StrKey.decodePreAuthTx(s) },
  X: { type: 'sha256 hash signer', len: 32, decode: (s) => StrKey.decodeSha256Hash(s) },
  P: { type: 'signed payload', len: -1, decode: (s) => StrKey.decodeSignedPayload(s) },
  C: { type: 'contract ID', len: 32, decode: (s) => StrKey.decodeContract(s) },
  B: { type: 'claimable balance', len: 33, decode: (s) => StrKey.decodeClaimableBalance(s) },
  L: { type: 'liquidity pool ID', len: 32, decode: (s) => StrKey.decodeLiquidityPool(s) },
};

export function inspectStrKey(raw: string): StrKeyInspection {
  const input = raw.trim();
  const first = input.charAt(0);
  if (first === 'S' && /^S[A-Z2-7]+$/.test(input)) {
    // Secret seed: never decode, never echo.
    return {
      input: '[REDACTED]',
      valid: false,
      sensitive: true,
      type: 'secret seed',
      error: 'Secret seed detected; unsupported sensitive input. It was not decoded.',
    };
  }
  const kind = KINDS[first];
  if (!kind) {
    return { input, valid: false, sensitive: false, error: 'Unrecognized or unsupported StrKey version prefix.' };
  }
  if (!/^[A-Z2-7]+$/.test(input)) {
    return { input, valid: false, sensitive: false, type: kind.type, versionPrefix: first, error: 'Malformed base32: invalid characters.' };
  }
  try {
    const payload = Buffer.from(kind.decode(input));
    if (kind.len >= 0 && payload.length !== kind.len) {
      return { input, valid: false, sensitive: false, type: kind.type, versionPrefix: first, payloadLength: payload.length, error: `Invalid payload length ${payload.length}, expected ${kind.len}.` };
    }
    return { input, valid: true, sensitive: false, type: kind.type, versionPrefix: first, payloadLength: payload.length, payloadHex: payload.toString('hex') };
  } catch (e) {
    return { input, valid: false, sensitive: false, type: kind.type, versionPrefix: first, error: `Decode failed (bad checksum, version byte or length): ${e instanceof Error ? e.message : String(e)}` };
  }
}

export function inspectStrKeys(values: string[]): StrKeyInspection[] {
  return values.map(inspectStrKey);
}

export function formatStrKeyInspections(items: StrKeyInspection[]): string {
  return items
    .map((r) =>
      [
        `${r.valid ? 'VALID  ' : 'INVALID'} ${r.input}`,
        r.type ? `  type: ${r.type}` : '',
        r.payloadLength !== undefined ? `  payload length: ${r.payloadLength}` : '',
        r.payloadHex ? `  payload hex: ${r.payloadHex}` : '',
        r.error ? `  error: ${r.error}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n');
}
