import { xdr } from '@stellar/stellar-sdk';
import { describe as describeEnvelope } from './rdj-transaction-set-inspection';

/**
 * Structural inspection of TransactionSet XDR: format/version detection, the phase → component →
 * transaction hierarchy, and schema-level consistency checks. Ordering is reported exactly as
 * encoded; no execution order is inferred. No hashes are computed here (see rdj-inspect-tx-set).
 */

export interface TxSetPhaseTransaction {
  /** Position within the phase, counted across all of its components in encoded order. */
  index: number;
  componentIndex: number;
  envelopeType: string;
  sourceAccount: string | null;
  innerSourceAccount: string | null;
}

export interface TxSetPhaseComponent {
  index: number;
  /** Encoded optional base fee (stroops) for discounted components; null when absent. */
  discountedBaseFee: string | null;
  transactionCount: number;
  transactions: TxSetPhaseTransaction[];
}

export interface TxSetPhase {
  index: number;
  /**
   * Conventional name by position in protocol 20+ sets (0 = classic, 1 = soroban). The encoded
   * format does not name phases, so this is informational only; null when not conventional.
   */
  label: 'classic' | 'soroban' | 'legacy' | null;
  /** Union discriminant of the encoded phase variant. */
  discriminant: number;
  supported: boolean;
  empty: boolean;
  /** null when the phase variant is unsupported and its contents were not decoded. */
  transactionCount: number | null;
  components: TxSetPhaseComponent[];
}

export interface TxSetPhaseReport {
  format: 'legacy' | 'generalized';
  /** 0 for legacy TransactionSet (unversioned); 1 for GeneralizedTransactionSet v1. */
  version: 0 | 1;
  previousLedgerHash: string;
  phaseCount: number;
  transactionCount: number;
  phases: TxSetPhase[];
  /** Structural problems and unsupported variants. An empty list means the set is fully inspected. */
  issues: string[];
}

const PHASE_LABELS: Array<TxSetPhase['label']> = ['classic', 'soroban'];

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function decodeBase64Input(inputXdr: string): Buffer {
  const raw = (inputXdr || '').trim();
  if (!raw) throw new Error('Input XDR is empty.');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new Error('Input is not valid base64.');
  return Buffer.from(raw, 'base64');
}

function describeComponent(
  comp: xdr.TxSetComponent,
  index: number,
  phaseTransactions: TxSetPhaseTransaction[],
): TxSetPhaseComponent {
  const body = comp.txsMaybeDiscountedFee();
  const baseFee = body.baseFee();
  const transactions: TxSetPhaseTransaction[] = body.txs().map((env, i) => {
    const entry = describeEnvelope(env);
    const tx: TxSetPhaseTransaction = {
      index: phaseTransactions.length + i,
      componentIndex: index,
      envelopeType: entry.envelopeType,
      sourceAccount: entry.sourceAccount,
      innerSourceAccount: entry.innerTransaction?.sourceAccount ?? null,
    };
    return tx;
  });
  phaseTransactions.push(...transactions);
  return {
    index,
    discountedBaseFee: baseFee == null ? null : String(baseFee),
    transactionCount: transactions.length,
    transactions,
  };
}

function buildGeneralizedReport(set: xdr.GeneralizedTransactionSet): TxSetPhaseReport {
  const v1 = set.v1();
  const issues: string[] = [];
  const phases: TxSetPhase[] = v1.phases().map((phase, pi) => {
    const discriminant = phase.switch();
    const label = PHASE_LABELS[pi] ?? null;
    if (discriminant !== 0) {
      issues.push(
        `Phase ${pi} uses unsupported transaction phase type ${String(discriminant)}; its contents were not decoded.`,
      );
      return {
        index: pi,
        label,
        discriminant,
        supported: false,
        empty: false,
        transactionCount: null,
        components: [],
      };
    }
    const phaseTransactions: TxSetPhaseTransaction[] = [];
    const components = phase
      .v0Components()
      .map((comp, ci) => describeComponent(comp, ci, phaseTransactions));
    return {
      index: pi,
      label,
      discriminant,
      supported: true,
      empty: phaseTransactions.length === 0,
      transactionCount: phaseTransactions.length,
      components,
    };
  });

  const transactionCount = phases.reduce((sum, p) => sum + (p.transactionCount ?? 0), 0);
  return {
    format: 'generalized',
    version: 1,
    previousLedgerHash: v1.previousLedgerHash().toString('hex'),
    phaseCount: phases.length,
    transactionCount,
    phases,
    issues,
  };
}

