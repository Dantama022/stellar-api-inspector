/**
 * Soroban storage cost projection engine.
 *
 * Pure and offline: takes observed storage entries, network fee parameters and
 * explicit assumptions, and estimates future storage rent. It never contacts a
 * network, extends a TTL or modifies ledger state; retrieving observations is
 * the job of `storage-cost-observation.ts`.
 *
 * Rent arithmetic follows `soroban-env-host/src/fees.rs` (Protocol 23+).
 */

import { Address, xdr } from '@stellar/stellar-sdk';
import { validateContractId } from '../utils/xdr';

export const PROJECTION_SCHEMA_VERSION = '1.0';

/** Constants from soroban-env-host fees.rs; these are not network settings. */
const TTL_ENTRY_SIZE_BYTES = 48;
const BYTES_PER_KB = 1024;
const MINIMUM_RENT_FEE_PER_1KB = 1000n;

const STROOPS_PER_XLM = 10_000_000n;
const SECONDS_PER_DAY = 86_400;
const MAX_UINT32 = 0xffffffff;
const MAX_INTERVALS = 1000;
const MAX_PROJECTED_EXTENSIONS = 200_000;

export const DEFAULT_LEDGER_CLOSE_SECONDS = 5;

export const PROJECTION_DISCLAIMER =
  'Projected values are estimates based on the stated assumptions. They are not actual network charges, quotes, or guaranteed future fees.';

export const PROJECTION_LIMITATIONS: readonly string[] = [
  'Fee parameters are held constant for the whole projection. Validators can change them, and the rent rate moves with total Soroban state size.',
  'Only rent and TTL-entry write fees are estimated. Inclusion fees, CPU, bandwidth, ledger reads, and the write fee for the entry data itself are excluded.',
  'Each TTL extension is assumed to be a separate change that lands exactly at its trigger ledger. Batching or late submission changes the result.',
  'Contract code entries are not modelled: their rent uses an in-memory module size that RPC does not report.',
  'Restoring archived persistent entries is not costed.',
  'Ledger-to-day conversion uses an assumed ledger close time; ledger sequence numbers are the authoritative unit.',
];

// ---------------------------------------------------------------------------
// Input schema (version 1.0)
// ---------------------------------------------------------------------------

export type Durability = 'persistent' | 'temporary';
const DURABILITIES: readonly Durability[] = ['persistent', 'temporary'];

export interface StorageEntryInput {
  id: string;
  contractId?: string;
  /** Base64 LedgerKey XDR. Authoritative for durability when present. */
  keyXdr?: string;
  /** Undefined when the entry is unsupported or its durability is not known. */
  durability?: Durability;
  /** Size of the full LedgerEntry XDR, which is what rent is charged on. */
  sizeBytes?: number;
  /** Observed value; never a projection. */
  liveUntilLedger?: number;
  /** Set when the entry cannot be projected at all (e.g. contract code). */
  unsupportedReason?: string;
}

export const NETWORK_PARAMETER_NAMES = [
  'rentFeePer1Kb',
  'persistentRentRateDenominator',
  'temporaryRentRateDenominator',
  'feeWriteLedgerEntry',
  'feeWrite1Kb',
  'minPersistentTtlLedgers',
  'minTemporaryTtlLedgers',
  'maxEntryTtlLedgers',
  'maxEntrySizeBytes',
] as const;
export type NetworkParameterName = (typeof NETWORK_PARAMETER_NAMES)[number];

/** `network` was read from the ledger; `supplied` came from the user. */
export type ParameterSource = 'network' | 'supplied';
export interface NetworkParameter {
  value: number;
  source: ParameterSource;
}
export type NetworkParameters = Partial<Record<NetworkParameterName, NetworkParameter>>;

export interface ExtensionAssumption {
  /** `extend` keeps entries alive; `none` lets them expire. */
  strategy: 'extend' | 'none';
  /** TTL, counted from the extension ledger, that each extension restores. */
  extendToLedgers: number;
  /** Extend once remaining TTL falls to this many ledgers. */
  thresholdLedgers: number;
}

export interface GrowthAssumption {
  /** Compounding size growth of every live entry, applied at each interval start. */
  entryGrowthPercentPerInterval: number;
  /** Entries created at the start of each interval. */
  newEntriesPerInterval: number;
  newEntrySizeBytes: number;
  /** Initial TTL of created entries; defaults to the network minimum. */
  initialTtlLedgers?: number;
}

export interface ScenarioAssumptions {
  extension: Record<Durability, ExtensionAssumption>;
  growth: Record<Durability, GrowthAssumption>;
}

export interface ProjectionAssumptions extends ScenarioAssumptions {
  horizonLedgers: number;
  intervalLedgers: number;
  ledgerCloseSeconds: number;
}

export interface ProjectionScenario extends ScenarioAssumptions {
  name: string;
}

