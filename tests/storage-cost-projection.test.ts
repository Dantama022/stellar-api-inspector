import fs from 'fs';
import os from 'os';
import path from 'path';
import { Command } from 'commander';
import { Address, StrKey, xdr } from '@stellar/stellar-sdk';
import {
  computeRentFeePer1Kb,
  computeRentStroops,
  computeTtlWriteStroops,
  parseProjectionInput,
  projectStorageCosts,
} from '../src/services/storage-cost-projection';
import {
  CONFIG_KEYS,
  measureLedgerEntryBytes,
  observeStorage,
} from '../src/services/storage-cost-observation';
import {
  CSV_COLUMNS,
  formatStorageCostProjectionCsv,
  formatStorageCostProjectionJson,
  formatStorageCostProjectionReport,
} from '../src/output/storage-cost-projection-report';
import { registerStorageCostProjectionCommand } from '../src/cli/commands/storage-cost-projection';

/* eslint-disable @typescript-eslint/no-non-null-assertion */

// Round numbers: 1 KB of persistent rent costs 1 stroop per ledger, temporary half that.
const FEES = {
  rentFeePer1Kb: 1000,
  persistentRentRateDenominator: 1000,
  temporaryRentRateDenominator: 2000,
  feeWriteLedgerEntry: 100,
  feeWrite1Kb: 1024, // 48 bytes -> 48 stroops, so one TTL write costs 148
};
const persistent = { id: 'p', durability: 'persistent', sizeBytes: 1024, liveUntilLedger: 1500 };
const temporary = { id: 't', durability: 'temporary', sizeBytes: 1024, liveUntilLedger: 1500 };
const cadence = { extendToLedgers: 1000, thresholdLedgers: 100 };

function rawInput(overrides: Record<string, unknown> = {}, assumptions = {}) {
  return {
    schemaVersion: '1.0',
    observedAtLedger: 1000,
    entries: [persistent, temporary],
    networkParameters: FEES,
    assumptions: {
      horizonLedgers: 2000,
      intervalLedgers: 1000,
      extension: { persistent: cadence, temporary: cadence },
      ...assumptions,
    },
    ...overrides,
  };
}
const project = (overrides?: Record<string, unknown>, assumptions?: object) =>
  projectStorageCosts(parseProjectionInput(rawInput(overrides, assumptions)));

describe('storage cost fee arithmetic', () => {
  const params = parseProjectionInput(rawInput()).networkParameters;

  it('prices rent by size, ledgers and durability, rounding up', () => {
    expect(computeRentStroops(params, 'persistent', 1024, 1000)).toBe(1000n);
    expect(computeRentStroops(params, 'temporary', 1024, 1000)).toBe(500n);
    expect(computeRentStroops(params, 'persistent', 1, 1)).toBe(1n);
    expect(computeTtlWriteStroops(params)).toBe(148n);
  });

  it('returns undefined, not zero, when a parameter is missing', () => {
    expect(computeRentStroops({}, 'persistent', 1024, 1000)).toBeUndefined();
    expect(computeTtlWriteStroops({ feeWrite1Kb: params.feeWrite1Kb })).toBeUndefined();
  });

  it('derives the rent rate below, at and above the state size target', () => {
    const rate = (averageStateSizeBytes: bigint, rentFee1KbLow = 2000n) =>
      computeRentFeePer1Kb({
        averageStateSizeBytes,
        stateTargetSizeBytes: 1000n,
        rentFee1KbLow,
        rentFee1KbHigh: 12000n,
        growthFactor: 5n,
      });
    expect(rate(0n)).toBe(2000n);
    expect(rate(500n)).toBe(7000n);
    expect(rate(1000n)).toBe(12000n);
    expect(rate(1100n)).toBe(17000n);
    // Mainnet uses a negative low bound; the protocol minimum then applies.
    expect(rate(500n, -17000n)).toBe(1000n);
  });
});

