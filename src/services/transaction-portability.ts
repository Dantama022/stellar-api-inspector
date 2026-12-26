import { FeeBumpTransaction, TransactionBuilder } from '@stellar/stellar-sdk';
import { verifyTransactionSignatures } from './signature-verifier';

export type PortabilityFindingKind =
  | 'portable'
  | 'requires_reconstruction'
  | 'inconclusive'
  | 'incompatible';

export interface PortabilityFinding {
  kind: PortabilityFindingKind;
  message: string;
}

export interface TransactionPortabilityReport {
  status: 'portable' | 'requires_reconstruction' | 'incompatible' | 'inconclusive';
  sourcePassphrase: string;
  targetPassphrase: string;
  envelopeType: 'transaction' | 'fee_bump';
  sourceTransactionHash: string;
  targetTransactionHash: string;
  signatureAssessment: {
    sourceValid: number;
    sourceInvalid: number;
    sourceUnknown: number;
    targetValid: number;
    targetInvalid: number;
    targetUnknown: number;
  };
  sequence: {
    sourceAccount: string;
    transactionSequence: string;
    targetAccountSequence: string | null;
    status: 'compatible' | 'stale' | 'inconclusive';
  };
  timeBounds: {
    minTime: string | null;
    maxTime: string | null;
    status: 'valid' | 'expired' | 'not_yet_valid' | 'unbounded' | 'inconclusive';
  };
  findings: PortabilityFinding[];
  readOnly: true;
}