export interface ProjectionInput {
  schemaVersion: typeof PROJECTION_SCHEMA_VERSION;
  /** Contracts whose instance entries should be inspected when RPC is used. */
  contractIds: string[];
  /** Ledger at which TTLs and sizes were observed. */
  observedAtLedger?: number;
  entries: StorageEntryInput[];
  networkParameters: NetworkParameters;
  assumptions: ProjectionAssumptions;
  scenarios: ProjectionScenario[];
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export interface ProjectionFinding {
  severity: 'info' | 'warning';
  code: string;
  message: string;
  entryId?: string;
}

export type ObservedStatus = 'live' | 'archived' | 'expired' | 'unknown' | 'unsupported';

export interface ObservedEntry extends StorageEntryInput {
  observedStatus: ObservedStatus;
  observedRemainingLedgers?: number;
  /** Measurements that are missing and stop the entry from being costed. */
  missing: Array<'durability' | 'sizeBytes' | 'liveUntilLedger'>;
}

export interface FootprintTotal {
  entryCount: number;
  bytes: number;
  /** Entries whose size is unknown and so are absent from `bytes`. */
  unknownSizeCount: number;
}

/** `partial` totals are lower bounds; `unavailable` means nothing could be priced. */
export type CostStatus = 'complete' | 'partial' | 'unavailable';

/** Stroop amounts are decimal strings; null means "could not be priced", never zero. */
export interface EstimatedCost {
  status: CostStatus;
  extensionRentStroops: string | null;
  growthRentStroops: string | null;
  creationRentStroops: string | null;
  ttlWriteFeeStroops: string | null;
  totalStroops: string | null;
  totalXlm: string | null;
}

export interface ProjectedInterval {
  index: number;
  startLedger: number;
  /** Inclusive. */
  endLedger: number;
  elapsedDaysAtEnd: number;
  /** Live footprint at interval end, split by where the bytes come from. */
  projectedFootprint: {
    observedBaselineBytes: number;
    entryGrowthBytes: number;
    newEntryBytes: number;
    persistentBytes: number;
    temporaryBytes: number;
    totalBytes: number;
    liveEntryCount: number;
  };
  projectedExtensions: number;
  projectedCreations: number;
  projectedArchivals: number;
  projectedRemovals: number;
  estimatedCost: EstimatedCost;
  cumulativeEstimatedStroops: string | null;
}

export interface ProjectedEntry {
  id: string;
  durability?: Durability;
  outcome: 'live' | 'archived' | 'removed' | 'not-modelled';
  observedLiveUntilLedger?: number;
  projectedLiveUntilLedger?: number;
  /** First ledger at which the entry is no longer live. */
  projectedExpirationLedger?: number;
  projectedExtensions: number;
  observedSizeBytes?: number;
  projectedSizeBytes?: number;
  estimatedCost: EstimatedCost;
}

export interface ScenarioProjection {
  name: string;
  assumptions: ScenarioAssumptions;
  intervals: ProjectedInterval[];
  entries: ProjectedEntry[];
  totals: EstimatedCost;
}

export interface StorageCostProjectionReport {
  schemaVersion: typeof PROJECTION_SCHEMA_VERSION;
  kind: 'soroban-storage-cost-projection';
  disclaimer: string;
  input: ProjectionInput;
  observed: {
    ledger: number;
    entries: ObservedEntry[];
    footprint: Record<Durability, FootprintTotal>;
  };
  unavailableParameters: NetworkParameterName[];
  scenarios: ScenarioProjection[];
  findings: ProjectionFinding[];
  limitations: string[];
}

// ---------------------------------------------------------------------------
// Input parsing
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

function daysToLedgers(days: number, ledgerCloseSeconds: number): number {
  return Math.max(1, Math.round((days * SECONDS_PER_DAY) / ledgerCloseSeconds));
}

/** Collects every problem so that users can fix an input file in one pass. */
class InputReader {
  readonly errors: string[] = [];

  object(value: unknown, path: string, allowed: readonly string[]): Json {
    if (value === undefined) return {};
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      this.errors.push(`${path} must be an object`);
      return {};
    }
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) this.errors.push(`${path}.${key} is not a recognised field`);
    }
    return value as Json;
  }

  array(value: unknown, path: string): unknown[] {
    if (value === undefined) return [];
    if (Array.isArray(value)) return value;
    this.errors.push(`${path} must be an array`);
    return [];
  }

  integer(value: unknown, path: string, min = 0, max = MAX_UINT32): number | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) {
      return value;
    }
    this.errors.push(`${path} must be an integer from ${min} to ${max}`);
    return undefined;
  }

  text(value: unknown, path: string): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string' && value.trim()) return value.trim();
    this.errors.push(`${path} must be a non-empty string`);
    return undefined;
  }
}

