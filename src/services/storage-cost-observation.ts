/**
 * Read-only retrieval of the observations used by storage cost projections.
 *
 * Only `getLedgerEntries` is called, plus `simulateTransaction` when the caller
 * supplies an envelope to discover storage keys from. Nothing is submitted.
 */

import { createHash } from 'crypto';
import { xdr } from '@stellar/stellar-sdk';
import { rpcCall, RpcFetch } from './rpc-capability-discovery';
import { simulateSorobanTransaction } from './soroban-simulate';
import { buildContractInstanceLedgerKey } from '../utils/xdr';
import {
  classifyLedgerKey,
  computeRentFeePer1Kb,
  NetworkParameterName,
  NetworkParameters,
  ProjectionFinding,
  ProjectionInput,
  StorageEntryInput,
} from './storage-cost-projection';

/** RPC rejects getLedgerEntries requests with more keys than this. */
const MAX_KEYS_PER_REQUEST = 200;

/** `lastModifiedLedgerSeq` and `ext`, which RPC strips from the LedgerEntry XDR. */
const LEDGER_ENTRY_ENVELOPE_BYTES = 8;

const configKey = (id: xdr.ConfigSettingId): string =>
  xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: id })).toXDR(
    'base64',
  );

export const CONFIG_KEYS = {
  ledgerCost: configKey(xdr.ConfigSettingId.configSettingContractLedgerCostV0()),
  archival: configKey(xdr.ConfigSettingId.configSettingStateArchival()),
  entrySize: configKey(xdr.ConfigSettingId.configSettingContractDataEntrySizeBytes()),
  stateSizeWindow: configKey(xdr.ConfigSettingId.configSettingBucketlistSizeWindow()),
  /** CONFIG_SETTING_CONTRACT_LEDGER_COST_EXT_V0 (15): Protocol 23+, unknown to the bundled SDK. */
  ledgerCostExt: Buffer.from([0, 0, 0, 8, 0, 0, 0, 15]).toString('base64'),
} as const;

interface RpcEntry {
  key?: string;
  xdr?: string;
  liveUntilLedgerSeq?: number;
}

export interface ObservationOptions {
  rpcUrl: string;
  timeoutMs?: number;
  fetchFn?: RpcFetch;
  /** Extra base64 ledger keys to inspect. */
  keys?: string[];
  /** Envelope to simulate; its footprint supplies further keys. */
  simulateEnvelopeXdr?: string;
}

async function getLedgerEntries(
  keys: string[],
  o: ObservationOptions,
): Promise<{ entries: Map<string, RpcEntry>; latestLedger?: number }> {
  const entries = new Map<string, RpcEntry>();
  let latestLedger: number | undefined;
  for (let i = 0; i < keys.length; i += MAX_KEYS_PER_REQUEST) {
    const batch = keys.slice(i, i + MAX_KEYS_PER_REQUEST);
    const outcome = await rpcCall(
      o.rpcUrl,
      'getLedgerEntries',
      { keys: batch },
      o.timeoutMs ?? 10_000,
      o.fetchFn,
    );
    if (outcome.networkError) throw new Error(`RPC unreachable: ${outcome.networkError}`);
    if (outcome.body?.error) {
      throw new Error(`RPC error ${outcome.body.error.code}: ${outcome.body.error.message}`);
    }
    const result = outcome.body?.result as
      | { entries?: RpcEntry[] | null; latestLedger?: number }
      | undefined;
    if (!result) throw new Error('getLedgerEntries returned no result');
    for (const entry of result.entries ?? []) if (entry.key) entries.set(entry.key, entry);
    if (typeof result.latestLedger === 'number') {
      latestLedger = Math.max(latestLedger ?? 0, result.latestLedger);
    }
  }
  return { entries, latestLedger };
}

