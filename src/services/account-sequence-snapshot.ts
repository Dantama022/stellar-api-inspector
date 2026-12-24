/**
 * ISSUE-331: Account sequence ledger reference inspector.
 *
 * Explains an account's sequence number together with the ledger reference that
 * Horizon reports for it (sequence_ledger / sequence_time), and, when a previous
 * saved account response is supplied, compares the two snapshots. Read-only.
 *
 * Scope limits:
 * - Does not analyse pending transactions, sequence gaps, or transaction readiness.
 * - Does not infer transaction counts or exact sequence consumption from a difference.
 * - Does not reconstruct historical account states.
 *
 * Observed values (read from the account response) are kept separate from the
 * interpretation of differences, which is always labelled as observed arithmetic.
 */

import { Horizon, StrKey } from '@stellar/stellar-sdk';
import { normalizeHorizonUrl } from '../utils/urls';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DiagnosticSeverity = 'error' | 'warning' | 'info';
export type DiagnosticScope = 'current' | 'previous' | 'comparison';
export type ReportStatus = 'ok' | 'warning' | 'error' | 'inconclusive';

export interface SequenceDiagnostic {
  code: string;
  severity: DiagnosticSeverity;
  scope: DiagnosticScope;
  message: string;
}

export interface ParsedSequenceSnapshot {
  accountId: string | null;
  /** Decimal sequence number as reported by Horizon, or null when missing or malformed */
  sequence: string | null;
  /** Ledger in which the sequence was last changed, or null when unavailable */
  sequenceLedger: number | null;
  /** ISO-8601 close time of sequenceLedger, or null when unavailable */
  sequenceTime: string | null;
  /** Explicit notes about missing or malformed account metadata */
  metadataIssues: string[];
}

export type ComparisonStatus = 'increased' | 'decreased' | 'unchanged' | 'inconclusive' | 'failed';
export type LedgerReferenceCheck = 'checked' | 'unavailable' | 'not_performed';

export interface SequenceComparison {
  previousAccountId: string | null;
  status: ComparisonStatus;
  previousSequence: string | null;
  currentSequence: string | null;
  /** current minus previous, as observed arithmetic only. Not a transaction count. */
  observedDifference: string | null;
  ledgerReferenceCheck: LedgerReferenceCheck;
}

export interface SnapshotView {
  source: 'horizon' | 'file';
  accountId: string | null;
  sequence: string | null;
  ledgerReference: {
    /** false when the ledger reference is not present in the response */
    available: boolean;
    sequenceLedger: number | null;
    sequenceTime: string | null;
  };
}

export interface SequenceSnapshotReport {
  accountId: string;
  source: 'horizon' | 'file';
  horizonUrl: string | null;
  generatedAt: string;
  status: ReportStatus;
  current: SnapshotView;
  previous: SnapshotView | null;
  comparison: SequenceComparison | null;
  diagnostics: SequenceDiagnostic[];
  /** Explicit notes about missing or malformed account metadata */
  metadataIssues: string[];
  scopeNote: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Stellar sequence numbers are signed 64-bit integers. */
const INT64_MAX = BigInt('9223372036854775807');
/** Ledger sequences are unsigned 32-bit integers; valid ledgers start at 1. */
const UINT32_MAX = 4294967295;

const SCOPE_NOTE =
  'Observed values come from the supplied or live account response. sequence_ledger is the ledger in which Horizon reports the sequence was last changed; it is not the ledger of any pending transaction. Sequence differences are observed arithmetic and are not transaction counts: one change may reflect one or more transactions or a bump-sequence operation, and this comparison cannot attribute it.';

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates a Stellar account ID (G-address). */
export function isValidAccountId(accountId: string): boolean {
  return StrKey.isValidEd25519PublicKey(accountId);
}

function parseSequenceValue(value: unknown, issues: string[]): string | null {
  if (value === undefined) {
    issues.push('sequence is missing.');
    return null;
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value) || BigInt(value) > INT64_MAX) {
    issues.push(`sequence is malformed: ${JSON.stringify(value)}`);
    return null;
  }
  return BigInt(value).toString();
}

function parseSequenceLedger(value: unknown, issues: string[]): number | null {
  if (value === undefined) {
    issues.push('sequence_ledger is missing; the ledger reference is unavailable.');
    return null;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > UINT32_MAX) {
    issues.push(
      `sequence_ledger is malformed: ${JSON.stringify(value)}; the ledger reference is unavailable.`,
    );
    return null;
  }
  return value;
}

function parseSequenceTime(value: unknown, issues: string[]): string | null {
  if (value === undefined) {
    issues.push('sequence_time is missing.');
    return null;
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    issues.push(`sequence_time is malformed: ${JSON.stringify(value)}`);
    return null;
  }
  const date = new Date(Number(value) * 1000);
  if (Number.isNaN(date.getTime())) {
    issues.push(`sequence_time is out of range: ${value}`);
    return null;
  }
  return date.toISOString();
}

/**
 * Extracts account ID, sequence and ledger reference from a Horizon account
 * response (live or saved). Never throws; problems are reported in metadataIssues.
 */