function readExtension(
  r: InputReader,
  raw: unknown,
  path: string,
  base: ExtensionAssumption,
): ExtensionAssumption {
  const o = r.object(raw, path, ['strategy', 'extendToLedgers', 'thresholdLedgers']);
  let strategy = base.strategy;
  if (o.strategy === 'extend' || o.strategy === 'none') strategy = o.strategy;
  else if (o.strategy !== undefined) r.errors.push(`${path}.strategy must be "extend" or "none"`);
  const result = {
    strategy,
    extendToLedgers:
      r.integer(o.extendToLedgers, `${path}.extendToLedgers`, 1) ?? base.extendToLedgers,
    thresholdLedgers:
      r.integer(o.thresholdLedgers, `${path}.thresholdLedgers`) ?? base.thresholdLedgers,
  };
  if (strategy === 'extend' && result.thresholdLedgers >= result.extendToLedgers) {
    r.errors.push(`${path}.thresholdLedgers must be less than extendToLedgers`);
  }
  return result;
}

function readGrowth(
  r: InputReader,
  raw: unknown,
  path: string,
  base: GrowthAssumption,
): GrowthAssumption {
  const o = r.object(raw, path, [
    'entryGrowthPercentPerInterval',
    'newEntriesPerInterval',
    'newEntrySizeBytes',
    'initialTtlLedgers',
  ]);
  let percent = base.entryGrowthPercentPerInterval;
  if (o.entryGrowthPercentPerInterval !== undefined) {
    const p = o.entryGrowthPercentPerInterval;
    if (typeof p === 'number' && p >= 0 && p <= 1000) percent = Math.round(p * 100) / 100;
    else r.errors.push(`${path}.entryGrowthPercentPerInterval must be from 0 to 1000`);
  }
  const result: GrowthAssumption = {
    entryGrowthPercentPerInterval: percent,
    newEntriesPerInterval:
      r.integer(o.newEntriesPerInterval, `${path}.newEntriesPerInterval`, 0, 1_000_000) ??
      base.newEntriesPerInterval,
    newEntrySizeBytes:
      r.integer(o.newEntrySizeBytes, `${path}.newEntrySizeBytes`) ?? base.newEntrySizeBytes,
  };
  const ttl =
    r.integer(o.initialTtlLedgers, `${path}.initialTtlLedgers`, 1) ?? base.initialTtlLedgers;
  if (ttl !== undefined) result.initialTtlLedgers = ttl;
  if (result.newEntriesPerInterval > 0 && result.newEntrySizeBytes === 0) {
    r.errors.push(`${path}.newEntrySizeBytes is required when newEntriesPerInterval is set`);
  }
  return result;
}

function readScenarioAssumptions(
  r: InputReader,
  rawExtension: unknown,
  rawGrowth: unknown,
  path: string,
  base: ScenarioAssumptions,
): ScenarioAssumptions {
  const extension = r.object(rawExtension, `${path}.extension`, DURABILITIES);
  const growth = r.object(rawGrowth, `${path}.growth`, DURABILITIES);
  const ext = (d: Durability) =>
    readExtension(r, extension[d], `${path}.extension.${d}`, base.extension[d]);
  const grow = (d: Durability) => readGrowth(r, growth[d], `${path}.growth.${d}`, base.growth[d]);
  return {
    extension: { persistent: ext('persistent'), temporary: ext('temporary') },
    growth: { persistent: grow('persistent'), temporary: grow('temporary') },
  };
}

export type LedgerKeyClassification =
  | { durability: Durability; contractId: string; isInstance: boolean }
  | { unsupportedReason: string };

/** Durability of a contract-data key, or why the key is not supported. Throws on bad XDR. */
export function classifyLedgerKey(keyXdr: string): LedgerKeyClassification {
  const key = xdr.LedgerKey.fromXDR(keyXdr, 'base64');
  const type = key.switch().name;
  if (type !== 'contractData') {
    return { unsupportedReason: `Entry type "${type}" is not contract data storage` };
  }
  const data = key.contractData();
  return {
    durability: data.durability().name,
    contractId: Address.fromScAddress(data.contract()).toString(),
    isInstance: data.key().switch().name === 'scvLedgerKeyContractInstance',
  };
}

function readEntry(r: InputReader, raw: unknown, index: number): StorageEntryInput {
  const path = `entries[${index}]`;
  const o = r.object(raw, path, [
    'id',
    'contractId',
    'keyXdr',
    'durability',
    'sizeBytes',
    'liveUntilLedger',
    'unsupportedReason',
  ]);
  const entry: StorageEntryInput = {
    id: r.text(o.id, `${path}.id`) ?? `entry-${index + 1}`,
    contractId: r.text(o.contractId, `${path}.contractId`),
    keyXdr: r.text(o.keyXdr, `${path}.keyXdr`),
    sizeBytes: r.integer(o.sizeBytes, `${path}.sizeBytes`, 1),
    liveUntilLedger: r.integer(o.liveUntilLedger, `${path}.liveUntilLedger`),
    unsupportedReason: r.text(o.unsupportedReason, `${path}.unsupportedReason`),
  };
  const declared = r.text(o.durability, `${path}.durability`);
  if (declared === 'persistent' || declared === 'temporary') entry.durability = declared;
  else if (declared) entry.unsupportedReason ??= `Unsupported durability "${declared}"`;

  if (entry.contractId && !validateContractId(entry.contractId).valid) {
    r.errors.push(`${path}.contractId is not a valid contract ID`);
  }
  if (entry.keyXdr) {
    try {
      const key = classifyLedgerKey(entry.keyXdr);
      if ('unsupportedReason' in key) {
        entry.unsupportedReason = key.unsupportedReason;
      } else {
        if (declared && declared !== key.durability) {
          r.errors.push(`${path}.durability contradicts keyXdr, which is ${key.durability}`);
        }
        if (entry.contractId && entry.contractId !== key.contractId) {
          r.errors.push(`${path}.contractId contradicts keyXdr`);
        }
        entry.durability = key.durability;
        entry.contractId = key.contractId;
      }
    } catch {
      r.errors.push(`${path}.keyXdr is not a valid ledger key`);
    }
  }
  return entry;
}

