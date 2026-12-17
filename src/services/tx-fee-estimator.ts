/**
 * Stellar Network Transaction Fee Estimator Service (read-only, offline-capable).
 *
 * Separates classic operation-count minimums (including CAP-0015 fee-bump +1 unit),
 * Soroban inclusion + resource fee estimation, and historical Horizon `/fee_stats`
 * observations without ever submitting transactions or claiming inclusion guarantees.
 */

import { FeeBumpTransaction, Horizon, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import { normalizeHorizonUrl, validateHorizonUrl } from '../utils/urls';

export const STROOPS_PER_XLM = 10_000_000n;
export const DEFAULT_PROTOCOL_BASE_FEE_STROOPS = 100n;
export const FEE_ESTIMATION_DISCLAIMER =
  'Fee estimates distinguish protocol minimums from historical network observations and depend on ' +
  'declared inputs; they do not guarantee transaction inclusion or predict exact future network fees.';

const SOROBAN_OPS = new Set(['invokeHostFunction', 'extendFootprintTtl', 'restoreFootprint']);

export type TransactionKind = 'classic' | 'fee_bump' | 'soroban' | 'unknown';
export type FeeEstimateStatus = 'ok' | 'incomplete' | 'invalid';
export type BaseFeeSource =
  | 'explicit'
  | 'horizon_fee_stats'
  | 'offline_assumption'
  | 'protocol_default';

export interface FeeAmount {
  stroops: string;
  xlm: string;
}

export interface HorizonFeeStatsPercentiles {
  min?: string | number | null;
  mode?: string | number | null;
  max?: string | number | null;
  p10?: string | number | null;
  p50?: string | number | null;
  p95?: string | number | null;
  p99?: string | number | null;
}

export interface HorizonFeeStatsInput {
  last_ledger?: string | number | null;
  last_ledger_base_fee?: string | number | null;
  ledger_capacity_usage?: string | number | null;
  fee_charged?: HorizonFeeStatsPercentiles | null;
  max_fee?: HorizonFeeStatsPercentiles | null;
}

export interface SorobanSimulationInput {
  error?: string;
  minResourceFee?: string | number | bigint;
  inclusionFeeStroops?: string | number | bigint;
  latestLedger?: number;
  restorePreamble?: {
    minResourceFee?: string | number | bigint;
    transactionData?: string;
  };
}

export interface OfflineFeeAssumptions {
  baseFeeStroops?: number | string | bigint;
  sorobanInclusionFeeStroops?: number | string | bigint;
}

export interface EstimateTransactionFeeOptions {
  envelopeXdr: string;
  label?: string;
  networkPassphrase?: string;
  baseFeeStroops?: number | string | bigint;
  horizonUrl?: string;
  feeStats?: HorizonFeeStatsInput;
  sorobanSimulation?: SorobanSimulationInput;
  offlineAssumptions?: OfflineFeeAssumptions;
}

export interface ObservedFeePercentiles {
  min: FeeAmount | null;
  mode: FeeAmount | null;
  p10: FeeAmount | null;
  p50: FeeAmount | null;
  p95: FeeAmount | null;
  p99: FeeAmount | null;
  max: FeeAmount | null;
}

export interface ObservedNetworkFeeConditions {
  available: boolean;
  classification: 'historical_observation_not_guaranteed';
  source: 'horizon_fee_stats' | 'provided_fee_stats' | 'none';
  horizonUrl: string | null;
  lastLedger: number | null;
  lastLedgerBaseFee: FeeAmount | null;
  ledgerCapacityUsage: number | null;
  feeChargedPerOp: ObservedFeePercentiles | null;
  maxFeeBidPerOp: ObservedFeePercentiles | null;
  observedScaledReferenceFees: {
    p50Total: FeeAmount | null;
    p95Total: FeeAmount | null;
    p99Total: FeeAmount | null;
  } | null;
  unavailableReason: string | null;
}

export interface ClassicFeeBreakdown {
  operationCount: number;
  effectiveOperationUnits: number;
  isFeeBump: boolean;
  baseFeePerOperation: FeeAmount;
  baseFeeSource: BaseFeeSource;
  minimumFee: FeeAmount;
  declaredFee: FeeAmount;
  declaredMeetsMinimum: boolean;
  shortfall: FeeAmount;
}

export interface SorobanFeeBreakdown {
  operationCount: number;
  sorobanOperationTypes: string[];
  isFeeBump: boolean;
  inclusionFee: FeeAmount;
  inclusionFeeSource: BaseFeeSource | 'simulation_input';
  resourceFee: FeeAmount | null;
  resourceFeeSource: 'simulation_result' | 'envelope_soroban_data' | 'missing';
  restorePreambleResourceFee: FeeAmount | null;
  estimatedMinimumTotalFee: FeeAmount | null;
  estimatedTotalWithRestoreFee: FeeAmount | null;
  declaredFee: FeeAmount;
  declaredMeetsEstimatedMinimum: boolean | null;
  simulationLatestLedger: number | null;
}

export interface TransactionFeeEstimate {
  label: string;
  status: FeeEstimateStatus;
  transactionKind: TransactionKind;
  innerTransactionKind: 'classic' | 'soroban' | 'unknown';
  networkPassphrase: string;
  operationCount: number;
  declaredFee: FeeAmount | null;
  innerDeclaredFee: FeeAmount | null;
  classic: ClassicFeeBreakdown | null;
  soroban: SorobanFeeBreakdown | null;
  observedNetworkConditions: ObservedNetworkFeeConditions;
  inputs: {
    explicitBaseFeeStroops: string | null;
    horizonUrl: string | null;
    feeStatsProvided: boolean;
    sorobanSimulationProvided: boolean;
  };
  assumptions: string[];
  missingInputs: string[];
  warnings: string[];
  error: string | null;
  disclaimer: string;
}

export interface FeeComparisonItem {
  index: number;
  label: string;
  status: FeeEstimateStatus;
  transactionKind: TransactionKind;
  operationCount: number;
  estimatedMinimumFee: FeeAmount | null;
  declaredFee: FeeAmount | null;
  deltaFromBaseline: FeeAmount | null;
  operationDeltaFromBaseline: number | null;
}

export interface FeeComparisonReport {
  baselineLabel: string | null;
  totalCompared: number;
  counts: {
    classic: number;
    feeBump: number;
    soroban: number;
    invalid: number;
    incomplete: number;
  };
  lowestMinimumFee: { label: string; index: number; fee: FeeAmount } | null;
  highestMinimumFee: { label: string; index: number; fee: FeeAmount } | null;
  spread: FeeAmount | null;
  comparisons: FeeComparisonItem[];
  estimates: TransactionFeeEstimate[];
  disclaimer: string;
}

export interface CompareTransactionFeesOptions {
  items: EstimateTransactionFeeOptions[];
  defaults?: Omit<EstimateTransactionFeeOptions, 'envelopeXdr' | 'label'>;
}

// ---------------------------------------------------------------------------
// Conversion & Parsing Helpers
// ---------------------------------------------------------------------------

function parseStroops(raw: number | string | bigint | undefined | null): bigint | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'bigint') return raw;
  if (typeof raw === 'number') return Number.isInteger(raw) ? BigInt(raw) : null;
  const trimmed = raw.trim();
  return /^-?\d+$/.test(trimmed) ? BigInt(trimmed) : null;
}

