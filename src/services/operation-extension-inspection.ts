/**
 * ISSUE-348: Operation extension and sponsorship metadata inspector.
 *
 * Reports the extension discriminants encoded in a transaction's operations, plus the metadata
 * carried by sponsorship operations. When the SDK cannot decode the whole envelope because of an
 * unsupported variant, the operations before that variant are still reported.
 */

import { SignerKey, xdr } from '@stellar/stellar-sdk';
import {
  decodeXdrText,
  enumMemberName,
  errorMessage,
  unsupportedVariant,
  UnsupportedVariant,
  XdrDecoder,
} from '../utils/xdr-decoding';
import { accountIdToString, describeLedgerKey, LedgerKeyIdentity } from './ledger-key-preimage';

export interface OperationExtension {
  /**
   * absent: this operation type defines no extension field.
   * empty: the extension is present with discriminant 0, which carries no data.
   * unsupported: the discriminant is not defined by the installed SDK.
   */
  status: 'absent' | 'empty' | 'unsupported';
  field: string | null;
  discriminant: number | null;
}

export type SponsorshipMetadata =
  | { kind: 'begin'; sponsoredId: string }
  | { kind: 'end' }
  | { kind: 'revoke-ledger-entry'; ledgerKey: LedgerKeyIdentity }
  | { kind: 'revoke-signer'; accountId: string; signerKey: string };

export interface OperationExtensionEntry {
  index: number;
  /** decoded, unsupported (see issue), or not-inspected after an unsupported operation. */
  status: 'decoded' | 'unsupported' | 'not-inspected';
  type: string | null;
  typeDiscriminant: number | null;
  extension: OperationExtension | null;
  sponsorship: SponsorshipMetadata | null;
  issue: string | null;
}

export interface TransactionExtension {
  /** recognized: discriminant 1, carrying Soroban transaction data. */
  status: 'empty' | 'recognized' | 'unsupported' | 'not-inspected';
  discriminant: number | null;
  sorobanData: {
    extensionDiscriminant: number;
    /** Null when the Soroban data uses an unsupported extension. */
    resourceFee: string | null;
    readOnlyKeys: number | null;
    readWriteKeys: number | null;
  } | null;
}

export interface OperationExtensionReport {
  envelopeType: string;
  /** partial: the SDK could not decode the whole envelope; see decodeIssue. */
  decoded: 'full' | 'partial';
  decodeIssue: string | null;
  operationCount: number;
  operations: OperationExtensionEntry[];
  transactionExtension: TransactionExtension;
  notes: string[];
}

// ---------------------------------------------------------------------------
// Decoded structures
// ---------------------------------------------------------------------------

function extensionOf(body: xdr.OperationBody): OperationExtension {
  const empty = (field: string, ext: xdr.ExtensionPoint): OperationExtension => ({
    status: 'empty',
    field,
    discriminant: ext.switch(),
  });
  switch (body.switch().name) {
    case 'extendFootprintTtl':
      return empty('extendFootprintTtlOp.ext', body.extendFootprintTtlOp().ext());
    case 'restoreFootprint':
      return empty('restoreFootprintOp.ext', body.restoreFootprintOp().ext());
    default:
      return { status: 'absent', field: null, discriminant: null };
  }
}

function sponsorshipOf(body: xdr.OperationBody): SponsorshipMetadata | null {
  switch (body.switch().name) {
    case 'beginSponsoringFutureReserves':
      return {
        kind: 'begin',
        sponsoredId: accountIdToString(body.beginSponsoringFutureReservesOp().sponsoredId()),
      };
    case 'endSponsoringFutureReserves':
      return { kind: 'end' };
    case 'revokeSponsorship': {
      const revoke = body.revokeSponsorshipOp();
      if (revoke.switch().name === 'revokeSponsorshipSigner') {
        return {
          kind: 'revoke-signer',
          accountId: accountIdToString(revoke.signer().accountId()),
          signerKey: SignerKey.encodeSignerKey(revoke.signer().signerKey()),
        };
      }
      return { kind: 'revoke-ledger-entry', ledgerKey: describeLedgerKey(revoke.ledgerKey()) };
    }
    default:
      return null;
  }
}

function describeOperation(operation: xdr.Operation, index: number): OperationExtensionEntry {
  const body = operation.body();
  return {
    index,
    status: 'decoded',
    type: body.switch().name,
    typeDiscriminant: body.switch().value,
    extension: extensionOf(body),
    sponsorship: sponsorshipOf(body),
    issue: null,
  };
}

function describeSorobanData(data: xdr.SorobanTransactionData): TransactionExtension {
  const footprint = data.resources().footprint();
  return {
    status: 'recognized',
    discriminant: 1,
    sorobanData: {
      extensionDiscriminant: data.ext().switch(),
      resourceFee: data.resourceFee().toString(),
      readOnlyKeys: footprint.readOnly().length,
      readWriteKeys: footprint.readWrite().length,
    },
  };
}

const EMPTY_EXTENSION: TransactionExtension = {
  status: 'empty',
  discriminant: 0,
  sorobanData: null,
};

