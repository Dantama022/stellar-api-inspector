import { FeeBumpTransaction, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';
import { resolveNetworkPassphrase } from './signature-verifier';

export const DEFAULT_BASE_FEE_STROOPS = 100;
const STROOPS_PER_XLM = 10_000_000n;

export function stroopsToXlm(stroops: bigint | number): string {
  const v = BigInt(stroops);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const frac = (abs % STROOPS_PER_XLM).toString().padStart(7, '0');
  return `${neg ? '-' : ''}${abs / STROOPS_PER_XLM}.${frac}`;
}

export interface FeeStatsObservation {
  source: string;
  lastLedgerBaseFee: number | null;
  p50: number | null;
  p90: number | null;
  note: string;
}

export interface FeeEstimateOptions {
  network?: string;
  baseFee?: number;
  /** Resource fee (stroops) from a Soroban simulation, supplied by the caller. */
  sorobanResourceFee?: number;
  observed?: FeeStatsObservation;
}

export interface FeeEstimate {
  label: string;
  kind: 'classic' | 'soroban' | 'invalid';
  operationCount: number;
  feeBump: boolean;
  baseFeeStroops: number;
  declaredFeeStroops: string | null;
  /** Calculated minimum inclusion fee: baseFee * operations (+1 for fee bump). */
  minInclusionFeeStroops: string | null;
  sorobanResourceFeeStroops: string | null;
  totalMinimumStroops: string | null;
  totalMinimumXlm: string | null;
  declaredFeeSufficient: boolean | null;
  observed: FeeStatsObservation | null;
  missingInputs: string[];
  assumptions: string[];
  disclaimer: string;
}

const DISCLAIMER = 'Calculated minimum only. Observed network fees are past observations; no fee guarantees inclusion.';

export function estimateTransactionFee(label: string, envelopeXdr: string, options: FeeEstimateOptions = {}): FeeEstimate {
  const baseFee = options.baseFee ?? DEFAULT_BASE_FEE_STROOPS;
  const assumptions = [`Base fee ${baseFee} stroops${options.baseFee === undefined ? ' (default assumption)' : ' (supplied)'}`];
  const empty: FeeEstimate = {
    label, kind: 'invalid', operationCount: 0, feeBump: false, baseFeeStroops: baseFee, declaredFeeStroops: null,
    minInclusionFeeStroops: null, sorobanResourceFeeStroops: null, totalMinimumStroops: null, totalMinimumXlm: null,
    declaredFeeSufficient: null, observed: options.observed ?? null, missingInputs: [], assumptions, disclaimer: DISCLAIMER,
  };
  if (!Number.isInteger(baseFee) || baseFee <= 0) return { ...empty, missingInputs: ['A positive integer base fee is required.'] };
  let tx: Transaction | FeeBumpTransaction;
  try {
    tx = TransactionBuilder.fromXDR(envelopeXdr.trim(), resolveNetworkPassphrase(options.network));
  } catch (err) {
    return { ...empty, missingInputs: [`Invalid transaction envelope: ${err instanceof Error ? err.message : String(err)}`] };
  }
  const feeBump = tx instanceof FeeBumpTransaction;
  const inner = feeBump ? (tx as FeeBumpTransaction).innerTransaction : (tx as Transaction);
  const ops = inner.operations.length;
  const soroban = inner.operations.some((o) => ['invokeHostFunction', 'extendFootprintTtl', 'restoreFootprint'].includes(o.type));
  const chargedOps = ops + (feeBump ? 1 : 0);
  const inclusion = BigInt(baseFee) * BigInt(chargedOps);
  const missing: string[] = [];
  let resource: bigint | null = null;
  if (soroban) {
    if (options.sorobanResourceFee === undefined) {
      missing.push('Soroban resource fee requires simulation output (--soroban-resource-fee); classic formula is not applied to resources.');
    } else {
      resource = BigInt(options.sorobanResourceFee);
      assumptions.push('Soroban resource fee taken from supplied simulation result');
    }
  }
  const total = soroban && resource === null ? null : inclusion + (resource ?? 0n);
  return {
    ...empty,
    kind: soroban ? 'soroban' : 'classic',
    operationCount: ops,
    feeBump,
    declaredFeeStroops: String(tx.fee),
    minInclusionFeeStroops: inclusion.toString(),
    sorobanResourceFeeStroops: resource === null ? null : resource.toString(),
    totalMinimumStroops: total === null ? null : total.toString(),
    totalMinimumXlm: total === null ? null : stroopsToXlm(total),
    declaredFeeSufficient: total === null ? null : BigInt(tx.fee) >= total,
    missingInputs: missing,
  };
}

export async function fetchFeeStatsObservation(horizonUrl: string, fetchImpl: typeof fetch = fetch): Promise<FeeStatsObservation | null> {
  try {
    const res = await fetchImpl(`${horizonUrl.replace(/\/$/, '')}/fee_stats`);
    if (!res.ok) return null;
    const body = (await res.json()) as Record<string, unknown>;
    const num = (v: unknown): number | null => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null);
    const charged = (body.fee_charged ?? {}) as Record<string, unknown>;
    return {
      source: horizonUrl,
      lastLedgerBaseFee: num(body.last_ledger_base_fee),
      p50: num(charged.p50),
      p90: num(charged.p90),
      note: 'Observed in recent ledgers; not a guarantee of future fees.',
    };
  } catch {
    return null;
  }
}

export function compareEstimates(estimates: FeeEstimate[]): string[] {
  const priced = estimates.filter((e) => e.totalMinimumStroops !== null);
  return priced
    .slice()
    .sort((a, b) => Number(BigInt(a.totalMinimumStroops as string) - BigInt(b.totalMinimumStroops as string)))
    .map((e) => `${e.label}: ${e.totalMinimumStroops} stroops (${e.totalMinimumXlm} XLM)`);
}

export function formatFeeEstimateText(e: FeeEstimate): string {
  const lines = [`${e.label} [${e.kind}${e.feeBump ? ', fee-bump' : ''}] ops=${e.operationCount}`];
  if (e.totalMinimumStroops !== null) lines.push(`  Calculated minimum: ${e.totalMinimumStroops} stroops (${e.totalMinimumXlm} XLM); declared fee ${e.declaredFeeStroops}`);
  if (e.observed) lines.push(`  Observed (not a guarantee): last base ${e.observed.lastLedgerBaseFee}, p50 ${e.observed.p50}, p90 ${e.observed.p90}`);
  for (const m of e.missingInputs) lines.push(`  Missing: ${m}`);
  lines.push(`  ${e.disclaimer}`);
  return lines.join('\n');
}