export function parseNonNegativeStroops(
  raw: number | string | bigint | undefined | null,
): bigint | null {
  const v = parseStroops(raw);
  return v !== null && v >= 0n ? v : null;
}

function parsePositiveStroops(raw: number | string | bigint | undefined | null): bigint | null {
  const v = parseNonNegativeStroops(raw);
  return v !== null && v > 0n ? v : null;
}

export function stroopsToXlm(stroops: bigint | number | string): string {
  const value = typeof stroops === 'bigint' ? stroops : parseStroops(stroops);
  if (value === null) throw new Error(`Invalid stroop amount: ${String(stroops)}`);
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const whole = abs / STROOPS_PER_XLM;
  const frac = (abs % STROOPS_PER_XLM).toString().padStart(7, '0');
  return `${neg ? '-' : ''}${whole.toString()}.${frac}`;
}

export function toFeeAmount(stroops: bigint): FeeAmount {
  return { stroops: stroops.toString(), xlm: stroopsToXlm(stroops) };
}

function parseFiniteNum(
  raw: string | number | undefined | null,
  min: number,
  max: number,
  intOnly = false,
): number | null {
  if (raw === undefined || raw === null) return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return intOnly && !Number.isInteger(n) ? null : n;
}

function parsePercentiles(
  raw: HorizonFeeStatsPercentiles | null | undefined,
): ObservedFeePercentiles | null {
  if (!raw || typeof raw !== 'object') return null;
  const toOpt = (v: string | number | null | undefined): FeeAmount | null => {
    const p = parseNonNegativeStroops(v);
    return p !== null ? toFeeAmount(p) : null;
  };
  const out: ObservedFeePercentiles = {
    min: toOpt(raw.min),
    mode: toOpt(raw.mode),
    p10: toOpt(raw.p10),
    p50: toOpt(raw.p50),
    p95: toOpt(raw.p95),
    p99: toOpt(raw.p99),
    max: toOpt(raw.max),
  };
  return Object.values(out).some((v) => v !== null) ? out : null;
}

// ---------------------------------------------------------------------------
// Horizon Fee Statistics (Read-Only)
// ---------------------------------------------------------------------------

