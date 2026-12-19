/**
 * ISSUE-336: Ledger Header Protocol Upgrade Timeline Inspector
 *
 * Builds a chronological timeline of protocol-version changes recorded in
 * ledger headers across a bounded ledger range. Input comes from either:
 *   - the Horizon /ledgers endpoint (online), or
 *   - previously exported ledger header records (offline JSON, optionally
 *     carrying base64 LedgerHeader XDR).
 *
 * Both paths normalize their records and feed the same pure analysis
 * (analyzeProtocolTimeline), so equivalent inputs produce identical segments,
 * transitions and coverage.
 *
 * Transitions are only reported where the ledger that introduced a version can
 * be established. Missing ledgers never produce a fabricated transition point.
 *
 * Out of scope: Core binary compatibility, transaction protocol compatibility
 * and upgrade readiness assessment.
 */

import fs from 'fs';
import { xdr } from '@stellar/stellar-sdk';
import { normalizeHorizonUrl } from '../utils/urls';

export const DEFAULT_PROTOCOL_TIMELINE_MAX_RANGE = 1000;
const HORIZON_PAGE_LIMIT = 200;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ProtocolObservation {
  sequence: number;
  protocolVersion: number;
}

/** One entry of the optional local protocol release reference dataset. */
export interface ProtocolReleaseRecord {
  protocolVersion: number;
  name?: string;
  coreVersion?: string;
  releasedAt?: string;
}

/** Maintained local reference dataset used to enrich transitions. */
export interface ProtocolReleaseDataset {
  /** Where the metadata came from (e.g. a document or repository reference). */
  source: string;
  /** Version or revision label of the dataset itself. */
  datasetVersion: string;
  releases: ProtocolReleaseRecord[];
}

/** Release metadata attached to a transition; provenance travels with the values. */
export interface ProtocolReleaseMetadata extends ProtocolReleaseRecord {
  source: string;
  datasetVersion: string;
}

export interface ProtocolSegment {
  protocolVersion: number;
  startSequence: number;
  endSequence: number;
  ledgerCount: number;
}

export interface ProtocolTransition {
  fromProtocolVersion: number;
  toProtocolVersion: number;
  /**
   * confirmed: the previous ledger was observed on the old version and the new
   * version is first observed at `transitionSequence`.
   * unresolved: observed ledgers on both sides are separated by missing records,
   * so the transition ledger lies somewhere in the bounded interval.
   */
  status: 'confirmed' | 'unresolved';
  transitionSequence: number | null;
  lastSequenceOnFromVersion: number;
  firstSequenceOnToVersion: number;
  /** Observed protocol values come from ledger headers; this field comes from the reference dataset. */
  releaseMetadata: ProtocolReleaseMetadata | null;
}

export interface ProtocolMissingRange {
  fromSequence: number;
  toSequence: number;
  ledgerCount: number;
}

export interface ProtocolCoverage {
  requestedStartSequence: number;
  requestedEndSequence: number;
  requestedLedgerCount: number;
  observedLedgerCount: number;
  missingLedgerCount: number;
  missingRanges: ProtocolMissingRange[];
  conflictingSequences: number[];
  duplicateRecordCount: number;
  invalidRecordCount: number;
  outOfRangeRecordCount: number;
  outOfOrderInput: boolean;
  coverageRatio: number;
  complete: boolean;
}

export interface ProtocolTimelineResult {
  range: {
    startSequence: number;
    endSequence: number;
    ledgerCount: number;
    maxRange: number;
  };
  coverage: ProtocolCoverage;
  segments: ProtocolSegment[];
  transitions: ProtocolTransition[];
  metadataSource: { source: string; datasetVersion: string } | null;
  warnings: string[];
}

export type ProtocolTimelineSource =
  | { type: 'horizon'; horizonUrl: string; pagesFetched: number }
  | { type: 'file'; path: string; recordCount: number };

export interface ProtocolUpgradeTimelineReport extends ProtocolTimelineResult {
  source: ProtocolTimelineSource;
}

export interface ProtocolTimelineOptions {
  maxRange?: number;
  releaseDataset?: ProtocolReleaseDataset | null;
}

// ---------------------------------------------------------------------------
// Input normalization
// ---------------------------------------------------------------------------

function toNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