function buildLegacyReport(set: xdr.TransactionSet): TxSetPhaseReport {
  const transactions: TxSetPhaseTransaction[] = set.txes().map((env, index) => {
    const entry = describeEnvelope(env);
    return {
      index,
      componentIndex: 0,
      envelopeType: entry.envelopeType,
      sourceAccount: entry.sourceAccount,
      innerSourceAccount: entry.innerTransaction?.sourceAccount ?? null,
    };
  });
  // Legacy sets have no phases; they are presented as one implicit phase with one component.
  const phase: TxSetPhase = {
    index: 0,
    label: 'legacy',
    discriminant: 0,
    supported: true,
    empty: transactions.length === 0,
    transactionCount: transactions.length,
    components: [
      { index: 0, discountedBaseFee: null, transactionCount: transactions.length, transactions },
    ],
  };
  return {
    format: 'legacy',
    version: 0,
    previousLedgerHash: set.previousLedgerHash().toString('hex'),
    phaseCount: 1,
    transactionCount: transactions.length,
    phases: [phase],
    issues: [],
  };
}

/**
 * Decodes base64 TransactionSet XDR (generalized v1 first, then legacy). A candidate is accepted only
 * if re-encoding it reproduces the input exactly, which rejects trailing bytes and non-canonical input.
 */
export function inspectTransactionSetPhases(inputXdr: string): TxSetPhaseReport {
  const buf = decodeBase64Input(inputXdr);

  let generalizedError: string;
  try {
    const gen = xdr.GeneralizedTransactionSet.fromXDR(buf);
    if (!Buffer.from(gen.toXDR()).equals(buf)) {
      generalizedError = 'trailing or non-canonical bytes after the set';
    } else {
      return buildGeneralizedReport(gen);
    }
  } catch (err) {
    generalizedError = errorMessage(err);
  }

  let legacyError: string;
  try {
    const legacy = xdr.TransactionSet.fromXDR(buf);
    if (!Buffer.from(legacy.toXDR()).equals(buf)) {
      legacyError = 'trailing or non-canonical bytes after the set';
    } else {
      return buildLegacyReport(legacy);
    }
  } catch (err) {
    legacyError = errorMessage(err);
  }

  throw new Error(
    `Unable to decode TransactionSet XDR as generalized (v1) or legacy format. ` +
      `Generalized: ${generalizedError}. Legacy: ${legacyError}. ` +
      `The input may be truncated, malformed, or use a transaction set variant this SDK version does not support.`,
  );
}

export function formatTxSetPhaseReport(r: TxSetPhaseReport): string {
  const lines = [
    `Format: ${r.format} (version ${r.version})`,
    `Previous ledger hash: ${r.previousLedgerHash}`,
    `Phases: ${r.phaseCount}`,
    `Transactions: ${r.transactionCount}`,
  ];
  for (const phase of r.phases) {
    const name = phase.label ? ` [${phase.label}]` : '';
    if (!phase.supported) {
      lines.push(`Phase ${phase.index}${name}: unsupported phase type ${phase.discriminant} (not decoded)`);
      continue;
    }
    const status = phase.empty ? ' (empty)' : '';
    lines.push(`Phase ${phase.index}${name}: ${phase.transactionCount} transaction(s)${status}`);
    for (const comp of phase.components) {
      const fee = comp.discountedBaseFee === null ? '' : ` baseFee=${comp.discountedBaseFee}`;
      lines.push(`  Component ${comp.index}:${fee} ${comp.transactionCount} transaction(s)`);
      for (const tx of comp.transactions) {
        const inner = tx.innerSourceAccount ? ` inner=${tx.innerSourceAccount}` : '';
        lines.push(`    [${tx.index}] ${tx.envelopeType} source=${tx.sourceAccount ?? 'n/a'}${inner}`);
      }
    }
  }
  lines.push(
    r.issues.length === 0
      ? 'Structure: complete'
      : `Structure: ${r.issues.length} issue(s)\n${r.issues.map((i) => `  - ${i}`).join('\n')}`,
  );
  return lines.join('\n');
}
