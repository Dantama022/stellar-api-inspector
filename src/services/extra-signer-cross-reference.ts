/**
 * ISSUE-344: Cross-references extra signers required by V2 transaction preconditions with the
 * signer entries of the transaction source account.
 *
 * Compares configuration only. Signatures attached to the envelope are counted, not verified.
 */

import { SignerKey, StrKey, xdr } from '@stellar/stellar-sdk';
import { decodeSignedPayloadKey } from './account-signer-inspection';

export type ExtraSignerType =
  | 'ed25519_public_key'
  | 'preauth_tx'
  | 'sha256_hash'
  | 'ed25519_signed_payload';

export type ExtraSignerResult = 'matched' | 'missing' | 'ambiguous' | 'inconclusive';

export interface ObservedSigner {
  index: number;
  declaredType: string | null;
  /** Key as it appears in the account response. */
  key: string | null;
  /** StrKey form used for comparison, or null when the entry cannot be compared. */
  normalizedKey: string | null;
  weight: number | null;
  status: 'comparable' | 'type-conflict' | 'unsupported';
  issue: string | null;
}

export interface ExtraSignerComparison {
  index: number;
  type: ExtraSignerType;
  key: string;
  result: ExtraSignerResult;
  matchingSignerIndexes: number[];
  reason: string;
}

export interface ExtraSignerReport {
  envelopeType: string;
  feeBump: boolean;
  preconditionType: 'none' | 'time' | 'v2';
  sourceAccount: string;
  accountData: { status: 'available' | 'unavailable'; reason: string | null };
  requiredSigners: ExtraSignerComparison[];
  observedSigners: ObservedSigner[];
  summary: Record<ExtraSignerResult, number>;
  attachedSignatureCount: number;
  signaturesVerified: false;
  notes: string[];
}

/** An account response, or the reason why none could be obtained. */
export type AccountInput = { response: unknown } | { unavailable: string };