type Inspected = Pick<
  OperationExtensionReport,
  'envelopeType' | 'operations' | 'transactionExtension'
>;

function describeEnvelope(envelope: xdr.TransactionEnvelope): Inspected {
  const envelopeType = envelope.switch().name;
  if (envelopeType === 'envelopeTypeTxV0') {
    return {
      envelopeType,
      operations: envelope.v0().tx().operations().map(describeOperation),
      transactionExtension: EMPTY_EXTENSION,
    };
  }
  if (envelopeType !== 'envelopeTypeTx' && envelopeType !== 'envelopeTypeTxFeeBump') {
    throw new Error(`Unsupported transaction envelope type: ${envelopeType}.`);
  }
  const v1 =
    envelopeType === 'envelopeTypeTx' ? envelope.v1() : envelope.feeBump().tx().innerTx().v1();
  const ext = v1.tx().ext();
  return {
    envelopeType,
    operations: v1.tx().operations().map(describeOperation),
    transactionExtension:
      ext.switch() === 1 ? describeSorobanData(ext.sorobanData()) : EMPTY_EXTENSION,
  };
}

// ---------------------------------------------------------------------------
// Partial decoding
// ---------------------------------------------------------------------------

/** Reads consecutive XDR values from a buffer using the SDK decoders. */
class XdrCursor {
  offset = 0;

  constructor(private readonly bytes: Buffer) {}

  int32(): number {
    const value = this.bytes.readInt32BE(this.offset);
    this.offset += 4;
    return value;
  }

  skip(length: number): void {
    if (this.offset + length > this.bytes.length) throw new Error('unexpected end of XDR input');
    this.offset += length;
  }

  /**
   * The SDK only decodes buffers holding exactly one value and does not expose value lengths.
   * XDR values are self-delimiting, so the shortest prefix that decodes is the value.
   */
  next<T>(type: XdrDecoder<T>): T {
    for (let end = this.offset + 4; end <= this.bytes.length; end += 4) {
      try {
        const value = type.fromXDR(this.bytes.subarray(this.offset, end));
        this.offset = end;
        return value;
      } catch (err) {
        if (!errorMessage(err).includes('outside the boundary')) throw err;
      }
    }
    throw new Error('unexpected end of XDR input');
  }
}

const MAX_OPERATIONS = 100;
const ENVELOPE_TYPES: Record<number, string> = {
  0: 'envelopeTypeTxV0',
  2: 'envelopeTypeTx',
  5: 'envelopeTypeTxFeeBump',
};
const EXTENSION_FIELDS: Record<string, string> = {
  extendFootprintTtl: 'extendFootprintTtlOp.ext',
  restoreFootprint: 'restoreFootprintOp.ext',
};

function describeUnsupportedOperation(
  cursor: XdrCursor,
  index: number,
  variant: UnsupportedVariant,
): OperationExtensionEntry {
  if (cursor.int32() !== 0) cursor.next(xdr.MuxedAccount);
  const typeDiscriminant = cursor.int32();
  const type = enumMemberName(xdr.OperationType, typeDiscriminant);

  const field = type === null ? undefined : EXTENSION_FIELDS[type];
  let issue: string;
  if (type === null) {
    issue = `Operation type ${typeDiscriminant} is not supported by the installed Stellar SDK.`;
  } else if (field) {
    issue = `Extension variant ${variant.value} is not supported by the installed Stellar SDK.`;
  } else {
    issue = `The operation contains a variant (${variant.enumName ?? 'union'} ${variant.value}) that the installed Stellar SDK does not support.`;
  }
  return {
    index,
    status: 'unsupported',
    type,
    typeDiscriminant,
    extension: field ? { status: 'unsupported', field, discriminant: variant.value } : null,
    sponsorship: null,
    issue,
  };
}

function readTransactionExtension(cursor: XdrCursor): TransactionExtension {
  const discriminant = cursor.int32();
  if (discriminant === 0) return EMPTY_EXTENSION;
  if (discriminant !== 1) return { status: 'unsupported', discriminant, sorobanData: null };
  const start = cursor.offset;
  try {
    return describeSorobanData(cursor.next(xdr.SorobanTransactionData));
  } catch (err) {
    if (unsupportedVariant(err) === null) throw err;
    cursor.offset = start;
    return {
      status: 'unsupported',
      discriminant,
      sorobanData: {
        extensionDiscriminant: cursor.int32(),
        resourceFee: null,
        readOnlyKeys: null,
        readWriteKeys: null,
      },
    };
  }
}