export function parseSequenceSnapshot(raw: unknown): ParsedSequenceSnapshot {
  if (!isRecord(raw)) {
    return {
      accountId: null,
      sequence: null,
      sequenceLedger: null,
      sequenceTime: null,
      metadataIssues: [
        'Account response is not a JSON object; account_id, sequence and ledger reference are missing.',
      ],
    };
  }

  const metadataIssues: string[] = [];

  let accountId: string | null = null;
  const rawId = raw.id ?? raw.account_id;
  if (typeof rawId !== 'string' || rawId.length === 0) {
    metadataIssues.push('account_id is missing.');
  } else if (!isValidAccountId(rawId)) {
    metadataIssues.push(`account_id is not a valid Stellar account ID: ${rawId}`);
  } else {
    accountId = rawId;
  }

  return {
    accountId,
    sequence: parseSequenceValue(raw.sequence, metadataIssues),
    sequenceLedger: parseSequenceLedger(raw.sequence_ledger, metadataIssues),
    sequenceTime: parseSequenceTime(raw.sequence_time, metadataIssues),
    metadataIssues,
  };
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

function snapshotDiagnostics(
  parsed: ParsedSequenceSnapshot,
  scope: 'current' | 'previous',
): SequenceDiagnostic[] {
  const diagnostics: SequenceDiagnostic[] = [];
  if (parsed.sequence === null) {
    diagnostics.push({
      code: 'SEQUENCE_UNAVAILABLE',
      severity: scope === 'current' ? 'error' : 'warning',
      scope,
      message: `The sequence could not be read from the ${scope} account response; see metadataIssues.`,
    });
  }
  if (parsed.sequenceLedger === null) {
    diagnostics.push({
      code: 'LEDGER_REFERENCE_UNAVAILABLE',
      severity: 'warning',
      scope,
      message: `The ${scope} account response has no usable sequence_ledger. The ledger in which this sequence was observed is unconfirmed.`,
    });
  }
  return diagnostics;
}

export interface SequenceComparisonResult {
  status: ComparisonStatus;
  observedDifference: string;
  ledgerReferenceCheck: LedgerReferenceCheck;
  diagnostics: SequenceDiagnostic[];
}

/**
 * Compares two snapshots of the same account. Both sequences must be present.
 * Sequence values are never reduced to a transaction count.
 */
export function compareSequenceSnapshots(
  previous: ParsedSequenceSnapshot,
  current: ParsedSequenceSnapshot,
): SequenceComparisonResult {
  if (previous.sequence === null || current.sequence === null) {
    throw new Error('compareSequenceSnapshots requires both sequence values');
  }

  const before = BigInt(previous.sequence);
  const after = BigInt(current.sequence);
  const status: ComparisonStatus = after > before ? 'increased' : after < before ? 'decreased' : 'unchanged';
  const diagnostics: SequenceDiagnostic[] = [];

  if (status === 'decreased') {
    diagnostics.push({
      code: 'SEQUENCE_DECREASED',
      severity: 'error',
      scope: 'comparison',
      message:
        'The sequence is lower in the current snapshot than in the previous one. Protocol rules do not allow an account sequence to decrease; the snapshots are likely out of order or come from different accounts or sources.',
    });
  }

  if (previous.sequenceLedger === null || current.sequenceLedger === null) {
    return {
      status,
      observedDifference: (after - before).toString(),
      ledgerReferenceCheck: 'unavailable',
      diagnostics,
    };
  }

  const previousLedger = previous.sequenceLedger;
  const currentLedger = current.sequenceLedger;
  if (currentLedger < previousLedger) {
    diagnostics.push({
      code: 'LEDGER_REFERENCE_REGRESSED',
      severity: 'error',
      scope: 'comparison',
      message: `The current sequence_ledger (${currentLedger}) is earlier than the previous one (${previousLedger}). The last-change ledger cannot move backwards; verify snapshot order and provenance.`,
    });
  } else if (status === 'unchanged' && currentLedger !== previousLedger) {
    diagnostics.push({
      code: 'LEDGER_REFERENCE_CHANGED_WITHOUT_SEQUENCE_CHANGE',
      severity: 'warning',
      scope: 'comparison',
      message: `The sequence is unchanged but sequence_ledger differs (${previousLedger} vs ${currentLedger}). The reported last-change ledger should only move when the sequence changes.`,
    });
  } else if (status !== 'unchanged' && currentLedger === previousLedger) {
    diagnostics.push({
      code: 'LEDGER_REFERENCE_NOT_ADVANCED',
      severity: 'warning',
      scope: 'comparison',
      message: `The sequence changed but sequence_ledger did not advance (both ${currentLedger}). The change cannot be placed in a later ledger from these snapshots.`,
    });
  }

  return {
    status,
    observedDifference: (after - before).toString(),
    ledgerReferenceCheck: 'checked',
    diagnostics,
  };
}

// ---------------------------------------------------------------------------
// Report assembly
// ---------------------------------------------------------------------------

export interface BuildSequenceSnapshotReportInput {
  accountId: string;
  source: 'horizon' | 'file';
  horizonUrl?: string | null;
  /** Parsed current account response (live or saved) */
  current: unknown;
  /** Parsed previous account response (saved), when comparing snapshots */
  previous?: unknown;
  /** Set when the live account could not be loaded */
  currentError?: string;
  generatedAt?: string;
}

function toView(parsed: ParsedSequenceSnapshot, source: 'horizon' | 'file'): SnapshotView {
  return {
    source,
    accountId: parsed.accountId,
    sequence: parsed.sequence,
    ledgerReference: {
      available: parsed.sequenceLedger !== null,
      sequenceLedger: parsed.sequenceLedger,
      sequenceTime: parsed.sequenceTime,
    },
  };
}

function deriveStatus(
  diagnostics: SequenceDiagnostic[],
  current: ParsedSequenceSnapshot,
  comparison: SequenceComparison | null,
): ReportStatus {
  if (diagnostics.some((d) => d.severity === 'error')) return 'error';
  if (
    current.sequence === null ||
    (comparison !== null && (comparison.status === 'inconclusive' || comparison.status === 'failed'))
  ) {
    return 'inconclusive';
  }
  if (diagnostics.some((d) => d.severity === 'warning')) return 'warning';
  return 'ok';
}

export function buildSequenceSnapshotReport(
  input: BuildSequenceSnapshotReportInput,
): SequenceSnapshotReport {
  const diagnostics: SequenceDiagnostic[] = [];
  const metadataIssues: string[] = [];

  if (input.currentError) {
    metadataIssues.push(`Current account could not be loaded: ${input.currentError}`);
  }

  const current = parseSequenceSnapshot(input.current);
  metadataIssues.push(...current.metadataIssues);
  diagnostics.push(...snapshotDiagnostics(current, 'current'));

  if (current.accountId !== null && current.accountId !== input.accountId) {
    diagnostics.push({
      code: 'ACCOUNT_ID_MISMATCH',
      severity: 'error',
      scope: 'current',
      message: `The current account response is for ${current.accountId}, not the requested account ${input.accountId}.`,
    });
  }

  let previousView: SnapshotView | null = null;
  let comparison: SequenceComparison | null = null;

  if (input.previous !== undefined) {
    const previous = parseSequenceSnapshot(input.previous);
    previousView = toView(previous, 'file');
    metadataIssues.push(...previous.metadataIssues.map((m) => `Previous snapshot: ${m}`));
    diagnostics.push(...snapshotDiagnostics(previous, 'previous'));

    if (
      current.accountId !== null &&
      previous.accountId !== null &&
      current.accountId !== previous.accountId
    ) {
      diagnostics.push({
        code: 'SNAPSHOT_ACCOUNT_MISMATCH',
        severity: 'error',
        scope: 'comparison',
        message: `Snapshots are for different accounts (${previous.accountId} vs ${current.accountId}); comparison is not meaningful.`,
      });
      comparison = {
        previousAccountId: previous.accountId,
        status: 'failed',
        previousSequence: previous.sequence,
        currentSequence: current.sequence,
        observedDifference: null,
        ledgerReferenceCheck: 'not_performed',
      };
    } else if (previous.sequence === null || current.sequence === null) {
      comparison = {
        previousAccountId: previous.accountId,
        status: 'inconclusive',
        previousSequence: previous.sequence,
        currentSequence: current.sequence,
        observedDifference: null,
        ledgerReferenceCheck: 'not_performed',
      };
    } else {
      const result = compareSequenceSnapshots(previous, current);
      diagnostics.push(...result.diagnostics);
      comparison = {
        previousAccountId: previous.accountId,
        status: result.status,
        previousSequence: previous.sequence,
        currentSequence: current.sequence,
        observedDifference: result.observedDifference,
        ledgerReferenceCheck: result.ledgerReferenceCheck,
      };
    }
  }

  return {
    accountId: input.accountId,
    source: input.source,
    horizonUrl: input.horizonUrl ?? null,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    status: deriveStatus(diagnostics, current, comparison),
    current: toView(current, input.source),
    previous: previousView,
    comparison,
    diagnostics,
    metadataIssues,
    scopeNote: SCOPE_NOTE,
  };
}

// ---------------------------------------------------------------------------
// Live loading
// ---------------------------------------------------------------------------

/**
 * Loads the account through the Horizon SDK (read-only) and returns the fields
 * this inspector uses, in the same shape as a saved Horizon response, so live
 * and offline inspection share one parser.
 */
export async function fetchAccountSequenceResponse(
  horizonUrl: string,
  accountId: string,
): Promise<{ id: string; sequence: unknown; sequence_ledger: unknown; sequence_time: unknown }> {
  const server = new Horizon.Server(normalizeHorizonUrl(horizonUrl));
  const account = await server.loadAccount(accountId);
  // sequence_ledger and sequence_time are read defensively: they are not declared on every SDK response type.
  const fields = account as unknown as Record<string, unknown>;
  return {
    id: account.id,
    sequence: fields.sequence,
    sequence_ledger: fields.sequence_ledger,
    sequence_time: fields.sequence_time,
  };
}