function getTransaction(
  envelopeXdr: string,
  passphrase: string,
): ReturnType<typeof TransactionBuilder.fromXDR> {
  try {
    return TransactionBuilder.fromXDR(envelopeXdr, passphrase);
  } catch (error) {
    throw new Error(
      `Invalid or unsupported transaction envelope XDR: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export function assessTransactionPortability(options: {
  envelopeXdr: string;
  sourcePassphrase: string;
  targetPassphrase: string;
  knownSigners?: string[];
  targetAccountSequence?: string;
  nowUnixSeconds?: number;
}): TransactionPortabilityReport {
  const envelopeXdr = options.envelopeXdr.trim();
  const sourcePassphrase = options.sourcePassphrase.trim();
  const targetPassphrase = options.targetPassphrase.trim();
  if (!envelopeXdr) throw new Error('Transaction envelope XDR is required.');
  if (!sourcePassphrase || !targetPassphrase) {
    throw new Error('Source and target network passphrases must both be supplied.');
  }
  if (options.targetAccountSequence !== undefined && !/^\d+$/.test(options.targetAccountSequence)) {
    throw new Error('Target account sequence must be a non-negative integer.');
  }
  if (
    options.nowUnixSeconds !== undefined &&
    (!Number.isInteger(options.nowUnixSeconds) || options.nowUnixSeconds < 0)
  ) {
    throw new Error('Current time must be a non-negative Unix timestamp.');
  }

  const sourceTx = getTransaction(envelopeXdr, sourcePassphrase);
  const targetTx = getTransaction(envelopeXdr, targetPassphrase);
  const tx = sourceTx instanceof FeeBumpTransaction ? sourceTx.innerTransaction : sourceTx;
  const sourceHash = sourceTx.hash().toString('hex');
  const targetHash = targetTx.hash().toString('hex');
  const sourceSignatures = verifyTransactionSignatures(
    envelopeXdr,
    sourcePassphrase,
    options.knownSigners,
  );
  const targetSignatures = verifyTransactionSignatures(
    envelopeXdr,
    targetPassphrase,
    options.knownSigners,
  );
  const signatureCounts = (result: typeof sourceSignatures) => {
    const signatures = result.result
      ? [...result.result.signatures, ...result.result.innerSignatures]
      : [];
    return {
      valid: signatures.filter((signature) => signature.status === 'valid').length,
      invalid: signatures.filter((signature) => signature.status === 'invalid').length,
      unknown: signatures.filter((signature) => signature.status === 'unknown_signer').length,
    };
  };
  const sourceCounts = signatureCounts(sourceSignatures);
  const targetCounts = signatureCounts(targetSignatures);

  const targetAccountSequence = options.targetAccountSequence ?? null;
  const transactionSequence = tx.sequence;
  const sequenceStatus =
    targetAccountSequence === null
      ? 'inconclusive'
      : BigInt(targetAccountSequence) >= BigInt(transactionSequence)
        ? 'stale'
        : 'compatible';

  const bounds = tx.timeBounds;
  const minTime = bounds?.minTime ?? null;
  const maxTime = bounds?.maxTime ?? null;
  const timeBoundsStatus = !bounds
    ? 'unbounded'
    : options.nowUnixSeconds === undefined
      ? 'inconclusive'
      : Number(maxTime) > 0 && options.nowUnixSeconds > Number(maxTime)
        ? 'expired'
        : Number(minTime) > 0 && options.nowUnixSeconds < Number(minTime)
          ? 'not_yet_valid'
          : 'valid';

  const findings: PortabilityFinding[] = [];
  if (sourceHash !== targetHash) {
    findings.push({
      kind: 'requires_reconstruction',
      message:
        'Network passphrases produce different transaction hashes; existing signatures cannot be reused.',
    });
  } else {
    findings.push({
      kind: 'portable',
      message: 'Source and target passphrases produce the same transaction hash.',
    });
  }
  if (sequenceStatus === 'stale') {
    findings.push({
      kind: 'incompatible',
      message: 'The transaction sequence is not greater than the target account sequence.',
    });
  } else if (sequenceStatus === 'inconclusive') {
    findings.push({
      kind: 'inconclusive',
      message: 'Target account sequence was not supplied; sequence readiness cannot be verified.',
    });
  } else {
    findings.push({
      kind: 'portable',
      message: 'Transaction sequence is greater than the supplied target account sequence.',
    });
  }
  if (timeBoundsStatus === 'expired' || timeBoundsStatus === 'not_yet_valid') {
    findings.push({
      kind: 'incompatible',
      message: `Transaction time bounds are ${timeBoundsStatus.replace('_', ' ')} for the supplied target time.`,
    });
  } else if (timeBoundsStatus === 'inconclusive' || timeBoundsStatus === 'unbounded') {
    findings.push({
      kind: 'inconclusive',
      message:
        timeBoundsStatus === 'unbounded'
          ? 'Transaction has no time bounds.'
          : 'Target time was not supplied; time-bound readiness cannot be verified.',
    });
  } else {
    findings.push({
      kind: 'portable',
      message: 'Transaction time bounds include the supplied target time.',
    });
  }
  if (tx.operations.some((operation) => operation.type === 'invokeHostFunction')) {
    findings.push({
      kind: 'inconclusive',
      message: 'Soroban resources and contract state are network-dependent and were not checked.',
    });
  }
  if (sourceCounts.invalid || targetCounts.invalid) {
    findings.push({
      kind: 'requires_reconstruction',
      message: 'One or more signatures do not verify against the evaluated network hash.',
    });
  } else if (sourceCounts.unknown || targetCounts.unknown) {
    findings.push({
      kind: 'inconclusive',
      message: 'Some signatures could not be verified because their signer keys were not supplied.',
    });
  }

  const status: TransactionPortabilityReport['status'] = findings.some(
    (finding) => finding.kind === 'incompatible',
  )
    ? 'incompatible'
    : findings.some((finding) => finding.kind === 'requires_reconstruction')
      ? 'requires_reconstruction'
      : findings.some((finding) => finding.kind === 'inconclusive')
        ? 'inconclusive'
        : 'portable';

  return {
    status,
    sourcePassphrase,
    targetPassphrase,
    envelopeType: sourceTx instanceof FeeBumpTransaction ? 'fee_bump' : 'transaction',
    sourceTransactionHash: sourceHash,
    targetTransactionHash: targetHash,
    signatureAssessment: {
      sourceValid: sourceCounts.valid,
      sourceInvalid: sourceCounts.invalid,
      sourceUnknown: sourceCounts.unknown,
      targetValid: targetCounts.valid,
      targetInvalid: targetCounts.invalid,
      targetUnknown: targetCounts.unknown,
    },
    sequence: {
      sourceAccount: tx.source,
      transactionSequence,
      targetAccountSequence,
      status: sequenceStatus,
    },
    timeBounds: { minTime, maxTime, status: timeBoundsStatus },
    findings,
    readOnly: true,
  };
}

export function formatTransactionPortabilityReport(report: TransactionPortabilityReport): string {
  return [
    `Transaction portability: ${report.status}`,
    `Envelope: ${report.envelopeType}`,
    `Source hash: ${report.sourceTransactionHash}`,
    `Target hash: ${report.targetTransactionHash}`,
    `Sequence: ${report.sequence.status} (${report.sequence.transactionSequence})`,
    `Time bounds: ${report.timeBounds.status}`,
    ...report.findings.map((finding) => `${finding.kind}: ${finding.message}`),
    'This assessment does not sign, rewrite, or submit the transaction.',
  ].join('\n');
}