function readNetworkParameters(r: InputReader, raw: unknown): NetworkParameters {
  const o = r.object(raw, 'networkParameters', NETWORK_PARAMETER_NAMES);
  const result: NetworkParameters = {};
  for (const name of NETWORK_PARAMETER_NAMES) {
    const path = `networkParameters.${name}`;
    const given = o[name];
    if (given === undefined || given === null) continue;
    // Accept a bare number, or the { value, source } form that reports emit.
    let value: unknown = given;
    let source: ParameterSource = 'supplied';
    if (typeof given === 'object') {
      const wrapped = r.object(given, path, ['value', 'source']);
      value = wrapped.value;
      if (wrapped.source === 'network') source = 'network';
    }
    // Fees may legitimately be zero; denominators, TTLs and sizes may not.
    const parsed = r.integer(value, path, name.startsWith('fee') ? 0 : 1, Number.MAX_SAFE_INTEGER);
    if (parsed !== undefined) result[name] = { value: parsed, source };
  }
  return result;
}

/**
 * Validate an untrusted input document and fill in documented defaults.
 * Throws one Error that lists every problem found.
 */
export function parseProjectionInput(raw: unknown): ProjectionInput {
  const r = new InputReader();
  if (raw === undefined || raw === null) throw new Error('Projection input must be an object');
  const o = r.object(raw, 'input', [
    'schemaVersion',
    'contractIds',
    'observedAtLedger',
    'entries',
    'networkParameters',
    'assumptions',
    'scenarios',
  ]);
  if (o.schemaVersion !== PROJECTION_SCHEMA_VERSION) {
    r.errors.push(`schemaVersion must be "${PROJECTION_SCHEMA_VERSION}"`);
  }

  const a = r.object(o.assumptions, 'assumptions', [
    'horizonLedgers',
    'intervalLedgers',
    'ledgerCloseSeconds',
    'extension',
    'growth',
  ]);
  let closeSeconds = DEFAULT_LEDGER_CLOSE_SECONDS;
  if (a.ledgerCloseSeconds !== undefined) {
    const s = a.ledgerCloseSeconds;
    if (typeof s === 'number' && s > 0 && s <= 60) closeSeconds = s;
    else r.errors.push('assumptions.ledgerCloseSeconds must be greater than 0 and at most 60');
  }
  const days = (n: number) => daysToLedgers(n, closeSeconds);

  const noGrowth: GrowthAssumption = {
    entryGrowthPercentPerInterval: 0,
    newEntriesPerInterval: 0,
    newEntrySizeBytes: 0,
  };
  const cadence = { extendToLedgers: days(30), thresholdLedgers: days(7) };
  const base = readScenarioAssumptions(r, a.extension, a.growth, 'assumptions', {
    extension: {
      persistent: { strategy: 'extend', ...cadence },
      temporary: { strategy: 'none', ...cadence },
    },
    growth: { persistent: noGrowth, temporary: noGrowth },
  });
  const horizonLedgers = r.integer(a.horizonLedgers, 'assumptions.horizonLedgers', 1) ?? days(90);
  const intervalLedgers =
    r.integer(a.intervalLedgers, 'assumptions.intervalLedgers', 1) ??
    Math.min(days(30), horizonLedgers);
  if (Math.ceil(horizonLedgers / intervalLedgers) > MAX_INTERVALS) {
    r.errors.push(`assumptions produce more than ${MAX_INTERVALS} intervals`);
  }

  const scenarios = r.array(o.scenarios, 'scenarios').map((rawScenario, i) => {
    const path = `scenarios[${i}]`;
    const s = r.object(rawScenario, path, ['name', 'extension', 'growth']);
    return {
      name: r.text(s.name, `${path}.name`) ?? `scenario-${i + 1}`,
      ...readScenarioAssumptions(r, s.extension, s.growth, path, base),
    };
  });
  if (scenarios.length === 0) scenarios.push({ name: 'baseline', ...base });

  const contractIds = r.array(o.contractIds, 'contractIds').map((id, i) => {
    if (typeof id === 'string' && validateContractId(id).valid) return id.trim();
    r.errors.push(`contractIds[${i}] is not a valid contract ID`);
    return '';
  });
  const entries = r.array(o.entries, 'entries').map((e, i) => readEntry(r, e, i));

  for (const [label, names] of [
    ['entry id', entries.map((e) => e.id)],
    ['scenario name', scenarios.map((s) => s.name)],
  ] as const) {
    const duplicates = new Set(names.filter((n, i) => names.indexOf(n) !== i));
    for (const name of duplicates) r.errors.push(`duplicate ${label} "${name}"`);
  }

  const input: ProjectionInput = {
    schemaVersion: PROJECTION_SCHEMA_VERSION,
    contractIds,
    observedAtLedger: r.integer(o.observedAtLedger, 'observedAtLedger', 1),
    entries,
    networkParameters: readNetworkParameters(r, o.networkParameters),
    assumptions: { horizonLedgers, intervalLedgers, ledgerCloseSeconds: closeSeconds, ...base },
    scenarios,
  };
  if (r.errors.length > 0) {
    throw new Error(`Invalid projection input: ${r.errors.join('; ')}`);
  }
  return input;
}