/** Size of the full LedgerEntry XDR. RPC normally returns only its data part. */
export function measureLedgerEntryBytes(entryXdr: string): number | undefined {
  const byteLength = Buffer.from(entryXdr, 'base64').length;
  try {
    xdr.LedgerEntryData.fromXDR(entryXdr, 'base64');
    return byteLength + LEDGER_ENTRY_ENVELOPE_BYTES;
  } catch {
    try {
      xdr.LedgerEntry.fromXDR(entryXdr, 'base64');
      return byteLength;
    } catch {
      return undefined;
    }
  }
}

function decodeNetworkParameters(entries: Map<string, RpcEntry>): {
  parameters: NetworkParameters;
  problems: string[];
} {
  const parameters: NetworkParameters = {};
  const problems: string[] = [];
  const set = (name: NetworkParameterName, value: number | bigint) => {
    const n = Number(value);
    const minimum = name.startsWith('fee') ? 0 : 1;
    if (Number.isSafeInteger(n) && n >= minimum) parameters[name] = { value: n, source: 'network' };
    else problems.push(`${name} has an unusable value (${value})`);
  };
  const read = (label: string, key: string, decode: (entryXdr: string) => void) => {
    const entryXdr = entries.get(key)?.xdr;
    if (!entryXdr) {
      problems.push(`${label} was not returned`);
      return;
    }
    try {
      decode(entryXdr);
    } catch {
      problems.push(`${label} could not be decoded`);
    }
  };
  const setting = (entryXdr: string) =>
    xdr.LedgerEntryData.fromXDR(entryXdr, 'base64').configSetting();
  const big = (v: { toString(): string }) => BigInt(v.toString());

  read('state archival settings', CONFIG_KEYS.archival, (x) => {
    const s = setting(x).stateArchivalSettings();
    set('persistentRentRateDenominator', big(s.persistentRentRateDenominator()));
    set('temporaryRentRateDenominator', big(s.tempRentRateDenominator()));
    set('minPersistentTtlLedgers', s.minPersistentTtl());
    set('minTemporaryTtlLedgers', s.minTemporaryTtl());
    set('maxEntryTtlLedgers', s.maxEntryTtl());
  });
  read('contract data entry size limit', CONFIG_KEYS.entrySize, (x) =>
    set('maxEntrySizeBytes', setting(x).contractDataEntrySizeBytes()),
  );

  // This setting exists only from Protocol 23, whose rent model the projection
  // implements. Without it, the other fee settings have a different meaning.
  let currentRentModel = false;
  read('ledger cost extension settings (Protocol 23+)', CONFIG_KEYS.ledgerCostExt, (x) => {
    const raw = Buffer.from(x, 'base64');
    // Layout: entry type, setting id, txMaxFootprintEntries (u32 each), feeWrite1KB (i64).
    if (raw.length !== 20 || raw.readUInt32BE(0) !== 8 || raw.readUInt32BE(4) !== 15) {
      throw new Error('unexpected layout');
    }
    set('feeWrite1Kb', raw.readBigInt64BE(12));
    currentRentModel = true;
  });
  if (!currentRentModel) return { parameters, problems };

  read('ledger cost settings', CONFIG_KEYS.ledgerCost, (x) => {
    const cost = setting(x).contractLedgerCost();
    set('feeWriteLedgerEntry', big(cost.feeWriteLedgerEntry()));
    // The SDK still uses pre-23 field names; the XDR layout did not change.
    read('Soroban state size window', CONFIG_KEYS.stateSizeWindow, (w) => {
      const samples = setting(w).bucketListSizeWindow().map(big);
      if (samples.length === 0) throw new Error('empty window');
      set(
        'rentFeePer1Kb',
        computeRentFeePer1Kb({
          averageStateSizeBytes: samples.reduce((a, b) => a + b, 0n) / BigInt(samples.length),
          stateTargetSizeBytes: big(cost.bucketListTargetSizeBytes()),
          rentFee1KbLow: big(cost.writeFee1KbBucketListLow()),
          rentFee1KbHigh: big(cost.writeFee1KbBucketListHigh()),
          growthFactor: BigInt(cost.bucketListWriteFeeGrowthFactor()),
        }),
      );
    });
  });
  return { parameters, problems };
}

