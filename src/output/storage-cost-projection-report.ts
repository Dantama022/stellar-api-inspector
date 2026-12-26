/** Table, JSON and CSV renderings of a Soroban storage cost projection. */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import {
  Durability,
  EstimatedCost,
  NETWORK_PARAMETER_NAMES,
  StorageCostProjectionReport,
} from '../services/storage-cost-projection';

export function formatStorageCostProjectionJson(report: StorageCostProjectionReport): string {
  return JSON.stringify({ ok: true, data: report }, null, 2);
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/**
 * One rectangular table for the whole report. `record_type` selects the kind of
 * row and `basis` says whether its values were observed, supplied, assumed or
 * projected.
 */
export const CSV_COLUMNS = [
  'record_type',
  'basis',
  'scenario',
  'id',
  'field',
  'value',
  'contract_id',
  'key_xdr',
  'durability',
  'status',
  'size_bytes',
  'live_until_ledger',
  'remaining_ledgers',
  'expiration_ledger',
  'start_ledger',
  'end_ledger',
  'elapsed_days',
  'observed_baseline_bytes',
  'entry_growth_bytes',
  'new_entry_bytes',
  'persistent_bytes',
  'temporary_bytes',
  'total_bytes',
  'live_entries',
  'extensions',
  'creations',
  'archivals',
  'removals',
  'cost_status',
  'extension_rent_stroops',
  'growth_rent_stroops',
  'creation_rent_stroops',
  'ttl_write_fee_stroops',
  'estimated_total_stroops',
  'cumulative_estimated_stroops',
] as const;
type CsvRow = Partial<Record<(typeof CSV_COLUMNS)[number], string | number | null>>;

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Entry and scenario names are free text; stop spreadsheets running them as formulas.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function costColumns(cost: EstimatedCost): CsvRow {
  return {
    cost_status: cost.status,
    extension_rent_stroops: cost.extensionRentStroops,
    growth_rent_stroops: cost.growthRentStroops,
    creation_rent_stroops: cost.creationRentStroops,
    ttl_write_fee_stroops: cost.ttlWriteFeeStroops,
    estimated_total_stroops: cost.totalStroops,
  };
}

/** Flatten nested assumptions to `extension.persistent.strategy`-style fields. */
function flatten(value: object, prefix = ''): Array<[string, string | number]> {
  return Object.entries(value).flatMap(
    ([key, v]): Array<[string, string | number]> =>
      typeof v === 'object' && v !== null ? flatten(v, `${prefix}${key}.`) : [[prefix + key, v]],
  );
}

export function formatStorageCostProjectionCsv(report: StorageCostProjectionReport): string {
  const rows: CsvRow[] = [
    { record_type: 'metadata', field: 'schemaVersion', value: report.schemaVersion },
    { record_type: 'metadata', field: 'disclaimer', value: report.disclaimer },
    {
      record_type: 'metadata',
      basis: 'observed',
      field: 'observedAtLedger',
      value: report.observed.ledger,
    },
  ];

  for (const name of NETWORK_PARAMETER_NAMES) {
    const p = report.input.networkParameters[name];
    const basis = p ? (p.source === 'network' ? 'observed' : 'supplied') : 'unavailable';
    rows.push({ record_type: 'network_parameter', basis, field: name, value: p?.value });
  }
  const { horizonLedgers, intervalLedgers, ledgerCloseSeconds } = report.input.assumptions;
  for (const [field, value] of flatten({ horizonLedgers, intervalLedgers, ledgerCloseSeconds })) {
    rows.push({ record_type: 'assumption', basis: 'assumed', field, value });
  }
  for (const s of report.scenarios) {
    for (const [field, value] of flatten(s.assumptions)) {
      rows.push({ record_type: 'assumption', basis: 'assumed', scenario: s.name, field, value });
    }
  }

  for (const e of report.observed.entries) {
    rows.push({
      record_type: 'observed_entry',
      basis: 'observed',
      id: e.id,
      contract_id: e.contractId,
      key_xdr: e.keyXdr,
      durability: e.durability,
      status: e.observedStatus,
      size_bytes: e.sizeBytes,
      live_until_ledger: e.liveUntilLedger,
      remaining_ledgers: e.observedRemainingLedgers,
    });
  }

  for (const s of report.scenarios) {
    const common = { basis: 'projected', scenario: s.name };
    for (const i of s.intervals) {
      const f = i.projectedFootprint;
      rows.push({
        ...common,
        ...costColumns(i.estimatedCost),
        record_type: 'interval',
        id: i.index,
        start_ledger: i.startLedger,
        end_ledger: i.endLedger,
        elapsed_days: i.elapsedDaysAtEnd,
        observed_baseline_bytes: f.observedBaselineBytes,
        entry_growth_bytes: f.entryGrowthBytes,
        new_entry_bytes: f.newEntryBytes,
        persistent_bytes: f.persistentBytes,
        temporary_bytes: f.temporaryBytes,
        total_bytes: f.totalBytes,
        live_entries: f.liveEntryCount,
        extensions: i.projectedExtensions,
        creations: i.projectedCreations,
        archivals: i.projectedArchivals,
        removals: i.projectedRemovals,
        cumulative_estimated_stroops: i.cumulativeEstimatedStroops,
      });
    }
    for (const e of s.entries) {
      rows.push({
        ...common,
        ...costColumns(e.estimatedCost),
        record_type: 'projected_entry',
        id: e.id,
        durability: e.durability,
        status: e.outcome,
        size_bytes: e.projectedSizeBytes,
        live_until_ledger: e.projectedLiveUntilLedger,
        expiration_ledger: e.projectedExpirationLedger,
        extensions: e.projectedExtensions,
      });
    }
    rows.push({ ...common, ...costColumns(s.totals), record_type: 'scenario_total' });
  }

  for (const f of report.findings) {
    rows.push({
      record_type: 'finding',
      id: f.entryId,
      status: f.severity,
      field: f.code,
      value: f.message,
    });
  }
  for (const value of report.limitations) rows.push({ record_type: 'limitation', value });

  const lines = rows.map((row) => CSV_COLUMNS.map((c) => csvCell(row[c])).join(','));
  return [CSV_COLUMNS.join(','), ...lines].join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

const show = (v: string | number | null | undefined) =>
  v === null || v === undefined ? 'n/a' : String(v);

function showCost(cost: EstimatedCost): string {
  if (cost.totalStroops === null) return 'unavailable';
  return `${cost.status === 'partial' ? '>= ' : ''}${cost.totalStroops}`;
}

export function formatStorageCostProjectionReport(report: StorageCostProjectionReport): string {
  const heading = (text: string) => `\n${chalk.bold.cyan(`--- ${text} ---`)}`;
  const { horizonLedgers, intervalLedgers, ledgerCloseSeconds } = report.input.assumptions;
  const footprintRow = (d: Durability) => {
    const f = report.observed.footprint[d];
    return [d, String(f.entryCount), String(f.bytes), String(f.unknownSizeCount)];
  };
  const out = [
    chalk.bold.green('=== Soroban Storage Cost Projection ==='),
    chalk.yellow(report.disclaimer),
    heading(`Observed footprint at ledger ${report.observed.ledger}`),
    formatTable([
      ['Durability', 'Entries', 'Bytes', 'Unknown size'],
      footprintRow('persistent'),
      footprintRow('temporary'),
    ]),
  ];

  if (report.observed.entries.length > 0) {
    out.push(
      heading('Observed entries'),
      formatTable([
        ['Entry', 'Durability', 'Status', 'Bytes', 'Live until', 'Remaining'],
        ...report.observed.entries.map((e) => [
          e.id,
          e.durability ?? 'unknown',
          e.observedStatus,
          show(e.sizeBytes),
          show(e.liveUntilLedger),
          show(e.observedRemainingLedgers),
        ]),
      ]),
    );
  }

  out.push(
    heading('Network fee parameters'),
    formatTable([
      ['Parameter', 'Value', 'Source'],
      ...NETWORK_PARAMETER_NAMES.map((name) => {
        const p = report.input.networkParameters[name];
        return [name, show(p?.value), p?.source ?? 'unavailable'];
      }),
    ]),
  );

  for (const s of report.scenarios) {
    out.push(
      heading(`Scenario "${s.name}" (projected)`),
      `Horizon ${horizonLedgers} ledgers in steps of ${intervalLedgers}, assuming ${ledgerCloseSeconds}s per ledger.`,
    );
    for (const d of ['persistent', 'temporary'] as const) {
      const e = s.assumptions.extension[d];
      const g = s.assumptions.growth[d];
      const policy =
        e.strategy === 'extend'
          ? `extend to ${e.extendToLedgers} ledgers when ${e.thresholdLedgers} remain`
          : 'let expire';
      out.push(
        `  ${d}: ${policy}; growth ${g.entryGrowthPercentPerInterval}% and ${g.newEntriesPerInterval} new entries (${g.newEntrySizeBytes} bytes) per interval`,
      );
    }
    out.push(
      formatTable([
        [
          'Ledgers',
          'Days',
          'Bytes',
          'Growth',
          'Extend',
          'Archived',
          'Removed',
          'Est. stroops',
          'Cumulative',
        ],
        ...s.intervals.map((i) => [
          `${i.startLedger}-${i.endLedger}`,
          String(i.elapsedDaysAtEnd),
          String(i.projectedFootprint.totalBytes),
          String(i.projectedFootprint.entryGrowthBytes + i.projectedFootprint.newEntryBytes),
          String(i.projectedExtensions),
          String(i.projectedArchivals),
          String(i.projectedRemovals),
          showCost(i.estimatedCost),
          show(i.cumulativeEstimatedStroops),
        ]),
      ]),
      `Estimated total: ${showCost(s.totals)} stroops (${show(s.totals.totalXlm)} XLM), estimate ${s.totals.status}`,
    );
  }

  if (report.findings.length > 0) {
    out.push(heading('Findings'));
    for (const f of report.findings) {
      out.push(`[${f.severity}] ${f.code}${f.entryId ? ` (${f.entryId})` : ''}: ${f.message}`);
    }
  }
  out.push(heading('Limitations'), ...report.limitations.map((l) => `- ${l}`));
  return out.join('\n');
}
