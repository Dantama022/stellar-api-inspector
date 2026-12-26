/**
 * ISSUE-349: Ledger entry sponsorship metadata inspector.
 *
 * Reads the sponsoring account from each entry's LedgerEntryExt. It does not calculate
 * reserves or reconstruct sponsorship relationships between accounts.
 */

import { StrKey, xdr } from '@stellar/stellar-sdk';
import {
  decodeXdrText,
  enumMemberName,
  errorMessage,
  unsupportedVariant,
} from '../utils/xdr-decoding';
import {
  accountIdToString,
  describeLedgerKey,
  formatIdentityFields,
} from './ledger-key-preimage';

export interface LedgerEntryInput {
  reference: string;
  xdr: string;
  /** LedgerEntryExt XDR supplied separately, as in some RPC responses. */
  extXdr?: string;
}

export type SponsorshipStatus =
  | 'sponsored'
  | 'not-sponsored'
  /** The input has no LedgerEntryExt, so sponsorship is unknown. */
  | 'unavailable'
  | 'unsupported'
  | 'malformed';

export interface EntrySponsorship {
  inputReference: string;
  status: SponsorshipStatus;
  entryType: string | null;
  /** Whether the protocol allows this entry type to be sponsored. */
  sponsorable: boolean | null;
  identifier: Record<string, unknown> | null;
  lastModifiedLedger: number | null;
  /** LedgerEntryExt discriminant, or null when unavailable. */
  extensionVersion: number | null;
  sponsoringAccount: string | null;
  /** Sponsorship fields that account entries carry in their own extension. */
  accountMetadata: {
    numSponsored: number;
    numSponsoring: number;
    signerSponsors: (string | null)[];
  } | null;
  message: string;
}

export interface LedgerEntrySponsorshipReport {
  entryCount: number;
  summary: Record<SponsorshipStatus, number>;
  entries: EntrySponsorship[];
  notes: string[];
}

const SPONSORABLE_TYPES = new Set(['account', 'trustline', 'offer', 'data', 'claimableBalance']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads entries from text: one XDR value per line, or JSON holding an XDR string, a record with
 * `xdr` and optional `extXdr`, an array of these, or an RPC getLedgerEntries response.
 */
export function parseLedgerEntryInputs(text: string, label: string): LedgerEntryInput[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) throw new Error(`${label}: no ledger entries found.`);

  let records: unknown[];
  if (/^[[{"]/.test(trimmed)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`${label}: invalid JSON: ${errorMessage(err)}`);
    }
    if (Array.isArray(parsed)) {
      records = parsed;
    } else {
      const container = isRecord(parsed) && isRecord(parsed.result) ? parsed.result : parsed;
      records =
        isRecord(container) && Array.isArray(container.entries) ? container.entries : [parsed];
    }
  } else {
    records = trimmed.split(/\s*\r?\n\s*/);
  }
  if (records.length === 0) throw new Error(`${label}: no ledger entries found.`);

  return records.map((record, i) => {
    const reference = records.length === 1 ? label : `${label}#${i}`;
    if (typeof record === 'string') return { reference, xdr: record };
    if (isRecord(record) && typeof record.xdr === 'string') {
      return {
        reference,
        xdr: record.xdr,
        extXdr: typeof record.extXdr === 'string' ? record.extXdr : undefined,
      };
    }
    throw new Error(`${reference}: expected an XDR string or an object with an xdr field.`);
  });
}

/** Builds the ledger key that identifies the entry holding this data. */
function ledgerKeyOf(data: xdr.LedgerEntryData): xdr.LedgerKey | null {
  switch (data.switch().name) {
    case 'account':
      return xdr.LedgerKey.account(
        new xdr.LedgerKeyAccount({ accountId: data.account().accountId() }),
      );
    case 'trustline':
      return xdr.LedgerKey.trustline(
        new xdr.LedgerKeyTrustLine({
          accountId: data.trustLine().accountId(),
          asset: data.trustLine().asset(),
        }),
      );
    case 'offer':
      return xdr.LedgerKey.offer(
        new xdr.LedgerKeyOffer({
          sellerId: data.offer().sellerId(),
          offerId: data.offer().offerId(),
        }),
      );
    case 'data':
      return xdr.LedgerKey.data(
        new xdr.LedgerKeyData({
          accountId: data.data().accountId(),
          dataName: data.data().dataName(),
        }),
      );
    case 'claimableBalance':
      return xdr.LedgerKey.claimableBalance(
        new xdr.LedgerKeyClaimableBalance({ balanceId: data.claimableBalance().balanceId() }),
      );
    case 'liquidityPool':
      return xdr.LedgerKey.liquidityPool(
        new xdr.LedgerKeyLiquidityPool({
          liquidityPoolId: data.liquidityPool().liquidityPoolId(),
        }),
      );
    case 'contractData':
      return xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: data.contractData().contract(),
          key: data.contractData().key(),
          durability: data.contractData().durability(),
        }),
      );
    case 'contractCode':
      return xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({ hash: data.contractCode().hash() }),
      );
    case 'configSetting':
      return xdr.LedgerKey.configSetting(
        new xdr.LedgerKeyConfigSetting({ configSettingId: data.configSetting().switch() }),
      );
    case 'ttl':
      return xdr.LedgerKey.ttl(new xdr.LedgerKeyTtl({ keyHash: data.ttl().keyHash() }));
    default:
      return null;
  }
}