// ---------------------------------------------------------------------------
// Fee arithmetic
// ---------------------------------------------------------------------------

function divCeil(numerator: bigint, denominator: bigint): bigint {
  return numerator <= 0n ? 0n : (numerator + denominator - 1n) / denominator;
}

export interface RentRateSettings {
  averageStateSizeBytes: bigint;
  stateTargetSizeBytes: bigint;
  /** May be negative; the result is floored at the protocol minimum. */
  rentFee1KbLow: bigint;
  rentFee1KbHigh: bigint;
  growthFactor: bigint;
}

/** Effective rent fee per 1 KB (`compute_rent_write_fee_per_1kb`). */
export function computeRentFeePer1Kb(s: RentRateSettings): bigint {
  const spread = s.rentFee1KbHigh > s.rentFee1KbLow ? s.rentFee1KbHigh - s.rentFee1KbLow : 0n;
  const target = s.stateTargetSizeBytes > 0n ? s.stateTargetSizeBytes : 1n;
  const fee =
    s.averageStateSizeBytes < s.stateTargetSizeBytes
      ? divCeil(spread * s.averageStateSizeBytes, target) + s.rentFee1KbLow
      : s.rentFee1KbHigh +
        divCeil(
          spread * (s.averageStateSizeBytes - s.stateTargetSizeBytes) * s.growthFactor,
          target,
        );
  return fee > MINIMUM_RENT_FEE_PER_1KB ? fee : MINIMUM_RENT_FEE_PER_1KB;
}

/** Rent for `sizeBytes` over `ledgers`, or undefined when a parameter is missing. */
export function computeRentStroops(
  params: NetworkParameters,
  durability: Durability,
  sizeBytes: number,
  ledgers: number,
): bigint | undefined {
  const rate = params.rentFeePer1Kb?.value;
  const denominator = params[`${durability}RentRateDenominator`]?.value;
  if (rate === undefined || denominator === undefined) return undefined;
  return divCeil(
    BigInt(sizeBytes) * BigInt(rate) * BigInt(ledgers),
    BigInt(BYTES_PER_KB) * BigInt(denominator),
  );
}

/** Fee for writing one TTL entry, or undefined when a parameter is missing. */
export function computeTtlWriteStroops(params: NetworkParameters): bigint | undefined {
  const perEntry = params.feeWriteLedgerEntry?.value;
  const perKb = params.feeWrite1Kb?.value;
  if (perEntry === undefined || perKb === undefined) return undefined;
  return (
    BigInt(perEntry) + divCeil(BigInt(TTL_ENTRY_SIZE_BYTES) * BigInt(perKb), BigInt(BYTES_PER_KB))
  );
}

export function formatXlm(stroops: bigint): string {
  const fraction = (stroops % STROOPS_PER_XLM).toString().padStart(7, '0');
  return `${stroops / STROOPS_PER_XLM}.${fraction}`;
}

type CostComponent = 'extensionRent' | 'growthRent' | 'creationRent' | 'ttlWriteFee';

/** Adds up charges while remembering which ones could not be priced. */
class CostTally {
  private readonly parts: Record<CostComponent, { sum: bigint; priced: number; unpriced: number }> =
    {
      extensionRent: { sum: 0n, priced: 0, unpriced: 0 },
      growthRent: { sum: 0n, priced: 0, unpriced: 0 },
      creationRent: { sum: 0n, priced: 0, unpriced: 0 },
      ttlWriteFee: { sum: 0n, priced: 0, unpriced: 0 },
    };

  charge(component: CostComponent, perEntry: bigint | undefined, count: number): void {
    const part = this.parts[component];
    if (perEntry === undefined) {
      part.unpriced += 1;
    } else {
      part.sum += perEntry * BigInt(count);
      part.priced += 1;
    }
  }

