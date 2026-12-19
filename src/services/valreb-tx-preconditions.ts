import { FeeBumpTransaction, Transaction, TransactionBuilder, xdr } from '@stellar/stellar-sdk';

export interface PreconditionFinding {
  severity: 'error' | 'warning' | 'info';
  kind: 'structural' | 'reference-dependent';
  message: string;
}

export interface PreconditionsReport {
  preconditionType: 'PRECOND_NONE' | 'PRECOND_TIME' | 'PRECOND_V2';
  feeBump: boolean;
  timeBounds?: { minTime: string; maxTime: string };
  ledgerBounds?: { minLedger: number; maxLedger: number };
  minAccountSequence?: string;
  minAccountSequenceAge?: string;
  minAccountSequenceLedgerGap?: number;
  extraSigners: string[];
  findings: PreconditionFinding[];
}

export interface PreconditionReference {
  timestamp?: number;
  ledger?: number;
}

export function inspectPreconditions(envelopeXdr: string, ref: PreconditionReference = {}): PreconditionsReport {
  let parsed: Transaction | FeeBumpTransaction;
  let envelope: xdr.TransactionEnvelope;
  try {
    envelope = xdr.TransactionEnvelope.fromXDR(envelopeXdr, 'base64');
    parsed = TransactionBuilder.fromXDR(envelopeXdr, 'Public Global Stellar Network ; September 2015');
  } catch (e) {
    throw new Error(`Malformed transaction envelope XDR: ${e instanceof Error ? e.message : String(e)}`);
  }
  const feeBump = 'innerTransaction' in parsed;
  const tx = (feeBump ? (parsed as FeeBumpTransaction).innerTransaction : parsed) as Transaction;
  let cond: xdr.Preconditions;
  if (envelope.switch().name === 'envelopeTypeTxFeeBump') {
    cond = envelope.feeBump().tx().innerTx().v1().tx().cond();
  } else if (envelope.switch().name === 'envelopeTypeTxV0') {
    // V0 envelopes only carry optional time bounds.
    cond = tx.timeBounds
      ? xdr.Preconditions.precondTime(
          new xdr.TimeBounds({
            minTime: xdr.Uint64.fromString(tx.timeBounds.minTime),
            maxTime: xdr.Uint64.fromString(tx.timeBounds.maxTime),
          }),
        )
      : xdr.Preconditions.precondNone();
  } else {
    cond = envelope.v1().tx().cond();
  }
  const preconditionType = (
    { precondNone: 'PRECOND_NONE', precondTime: 'PRECOND_TIME', precondV2: 'PRECOND_V2' } as const
  )[cond.switch().name as 'precondNone' | 'precondTime' | 'precondV2'];
  const report: PreconditionsReport = { preconditionType, feeBump, extraSigners: [], findings: [] };
  const f = report.findings;
  if (tx.timeBounds) report.timeBounds = { minTime: tx.timeBounds.minTime, maxTime: tx.timeBounds.maxTime };
  if (tx.ledgerBounds) report.ledgerBounds = { ...tx.ledgerBounds };
  if (tx.minAccountSequence !== undefined) report.minAccountSequence = tx.minAccountSequence;
  if (tx.minAccountSequenceAge !== undefined) report.minAccountSequenceAge = String(tx.minAccountSequenceAge);
  if (tx.minAccountSequenceLedgerGap !== undefined) report.minAccountSequenceLedgerGap = tx.minAccountSequenceLedgerGap;
  report.extraSigners = (tx.extraSigners ?? []).map((s) => String(s));

  const tb = report.timeBounds;
  if (tb) {
    const min = BigInt(tb.minTime);
    const max = BigInt(tb.maxTime);
    if (max !== 0n && min > max) f.push({ severity: 'error', kind: 'structural', message: 'minTime is greater than maxTime; the transaction can never be valid.' });
    if (max === 0n) f.push({ severity: 'info', kind: 'structural', message: 'maxTime is 0, meaning no upper time bound (transaction never expires).' });
    if (min === 0n && max === 0n) f.push({ severity: 'info', kind: 'structural', message: 'Time bounds are present but unbounded on both sides.' });
    if (ref.timestamp !== undefined) {
      const t = BigInt(ref.timestamp);
      if (t < min) f.push({ severity: 'warning', kind: 'reference-dependent', message: `Estimate: supplied timestamp ${t} is before minTime; not yet valid at that snapshot.` });
      else if (max !== 0n && t > max) f.push({ severity: 'warning', kind: 'reference-dependent', message: `Estimate: supplied timestamp ${t} is after maxTime; expired at that snapshot.` });
      else f.push({ severity: 'info', kind: 'reference-dependent', message: `Estimate: supplied timestamp ${t} is within time bounds (snapshot only, not a future guarantee).` });
    }
  }
  const lb = report.ledgerBounds;
  if (lb) {
    if (lb.maxLedger !== 0 && lb.minLedger > lb.maxLedger) f.push({ severity: 'error', kind: 'structural', message: 'minLedger is greater than maxLedger; the transaction can never be valid.' });
    if (ref.ledger !== undefined) {
      if (ref.ledger < lb.minLedger) f.push({ severity: 'warning', kind: 'reference-dependent', message: `Estimate: supplied ledger ${ref.ledger} is before minLedger.` });
      else if (lb.maxLedger !== 0 && ref.ledger > lb.maxLedger) f.push({ severity: 'warning', kind: 'reference-dependent', message: `Estimate: supplied ledger ${ref.ledger} is after maxLedger.` });
      else f.push({ severity: 'info', kind: 'reference-dependent', message: `Estimate: supplied ledger ${ref.ledger} is within ledger bounds (snapshot only).` });
    }
  }
  if (report.minAccountSequence !== undefined && BigInt(report.minAccountSequence) < 0n) f.push({ severity: 'error', kind: 'structural', message: 'minAccountSequence is negative.' });
  if (report.extraSigners.length > 2) f.push({ severity: 'error', kind: 'structural', message: 'More than 2 extra signers; protocol maximum is 2.' });
  if (new Set(report.extraSigners).size !== report.extraSigners.length) f.push({ severity: 'error', kind: 'structural', message: 'Duplicate extra signers.' });
  if (preconditionType === 'PRECOND_NONE') f.push({ severity: 'info', kind: 'structural', message: 'No preconditions: the transaction has no time bounds and never expires.' });
  return report;
}

export function formatPreconditions(r: PreconditionsReport): string {
  const lines = [`Precondition type: ${r.preconditionType}${r.feeBump ? ' (inner transaction of fee-bump)' : ''}`];
  if (r.timeBounds) lines.push(`Time bounds: min=${r.timeBounds.minTime} max=${r.timeBounds.maxTime}`);
  if (r.ledgerBounds) lines.push(`Ledger bounds: min=${r.ledgerBounds.minLedger} max=${r.ledgerBounds.maxLedger}`);
  if (r.minAccountSequence !== undefined) lines.push(`Min account sequence: ${r.minAccountSequence}`);
  if (r.minAccountSequenceAge !== undefined) lines.push(`Min sequence age (s): ${r.minAccountSequenceAge}`);
  if (r.minAccountSequenceLedgerGap !== undefined) lines.push(`Min sequence ledger gap: ${r.minAccountSequenceLedgerGap}`);
  if (r.extraSigners.length) lines.push(`Extra signers: ${r.extraSigners.join(', ')}`);
  lines.push('Findings:');
  for (const x of r.findings) lines.push(`  [${x.severity}] (${x.kind}) ${x.message}`);
  if (!r.findings.length) lines.push('  none');
  return lines.join('\n');
}