describe('storage cost projection engine', () => {
  it('extends persistent entries and permanently removes unextended temporary ones', () => {
    const [scenario] = project().scenarios;
    const [p, t] = scenario.entries;

    // Extensions at 1400 (to 2400) and 2300 (to 3300); 3200 is past the horizon.
    expect(p).toMatchObject({
      outcome: 'live',
      observedLiveUntilLedger: 1500,
      projectedLiveUntilLedger: 3300,
      projectedExtensions: 2,
    });
    expect(p.projectedExpirationLedger).toBeUndefined();
    expect(p.estimatedCost).toMatchObject({
      status: 'complete',
      extensionRentStroops: '1800',
      ttlWriteFeeStroops: '296',
      totalStroops: '2096',
      totalXlm: '0.0002096',
    });
    expect(t).toMatchObject({ outcome: 'removed', projectedExpirationLedger: 1501 });
    expect(t.estimatedCost.totalStroops).toBe('0');

    expect(scenario.intervals.map((i) => i.projectedExtensions)).toEqual([1, 1]);
    expect(scenario.intervals.map((i) => i.projectedRemovals)).toEqual([1, 0]);
    expect(scenario.intervals.map((i) => i.projectedFootprint.totalBytes)).toEqual([1024, 1024]);
    expect(scenario.intervals.map((i) => i.cumulativeEstimatedStroops)).toEqual(['1048', '2096']);
  });

  it('archives persistent entries that are not extended', () => {
    const [scenario] = project({
      entries: [persistent],
      scenarios: [{ name: 'expire', extension: { persistent: { strategy: 'none' } } }],
    }).scenarios;
    expect(scenario.entries[0]).toMatchObject({
      outcome: 'archived',
      projectedExpirationLedger: 1501,
    });
    expect(scenario.intervals[0].projectedArchivals).toBe(1);
    expect(scenario.intervals[1].projectedFootprint.totalBytes).toBe(0);
  });

  it('prices extended temporary entries at the temporary rate', () => {
    const [scenario] = project(
      { entries: [temporary] },
      { extension: { temporary: { strategy: 'extend', ...cadence } } },
    ).scenarios;
    expect(scenario.entries[0].estimatedCost).toMatchObject({
      extensionRentStroops: '900',
      totalStroops: '1196',
    });
  });

  it('handles entries at different TTL boundaries', () => {
    const at = (id: string, liveUntilLedger: number) => ({ ...persistent, id, liveUntilLedger });
    const report = project({
      entries: [
        at('archived', 999),
        at('last-ledger', 1000),
        at('imminent', 1001),
        at('long', 9000),
        { ...temporary, id: 'expired-temp', liveUntilLedger: 999 },
      ],
    });
    expect(report.observed.entries.map((e) => e.observedStatus)).toEqual([
      'archived',
      'live',
      'live',
      'live',
      'expired',
    ]);
    const [archived, last, imminent, long, temp] = report.scenarios[0].entries;
    expect(archived).toMatchObject({ outcome: 'archived', projectedExtensions: 0 });
    // Live when observed, but gone before any transaction could extend it.
    expect(last).toMatchObject({ outcome: 'archived', projectedExpirationLedger: 1001 });
    expect(imminent).toMatchObject({ outcome: 'live' });
    expect(long).toMatchObject({ outcome: 'live', projectedExtensions: 0 });
    expect(temp.outcome).toBe('removed');
    expect(report.findings.map((f) => f.code)).toEqual(['ENTRY_ARCHIVED', 'ENTRY_EXPIRED']);
    expect(report.observed.footprint).toEqual({
      persistent: { entryCount: 3, bytes: 3072, unknownSizeCount: 0 },
      temporary: { entryCount: 0, bytes: 0, unknownSizeCount: 0 },
    });
  });

  it('separates observed footprint, entry growth and new entries', () => {
    const report = project(
      { entries: [{ ...persistent, sizeBytes: 100, liveUntilLedger: 9000 }] },
      {
        growth: {
          persistent: {
            entryGrowthPercentPerInterval: 10,
            newEntriesPerInterval: 2,
            newEntrySizeBytes: 1024,
            initialTtlLedgers: 5000,
          },
        },
      },
    );
    expect(report.observed.footprint.persistent.bytes).toBe(100);
    const [first, second] = report.scenarios[0].intervals;
    expect(first.projectedFootprint).toMatchObject({
      observedBaselineBytes: 100,
      entryGrowthBytes: 10,
      newEntryBytes: 2048,
      totalBytes: 2158,
      liveEntryCount: 3,
    });
    // 110 -> 121; the first batch grows 1024 -> 1127; a second batch is added.
    expect(second.projectedFootprint).toMatchObject({
      observedBaselineBytes: 100,
      entryGrowthBytes: 21 + 2 * 103,
      newEntryBytes: 4096,
    });
    // 10 bytes for the 8000 ledgers already held; 2 entries x 5000 ledgers x 1 KB.
    expect(first.estimatedCost).toMatchObject({
      growthRentStroops: '79',
      creationRentStroops: '10000',
      ttlWriteFeeStroops: '296',
      extensionRentStroops: '0',
      totalStroops: '10375',
    });
  });

  it('covers a horizon that is not a multiple of the interval', () => {
    const { intervals } = project({}, { horizonLedgers: 2500 }).scenarios[0];
    expect(intervals.map((i) => [i.startLedger, i.endLedger])).toEqual([
      [1001, 2000],
      [2001, 3000],
      [3001, 3500],
    ]);
  });

  it('gives the same total whatever the reporting interval', () => {
    const totals = [100, 700, 2000].map(
      (intervalLedgers) => project({}, { intervalLedgers }).scenarios[0].totals.totalStroops,
    );
    expect(new Set(totals)).toEqual(new Set(['2096']));
  });

  it('reports missing fee parameters without inventing a zero cost', () => {
    const none = project({ networkParameters: {} });
    expect(none.scenarios[0].totals).toMatchObject({
      status: 'unavailable',
      totalStroops: null,
      totalXlm: null,
    });
    expect(none.unavailableParameters).toContain('rentFeePer1Kb');
    expect(none.limitations[0]).toContain('rentFeePer1Kb');
    // TTL requirements are still projected.
    expect(none.scenarios[0].entries[0].projectedExtensions).toBe(2);

    const withoutWriteFee = { ...FEES, feeWrite1Kb: undefined };
    expect(project({ networkParameters: withoutWriteFee }).scenarios[0].totals).toMatchObject({
      status: 'partial',
      extensionRentStroops: '1800',
      ttlWriteFeeStroops: null,
      totalStroops: '1800',
    });
  });

  it('excludes incomplete and unsupported entries and says so', () => {
    const report = project({
      entries: [
        persistent,
        { id: 'no-size', durability: 'persistent', liveUntilLedger: 1500 },
        { id: 'no-ttl', durability: 'temporary', sizeBytes: 50 },
        { id: 'odd', durability: 'instance' },
      ],
    });
    const [scenario] = report.scenarios;
    expect(scenario.entries.map((e) => e.outcome)).toEqual([
      'live',
      'not-modelled',
      'not-modelled',
      'not-modelled',
    ]);
    expect(scenario.entries[1].estimatedCost.totalStroops).toBeNull();
    expect(scenario.totals).toMatchObject({ status: 'partial', totalStroops: '2096' });
    expect(report.observed.footprint.persistent.unknownSizeCount).toBe(1);
    expect(report.findings.map((f) => [f.entryId, f.code])).toEqual([
      ['no-size', 'ENTRY_INCOMPLETE'],
      ['no-ttl', 'ENTRY_INCOMPLETE'],
      ['odd', 'ENTRY_UNSUPPORTED'],
    ]);
  });

  it('flags new entries whose initial TTL is unknown, and oversized growth', () => {
    const growth = { temporary: { newEntriesPerInterval: 1, newEntrySizeBytes: 10 } };
    const report = project({}, { growth });
    expect(report.scenarios[0].totals.status).toBe('partial');
    expect(report.findings.map((f) => f.code)).toContain('INITIAL_TTL_UNAVAILABLE');

    const big = project(
      { networkParameters: { ...FEES, maxEntrySizeBytes: 1100 } },
      { growth: { persistent: { entryGrowthPercentPerInterval: 50 } } },
    );
    expect(big.findings.map((f) => f.code)).toContain('ENTRY_SIZE_LIMIT_EXCEEDED');
  });

  it('caps extensions at the network maximum TTL', () => {
    const report = project({ networkParameters: { ...FEES, maxEntryTtlLedgers: 501 } });
    expect(report.findings.map((f) => f.code)).toContain('EXTENSION_CLAMPED');
    // 1400 -> 1900, then every 400 ledgers: 1800, 2200, 2600, 3000.
    expect(report.scenarios[0].entries[0]).toMatchObject({
      projectedExtensions: 5,
      projectedLiveUntilLedger: 3500,
    });
    expect(() => project({ networkParameters: { ...FEES, maxEntryTtlLedgers: 50 } })).toThrow(
      'maximum TTL',
    );
  });

  it('refuses unbounded extension schedules', () => {
    const tight = { extendToLedgers: 101, thresholdLedgers: 100 };
    expect(() =>
      project(
        {},
        { horizonLedgers: 500_000, intervalLedgers: 500_000, extension: { persistent: tight } },
      ),
    ).toThrow('extension steps');
  });
});