/**
 * Normalizes one raw record. Accepts Horizon ledger fields (`sequence`,
 * `protocol_version`) or a `header_xdr` base64 LedgerHeader, which is decoded
 * with the Stellar SDK definitions. Returns a reason string when invalid.
 */
function normalizeRecord(raw: unknown): ProtocolObservation | string {
  if (!raw || typeof raw !== 'object') return 'record is not an object';
  const record = raw as Record<string, unknown>;

  if (typeof record.header_xdr === 'string') {
    let header: xdr.LedgerHeader;
    try {
      header = xdr.LedgerHeader.fromXDR(Buffer.from(record.header_xdr, 'base64'));
    } catch (err) {
      return `header_xdr is not a decodable LedgerHeader (${(err as Error).message})`;
    }
    const sequence = Number(header.ledgerSeq());
    const protocolVersion = Number(header.ledgerVersion());
    if (record.sequence !== undefined && toNonNegativeInt(record.sequence) !== sequence) {
      return `sequence ${String(record.sequence)} does not match header_xdr ledgerSeq ${sequence}`;
    }
    return { sequence, protocolVersion };
  }

  const sequence = toNonNegativeInt(record.sequence);
  if (sequence === null) return 'missing or invalid sequence';
  const protocolVersion = toNonNegativeInt(record.protocol_version);
  if (protocolVersion === null) return 'missing or invalid protocol_version';
  return { sequence, protocolVersion };
}