function describePartially(bytes: Buffer): Inspected {
  const cursor = new XdrCursor(bytes);
  const envelopeType = ENVELOPE_TYPES[cursor.int32()];
  if (envelopeType === undefined) throw new Error('unsupported transaction envelope type');

  if (envelopeType === 'envelopeTypeTxFeeBump') {
    cursor.next(xdr.MuxedAccount);
    cursor.skip(8); // fee
    if (cursor.int32() !== 2) throw new Error('unsupported inner transaction type');
  }
  if (envelopeType === 'envelopeTypeTxV0') {
    cursor.skip(32 + 4 + 8); // source account, fee, sequence number
    if (cursor.int32() !== 0) cursor.skip(16); // time bounds
  } else {
    cursor.next(xdr.MuxedAccount);
    cursor.skip(4 + 8); // fee, sequence number
    cursor.next(xdr.Preconditions);
  }
  cursor.next(xdr.Memo);

  const count = cursor.int32();
  if (count < 0 || count > MAX_OPERATIONS) throw new Error(`invalid operation count ${count}`);

  const operations: OperationExtensionEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    const start = cursor.offset;
    try {
      operations.push(describeOperation(cursor.next(xdr.Operation), index));
    } catch (err) {
      const variant = unsupportedVariant(err);
      if (variant === null) throw err;
      cursor.offset = start;
      operations.push(describeUnsupportedOperation(cursor, index, variant));
      // The length of an unsupported operation is unknown, so later data cannot be located.
      for (let later = index + 1; later < count; later += 1) {
        operations.push({
          index: later,
          status: 'not-inspected',
          type: null,
          typeDiscriminant: null,
          extension: null,
          sponsorship: null,
          issue: `Cannot be located after unsupported operation #${index}.`,
        });
      }
      return {
        envelopeType,
        operations,
        transactionExtension: { status: 'not-inspected', discriminant: null, sorobanData: null },
      };
    }
  }
  return { envelopeType, operations, transactionExtension: readTransactionExtension(cursor) };
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export function inspectOperationExtensions(envelopeXdr: string): OperationExtensionReport {
  const bytes = decodeXdrText(envelopeXdr, 'Transaction envelope XDR');
  const malformed = (err: unknown): Error =>
    new Error(
      `Transaction envelope XDR could not be decoded (malformed or truncated): ${errorMessage(err)}`,
    );

  let envelope: xdr.TransactionEnvelope | null = null;
  let inspected: Inspected;
  let decodeIssue: string | null = null;
  try {
    envelope = xdr.TransactionEnvelope.fromXDR(bytes);
  } catch (err) {
    if (unsupportedVariant(err) === null) throw malformed(err);
    decodeIssue = errorMessage(err);
  }
  if (envelope !== null) {
    inspected = describeEnvelope(envelope);
  } else {
    try {
      inspected = describePartially(bytes);
    } catch (err) {
      throw malformed(err);
    }
  }

  const notes = [
    'Extension and sponsorship fields are reported as encoded; sponsorship ownership, reserve liability and authorization are not inferred.',
  ];
  if (decodeIssue !== null) {
    notes.push('Data after the unsupported variant was not validated.');
  }
  return {
    envelopeType: inspected.envelopeType,
    decoded: decodeIssue === null ? 'full' : 'partial',
    decodeIssue,
    operationCount: inspected.operations.length,
    operations: inspected.operations,
    transactionExtension: inspected.transactionExtension,
    notes,
  };
}

function formatSponsorship(s: SponsorshipMetadata): string {
  switch (s.kind) {
    case 'begin':
      return `begin sponsoring ${s.sponsoredId}`;
    case 'end':
      return 'end sponsoring';
    case 'revoke-signer':
      return `revoke for signer ${s.signerKey} on ${s.accountId}`;
    case 'revoke-ledger-entry':
      return `revoke for ${s.ledgerKey.entryType} entry ${JSON.stringify(s.ledgerKey.fields)}`;
  }
}

export function formatOperationExtensions(r: OperationExtensionReport): string {
  const lines = [
    'Operation Extension and Sponsorship Metadata',
    `Envelope: ${r.envelopeType}`,
    `Decoded: ${r.decoded}${r.decodeIssue ? ` - ${r.decodeIssue}` : ''}`,
    `Operations (${r.operationCount}):`,
  ];
  for (const op of r.operations) {
    lines.push(`  #${op.index} ${op.type ?? `type ${op.typeDiscriminant ?? 'unknown'}`} [${op.status}]`);
    if (op.extension) {
      const { status, field, discriminant } = op.extension;
      lines.push(`     Extension: ${status}${field ? ` (${field}, discriminant ${discriminant})` : ''}`);
    }
    if (op.sponsorship) lines.push(`     Sponsorship: ${formatSponsorship(op.sponsorship)}`);
    if (op.issue) lines.push(`     Issue: ${op.issue}`);
  }
  const { status, discriminant, sorobanData } = r.transactionExtension;
  lines.push(`Transaction extension: ${status} (discriminant ${discriminant ?? 'unknown'})`);
  if (sorobanData) {
    lines.push(
      `  Soroban data: extension ${sorobanData.extensionDiscriminant}, resource fee ${sorobanData.resourceFee ?? 'unavailable'}, footprint ${sorobanData.readOnlyKeys ?? '?'} read-only / ${sorobanData.readWriteKeys ?? '?'} read-write`,
    );
  }
  lines.push(...r.notes.map((n) => `Note: ${n}`));
  return lines.join('\n');
}