async function simulatedFootprint(
  o: ObservationOptions,
  envelopeXdr: string,
): Promise<{ keys: string[]; problem?: string }> {
  const sim = await simulateSorobanTransaction({ rpcUrl: o.rpcUrl, envelopeXdr });
  const data = sim.resources?.transactionDataXdr;
  if (!data) return { keys: [], problem: sim.error ?? 'simulation returned no footprint' };
  try {
    const footprint = xdr.SorobanTransactionData.fromXDR(data, 'base64').resources().footprint();
    return {
      keys: [...footprint.readOnly(), ...footprint.readWrite()].map((k) => k.toXDR('base64')),
    };
  } catch {
    return { keys: [], problem: 'the simulated footprint could not be decoded' };
  }
}

function describeKey(keyXdr: string): StorageEntryInput {
  const key = classifyLedgerKey(keyXdr);
  const digest = createHash('sha256').update(keyXdr).digest('hex').slice(0, 12);
  if ('unsupportedReason' in key) return { id: `unsupported:${digest}`, keyXdr, ...key };
  const { contractId, durability, isInstance } = key;
  const id = isInstance ? `instance:${contractId}` : `data:${digest}`;
  return { id, contractId, keyXdr, durability };
}

/**
 * Return a copy of `input` with live measurements and network parameters filled
 * in. Parameters that the user supplied explicitly take precedence.
 */
export async function observeStorage(
  input: ProjectionInput,
  o: ObservationOptions,
): Promise<{ input: ProjectionInput; findings: ProjectionFinding[] }> {
  const findings: ProjectionFinding[] = [];
  const warn = (code: string, message: string, entryId?: string) =>
    findings.push({ severity: 'warning', code, message, ...(entryId ? { entryId } : {}) });

  const discovered = [...input.contractIds.map(buildContractInstanceLedgerKey), ...(o.keys ?? [])];
  if (o.simulateEnvelopeXdr) {
    const { keys, problem } = await simulatedFootprint(o, o.simulateEnvelopeXdr);
    discovered.push(...keys);
    if (problem) warn('SIMULATION_FOOTPRINT_UNAVAILABLE', `No keys were discovered: ${problem}.`);
  }
  const known = new Set(input.entries.map((e) => e.keyXdr));
  const targets = [
    ...input.entries,
    ...[...new Set(discovered)].filter((key) => !known.has(key)).map(describeKey),
  ];

  const storageKeys = targets.flatMap((e) => (e.keyXdr && !e.unsupportedReason ? [e.keyXdr] : []));
  const storage = await getLedgerEntries([...new Set(storageKeys)], o);

  let parameters: NetworkParameters = {};
  let latestLedger = storage.latestLedger;
  try {
    const config = await getLedgerEntries(Object.values(CONFIG_KEYS), o);
    latestLedger ??= config.latestLedger;
    const decoded = decodeNetworkParameters(config.entries);
    parameters = decoded.parameters;
    for (const p of decoded.problems) warn('NETWORK_PARAMETER_UNAVAILABLE', `Network ${p}.`);
  } catch (err) {
    warn(
      'NETWORK_PARAMETER_UNAVAILABLE',
      `Network settings could not be read: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const entries = targets.map((e): StorageEntryInput => {
    if (!e.keyXdr || e.unsupportedReason) return e;
    const found = storage.entries.get(e.keyXdr);
    if (!found) {
      warn('ENTRY_NOT_RETURNED', 'RPC did not return this entry (missing or archived).', e.id);
      // Stale supplied measurements must not be projected as if they were live.
      return { ...e, sizeBytes: undefined, liveUntilLedger: undefined };
    }
    return {
      ...e,
      sizeBytes: found.xdr ? measureLedgerEntryBytes(found.xdr) : undefined,
      liveUntilLedger: found.liveUntilLedgerSeq,
    };
  });

  return {
    input: {
      ...input,
      observedAtLedger: latestLedger ?? input.observedAtLedger,
      entries,
      networkParameters: { ...parameters, ...input.networkParameters },
    },
    findings,
  };
}