describe('projection input schema', () => {
  it('applies documented defaults', () => {
    const { assumptions, scenarios } = parseProjectionInput({ schemaVersion: '1.0' });
    expect(assumptions).toMatchObject({
      horizonLedgers: 1_555_200,
      intervalLedgers: 518_400,
      ledgerCloseSeconds: 5,
      extension: {
        persistent: { strategy: 'extend', extendToLedgers: 518_400, thresholdLedgers: 120_960 },
        temporary: { strategy: 'none' },
      },
    });
    expect(scenarios.map((s) => s.name)).toEqual(['baseline']);
  });

  it('reports every problem at once', () => {
    expect(() =>
      parseProjectionInput({ schemaVersion: '2.0', entries: [{ sizeBytes: -1 }], x: 1 }),
    ).toThrow(
      /input\.x is not a recognised field; schemaVersion must be "1\.0"; entries\[0\]\.sizeBytes/,
    );
    expect(() => project({ entries: [persistent, persistent] })).toThrow('duplicate entry id "p"');
    expect(() =>
      project({ networkParameters: { ...FEES, persistentRentRateDenominator: 0 } }),
    ).toThrow('persistentRentRateDenominator');
    expect(() =>
      project({}, { extension: { persistent: { extendToLedgers: 5, thresholdLedgers: 5 } } }),
    ).toThrow('must be less than');
    expect(() => project({ observedAtLedger: undefined })).toThrow('observedAtLedger is required');
  });
});