function validateRange(startSequence: number, endSequence: number, maxRange: number): void {
  if (!Number.isSafeInteger(startSequence) || startSequence < 1) {
    throw new Error('Start sequence must be a positive integer ledger sequence.');
  }
  if (!Number.isSafeInteger(endSequence) || endSequence < startSequence) {
    throw new Error(`End sequence must be an integer greater than or equal to the start sequence (${startSequence}).`);
  }
  if (!Number.isSafeInteger(maxRange) || maxRange < 1) {
    throw new Error('Maximum range must be a positive integer.');
  }
  const requested = endSequence - startSequence + 1;
  if (requested > maxRange) {
    throw new Error(
      `Ledger range has ${requested} ledgers, which exceeds the maximum of ${maxRange}. Narrow the range or raise --max-range.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Pure analysis (shared by online and offline inspection)
// ---------------------------------------------------------------------------

function enrichTransition(
  protocolVersion: number,
  dataset: ProtocolReleaseDataset | null | undefined,
): ProtocolReleaseMetadata | null {
  if (!dataset) return null;
  const release = dataset.releases.find((r) => r.protocolVersion === protocolVersion);
  return release ? { ...release, source: dataset.source, datasetVersion: dataset.datasetVersion } : null;
}

/**
 * Analyzes raw ledger header records for a requested inclusive range.
 * Records may be unsorted, duplicated, out of range or invalid; each case is
 * reported in coverage and warnings rather than silently dropped.
 */
export function analyzeProtocolTimeline(
  rawRecords: unknown[],
  startSequence: number,
  endSequence: number,
  options: ProtocolTimelineOptions = {},
): ProtocolTimelineResult {
  const maxRange = options.maxRange ?? DEFAULT_PROTOCOL_TIMELINE_MAX_RANGE;
  validateRange(startSequence, endSequence, maxRange);

  const warnings: string[] = [];

  // 1. Normalize records and detect input ordering.
  const valid: ProtocolObservation[] = [];
  let invalidRecordCount = 0;
  let firstInvalidIndex = -1;
  let firstInvalidReason = '';
  let outOfOrderInput = false;
  let previousSequence = -1;
  for (let index = 0; index < rawRecords.length; index++) {
    const result = normalizeRecord(rawRecords[index]);
    if (typeof result === 'string') {
      invalidRecordCount++;
      if (firstInvalidIndex === -1) {
        firstInvalidIndex = index;
        firstInvalidReason = result;
      }
      continue;
    }
    if (result.sequence < previousSequence) outOfOrderInput = true;
    previousSequence = result.sequence;
    valid.push(result);
  }
  if (invalidRecordCount > 0) {
    warnings.push(
      `${invalidRecordCount} record(s) skipped as invalid; first problem at record index ${firstInvalidIndex}: ${firstInvalidReason}.`,
    );
  }
  if (outOfOrderInput) {
    warnings.push('Input records were not in ascending sequence order; they were sorted before analysis.');
  }

  // 2. Keep in-range records, resolve duplicates and conflicts per sequence.
  const bySequence = new Map<number, Set<number>>();
  const recordCounts = new Map<number, number>();
  let outOfRangeRecordCount = 0;
  for (const obs of valid) {
    if (obs.sequence < startSequence || obs.sequence > endSequence) {
      outOfRangeRecordCount++;
      continue;
    }
    const versions = bySequence.get(obs.sequence) ?? new Set<number>();
    versions.add(obs.protocolVersion);
    bySequence.set(obs.sequence, versions);
    recordCounts.set(obs.sequence, (recordCounts.get(obs.sequence) ?? 0) + 1);
  }
  if (outOfRangeRecordCount > 0) {
    warnings.push(`${outOfRangeRecordCount} record(s) outside the requested range were ignored.`);
  }

  let duplicateRecordCount = 0;
  const conflictingSequences: number[] = [];
  const resolved = new Map<number, number>();
  for (const [sequence, versions] of bySequence) {
    duplicateRecordCount += (recordCounts.get(sequence) ?? 1) - 1;
    if (versions.size > 1) {
      conflictingSequences.push(sequence);
      continue;
    }
    resolved.set(sequence, [...versions][0]);
  }
  conflictingSequences.sort((a, b) => a - b);
  if (duplicateRecordCount > 0) {
    warnings.push(`${duplicateRecordCount} duplicate ledger record(s) ignored; duplicates agreed on the protocol version.`);
  }
  if (conflictingSequences.length > 0) {
    warnings.push(
      `${conflictingSequences.length} ledger(s) have conflicting protocol versions across duplicate records and were excluded: ${conflictingSequences.join(', ')}.`,
    );
  }

  // 3. Missing ledgers in the requested range.
  const requestedLedgerCount = endSequence - startSequence + 1;
  const missingRanges: ProtocolMissingRange[] = [];
  let runStart: number | null = null;
  for (let seq = startSequence; seq <= endSequence + 1; seq++) {
    const isMissing = seq <= endSequence && !resolved.has(seq);
    if (isMissing && runStart === null) runStart = seq;
    if (!isMissing && runStart !== null) {
      missingRanges.push({ fromSequence: runStart, toSequence: seq - 1, ledgerCount: seq - runStart });
      runStart = null;
    }
  }
  const observedLedgerCount = resolved.size;
  const missingLedgerCount = requestedLedgerCount - observedLedgerCount;
  if (missingLedgerCount > 0) {
    warnings.push(
      `${missingLedgerCount} of ${requestedLedgerCount} ledger(s) in the requested range have no usable record. Transitions are not inferred across missing ledgers.`,
    );
  }

  // 4. Segments: runs of consecutive ledgers sharing one protocol version.
  const segments: ProtocolSegment[] = [];
  const sortedSequences = [...resolved.keys()].sort((a, b) => a - b);
  for (const sequence of sortedSequences) {
    const protocolVersion = resolved.get(sequence) as number;
    const last = segments[segments.length - 1];
    if (last && last.protocolVersion === protocolVersion && last.endSequence + 1 === sequence) {
      last.endSequence = sequence;
      last.ledgerCount++;
    } else {
      segments.push({ protocolVersion, startSequence: sequence, endSequence: sequence, ledgerCount: 1 });
    }
  }

  // 5. Transitions between adjacent segments with differing versions.
  const transitions: ProtocolTransition[] = [];
  for (let i = 1; i < segments.length; i++) {
    const previous = segments[i - 1];
    const next = segments[i];
    if (previous.protocolVersion === next.protocolVersion) continue;

    const contiguous = previous.endSequence + 1 === next.startSequence;
    if (next.protocolVersion < previous.protocolVersion) {
      warnings.push(
        `Protocol version decreased from ${previous.protocolVersion} to ${next.protocolVersion} at ledger ${next.startSequence}; verify the input data.`,
      );
    }
    if (!contiguous) {
      warnings.push(
        `Transition from protocol ${previous.protocolVersion} to ${next.protocolVersion} is unresolved: ledgers ${previous.endSequence + 1}–${next.startSequence - 1} are missing, and intermediate upgrades within that gap cannot be excluded.`,
      );
    }
    transitions.push({
      fromProtocolVersion: previous.protocolVersion,
      toProtocolVersion: next.protocolVersion,
      status: contiguous ? 'confirmed' : 'unresolved',
      transitionSequence: contiguous ? next.startSequence : null,
      lastSequenceOnFromVersion: previous.endSequence,
      firstSequenceOnToVersion: next.startSequence,
      releaseMetadata: enrichTransition(next.protocolVersion, options.releaseDataset),
    });
  }

  const coverageRatio = Math.round((observedLedgerCount / requestedLedgerCount) * 10000) / 10000;

  return {
    range: { startSequence, endSequence, ledgerCount: requestedLedgerCount, maxRange },
    coverage: {
      requestedStartSequence: startSequence,
      requestedEndSequence: endSequence,
      requestedLedgerCount,
      observedLedgerCount,
      missingLedgerCount,
      missingRanges,
      conflictingSequences,
      duplicateRecordCount,
      invalidRecordCount,
      outOfRangeRecordCount,
      outOfOrderInput,
      coverageRatio,
      complete: missingLedgerCount === 0,
    },
    segments,
    transitions,
    metadataSource: options.releaseDataset
      ? { source: options.releaseDataset.source, datasetVersion: options.releaseDataset.datasetVersion }
      : null,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Offline input
// ---------------------------------------------------------------------------

/**
 * Parses exported ledger header records. Accepts a JSON array of records or a
 * Horizon /ledgers page ({ "_embedded": { "records": [...] } }).
 */
export function parseOfflineHeaderRecords(text: string): unknown[] {
  if (text.trim().length === 0) {
    throw new Error('Offline input is empty. Provide a JSON array of ledger header records.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `Offline input is not valid JSON (${(err as Error).message}). Expected a JSON array of ledger header records or a Horizon /ledgers page.`,
    );
  }
  if (Array.isArray(parsed)) return parsed;
  const embedded = (parsed as { _embedded?: { records?: unknown } } | null)?._embedded?.records;
  if (Array.isArray(embedded)) return embedded;
  throw new Error(
    'Offline input must be a JSON array of ledger header records or a Horizon /ledgers page ({"_embedded":{"records":[...]}}).',
  );
}

export function readOfflineHeaderRecords(source: string): unknown[] {
  let text: string;
  try {
    text = fs.readFileSync(source === '-' ? 0 : source, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read offline input '${source}': ${(err as Error).message}`);
  }
  return parseOfflineHeaderRecords(text);
}