function accountMetadataOf(data: xdr.LedgerEntryData): EntrySponsorship['accountMetadata'] {
  if (data.switch().name !== 'account') return null;
  const ext = data.account().ext();
  if (ext.switch() !== 1 || ext.v1().ext().switch() !== 2) return null;
  const v2 = ext.v1().ext().v2();
  return {
    numSponsored: v2.numSponsored(),
    numSponsoring: v2.numSponsoring(),
    signerSponsors: v2.signerSponsoringIDs().map((id) => (id ? accountIdToString(id) : null)),
  };
}

interface DecodedEntry {
  data: xdr.LedgerEntryData;
  ext: xdr.LedgerEntryExt | null;
  /** Set when a separately supplied extension could not be decoded. */
  extError: unknown;
  lastModifiedLedger: number | null;
}

function decodeEntry(bytes: Buffer, extXdr: string | undefined): DecodedEntry {
  let entryError: unknown;
  try {
    const entry = xdr.LedgerEntry.fromXDR(bytes);
    return {
      data: entry.data(),
      ext: entry.ext(),
      extError: null,
      lastModifiedLedger: entry.lastModifiedLedgerSeq(),
    };
  } catch (err) {
    entryError = err;
  }
  let data: xdr.LedgerEntryData;
  try {
    data = xdr.LedgerEntryData.fromXDR(bytes);
  } catch {
    throw entryError;
  }
  let ext: xdr.LedgerEntryExt | null = null;
  let extError: unknown = null;
  if (extXdr !== undefined) {
    try {
      ext = xdr.LedgerEntryExt.fromXDR(decodeXdrText(extXdr, 'Ledger entry extension XDR'));
    } catch (err) {
      extError = err;
    }
  }
  return { data, ext, extError, lastModifiedLedger: null };
}