  /** `incomplete` marks charges that are missing for reasons other than price. */
  result(incomplete: boolean): EstimatedCost {
    const all = Object.values(this.parts);
    const priced = all.some((p) => p.priced > 0);
    const unpriced = all.some((p) => p.unpriced > 0);
    let status: CostStatus = 'complete';
    if (unpriced || incomplete) status = priced ? 'partial' : 'unavailable';
    const amount = (c: CostComponent): string | null => {
      const p = this.parts[c];
      if (p.priced === 0 && (p.unpriced > 0 || status === 'unavailable')) return null;
      return p.sum.toString();
    };
    const total = all.reduce((sum, p) => sum + p.sum, 0n);
    return {
      status,
      extensionRentStroops: amount('extensionRent'),
      growthRentStroops: amount('growthRent'),
      creationRentStroops: amount('creationRent'),
      ttlWriteFeeStroops: amount('ttlWriteFee'),
      totalStroops: status === 'unavailable' ? null : total.toString(),
      totalXlm: status === 'unavailable' ? null : formatXlm(total),
    };
  }
}

// ---------------------------------------------------------------------------
// Observation summary
// ---------------------------------------------------------------------------

function observeEntry(entry: StorageEntryInput, ledger: number): ObservedEntry {
  if (entry.unsupportedReason) return { ...entry, observedStatus: 'unsupported', missing: [] };
  const missing = (['durability', 'sizeBytes', 'liveUntilLedger'] as const).filter(
    (field) => entry[field] === undefined,
  );
  if (entry.liveUntilLedger === undefined) return { ...entry, observedStatus: 'unknown', missing };
  const remaining = entry.liveUntilLedger - ledger;
  // An entry is still live during its liveUntilLedger.
  let observedStatus: ObservedStatus = 'live';
  if (remaining < 0) observedStatus = entry.durability === 'persistent' ? 'archived' : 'expired';
  return {
    ...entry,
    observedStatus,
    observedRemainingLedgers: Math.max(0, remaining),
    missing,
  };
}

/** Footprint of entries not known to have expired. */
function observedFootprint(entries: ObservedEntry[], durability: Durability): FootprintTotal {
  const matching = entries.filter(
    (e) =>
      e.durability === durability &&
      (e.observedStatus === 'live' || e.observedStatus === 'unknown'),
  );
  return {
    entryCount: matching.length,
    bytes: matching.reduce((sum, e) => sum + (e.sizeBytes ?? 0), 0),
    unknownSizeCount: matching.filter((e) => e.sizeBytes === undefined).length,
  };
}

// ---------------------------------------------------------------------------
// Scenario simulation
// ---------------------------------------------------------------------------

/** One observed entry, or a batch of identical entries created in an interval. */
interface Cohort {
  entryId?: string;
  durability: Durability;
  count: number;
  initialSizeBytes: number;
  sizeBytes: number;
  liveUntil: number;
  live: boolean;
  expirationLedger?: number;
  extensions: number;
  tally: CostTally;
}

function growSize(sizeBytes: number, percent: number): number {
  // Whole basis points keep this exact: 100 bytes + 10% is 110, not 111.
  return Math.ceil((sizeBytes * (10_000 + Math.round(percent * 100))) / 10_000);
}

