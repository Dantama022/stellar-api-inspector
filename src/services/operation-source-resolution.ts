/**
 * ISSUE-347: Resolves the effective source account of every operation in a transaction.
 *
 * An operation without its own source account inherits the transaction source account. In a
 * fee-bump envelope that is the inner transaction's source account, never the fee payer.
 */

import { StrKey, encodeMuxedAccountToAddress, extractBaseAddress, xdr } from '@stellar/stellar-sdk';
import { decodeXdrText, errorMessage } from '../utils/xdr-decoding';

export interface ResolvedOperationSource {
  index: number;
  type: string;
  /** Source account encoded on the operation (G... or M...), or null when absent. */
  declaredSource: string | null;
  /** Null only when the declared source account cannot be represented. */
  effectiveSource: string | null;
  /** Underlying G... account of the effective source. */
  effectiveAccountId: string | null;
  resolution: 'explicit' | 'inherited' | 'unresolved';
  issue: string | null;
}

export interface OperationSourceReport {
  envelopeType: string;
  transactionSource: string;
  transactionAccountId: string;
  /** Fee payer of a fee-bump envelope, otherwise null. */
  feeSource: string | null;
  operationCount: number;
  summary: { explicit: number; inherited: number; unresolved: number };
  operations: ResolvedOperationSource[];
  notes: string[];
}

const toAddress = (account: xdr.MuxedAccount): string => encodeMuxedAccountToAddress(account, true);
const toAccountId = (address: string): string =>
  address.startsWith('M') ? extractBaseAddress(address) : address;

export function resolveOperationSources(envelopeXdr: string): OperationSourceReport {
  const bytes = decodeXdrText(envelopeXdr, 'Transaction envelope XDR');
  let envelope: xdr.TransactionEnvelope;
  try {
    envelope = xdr.TransactionEnvelope.fromXDR(bytes);
  } catch (err) {
    throw new Error(
      `Transaction envelope XDR could not be decoded (malformed, truncated or unsupported): ${errorMessage(err)}`,
    );
  }

  const envelopeType = envelope.switch().name;
  let transactionSource: string;
  let feeSource: string | null = null;
  let operations: xdr.Operation[];
  switch (envelopeType) {
    case 'envelopeTypeTxV0': {
      const tx = envelope.v0().tx();
      transactionSource = StrKey.encodeEd25519PublicKey(tx.sourceAccountEd25519());
      operations = tx.operations();
      break;
    }
    case 'envelopeTypeTx': {
      const tx = envelope.v1().tx();
      transactionSource = toAddress(tx.sourceAccount());
      operations = tx.operations();
      break;
    }
    case 'envelopeTypeTxFeeBump': {
      const feeBump = envelope.feeBump().tx();
      const tx = feeBump.innerTx().v1().tx();
      feeSource = toAddress(feeBump.feeSource());
      transactionSource = toAddress(tx.sourceAccount());
      operations = tx.operations();
      break;
    }
    default:
      throw new Error(`Unsupported transaction envelope type: ${envelopeType}.`);
  }
  const transactionAccountId = toAccountId(transactionSource);

  const summary = { explicit: 0, inherited: 0, unresolved: 0 };
  const resolved = operations.map((operation, index): ResolvedOperationSource => {
    const base = { index, type: operation.body().switch().name };
    const declared = operation.sourceAccount();
    if (!declared) {
      summary.inherited += 1;
      return {
        ...base,
        declaredSource: null,
        effectiveSource: transactionSource,
        effectiveAccountId: transactionAccountId,
        resolution: 'inherited',
        issue: null,
      };
    }
    try {
      const declaredSource = toAddress(declared);
      const effectiveAccountId = toAccountId(declaredSource);
      summary.explicit += 1;
      return {
        ...base,
        declaredSource,
        effectiveSource: declaredSource,
        effectiveAccountId,
        resolution: 'explicit',
        issue: null,
      };
    } catch (err) {
      summary.unresolved += 1;
      return {
        ...base,
        declaredSource: null,
        effectiveSource: null,
        effectiveAccountId: null,
        resolution: 'unresolved',
        issue: `The declared source account could not be represented: ${errorMessage(err)}`,
      };
    }
  });

  const notes = [
    'Source resolution only: signatures, signers and authorization thresholds are not checked.',
  ];
  if (feeSource !== null) {
    notes.push(
      'The fee source pays the fee; operations inherit the inner transaction source account.',
    );
  }

  return {
    envelopeType,
    transactionSource,
    transactionAccountId,
    feeSource,
    operationCount: resolved.length,
    summary,
    operations: resolved,
    notes,
  };
}

export function formatOperationSources(r: OperationSourceReport): string {
  const lines = [
    'Operation Source Account Resolution',
    `Envelope: ${r.envelopeType}`,
    `Transaction source: ${r.transactionSource}`,
  ];
  if (r.feeSource !== null) lines.push(`Fee source: ${r.feeSource}`);
  lines.push(
    `Operations: ${r.operationCount} (${r.summary.explicit} explicit, ${r.summary.inherited} inherited, ${r.summary.unresolved} unresolved)`,
  );
  for (const op of r.operations) {
    lines.push(
      `  #${op.index} ${op.type} [${op.resolution}]`,
      `     Declared:  ${op.declaredSource ?? 'none'}`,
      `     Effective: ${op.effectiveSource ?? 'unresolved'}`,
    );
    if (op.issue) lines.push(`     Issue: ${op.issue}`);
  }
  lines.push(...r.notes.map((n) => `Note: ${n}`));
  return lines.join('\n');
}