// ---------------------------------------------------------------------------
// RPC observation
// ---------------------------------------------------------------------------

const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 7));
/** Build a void `ext` union; the SDK typings omit its discriminant argument. */
const v0 = <T>(Union: new () => T): T => new (Union as new (discriminant: number) => T)(0);
const i64 = (n: number) => xdr.Int64.fromString(String(n));

function contractDataKey(name: string, durability: xdr.ContractDataDurability): string {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(CONTRACT).toScAddress(),
      key: xdr.ScVal.scvSymbol(name),
      durability,
    }),
  ).toXDR('base64');
}
function contractData(name: string, durability: xdr.ContractDataDurability) {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: v0(xdr.ExtensionPoint),
      contract: Address.fromString(CONTRACT).toScAddress(),
      key: xdr.ScVal.scvSymbol(name),
      durability,
      val: xdr.ScVal.scvU32(1),
    }),
  );
}
const PERSISTENT_KEY = contractDataKey('p', xdr.ContractDataDurability.persistent());
const TEMPORARY_KEY = contractDataKey('t', xdr.ContractDataDurability.temporary());
const CODE_KEY = xdr.LedgerKey.contractCode(
  new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 1) }),
).toXDR('base64');

// Settings returned by mainnet on 2026-12-22.
const SETTINGS: Record<string, string> = {
  [CONFIG_KEYS.ledgerCost]:
    'AAAACAAAAAIAAAfQAAYagAAAB9AABIgoAAAAyAADDUAAAADIAAIEAAAAAAAAAAMNAAAAAAAABOIAAAAAAAAA3wAAAACy0F4A////////vZgAAAAAAAAnEAAAE4g=',
  [CONFIG_KEYS.archival]:
    'AAAACAAAAAoAL3YAAABDgAAfpAAAAAAAAAAEvwAAAAAAAAl+AAAD6AAAAB4AAABAAAehIAAAAAc=',
  [CONFIG_KEYS.ledgerCostExt]: 'AAAACAAAAA8AAAGQAAAAAAAAAbU=',
  [CONFIG_KEYS.entrySize]: xdr.LedgerEntryData.configSetting(
    xdr.ConfigSettingEntry.configSettingContractDataEntrySizeBytes(65536),
  ).toXDR('base64'),
  [CONFIG_KEYS.stateSizeWindow]: xdr.LedgerEntryData.configSetting(
    xdr.ConfigSettingEntry.configSettingBucketlistSizeWindow(
      [2_700_000_000, 2_900_000_000].map((n) => xdr.Uint64.fromString(String(n))),
    ),
  ).toXDR('base64'),
};