function inspectEntry(input: LedgerEntryInput): EntrySponsorship {
  const failed = (
    status: 'unsupported' | 'malformed',
    entryType: string | null,
    message: string,
  ): EntrySponsorship => ({
    inputReference: input.reference,
    status,
    entryType,
    sponsorable: entryType === null ? null : SPONSORABLE_TYPES.has(entryType),
    identifier: null,
    lastModifiedLedger: null,
    extensionVersion: null,
    sponsoringAccount: null,
    accountMetadata: null,
    message,
  });

  let bytes: Buffer;
  try {
    bytes = decodeXdrText(input.xdr, 'Ledger entry XDR');
  } catch (err) {
    return failed('malformed', null, errorMessage(err));
  }

  let decoded: DecodedEntry;
  try {
    decoded = decodeEntry(bytes, input.extXdr);
  } catch (err) {
    const variant = unsupportedVariant(err);
    // An unknown public key type means a corrupt account identifier, not a newer entry format.
    if (variant !== null && variant.enumName !== 'PublicKeyType' && bytes.length >= 8) {
      const entryType = enumMemberName(xdr.LedgerEntryType, bytes.readInt32BE(4));
      return failed(
        'unsupported',
        entryType,
        `The entry uses a type or variant that the installed Stellar SDK does not support: ${errorMessage(err)}`,
      );
    }
    return failed(
      'malformed',
      null,
      `Ledger entry XDR could not be decoded (malformed or truncated): ${errorMessage(err)}`,
    );
  }

  const { data, ext, extError, lastModifiedLedger } = decoded;
  const entryType = data.switch().name;
  const key = ledgerKeyOf(data);
  const base = {
    inputReference: input.reference,
    entryType,
    sponsorable: SPONSORABLE_TYPES.has(entryType),
    identifier: key === null ? null : describeLedgerKey(key).fields,
    lastModifiedLedger,
    extensionVersion: ext === null ? null : ext.switch(),
    accountMetadata: accountMetadataOf(data),
  };
  if (extError !== null) {
    const variant = unsupportedVariant(extError);
    return {
      ...base,
      status:
        variant !== null && variant.enumName !== 'PublicKeyType' ? 'unsupported' : 'malformed',
      sponsoringAccount: null,
      message: `The ledger entry extension could not be decoded: ${errorMessage(extError)}`,
    };
  }
  if (ext === null) {
    return {
      ...base,
      status: 'unavailable',
      sponsoringAccount: null,
      message: 'The input contains entry data without LedgerEntryExt, so sponsorship is unknown.',
    };
  }

  const sponsor = ext.switch() === 1 ? ext.v1().sponsoringId() : null;
  if (!sponsor) {
    return {
      ...base,
      status: 'not-sponsored',
      sponsoringAccount: null,
      message:
        ext.switch() === 1
          ? 'The sponsorship extension is present but names no sponsoring account.'
          : 'The entry has no sponsorship extension.',
    };
  }
  const sponsoringAccount = accountIdToString(sponsor);
  if (!StrKey.isValidEd25519PublicKey(sponsoringAccount)) {
    return {
      ...base,
      status: 'malformed',
      sponsoringAccount: null,
      message: 'The sponsoring account identifier is not a valid Ed25519 public key.',
    };
  }
  return {
    ...base,
    status: 'sponsored',
    sponsoringAccount,
    message: 'The entry names a sponsoring account.',
  };
}

export function inspectLedgerEntrySponsorship(
  inputs: LedgerEntryInput[],
): LedgerEntrySponsorshipReport {
  if (inputs.length === 0) throw new Error('At least one ledger entry is required.');
  const entries = inputs.map(inspectEntry);
  const summary: Record<SponsorshipStatus, number> = {
    sponsored: 0,
    'not-sponsored': 0,
    unavailable: 0,
    unsupported: 0,
    malformed: 0,
  };
  for (const entry of entries) summary[entry.status] += 1;
  return {
    entryCount: entries.length,
    summary,
    entries,
    notes: [
      'Missing sponsorship metadata does not indicate an invalid entry or sponsorship.',
      'Only metadata in the supplied entries is reported; reserves and complete sponsorship relationships are not calculated.',
    ],
  };
}

export function formatLedgerEntrySponsorship(r: LedgerEntrySponsorshipReport): string {
  const lines = [
    'Ledger Entry Sponsorship Metadata',
    `Entries: ${r.entryCount} (${Object.entries(r.summary)
      .filter(([, count]) => count > 0)
      .map(([status, count]) => `${count} ${status}`)
      .join(', ')})`,
  ];
  for (const e of r.entries) {
    lines.push('', `[${e.inputReference}] ${e.entryType ?? 'unknown type'}: ${e.status}`);
    if (e.identifier) lines.push(...formatIdentityFields(e.identifier));
    if (e.sponsoringAccount) lines.push(`  Sponsoring account: ${e.sponsoringAccount}`);
    if (e.accountMetadata) {
      const { numSponsored, numSponsoring, signerSponsors } = e.accountMetadata;
      lines.push(
        `  Account counters: numSponsored=${numSponsored}, numSponsoring=${numSponsoring}`,
        `  Signer sponsors: ${signerSponsors.map((s) => s ?? 'none').join(', ') || 'none'}`,
      );
    }
    lines.push(`  ${e.message}`);
  }
  lines.push('', ...r.notes.map((n) => `Note: ${n}`));
  return lines.join('\n');
}