function simulateScenario(
  scenario: ProjectionScenario,
  input: ProjectionInput,
  observedAt: number,
  observed: ObservedEntry[],
  findings: ProjectionFinding[],
): ScenarioProjection {
  const params = input.networkParameters;
  const { horizonLedgers, intervalLedgers, ledgerCloseSeconds } = input.assumptions;
  const { extension, growth } = scenario;
  const ttlWriteFee = computeTtlWriteStroops(params);
  const warn = (code: string, message: string) =>
    findings.push({
      severity: 'warning',
      code,
      message: `Scenario "${scenario.name}": ${message}`,
    });

  const extendTo = {} as Record<Durability, number>;
  for (const d of DURABILITIES) {
    const requested = extension[d].extendToLedgers;
    const max = params.maxEntryTtlLedgers ? params.maxEntryTtlLedgers.value - 1 : Infinity;
    extendTo[d] = Math.min(requested, max);
    if (extension[d].strategy === 'extend' && requested > max) {
      if (max <= extension[d].thresholdLedgers) {
        throw new Error(
          `Scenario "${scenario.name}": ${d} thresholdLedgers is not below the network maximum TTL (${max})`,
        );
      }
      warn(
        'EXTENSION_CLAMPED',
        `${d} extendToLedgers ${requested} was reduced to ${max}, the network maximum.`,
      );
    }
  }

  const cohorts: Cohort[] = [];
  let incomplete = false;
  for (const e of observed) {
    if (e.observedStatus === 'unsupported') continue;
    if (e.missing.length > 0) {
      incomplete = true;
      continue;
    }
    cohorts.push({
      entryId: e.id,
      durability: e.durability!,
      count: 1,
      initialSizeBytes: e.sizeBytes!,
      sizeBytes: e.sizeBytes!,
      liveUntil: e.liveUntilLedger!,
      live: e.observedStatus === 'live',
      expirationLedger: e.observedStatus === 'live' ? undefined : e.liveUntilLedger! + 1,
      extensions: 0,
      tally: new CostTally(),
    });
  }

  const initialTtl = {} as Record<Durability, number | undefined>;
  for (const d of DURABILITIES) {
    const minimum =
      d === 'persistent' ? params.minPersistentTtlLedgers : params.minTemporaryTtlLedgers;
    initialTtl[d] = growth[d].initialTtlLedgers ?? minimum?.value;
    if (growth[d].newEntriesPerInterval > 0 && initialTtl[d] === undefined) {
      incomplete = true;
      warn(
        'INITIAL_TTL_UNAVAILABLE',
        `new ${d} entries are not modelled because neither the network minimum TTL nor initialTtlLedgers is available.`,
      );
    }
  }

  // Nothing can change before the ledger after the observation.
  const firstLedger = observedAt + 1;
  const endOfHorizon = firstLedger + horizonLedgers;
  const totals = new CostTally();
  const intervals: ProjectedInterval[] = [];
  let extensionBudget = MAX_PROJECTED_EXTENSIONS;
  let oversized = false;

  for (let start = firstLedger; start < endOfHorizon; start += intervalLedgers) {
    const end = Math.min(start + intervalLedgers, endOfHorizon); // exclusive
    const tally = new CostTally();
    const counts = { extensions: 0, creations: 0, archivals: 0, removals: 0 };
    const charge = (c: Cohort, component: CostComponent, amount: bigint | undefined) => {
      for (const t of [tally, totals, c.tally]) t.charge(component, amount, c.count);
    };

    // 1. Existing entries grow and pay for the TTL they already hold.
    for (const c of cohorts) {
      const percent = growth[c.durability].entryGrowthPercentPerInterval;
      if (!c.live || c.liveUntil < start || percent === 0) continue;
      const grown = growSize(c.sizeBytes, percent);
      if (!Number.isSafeInteger(grown * c.count)) {
        throw new Error(`Scenario "${scenario.name}": projected entry size is out of range`);
      }
      const prepaidLedgers = c.liveUntil - start + 1;
      charge(
        c,
        'growthRent',
        computeRentStroops(params, c.durability, grown - c.sizeBytes, prepaidLedgers),
      );
      c.sizeBytes = grown;
    }

    // 2. New entries are created with their initial TTL.
    for (const d of DURABILITIES) {
      const { newEntriesPerInterval: count, newEntrySizeBytes: size } = growth[d];
      const ttl = initialTtl[d];
      if (count === 0 || ttl === undefined) continue;
      const cohort: Cohort = {
        durability: d,
        count,
        initialSizeBytes: size,
        sizeBytes: size,
        liveUntil: start + ttl - 1,
        live: true,
        extensions: 0,
        tally: new CostTally(),
      };
      cohorts.push(cohort);
      counts.creations += count;
      charge(cohort, 'creationRent', computeRentStroops(params, d, size, ttl));
      charge(cohort, 'ttlWriteFee', ttlWriteFee);
    }

    // 3. Entries are extended on schedule, or expire.
    for (const c of cohorts) {
      const policy = extension[c.durability];
      while (c.live) {
        const trigger = Math.max(start, c.liveUntil - policy.thresholdLedgers);
        if (policy.strategy === 'none' || trigger > c.liveUntil) {
          if (c.liveUntil + 1 < end) {
            c.live = false;
            c.expirationLedger = c.liveUntil + 1;
            counts[c.durability === 'persistent' ? 'archivals' : 'removals'] += c.count;
          }
          break;
        }
        if (trigger >= end) break;
        if (--extensionBudget < 0) {
          throw new Error(
            `Scenario "${scenario.name}" needs more than ${MAX_PROJECTED_EXTENSIONS} extension steps; widen the gap between thresholdLedgers and extendToLedgers`,
          );
        }
        const extendedUntil = trigger + extendTo[c.durability];
        charge(
          c,
          'extensionRent',
          computeRentStroops(params, c.durability, c.sizeBytes, extendedUntil - c.liveUntil),
        );
        charge(c, 'ttlWriteFee', ttlWriteFee);
        c.liveUntil = extendedUntil;
        c.extensions += 1;
        counts.extensions += c.count;
      }
    }

    const live = cohorts.filter((c) => c.live);
    const sum = (list: Cohort[], size: (c: Cohort) => number) =>
      list.reduce((total, c) => total + size(c) * c.count, 0);
    const fromObserved = live.filter((c) => c.entryId !== undefined);
    const fromCreated = live.filter((c) => c.entryId === undefined);
    const maxSize = params.maxEntrySizeBytes?.value;
    oversized ||= maxSize !== undefined && live.some((c) => c.sizeBytes > maxSize);

    intervals.push({
      index: intervals.length + 1,
      startLedger: start,
      endLedger: end - 1,
      elapsedDaysAtEnd:
        Math.round((((end - firstLedger) * ledgerCloseSeconds) / SECONDS_PER_DAY) * 100) / 100,
      projectedFootprint: {
        observedBaselineBytes: sum(fromObserved, (c) => c.initialSizeBytes),
        entryGrowthBytes: sum(live, (c) => c.sizeBytes - c.initialSizeBytes),
        newEntryBytes: sum(fromCreated, (c) => c.initialSizeBytes),
        persistentBytes: sum(
          live.filter((c) => c.durability === 'persistent'),
          (c) => c.sizeBytes,
        ),
        temporaryBytes: sum(
          live.filter((c) => c.durability === 'temporary'),
          (c) => c.sizeBytes,
        ),
        totalBytes: sum(live, (c) => c.sizeBytes),
        liveEntryCount: sum(live, () => 1),
      },
      projectedExtensions: counts.extensions,
      projectedCreations: counts.creations,
      projectedArchivals: counts.archivals,
      projectedRemovals: counts.removals,
      estimatedCost: tally.result(incomplete),
      cumulativeEstimatedStroops: totals.result(incomplete).totalStroops,
    });
  }

  if (oversized) {
    warn(
      'ENTRY_SIZE_LIMIT_EXCEEDED',
      `projected entry growth exceeds the network limit of ${params.maxEntrySizeBytes!.value} bytes, so the network would reject it.`,
    );
  }

  const byId = new Map(cohorts.map((c) => [c.entryId, c]));
  const entries = observed.map((e): ProjectedEntry => {
    const c = byId.get(e.id);
    const common = {
      id: e.id,
      durability: e.durability,
      observedLiveUntilLedger: e.liveUntilLedger,
      observedSizeBytes: e.sizeBytes,
    };
    if (!c) {
      return {
        ...common,
        outcome: 'not-modelled',
        projectedExtensions: 0,
        estimatedCost: new CostTally().result(true),
      };
    }
    const expired = c.durability === 'persistent' ? 'archived' : 'removed';
    return {
      ...common,
      outcome: c.live ? 'live' : expired,
      projectedLiveUntilLedger: c.liveUntil,
      projectedExpirationLedger: c.expirationLedger,
      projectedExtensions: c.extensions,
      projectedSizeBytes: c.sizeBytes,
      estimatedCost: c.tally.result(false),
    };
  });

  return {
    name: scenario.name,
    assumptions: { extension, growth },
    intervals,
    entries,
    totals: totals.result(incomplete),
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Project storage costs from a validated input. `priorFindings` carries
 * problems met while the observations were retrieved.
 */
export function projectStorageCosts(
  input: ProjectionInput,
  priorFindings: ProjectionFinding[] = [],
): StorageCostProjectionReport {
  const ledger = input.observedAtLedger;
  if (ledger === undefined) {
    throw new Error('observedAtLedger is required to measure remaining TTLs');
  }
  const findings = [...priorFindings];
  const entries = input.entries.map((e) => observeEntry(e, ledger));

  for (const e of entries) {
    const add = (severity: ProjectionFinding['severity'], code: string, message: string) =>
      findings.push({ severity, code, message, entryId: e.id });
    if (e.unsupportedReason)
      add('info', 'ENTRY_UNSUPPORTED', `${e.unsupportedReason}; not projected.`);
    if (e.missing.length > 0) {
      add(
        'warning',
        'ENTRY_INCOMPLETE',
        `Missing ${e.missing.join(', ')}; excluded from cost estimates.`,
      );
    }
    if (e.observedStatus === 'archived') {
      add(
        'warning',
        'ENTRY_ARCHIVED',
        'Persistent entry has already expired and must be restored before use; no future rent is projected.',
      );
    }
    if (e.observedStatus === 'expired') {
      add('info', 'ENTRY_EXPIRED', 'Entry has already expired; no future rent is projected.');
    }
  }
  if (entries.length === 0) {
    findings.push({
      severity: 'warning',
      code: 'NO_ENTRIES',
      message: 'No storage entries were observed; only assumed new entries are projected.',
    });
  }

  const unavailableParameters = NETWORK_PARAMETER_NAMES.filter(
    (name) => input.networkParameters[name] === undefined,
  );
  const limitations = [...PROJECTION_LIMITATIONS];
  if (unavailableParameters.length > 0) {
    limitations.unshift(
      `Unavailable network parameters: ${unavailableParameters.join(', ')}. Costs that depend on them are reported as unavailable, not as zero.`,
    );
  }

  return {
    schemaVersion: PROJECTION_SCHEMA_VERSION,
    kind: 'soroban-storage-cost-projection',
    disclaimer: PROJECTION_DISCLAIMER,
    input,
    observed: {
      ledger,
      entries,
      footprint: {
        persistent: observedFootprint(entries, 'persistent'),
        temporary: observedFootprint(entries, 'temporary'),
      },
    },
    unavailableParameters,
    scenarios: input.scenarios.map((s) => simulateScenario(s, input, ledger, entries, findings)),
    findings,
    limitations,
  };
}