function mockRpc(ledger: Record<string, { xdr: string; liveUntilLedgerSeq?: number }>) {
  const methods: string[] = [];
  const fetchFn = (async (_url: string, init: { body: string }) => {
    const { method, params } = JSON.parse(init.body);
    methods.push(method);
    const entries = (params.keys as string[])
      .filter((key) => ledger[key])
      .map((key) => ({ key, ...ledger[key] }));
    return { status: 200, json: async () => ({ result: { entries, latestLedger: 5000 } }) };
  }) as unknown as typeof fetch;
  return { fetchFn, methods };
}
const settingsLedger = Object.fromEntries(
  Object.entries(SETTINGS).map(([key, value]) => [key, { xdr: value }]),
);
const emptyInput = () => parseProjectionInput({ schemaVersion: '1.0' });

describe('storage observation', () => {
  it('measures the full LedgerEntry whether or not RPC strips its envelope', () => {
    const data = contractData('p', xdr.ContractDataDurability.persistent());
    const entry = new xdr.LedgerEntry({
      lastModifiedLedgerSeq: 1,
      data,
      ext: v0(xdr.LedgerEntryExt),
    });
    const size = entry.toXDR().length;
    expect(measureLedgerEntryBytes(entry.toXDR('base64'))).toBe(size);
    expect(measureLedgerEntryBytes(data.toXDR('base64'))).toBe(size);
    expect(measureLedgerEntryBytes('AAAA')).toBeUndefined();
  });

  it('reads entries and parameters using only getLedgerEntries', async () => {
    const { fetchFn, methods } = mockRpc({
      ...settingsLedger,
      [PERSISTENT_KEY]: {
        xdr: contractData('p', xdr.ContractDataDurability.persistent()).toXDR('base64'),
        liveUntilLedgerSeq: 6000,
      },
      [TEMPORARY_KEY]: {
        xdr: contractData('t', xdr.ContractDataDurability.temporary()).toXDR('base64'),
        liveUntilLedgerSeq: 5100,
      },
    });
    const { input, findings } = await observeStorage(emptyInput(), {
      rpcUrl: 'http://rpc.test',
      fetchFn,
      keys: [PERSISTENT_KEY, TEMPORARY_KEY, CODE_KEY],
    });
    expect(findings).toEqual([]);
    expect(input.observedAtLedger).toBe(5000);
    expect(input.entries).toMatchObject([
      { durability: 'persistent', contractId: CONTRACT, liveUntilLedger: 6000 },
      { durability: 'temporary', contractId: CONTRACT, liveUntilLedger: 5100 },
      { unsupportedReason: expect.stringContaining('contractCode') },
    ]);
    const values = Object.fromEntries(
      Object.entries(input.networkParameters).map(([k, v]) => [k, v.value]),
    );
    expect(values).toEqual({
      // 27000 * 2.8e9 / 3e9 - 17000
      rentFeePer1Kb: 8200,
      persistentRentRateDenominator: 1215,
      temporaryRentRateDenominator: 2430,
      feeWriteLedgerEntry: 1250,
      feeWrite1Kb: 437,
      minPersistentTtlLedgers: 2_073_600,
      minTemporaryTtlLedgers: 17_280,
      maxEntryTtlLedgers: 3_110_400,
      maxEntrySizeBytes: 65_536,
    });

    projectStorageCosts(input, findings);
    expect(new Set(methods)).toEqual(new Set(['getLedgerEntries']));
  });

  it('does not trust pre-Protocol 23 fee settings', async () => {
    const older = { ...settingsLedger };
    delete older[CONFIG_KEYS.ledgerCostExt];
    const { input, findings } = await observeStorage(emptyInput(), {
      rpcUrl: 'http://rpc.test',
      fetchFn: mockRpc(older).fetchFn,
    });
    expect(input.networkParameters.rentFeePer1Kb).toBeUndefined();
    expect(input.networkParameters.feeWriteLedgerEntry).toBeUndefined();
    expect(input.networkParameters.maxEntryTtlLedgers?.source).toBe('network');
    expect(findings.map((f) => f.code)).toEqual(['NETWORK_PARAMETER_UNAVAILABLE']);
  });

  it('discards stale measurements for entries RPC no longer returns, and keeps supplied fees', async () => {
    const { input, findings } = await observeStorage(
      parseProjectionInput({
        schemaVersion: '1.0',
        entries: [{ id: 'gone', keyXdr: PERSISTENT_KEY, sizeBytes: 99, liveUntilLedger: 9999 }],
        networkParameters: { rentFeePer1Kb: 5 },
      }),
      { rpcUrl: 'http://rpc.test', fetchFn: mockRpc(settingsLedger).fetchFn },
    );
    expect(input.entries[0].sizeBytes).toBeUndefined();
    expect(findings).toMatchObject([{ code: 'ENTRY_NOT_RETURNED', entryId: 'gone' }]);
    expect(input.networkParameters.rentFeePer1Kb).toEqual({ value: 5, source: 'supplied' });
    expect(projectStorageCosts(input, findings).scenarios[0].entries[0].outcome).toBe(
      'not-modelled',
    );
  });

  it('discovers keys from a simulated footprint without submitting', async () => {
    const readOnly = [xdr.LedgerKey.fromXDR(PERSISTENT_KEY, 'base64')];
    const transactionData = new xdr.SorobanTransactionData({
      ext: v0(xdr.ExtensionPoint),
      resources: new xdr.SorobanResources({
        footprint: new xdr.LedgerFootprint({ readOnly, readWrite: [] }),
        instructions: 0,
        readBytes: 0,
        writeBytes: 0,
      }),
      resourceFee: i64(1),
    }).toXDR('base64');
    const simulated: string[] = [];
    const spy = jest.spyOn(globalThis, 'fetch').mockImplementation((async (
      _url: string,
      init: { body: string },
    ) => {
      simulated.push(JSON.parse(init.body).method);
      return { ok: true, json: async () => ({ result: { transactionData, minResourceFee: '1' } }) };
    }) as unknown as typeof fetch);
    try {
      const { input } = await observeStorage(emptyInput(), {
        rpcUrl: 'http://rpc.test',
        fetchFn: mockRpc(settingsLedger).fetchFn,
        simulateEnvelopeXdr: 'AAAA',
      });
      expect(input.entries.map((e) => e.keyXdr)).toEqual([PERSISTENT_KEY]);
      expect(simulated).toEqual(['simulateTransaction']);
    } finally {
      spy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// Exports and CLI
// ---------------------------------------------------------------------------

/** Minimal parser for quoted CSV fields. */
function parseCsv(text: string): Array<Record<string, string>> {
  const rows = text
    .trimEnd()
    .split('\n')
    .map((line) =>
      [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) =>
        m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2],
      ),
    );
  return rows.slice(1).map((r) => Object.fromEntries(rows[0].map((c, i) => [c, r[i]])));
}

describe('storage cost projection exports', () => {
  const report = project({ scenarios: [{ name: 'a, "b"' }, { name: '=cmd()' }] });
  const csv = formatStorageCostProjectionCsv(report);
  const rows = parseCsv(csv);
  const ofType = (type: string) => rows.filter((r) => r.record_type === type);

  it('keeps CSV and JSON consistent', () => {
    const { data } = JSON.parse(formatStorageCostProjectionJson(report));
    expect(data).toEqual(JSON.parse(JSON.stringify(report)));
    expect(csv.split('\n')[0]).toBe(CSV_COLUMNS.join(','));

    const intervals = data.scenarios.flatMap((s: any) => s.intervals);
    expect(ofType('interval').map((r) => r.estimated_total_stroops)).toEqual(
      intervals.map((i: any) => i.estimatedCost.totalStroops),
    );
    expect(ofType('interval').map((r) => r.total_bytes)).toEqual(
      intervals.map((i: any) => String(i.projectedFootprint.totalBytes)),
    );
    expect(ofType('scenario_total').map((r) => r.estimated_total_stroops)).toEqual(
      data.scenarios.map((s: any) => s.totals.totalStroops),
    );
  });

  it('preserves assumptions, measurements and their basis in CSV', () => {
    expect(ofType('observed_entry')).toMatchObject([
      { id: 'p', basis: 'observed', size_bytes: '1024', live_until_ledger: '1500' },
      { id: 't', basis: 'observed', durability: 'temporary', remaining_ledgers: '500' },
    ]);
    expect(ofType('assumption')).toContainEqual(
      expect.objectContaining({
        scenario: 'a, "b"',
        field: 'extension.persistent.extendToLedgers',
        value: '1000',
      }),
    );
    const params = ofType('network_parameter');
    expect(params.find((r) => r.field === 'rentFeePer1Kb')).toMatchObject({ basis: 'supplied' });
    expect(params.find((r) => r.field === 'maxEntrySizeBytes')).toMatchObject({
      basis: 'unavailable',
      value: '',
    });
    expect(ofType('interval').every((r) => r.basis === 'projected')).toBe(true);
    expect(ofType('metadata').some((r) => r.value.includes('not actual network charges'))).toBe(
      true,
    );
    expect(ofType('interval')[2].scenario).toBe("'=cmd()");
  });

  it('labels estimates and lower bounds in the table', () => {
    expect(formatStorageCostProjectionReport(report)).toContain('not actual network charges');
    expect(formatStorageCostProjectionReport(project({ networkParameters: {} }))).toContain(
      'Estimated total: unavailable',
    );
  });
});

describe('storage-cost-projection command', () => {
  let dir: string;
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-cost-'));
    stdout = '';
    stderr = '';
    jest.spyOn(process.stdout, 'write').mockImplementation((s) => ((stdout += s), true));
    jest.spyOn(process.stderr, 'write').mockImplementation((s) => ((stderr += s), true));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.exitCode = undefined;
    fs.rmSync(dir, { recursive: true });
  });

  async function run(input: unknown, ...args: string[]) {
    const file = path.join(dir, 'input.json');
    fs.writeFileSync(file, JSON.stringify(input));
    const program = new Command();
    registerStorageCostProjectionCommand(program);
    await program.parseAsync(['storage-cost-projection', '--input', file, ...args], {
      from: 'user',
    });
  }

  it('works offline and can replay the input stored in its own report', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    await run(
      rawInput({
        contractIds: [CONTRACT],
        entries: [{ ...persistent, contractId: CONTRACT, keyXdr: PERSISTENT_KEY }],
      }),
      '--json',
    );
    const first = stdout;
    stdout = '';
    await run(JSON.parse(first).data.input, '--json');
    expect(stdout).toBe(first);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('lets flags override the input file', async () => {
    await run(
      rawInput(),
      '--json',
      '--days',
      '1',
      '--interval-days',
      '0.5',
      '--growth-percent',
      '3',
    );
    const { assumptions } = JSON.parse(stdout).data.input;
    expect(assumptions).toMatchObject({
      horizonLedgers: 17_280,
      intervalLedgers: 8640,
      growth: { temporary: { entryGrowthPercentPerInterval: 3 } },
    });
  });

  it('writes CSV to a file', async () => {
    const out = path.join(dir, 'out.csv');
    await run(rawInput(), '--format', 'csv', '--output', out);
    expect(stdout).toBe('');
    expect(fs.readFileSync(out, 'utf8')).toBe(formatStorageCostProjectionCsv(project()));
  });

  it('fails clearly on bad input', async () => {
    await run(rawInput(), '--growth-percent', 'lots');
    expect(stderr).toContain('--growth-percent must be a number');
    expect(process.exitCode).toBe(1);
    await run(rawInput({ contractIds: [CONTRACT] }), '--json');
    expect(JSON.parse(stdout)).toMatchObject({
      ok: false,
      error: expect.stringContaining('--rpc'),
    });
  });
});