/** Parses and validates a local protocol release reference dataset. */
export function parseProtocolReleaseDataset(text: string): ProtocolReleaseDataset {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`Release metadata dataset is not valid JSON (${(err as Error).message}).`);
  }
  const dataset = parsed as Record<string, unknown> | null;
  if (!dataset || typeof dataset !== 'object' || Array.isArray(dataset)) {
    throw new Error('Release metadata dataset must be a JSON object.');
  }
  if (typeof dataset.source !== 'string' || dataset.source.trim() === '') {
    throw new Error('Release metadata dataset must include a non-empty "source" string.');
  }
  if (typeof dataset.datasetVersion !== 'string' || dataset.datasetVersion.trim() === '') {
    throw new Error('Release metadata dataset must include a non-empty "datasetVersion" string.');
  }
  if (!Array.isArray(dataset.releases)) {
    throw new Error('Release metadata dataset must include a "releases" array.');
  }

  const seen = new Set<number>();
  const releases: ProtocolReleaseRecord[] = dataset.releases.map((entry: unknown, index: number) => {
    const release = (entry ?? {}) as Record<string, unknown>;
    const protocolVersion = toNonNegativeInt(release.protocolVersion);
    if (protocolVersion === null) {
      throw new Error(`releases[${index}].protocolVersion must be a non-negative integer.`);
    }
    if (seen.has(protocolVersion)) {
      throw new Error(`Release metadata dataset lists protocol version ${protocolVersion} more than once.`);
    }
    seen.add(protocolVersion);
    const out: ProtocolReleaseRecord = { protocolVersion };
    if (typeof release.name === 'string') out.name = release.name;
    if (typeof release.coreVersion === 'string') out.coreVersion = release.coreVersion;
    if (typeof release.releasedAt === 'string') out.releasedAt = release.releasedAt;
    return out;
  });

  return { source: dataset.source, datasetVersion: dataset.datasetVersion, releases };
}