const TYPE_BY_PREFIX: Record<string, ExtraSignerType> = {
  G: 'ed25519_public_key',
  T: 'preauth_tx',
  X: 'sha256_hash',
  P: 'ed25519_signed_payload',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Transaction
// ---------------------------------------------------------------------------

/** Accepts base64 envelope XDR or a saved Horizon transaction response with envelope_xdr. */
export function parseEnvelopeInput(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return trimmed.replace(/\s+/g, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(
      `Transaction response is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (isRecord(parsed) && typeof parsed.envelope_xdr === 'string') return parsed.envelope_xdr;
  throw new Error('Transaction response has no envelope_xdr field.');
}

interface TransactionRequirements {
  envelopeType: string;
  feeBump: boolean;
  preconditionType: ExtraSignerReport['preconditionType'];
  sourceAccount: string;
  extraSigners: string[];
  attachedSignatureCount: number;
}

function muxedToAccountId(account: xdr.MuxedAccount): string {
  const key =
    account.switch().name === 'keyTypeMuxedEd25519' ? account.med25519().ed25519() : account.ed25519();
  return StrKey.encodeEd25519PublicKey(key);
}

export function extractExtraSigners(envelopeXdr: string): TransactionRequirements {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(envelopeXdr)) {
    throw new Error('Transaction envelope XDR is empty or not valid base64.');
  }
  let envelope: xdr.TransactionEnvelope;
  try {
    envelope = xdr.TransactionEnvelope.fromXDR(envelopeXdr, 'base64');
  } catch (err) {
    throw new Error(
      `Malformed transaction envelope XDR: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const envelopeType = envelope.switch().name;
  if (envelopeType === 'envelopeTypeTxV0') {
    // V0 transactions predate V2 preconditions and carry only optional time bounds.
    const v0 = envelope.v0();
    return {
      envelopeType,
      feeBump: false,
      preconditionType: v0.tx().timeBounds() ? 'time' : 'none',
      sourceAccount: StrKey.encodeEd25519PublicKey(v0.tx().sourceAccountEd25519()),
      extraSigners: [],
      attachedSignatureCount: v0.signatures().length,
    };
  }
  if (envelopeType !== 'envelopeTypeTx' && envelopeType !== 'envelopeTypeTxFeeBump') {
    throw new Error(`Unsupported transaction envelope type: ${envelopeType}.`);
  }

  const feeBump = envelopeType === 'envelopeTypeTxFeeBump';
  const v1 = feeBump ? envelope.feeBump().tx().innerTx().v1() : envelope.v1();
  const cond = v1.tx().cond();
  const condName = cond.switch().name;
  return {
    envelopeType,
    feeBump,
    preconditionType: condName === 'precondV2' ? 'v2' : condName === 'precondTime' ? 'time' : 'none',
    sourceAccount: muxedToAccountId(v1.tx().sourceAccount()),
    extraSigners:
      condName === 'precondV2'
        ? cond.v2().extraSigners().map((signer) => SignerKey.encodeSignerKey(signer))
        : [],
    attachedSignatureCount: v1.signatures().length,
  };
}

// ---------------------------------------------------------------------------
// Account signers
// ---------------------------------------------------------------------------

/** Returns the StrKey form of an account signer key, or null when it is not a valid signer key. */
function normalizeSignerKey(key: string, declaredType: string | null): string | null {
  // Some exports show hash-based signers as hex; the declared type is needed to interpret them.
  if (/^[0-9a-fA-F]{64}$/.test(key)) {
    const bytes = Buffer.from(key, 'hex');
    if (declaredType === 'preauth_tx') return StrKey.encodePreAuthTx(bytes);
    if (declaredType === 'sha256_hash') return StrKey.encodeSha256Hash(bytes);
    return null;
  }
  try {
    switch (key[0]) {
      case 'G':
        return StrKey.isValidEd25519PublicKey(key) ? key : null;
      case 'T':
        return StrKey.encodePreAuthTx(StrKey.decodePreAuthTx(key));
      case 'X':
        return StrKey.encodeSha256Hash(StrKey.decodeSha256Hash(key));
      case 'P':
        return decodeSignedPayloadKey(key) ? key : null;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

function observeSigner(raw: unknown, index: number): ObservedSigner {
  const record = isRecord(raw) ? raw : {};
  const declaredType = typeof record.type === 'string' ? record.type : null;
  const key = typeof record.key === 'string' ? record.key : null;
  const weight = typeof record.weight === 'number' ? record.weight : null;
  const normalizedKey = key === null ? null : normalizeSignerKey(key, declaredType);
  const base = { index, declaredType, key, normalizedKey, weight };

  if (normalizedKey === null) {
    return {
      ...base,
      status: 'unsupported',
      issue: 'The key is missing, malformed or uses an unsupported representation.',
    };
  }
  const keyType = TYPE_BY_PREFIX[normalizedKey[0]];
  if (declaredType !== null && declaredType !== keyType) {
    return {
      ...base,
      status: 'type-conflict',
      issue: `Declared type ${declaredType} conflicts with the key, which encodes ${keyType}.`,
    };
  }
  return { ...base, status: 'comparable', issue: null };
}

function readAccount(
  input: AccountInput,
  sourceAccount: string,
): { signers: ObservedSigner[]; unavailable: string | null } {
  if ('unavailable' in input) return { signers: [], unavailable: input.unavailable };
  const { response } = input;
  if (!isRecord(response)) {
    return { signers: [], unavailable: 'Account response is not a JSON object.' };
  }
  const accountId = response.account_id ?? response.id;
  if (accountId !== undefined && accountId !== sourceAccount) {
    return {
      signers: [],
      unavailable: `Account response describes ${String(accountId)}, not the transaction source account.`,
    };
  }
  if (!Array.isArray(response.signers)) {
    return { signers: [], unavailable: 'Account response has no signers array.' };
  }
  return { signers: response.signers.map(observeSigner), unavailable: null };
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

function compareSigner(
  key: string,
  index: number,
  signers: ObservedSigner[],
  unavailable: string | null,
): ExtraSignerComparison {
  const base = { index, type: TYPE_BY_PREFIX[key[0]], key };
  if (unavailable !== null) {
    return { ...base, result: 'inconclusive', matchingSignerIndexes: [], reason: unavailable };
  }

  const matches = signers.filter((s) => s.normalizedKey === key);
  const matchingSignerIndexes = matches.map((s) => s.index);
  if (matches.length > 1) {
    return {
      ...base,
      result: 'ambiguous',
      matchingSignerIndexes,
      reason: 'More than one account signer entry has this key.',
    };
  }
  if (matches.length === 1) {
    const [match] = matches;
    if (match.status === 'type-conflict') {
      return { ...base, result: 'ambiguous', matchingSignerIndexes, reason: match.issue ?? '' };
    }
    return {
      ...base,
      result: 'matched',
      matchingSignerIndexes,
      reason:
        match.weight === 0
          ? 'An account signer entry has this key, but its weight is 0.'
          : 'An account signer entry has this key.',
    };
  }
  if (signers.some((s) => s.status === 'unsupported')) {
    return {
      ...base,
      result: 'inconclusive',
      matchingSignerIndexes,
      reason: 'No match was found, but some account signer entries could not be compared.',
    };
  }

  const payload = base.type === 'ed25519_signed_payload' ? decodeSignedPayloadKey(key) : null;
  const relatedKey = payload && signers.some((s) => s.normalizedKey === payload.publicKey);
  return {
    ...base,
    result: 'missing',
    matchingSignerIndexes,
    reason: relatedKey
      ? 'No account signer entry has this signed payload; its public key is configured as a separate Ed25519 signer.'
      : 'No account signer entry has this key.',
  };
}

export function crossReferenceExtraSigners(
  envelopeXdr: string,
  account: AccountInput,
): ExtraSignerReport {
  const { extraSigners, ...transaction } = extractExtraSigners(envelopeXdr);
  const { signers, unavailable } = readAccount(account, transaction.sourceAccount);
  const requiredSigners = extraSigners.map((key, i) => compareSigner(key, i, signers, unavailable));

  const summary: Record<ExtraSignerResult, number> = {
    matched: 0,
    missing: 0,
    ambiguous: 0,
    inconclusive: 0,
  };
  for (const r of requiredSigners) summary[r.result] += 1;

  const notes = [
    'A matching signer entry does not show that the signer has signed the transaction; attached signatures are counted but not verified.',
    'Extra signers do not have to be signers of the source account, so a missing entry does not by itself make the transaction invalid.',
    'Account signers can change; results apply only to the account data that was inspected.',
  ];
  if (requiredSigners.length === 0) notes.unshift('The transaction requires no extra signers.');

  return {
    ...transaction,
    accountData: { status: unavailable === null ? 'available' : 'unavailable', reason: unavailable },
    requiredSigners,
    observedSigners: signers,
    summary,
    signaturesVerified: false,
    notes,
  };
}

export function formatExtraSignerReport(r: ExtraSignerReport): string {
  const lines = [
    'Transaction Extra Signer Cross-Reference',
    `Envelope: ${r.envelopeType}${r.feeBump ? ' (inner transaction inspected)' : ''}`,
    `Preconditions: ${r.preconditionType}`,
    `Source account: ${r.sourceAccount}`,
    `Account data: ${r.accountData.status}${r.accountData.reason ? ` - ${r.accountData.reason}` : ''}`,
    `Attached signatures: ${r.attachedSignatureCount} (not verified)`,
    '',
    `Required extra signers (${r.requiredSigners.length}):`,
  ];
  for (const s of r.requiredSigners) {
    lines.push(`  #${s.index} [${s.result}] ${s.type} ${s.key}`, `     ${s.reason}`);
  }
  lines.push('', `Account signer entries (${r.observedSigners.length}):`);
  for (const s of r.observedSigners) {
    lines.push(
      `  #${s.index} ${s.declaredType ?? 'unknown type'} ${s.key ?? 'no key'} weight=${s.weight ?? 'unknown'}${s.issue ? ` - ${s.issue}` : ''}`,
    );
  }
  lines.push('', ...r.notes.map((n) => `Note: ${n}`));
  return lines.join('\n');
}