interface NormalizedFeeStats {
  conditions: ObservedNetworkFeeConditions;
  baseFeeStroops: bigint | null;
  warning: string | null;
}

function emptyObserved(
  source: ObservedNetworkFeeConditions['source'],
  horizonUrl: string | null,
  unavailableReason: string | null,
): ObservedNetworkFeeConditions {
  return {
    available: false,
    classification: 'historical_observation_not_guaranteed',
    source,
    horizonUrl,
    lastLedger: null,
    lastLedgerBaseFee: null,
    ledgerCapacityUsage: null,
    feeChargedPerOp: null,
    maxFeeBidPerOp: null,
    observedScaledReferenceFees: null,
    unavailableReason,
  };
}

function normalizeFeeStats(
  raw: HorizonFeeStatsInput | null | undefined,
  source: 'horizon_fee_stats' | 'provided_fee_stats',
  horizonUrl: string | null,
): NormalizedFeeStats {
  if (!raw || typeof raw !== 'object') {
    const reason = 'Horizon fee statistics payload was empty or malformed.';
    return {
      conditions: emptyObserved(source, horizonUrl, reason),
      baseFeeStroops: null,
      warning: reason,
    };
  }
  const baseFee = parsePositiveStroops(raw.last_ledger_base_fee);
  const charged = parsePercentiles(raw.fee_charged);
  const maxBid = parsePercentiles(raw.max_fee);
  if (baseFee === null && charged === null && maxBid === null) {
    const reason = 'Horizon fee statistics did not contain valid numeric fee fields.';
    return {
      conditions: emptyObserved(source, horizonUrl, reason),
      baseFeeStroops: null,
      warning: reason,
    };
  }
  return {
    conditions: {
      available: true,
      classification: 'historical_observation_not_guaranteed',
      source,
      horizonUrl,
      lastLedger: parseFiniteNum(raw.last_ledger, 0, Number.MAX_SAFE_INTEGER, true),
      lastLedgerBaseFee: baseFee !== null ? toFeeAmount(baseFee) : null,
      ledgerCapacityUsage: parseFiniteNum(raw.ledger_capacity_usage, 0, 10),
      feeChargedPerOp: charged,
      maxFeeBidPerOp: maxBid,
      observedScaledReferenceFees: null,
      unavailableReason: null,
    },
    baseFeeStroops: baseFee,
    warning:
      baseFee === null
        ? 'Horizon fee statistics omitted a valid last_ledger_base_fee; observed percentiles are still reported.'
        : null,
  };
}

async function resolveObservedFeeStats(
  horizonUrl: string | undefined,
  provided: HorizonFeeStatsInput | undefined,
): Promise<NormalizedFeeStats> {
  if (provided !== undefined) {
    return normalizeFeeStats(
      provided,
      'provided_fee_stats',
      horizonUrl ? normalizeHorizonUrl(horizonUrl) : null,
    );
  }
  if (!horizonUrl) {
    return { conditions: emptyObserved('none', null, null), baseFeeStroops: null, warning: null };
  }
  const valid = validateHorizonUrl(horizonUrl);
  if (!valid.valid) {
    const reason = valid.error ?? 'Invalid Horizon URL.';
    return {
      conditions: emptyObserved('horizon_fee_stats', horizonUrl, reason),
      baseFeeStroops: null,
      warning: `Could not retrieve Horizon fee statistics: ${reason}`,
    };
  }
  const normalized = normalizeHorizonUrl(horizonUrl);
  try {
    const stats = (await new Horizon.Server(
      normalized,
    ).feeStats()) as unknown as HorizonFeeStatsInput;
    return normalizeFeeStats(stats, 'horizon_fee_stats', normalized);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const reason = `Failed to retrieve Horizon fee statistics: ${msg}`;
    return {
      conditions: emptyObserved('horizon_fee_stats', normalized, reason),
      baseFeeStroops: null,
      warning: reason,
    };
  }
}

function extractEmbeddedSorobanResourceFee(innerTx: unknown): bigint | null {
  try {
    const tx = innerTx as { toEnvelope?: () => unknown };
    if (typeof tx.toEnvelope !== 'function') return null;
    const env = tx.toEnvelope() as {
      switch?: () => { name?: string };
      v1?: () => {
        tx: () => {
          ext: () => {
            switch: () => number;
            sorobanData: () => { resourceFee: () => { toString: () => string } };
          };
        };
      };
    };
    if (env.switch?.().name !== 'envelopeTypeTx') return null;
    const ext = env.v1?.().tx().ext();
    if (ext?.switch() !== 1) return null;
    return parseNonNegativeStroops(ext.sorobanData().resourceFee().toString());
  } catch {
    return null;
  }
}

