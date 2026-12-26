/**
 * ISSUE-350: Ledger entry key preimage inspector.
 *
 * Explains the fields that identify a ledger entry, with the key's canonical XDR and its
 * SHA-256 fingerprint. It never retrieves or infers the entry's contents.
 */

import { Address, StrKey, hash, xdr } from '@stellar/stellar-sdk';
import {
  decodeXdrText,
  enumMemberName,
  errorMessage,
  unsupportedVariant,
} from '../utils/xdr-decoding';

export interface LedgerKeyIdentity {
  entryType: string;
  discriminant: number;
  fields: Record<string, unknown>;
}

export interface LedgerKeyPreimageReport {
  status: 'decoded' | 'unsupported';
  discriminant: number;
  /** Null when the installed SDK does not define the discriminant. */
  entryType: string | null;
  fields: Record<string, unknown> | null;
  /** Canonical XDR encoding of the decoded key. */
  canonical: { base64: string; hex: string } | null;
  /** SHA-256 of the canonical XDR, in hexadecimal. */
  fingerprint: string | null;
  /** Input bytes, preserved exactly as supplied. */
  inputXdr: string;
  diagnostics: string[];
  notes: string[];
}

export const accountIdToString = (id: xdr.AccountId): string =>
  StrKey.encodeEd25519PublicKey(id.ed25519());

function describeAsset(asset: xdr.TrustLineAsset): Record<string, unknown> {
  const type = asset.switch().name;
  switch (type) {
    case 'assetTypeNative':
      return { type };
    case 'assetTypePoolShare':
      return { type, liquidityPoolId: asset.liquidityPoolId().toString('hex') };
    default: {
      const credit = type === 'assetTypeCreditAlphanum4' ? asset.alphaNum4() : asset.alphaNum12();
      const code = Buffer.from(credit.assetCode());
      return {
        type,
        code: code.toString('ascii').replace(/\0+$/, ''),
        codeHex: code.toString('hex'),
        issuer: accountIdToString(credit.issuer()),
      };
    }
  }
}

/** Returns the text only when the bytes are valid UTF-8, so that nothing is silently altered. */
function utf8OrNull(bytes: Buffer): string | null {
  const text = bytes.toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) ? text : null;
}

export function describeLedgerKey(key: xdr.LedgerKey): LedgerKeyIdentity {
  const { name: entryType, value: discriminant } = key.switch();
  let fields: Record<string, unknown>;
  switch (entryType) {
    case 'account':
      fields = { accountId: accountIdToString(key.account().accountId()) };
      break;
    case 'trustline':
      fields = {
        accountId: accountIdToString(key.trustLine().accountId()),
        asset: describeAsset(key.trustLine().asset()),
      };
      break;
    case 'offer':
      fields = {
        sellerId: accountIdToString(key.offer().sellerId()),
        offerId: key.offer().offerId().toString(),
      };
      break;
    case 'data': {
      const dataName = key.data().dataName();
      const bytes = typeof dataName === 'string' ? Buffer.from(dataName, 'utf8') : dataName;
      fields = {
        accountId: accountIdToString(key.data().accountId()),
        dataName: utf8OrNull(bytes),
        dataNameHex: bytes.toString('hex'),
      };
      break;
    }
    case 'claimableBalance': {
      const balanceId = key.claimableBalance().balanceId();
      fields = {
        balanceIdType: balanceId.switch().name,
        // Horizon and the SDK represent balance IDs as the hexadecimal XDR of the whole union.
        balanceId: balanceId.toXDR('hex'),
      };
      break;
    }
    case 'liquidityPool':
      fields = { liquidityPoolId: key.liquidityPool().liquidityPoolId().toString('hex') };
      break;
    case 'contractData': {
      const data = key.contractData();
      fields = {
        contract: Address.fromScAddress(data.contract()).toString(),
        durability: data.durability().name,
        keyType: data.key().switch().name,
        keyXdr: data.key().toXDR('base64'),
      };
      break;
    }
    case 'contractCode':
      fields = { wasmHash: key.contractCode().hash().toString('hex') };
      break;
    case 'configSetting': {
      const setting = key.configSetting().configSettingId();
      fields = { configSettingId: setting.name, configSettingValue: setting.value };
      break;
    }
    case 'ttl':
      fields = { keyHash: key.ttl().keyHash().toString('hex') };
      break;
    default:
      fields = { rawXdr: key.toXDR('base64') };
  }
  return { entryType, discriminant, fields };
}

const NOTES = [
  'A ledger key only identifies an entry; decoding it does not show that the entry exists.',
];

export function inspectLedgerKeyPreimage(input: string): LedgerKeyPreimageReport {
  const bytes = decodeXdrText(input, 'Ledger key XDR');
  const inputXdr = bytes.toString('base64');

  let key: xdr.LedgerKey;
  try {
    key = xdr.LedgerKey.fromXDR(bytes);
  } catch (err) {
    const variant = unsupportedVariant(err);
    if (variant === null) {
      throw new Error(
        `Ledger key XDR could not be decoded (malformed or truncated): ${errorMessage(err)}`,
      );
    }
    const discriminant = bytes.readInt32BE(0);
    const entryType = enumMemberName(xdr.LedgerEntryType, discriminant);
    return {
      status: 'unsupported',
      discriminant,
      entryType,
      fields: null,
      canonical: null,
      fingerprint: null,
      inputXdr,
      diagnostics: [
        entryType === null
          ? `Ledger key type ${discriminant} is not supported by the installed Stellar SDK.`
          : `The ${entryType} key contains a component that the installed Stellar SDK does not support: ${errorMessage(err)}`,
      ],
      notes: NOTES,
    };
  }

  const canonical = key.toXDR();
  return {
    status: 'decoded',
    ...describeLedgerKey(key),
    canonical: { base64: canonical.toString('base64'), hex: canonical.toString('hex') },
    fingerprint: hash(canonical).toString('hex'),
    inputXdr,
    diagnostics: [],
    notes: NOTES,
  };
}

export function formatIdentityFields(fields: Record<string, unknown>): string[] {
  return Object.entries(fields).map(
    ([name, value]) => `  ${name}: ${typeof value === 'object' ? JSON.stringify(value) : value}`,
  );
}

export function formatLedgerKeyPreimage(r: LedgerKeyPreimageReport): string {
  const lines = [
    'Ledger Entry Key Preimage',
    `Status: ${r.status}`,
    `Entry type: ${r.entryType ?? 'unknown'} (discriminant ${r.discriminant})`,
  ];
  if (r.fields) lines.push('Identifying fields:', ...formatIdentityFields(r.fields));
  if (r.canonical) lines.push(`Canonical XDR: ${r.canonical.base64}`);
  else lines.push(`Input XDR: ${r.inputXdr}`);
  if (r.fingerprint) lines.push(`Fingerprint (SHA-256): ${r.fingerprint}`);
  lines.push(...r.diagnostics.map((d) => `Diagnostic: ${d}`), ...r.notes.map((n) => `Note: ${n}`));
  return lines.join('\n');
}