export function loadProtocolReleaseDataset(path: string): ProtocolReleaseDataset {
  let text: string;
  try {
    text = fs.readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read release metadata dataset '${path}': ${(err as Error).message}`);
  }
  return parseProtocolReleaseDataset(text);
}

/** Offline inspection of previously exported ledger header records. */
export function inspectProtocolUpgradeTimelineOffline(
  source: string,
  startSequence: number,
  endSequence: number,
  options: ProtocolTimelineOptions = {},
): ProtocolUpgradeTimelineReport {
  const records = readOfflineHeaderRecords(source);
  const result = analyzeProtocolTimeline(records, startSequence, endSequence, options);
  return {
    ...result,
    source: { type: 'file', path: source, recordCount: records.length },
  };
}

// ---------------------------------------------------------------------------
// Online input (Horizon)
// ---------------------------------------------------------------------------

/**
 * Fetches ledger records covering [startSequence, endSequence] from Horizon in
 * ascending order. Horizon ledger paging tokens are the ledger ID (sequence << 32),
 * so the cursor is derived from the start sequence rather than the raw sequence.
 * Any failed page aborts the inspection: a partial fetch is never reported as a timeline.
 */
export async function fetchProtocolLedgerRecords(
  horizonUrl: string,
  startSequence: number,
  endSequence: number,
): Promise<{ records: unknown[]; horizonUrl: string; pagesFetched: number }> {
  const normalizedUrl = normalizeHorizonUrl(horizonUrl);
  const records: unknown[] = [];
  let pagesFetched = 0;
  let cursor = (BigInt(Math.max(startSequence - 1, 0)) << 32n).toString();

  for (;;) {
    const params = new URLSearchParams({ order: 'asc', limit: String(HORIZON_PAGE_LIMIT), cursor });
    let response: Response;
    try {
      response = await fetch(`${normalizedUrl}/ledgers?${params}`, {
        headers: { 'User-Agent': 'Stellar-API-Inspector/1.0' },
      });
    } catch (err) {
      throw new Error(
        `Failed to reach Horizon ledgers endpoint at ${normalizedUrl}: ${(err as Error).message}. Check the --horizon URL and network access.`,
      );
    }
    if (!response.ok) {
      throw new Error(
        `Horizon ledgers request failed: HTTP ${response.status} (cursor ${cursor}). The timeline was not built from a partial response; retry, or inspect exported headers with --input.`,
      );
    }
    pagesFetched++;

    const body = (await response.json()) as { _embedded?: { records?: Array<Record<string, unknown>> } };
    const page = body?._embedded?.records ?? [];
    if (page.length === 0) break;

    let reachedEnd = false;
    for (const record of page) {
      if (Number(record.sequence) > endSequence) {
        reachedEnd = true;
        break;
      }
      records.push(record);
    }
    if (reachedEnd) break;

    const next = String(page[page.length - 1].paging_token ?? '');
    if (!/^\d+$/.test(next)) {
      throw new Error('Horizon ledgers page is missing a paging_token; cannot continue pagination.');
    }
    if (BigInt(next) <= BigInt(cursor)) {
      throw new Error(`Horizon pagination did not advance past cursor ${cursor}; aborting to avoid an incomplete timeline.`);
    }
    cursor = next;
  }

  return { records, horizonUrl: normalizedUrl, pagesFetched };
}

/** Online inspection of ledger headers retrieved through Horizon. */
export async function inspectProtocolUpgradeTimelineOnline(
  horizonUrl: string,
  startSequence: number,
  endSequence: number,
  options: ProtocolTimelineOptions = {},
): Promise<ProtocolUpgradeTimelineReport> {
  // Validate before any network request.
  validateRange(startSequence, endSequence, options.maxRange ?? DEFAULT_PROTOCOL_TIMELINE_MAX_RANGE);
  const fetched = await fetchProtocolLedgerRecords(horizonUrl, startSequence, endSequence);
  const result = analyzeProtocolTimeline(fetched.records, startSequence, endSequence, options);
  return {
    ...result,
    source: { type: 'horizon', horizonUrl: fetched.horizonUrl, pagesFetched: fetched.pagesFetched },
  };
}