function scaleObservedClassicFees(
  conditions: ObservedNetworkFeeConditions,
  units: number,
): ObservedNetworkFeeConditions {
  const src = conditions.available
    ? (conditions.feeChargedPerOp ?? conditions.maxFeeBidPerOp)
    : null;
  if (!src) return conditions;
  const mul = BigInt(units);
  const scale = (f: FeeAmount | null): FeeAmount | null =>
    f ? toFeeAmount(BigInt(f.stroops) * mul) : null;
  return {
    ...conditions,
    observedScaledReferenceFees: {
      p50Total: scale(src.p50),
      p95Total: scale(src.p95),
      p99Total: scale(src.p99),
    },
  };
}

// ---------------------------------------------------------------------------
// Primary Estimator
// ---------------------------------------------------------------------------

export async function estimateTransactionFee(
  options: EstimateTransactionFeeOptions,
): Promise<TransactionFeeEstimate> {
  const label = options.label ?? 'transaction-1';
  const networkPassphrase = options.networkPassphrase ?? Networks.TESTNET;
  const assumptions: string[] = [];
  const missingInputs: string[] = [];
  const warnings: string[] = [];

  const parsedExplicit = parsePositiveStroops(options.baseFeeStroops);
  if (options.baseFeeStroops !== undefined && parsedExplicit === null) {
    warnings.push(
      `Explicit baseFeeStroops "${String(options.baseFeeStroops)}" is invalid; expected a positive integer.`,
    );
  }
  const parsedOfflineBase = parsePositiveStroops(options.offlineAssumptions?.baseFeeStroops);
  if (options.offlineAssumptions?.baseFeeStroops !== undefined && parsedOfflineBase === null) {
    warnings.push(
      `Offline baseFeeStroops assumption "${String(options.offlineAssumptions.baseFeeStroops)}" is invalid.`,
    );
  }
  const parsedOfflineSoroban = parsePositiveStroops(
    options.offlineAssumptions?.sorobanInclusionFeeStroops,
  );
  if (
    options.offlineAssumptions?.sorobanInclusionFeeStroops !== undefined &&
    parsedOfflineSoroban === null
  ) {
    warnings.push(
      `Offline sorobanInclusionFeeStroops assumption "${String(options.offlineAssumptions.sorobanInclusionFeeStroops)}" is invalid.`,
    );
  }

  const observed = await resolveObservedFeeStats(options.horizonUrl, options.feeStats);
  if (observed.warning) warnings.push(observed.warning);

  const inputs = {
    explicitBaseFeeStroops:
      options.baseFeeStroops !== undefined ? String(options.baseFeeStroops) : null,
    horizonUrl: options.horizonUrl ? normalizeHorizonUrl(options.horizonUrl) : null,
    feeStatsProvided: options.feeStats !== undefined,
    sorobanSimulationProvided: options.sorobanSimulation !== undefined,
  };

  const invalidResult = (error: string): TransactionFeeEstimate => ({
    label,
    status: 'invalid',
    transactionKind: 'unknown',
    innerTransactionKind: 'unknown',
    networkPassphrase,
    operationCount: 0,
    declaredFee: null,
    innerDeclaredFee: null,
    classic: null,
    soroban: null,
    observedNetworkConditions: observed.conditions,
    inputs,
    assumptions,
    missingInputs: ['Valid base64-encoded Stellar TransactionEnvelope XDR is required.'],
    warnings,
    error,
    disclaimer: FEE_ESTIMATION_DISCLAIMER,
  });

  if (
    !options.envelopeXdr ||
    typeof options.envelopeXdr !== 'string' ||
    !options.envelopeXdr.trim()
  ) {
    return invalidResult('Transaction envelope XDR is empty or missing.');
  }

  let envelope: ReturnType<typeof TransactionBuilder.fromXDR>;
  try {
    envelope = TransactionBuilder.fromXDR(options.envelopeXdr.trim(), networkPassphrase);
  } catch (err: unknown) {
    return invalidResult(
      `Invalid transaction envelope XDR: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const isFeeBump = envelope instanceof FeeBumpTransaction;
  const innerTx = envelope instanceof FeeBumpTransaction ? envelope.innerTransaction : envelope;
  const operations = innerTx.operations ?? [];
  const operationCount = operations.length;
  const declaredFeeStroops = parseNonNegativeStroops(envelope.fee) ?? 0n;
  const declaredFee = toFeeAmount(declaredFeeStroops);
  const innerDeclaredFee = isFeeBump
    ? toFeeAmount(parseNonNegativeStroops(innerTx.fee) ?? 0n)
    : null;

  const sorobanOpTypes = operations
    .map((op: { type: string }) => op.type)
    .filter((type: string) => SOROBAN_OPS.has(type));
  const embeddedResourceFee = extractEmbeddedSorobanResourceFee(innerTx);
  const isSoroban = sorobanOpTypes.length > 0 || embeddedResourceFee !== null;
  const transactionKind: TransactionKind = isFeeBump
    ? 'fee_bump'
    : isSoroban
      ? 'soroban'
      : 'classic';

  if (operationCount === 0) missingInputs.push('Transaction envelope contains zero operations.');

  // Path A: Soroban fee breakdown (never applies classic op-count formula to resource fees)
  if (isSoroban) {
    const unitMult = BigInt(isFeeBump ? 2 : 1);
    const simInclusion = parsePositiveStroops(options.sorobanSimulation?.inclusionFeeStroops);
    let inclusionFeeStroops: bigint;
    let inclusionFeeSource: SorobanFeeBreakdown['inclusionFeeSource'];

    if (parsedExplicit !== null) {
      inclusionFeeStroops = parsedExplicit * unitMult;
      inclusionFeeSource = 'explicit';
    } else if (simInclusion !== null) {
      inclusionFeeStroops = simInclusion;
      inclusionFeeSource = 'simulation_input';
    } else if (observed.baseFeeStroops !== null) {
      inclusionFeeStroops = observed.baseFeeStroops * unitMult;
      inclusionFeeSource = 'horizon_fee_stats';
    } else if (parsedOfflineSoroban !== null) {
      inclusionFeeStroops = parsedOfflineSoroban;
      inclusionFeeSource = 'offline_assumption';
      assumptions.push(
        `Used configured offline Soroban inclusion fee assumption of ${parsedOfflineSoroban.toString()} stroops.`,
      );
    } else if (parsedOfflineBase !== null) {
      inclusionFeeStroops = parsedOfflineBase * unitMult;
      inclusionFeeSource = 'offline_assumption';
      assumptions.push(
        `Used configured offline base fee assumption of ${parsedOfflineBase.toString()} stroops for Soroban inclusion fee.`,
      );
    } else {
      inclusionFeeStroops = DEFAULT_PROTOCOL_BASE_FEE_STROOPS * unitMult;
      inclusionFeeSource = 'protocol_default';
      assumptions.push(
        `Used protocol default inclusion base fee of ${DEFAULT_PROTOCOL_BASE_FEE_STROOPS.toString()} stroops because no explicit or observed base fee was provided.`,
      );
    }

    if (isFeeBump) {
      assumptions.push(
        'Fee-bump wrapper around Soroban transaction adds one outer inclusion base-fee unit (CAP-0015).',
      );
    }

    let resourceFeeStroops: bigint | null = null;
    let resourceFeeSource: SorobanFeeBreakdown['resourceFeeSource'] = 'missing';
    let restorePreambleStroops: bigint | null = null;

    if (options.sorobanSimulation?.error) {
      missingInputs.push(
        `Soroban simulation reported an error: ${options.sorobanSimulation.error}`,
      );
    } else if (options.sorobanSimulation?.minResourceFee !== undefined) {
      const parsed = parseNonNegativeStroops(options.sorobanSimulation.minResourceFee);
      if (parsed !== null) {
        resourceFeeStroops = parsed;
        resourceFeeSource = 'simulation_result';
      } else {
        missingInputs.push(
          `Soroban simulation minResourceFee "${String(options.sorobanSimulation.minResourceFee)}" is malformed.`,
        );
      }
    } else if (embeddedResourceFee !== null && embeddedResourceFee > 0n) {
      resourceFeeStroops = embeddedResourceFee;
      resourceFeeSource = 'envelope_soroban_data';
      assumptions.push(
        'Used resourceFee embedded in envelope SorobanTransactionData because no fresh simulateTransaction result was supplied.',
      );
    } else {
      missingInputs.push(
        'Soroban simulation result (minResourceFee) is required to estimate Soroban resource fees reliably; classic operation-count fee rules are not applicable.',
      );
    }

    if (options.sorobanSimulation?.restorePreamble?.minResourceFee !== undefined) {
      const parsed = parseNonNegativeStroops(
        options.sorobanSimulation.restorePreamble.minResourceFee,
      );
      if (parsed !== null) {
        restorePreambleStroops = parsed;
        warnings.push(
          `Simulation returned a restorePreamble requiring an additional ${parsed.toString()} stroops (${stroopsToXlm(parsed)} XLM).`,
        );
      } else {
        warnings.push(
          'Soroban simulation restorePreamble.minResourceFee was malformed and could not be included.',
        );
      }
    }

    const estMin = resourceFeeStroops !== null ? inclusionFeeStroops + resourceFeeStroops : null;
    const estWithRestore =
      estMin !== null && restorePreambleStroops !== null ? estMin + restorePreambleStroops : null;

    return {
      label,
      status: missingInputs.length > 0 || resourceFeeStroops === null ? 'incomplete' : 'ok',
      transactionKind,
      innerTransactionKind: 'soroban',
      networkPassphrase,
      operationCount,
      declaredFee,
      innerDeclaredFee,
      classic: null,
      soroban: {
        operationCount,
        sorobanOperationTypes: sorobanOpTypes,
        isFeeBump,
        inclusionFee: toFeeAmount(inclusionFeeStroops),
        inclusionFeeSource,
        resourceFee: resourceFeeStroops !== null ? toFeeAmount(resourceFeeStroops) : null,
        resourceFeeSource,
        restorePreambleResourceFee:
          restorePreambleStroops !== null ? toFeeAmount(restorePreambleStroops) : null,
        estimatedMinimumTotalFee: estMin !== null ? toFeeAmount(estMin) : null,
        estimatedTotalWithRestoreFee: estWithRestore !== null ? toFeeAmount(estWithRestore) : null,
        declaredFee,
        declaredMeetsEstimatedMinimum: estMin !== null ? declaredFeeStroops >= estMin : null,
        simulationLatestLedger: options.sorobanSimulation?.latestLedger ?? null,
      },
      observedNetworkConditions: observed.conditions,
      inputs,
      assumptions,
      missingInputs,
      warnings,
      error: null,
      disclaimer: FEE_ESTIMATION_DISCLAIMER,
    };
  }

  // Path B: Classic transaction fee breakdown
  let baseFeeStroops: bigint;
  let baseFeeSource: BaseFeeSource;

  if (parsedExplicit !== null) {
    baseFeeStroops = parsedExplicit;
    baseFeeSource = 'explicit';
  } else if (observed.baseFeeStroops !== null) {
    baseFeeStroops = observed.baseFeeStroops;
    baseFeeSource = 'horizon_fee_stats';
  } else if (parsedOfflineBase !== null) {
    baseFeeStroops = parsedOfflineBase;
    baseFeeSource = 'offline_assumption';
    assumptions.push(
      `Used configured offline base fee assumption of ${parsedOfflineBase.toString()} stroops per operation.`,
    );
  } else {
    baseFeeStroops = DEFAULT_PROTOCOL_BASE_FEE_STROOPS;
    baseFeeSource = 'protocol_default';
    assumptions.push(
      `Used protocol default base fee of ${DEFAULT_PROTOCOL_BASE_FEE_STROOPS.toString()} stroops per operation because no explicit or Horizon base fee was available.`,
    );
  }

  const effectiveUnits = isFeeBump ? operationCount + 1 : operationCount;
  if (isFeeBump) {
    assumptions.push(
      `Fee-bump minimum fee accounts for ${operationCount} inner operation(s) plus 1 outer fee-bump unit (${effectiveUnits} total units, CAP-0015).`,
    );
  }

  const minFeeStroops = baseFeeStroops * BigInt(effectiveUnits);
  const declaredMeetsMinimum = declaredFeeStroops >= minFeeStroops;
  const shortfallStroops = declaredMeetsMinimum ? 0n : minFeeStroops - declaredFeeStroops;
  if (!declaredMeetsMinimum) {
    warnings.push(
      `Declared envelope fee (${declaredFee.stroops} stroops) is below the calculated minimum fee (${minFeeStroops.toString()} stroops) by ${shortfallStroops.toString()} stroops.`,
    );
  }

  return {
    label,
    status: missingInputs.length > 0 ? 'incomplete' : 'ok',
    transactionKind,
    innerTransactionKind: 'classic',
    networkPassphrase,
    operationCount,
    declaredFee,
    innerDeclaredFee,
    classic: {
      operationCount,
      effectiveOperationUnits: effectiveUnits,
      isFeeBump,
      baseFeePerOperation: toFeeAmount(baseFeeStroops),
      baseFeeSource,
      minimumFee: toFeeAmount(minFeeStroops),
      declaredFee,
      declaredMeetsMinimum,
      shortfall: toFeeAmount(shortfallStroops),
    },
    soroban: null,
    observedNetworkConditions: scaleObservedClassicFees(observed.conditions, effectiveUnits),
    inputs,
    assumptions,
    missingInputs,
    warnings,
    error: null,
    disclaimer: FEE_ESTIMATION_DISCLAIMER,
  };
}

// ---------------------------------------------------------------------------
// Multi-Envelope Comparison
// ---------------------------------------------------------------------------

function minFeeOf(est: TransactionFeeEstimate): FeeAmount | null {
  return est.classic?.minimumFee ?? est.soroban?.estimatedMinimumTotalFee ?? null;
}

export async function compareTransactionFeeEstimates(
  options: CompareTransactionFeesOptions,
): Promise<FeeComparisonReport> {
  let sharedStats = options.defaults?.feeStats;
  if (sharedStats === undefined && options.defaults?.horizonUrl) {
    if (validateHorizonUrl(options.defaults.horizonUrl).valid) {
      try {
        sharedStats = (await new Horizon.Server(
          normalizeHorizonUrl(options.defaults.horizonUrl),
        ).feeStats()) as unknown as HorizonFeeStatsInput;
      } catch {
        // Individual estimates record unavailable reason cleanly.
      }
    }
  }

  const estimates: TransactionFeeEstimate[] = [];
  for (let i = 0; i < options.items.length; i += 1) {
    const item = options.items[i];
    estimates.push(
      await estimateTransactionFee({
        ...options.defaults,
        ...item,
        label: item.label ?? `transaction-${i + 1}`,
        feeStats: item.feeStats ?? sharedStats,
      }),
    );
  }

  const counts = { classic: 0, feeBump: 0, soroban: 0, invalid: 0, incomplete: 0 };
  let lowest: { label: string; index: number; fee: FeeAmount } | null = null;
  let highest: { label: string; index: number; fee: FeeAmount } | null = null;

  estimates.forEach((est, index) => {
    if (est.transactionKind === 'classic') counts.classic += 1;
    else if (est.transactionKind === 'fee_bump') counts.feeBump += 1;
    else if (est.transactionKind === 'soroban') counts.soroban += 1;
    if (est.status === 'invalid') counts.invalid += 1;
    if (est.status === 'incomplete') counts.incomplete += 1;

    const minFee = minFeeOf(est);
    if (!minFee) return;
    const val = BigInt(minFee.stroops);
    if (!lowest || val < BigInt(lowest.fee.stroops))
      lowest = { label: est.label, index, fee: minFee };
    if (!highest || val > BigInt(highest.fee.stroops))
      highest = { label: est.label, index, fee: minFee };
  });

  const baseline = estimates.find((e) => minFeeOf(e) !== null) ?? null;
  const baselineMin = baseline ? minFeeOf(baseline) : null;

  const comparisons: FeeComparisonItem[] = estimates.map((est, index) => {
    const minFee = minFeeOf(est);
    return {
      index,
      label: est.label,
      status: est.status,
      transactionKind: est.transactionKind,
      operationCount: est.operationCount,
      estimatedMinimumFee: minFee,
      declaredFee: est.declaredFee,
      deltaFromBaseline:
        minFee && baselineMin
          ? toFeeAmount(BigInt(minFee.stroops) - BigInt(baselineMin.stroops))
          : null,
      operationDeltaFromBaseline:
        baseline && est.status !== 'invalid' ? est.operationCount - baseline.operationCount : null,
    };
  });

  const spread =
    lowest && highest
      ? toFeeAmount(
          BigInt((highest as { fee: FeeAmount }).fee.stroops) -
            BigInt((lowest as { fee: FeeAmount }).fee.stroops),
        )
      : null;

  return {
    baselineLabel: baseline?.label ?? null,
    totalCompared: estimates.length,
    counts,
    lowestMinimumFee: lowest,
    highestMinimumFee: highest,
    spread,
    comparisons,
    estimates,
    disclaimer: FEE_ESTIMATION_DISCLAIMER,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Text Formatters
// ---------------------------------------------------------------------------

const fmtFee = (fee: FeeAmount | null): string =>
  fee ? `${fee.stroops} stroops (${fee.xlm} XLM)` : 'N/A';

export function formatTransactionFeeEstimate(est: TransactionFeeEstimate): string {
  const lines = [
    `Transaction Fee Estimate [${est.label}]`,
    '='.repeat(60),
    `Status:            ${est.status.toUpperCase()}`,
    `Transaction Type:  ${est.transactionKind}`,
    `Operation Count:   ${est.operationCount}`,
    `Declared Fee:      ${fmtFee(est.declaredFee)}`,
  ];
  if (est.innerDeclaredFee) lines.push(`Inner Fee:         ${fmtFee(est.innerDeclaredFee)}`);
  if (est.error) lines.push('', `Error: ${est.error}`);

  if (est.classic) {
    const c = est.classic;
    lines.push(
      '',
      'Calculated Classic Minimum Fee (Protocol Rule)',
      '-'.repeat(60),
      `Base Fee / Op:     ${fmtFee(c.baseFeePerOperation)} [${c.baseFeeSource}]`,
      `Effective Units:   ${c.effectiveOperationUnits}${c.isFeeBump ? ' (includes fee-bump wrapper)' : ''}`,
      `Minimum Fee:       ${fmtFee(c.minimumFee)}`,
      `Declared >= Min:   ${c.declaredMeetsMinimum ? 'YES' : 'NO'}`,
    );
    if (!c.declaredMeetsMinimum) lines.push(`Shortfall:         ${fmtFee(c.shortfall)}`);
  }

  if (est.soroban) {
    const s = est.soroban;
    lines.push(
      '',
      'Soroban Fee Breakdown (Resource + Inclusion)',
      '-'.repeat(60),
      `Soroban Ops:       ${s.sorobanOperationTypes.join(', ') || 'soroban_ext'}`,
      `Inclusion Fee:     ${fmtFee(s.inclusionFee)} [${s.inclusionFeeSource}]`,
      `Resource Fee:      ${fmtFee(s.resourceFee)} [${s.resourceFeeSource}]`,
    );
    if (s.restorePreambleResourceFee)
      lines.push(`Restore Preamble:  ${fmtFee(s.restorePreambleResourceFee)}`);
    lines.push(`Estimated Total:   ${fmtFee(s.estimatedMinimumTotalFee)}`);
    if (s.estimatedTotalWithRestoreFee)
      lines.push(`Total + Restore:   ${fmtFee(s.estimatedTotalWithRestoreFee)}`);
    if (s.declaredMeetsEstimatedMinimum !== null) {
      lines.push(`Declared >= Est.:  ${s.declaredMeetsEstimatedMinimum ? 'YES' : 'NO'}`);
    }
  }

  lines.push(
    '',
    'Observed Network Fee Conditions (Historical Observation — Not Guaranteed)',
    '-'.repeat(60),
  );
  const obs = est.observedNetworkConditions;
  if (obs.available) {
    if (obs.horizonUrl) lines.push(`Horizon Endpoint:  ${obs.horizonUrl}`);
    if (obs.lastLedger !== null) lines.push(`Last Ledger:       ${obs.lastLedger}`);
    lines.push(`Observed Base Fee: ${fmtFee(obs.lastLedgerBaseFee)}`);
    if (obs.ledgerCapacityUsage !== null)
      lines.push(`Capacity Usage:    ${(obs.ledgerCapacityUsage * 100).toFixed(1)}%`);
    if (obs.feeChargedPerOp) {
      lines.push(
        `Fee Charged / Op:  min=${obs.feeChargedPerOp.min?.stroops ?? 'N/A'}, p50=${obs.feeChargedPerOp.p50?.stroops ?? 'N/A'}, p95=${obs.feeChargedPerOp.p95?.stroops ?? 'N/A'}, p99=${obs.feeChargedPerOp.p99?.stroops ?? 'N/A'} stroops`,
      );
    }
    if (obs.observedScaledReferenceFees) {
      lines.push(
        `Observed Scaled Ref (Historical Only): p50=${fmtFee(obs.observedScaledReferenceFees.p50Total)}, p95=${fmtFee(obs.observedScaledReferenceFees.p95Total)}, p99=${fmtFee(obs.observedScaledReferenceFees.p99Total)}`,
      );
    }
  } else {
    lines.push(
      `Unavailable: ${obs.unavailableReason ?? 'No Horizon endpoint or fee_stats snapshot provided.'}`,
    );
  }

  const addList = (title: string, items: string[]) => {
    if (items.length === 0) return;
    lines.push('', title, '-'.repeat(60), ...items.map((item) => `- ${item}`));
  };
  addList('Missing Inputs', est.missingInputs);
  addList('Warnings', est.warnings);
  addList('Assumptions', est.assumptions);

  lines.push('', `Note: ${est.disclaimer}`);
  return lines.join('\n');
}

export function formatFeeComparisonReport(report: FeeComparisonReport): string {
  const lines = [
    'Stellar Transaction Fee Comparison Report',
    '='.repeat(60),
    `Compared: ${report.totalCompared} (classic=${report.counts.classic}, fee_bump=${report.counts.feeBump}, soroban=${report.counts.soroban}, incomplete=${report.counts.incomplete}, invalid=${report.counts.invalid})`,
  ];
  if (report.baselineLabel) lines.push(`Baseline: ${report.baselineLabel}`);
  if (report.lowestMinimumFee)
    lines.push(
      `Lowest Minimum:  ${report.lowestMinimumFee.label} — ${fmtFee(report.lowestMinimumFee.fee)}`,
    );
  if (report.highestMinimumFee)
    lines.push(
      `Highest Minimum: ${report.highestMinimumFee.label} — ${fmtFee(report.highestMinimumFee.fee)}`,
    );
  if (report.spread) lines.push(`Spread:          ${fmtFee(report.spread)}`);

  lines.push('', 'Per-Transaction Summary', '-'.repeat(60));
  for (const item of report.comparisons) {
    const delta = item.deltaFromBaseline
      ? ` | delta=${item.deltaFromBaseline.stroops} stroops (${item.deltaFromBaseline.xlm} XLM)`
      : '';
    lines.push(
      `- [${item.label}] type=${item.transactionKind} ops=${item.operationCount} status=${item.status} min=${fmtFee(item.estimatedMinimumFee)}${delta}`,
    );
  }
  lines.push('', `Note: ${report.disclaimer}`);
  return lines.join('\n');
}
