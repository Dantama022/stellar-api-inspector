/**
 * Transaction SLA monitoring engine.
 *
 * Read-only: looks up transactions, never submits, signs or changes them.
 *
 * Missing measurements never decide a result. An objective is `violated` only when it would be
 * missed even if every missing measurement had complied, and `met` only when it would hold even
 * if every missing measurement had not. Anything in between is `inconclusive`.
 */

import { Horizon } from '@stellar/stellar-sdk';
import { normalizeHorizonUrl } from '../utils/urls';
import {
  defaultLedgerInclusionDeps,
  verifyLedgerInclusion,
  type LedgerInclusionDeps,
} from './tx-ledger-inclusion';
import {
  parseSlaTimestamp,
  TX_SLA_SCHEMA_VERSION,
  type FailureRatioObjective,
  type InclusionDurationObjective,
  type SuppliedOutcome,
  type TxObservation,
  type TxObservationSet,
  type TxSlaConfig,
  type TxSlaWindow,
  type TxSlaWorkflow,
  type UnresolvedAgeObjective,
} from './tx-sla-config';

export type SlaStatus = 'met' | 'violated' | 'inconclusive';
export type SlaObjectiveType = 'inclusion_duration' | 'failure_ratio' | 'unresolved_age';
export type WindowCompleteness = 'complete' | 'incomplete' | 'unknown';

/** `network`: read from Horizon in this run. `supplied`: copied from the observations file. */
export type EvidenceSource = 'network' | 'supplied';

export interface SlaFinding {
  code: string;
  workflow: string;
  transaction: string;
  message: string;
}

export interface TransactionMeasurement {
  /** Hash when known, otherwise the application's own id. */
  transaction: string;
  workflow: string;
  submission: { timestamp: string; source: 'local' } | null;
  inclusion: {
    timestamp: string;
    source: EvidenceSource;
    field: 'ledger_closed_at' | 'transaction_created_at' | 'supplied_included_at';
    ledger: number | null;
  } | null;
  /** Null unless both timestamps are available and consistent. */
  submissionToInclusionMs: number | null;
  /** `unknown` means the available evidence does not establish whether it was resolved. */
  state: 'included' | 'rejected' | 'unresolved' | 'unknown';
  outcome: 'succeeded' | 'failed' | 'rejected' | null;
  outcomeSource: EvidenceSource | null;
  /** Latest time at which the evidence shows the transaction unresolved. */
  unresolvedAsOf: string | null;
  unresolvedAgeMs: number | null;
}

export interface SlaObjectiveResult {
  objective: SlaObjectiveType;
  status: SlaStatus;
  /** `start` is null for unresolved age, which covers every supplied transaction. */
  measurementPeriod: {
    start: string | null;
    end: string;
    completeness: WindowCompleteness | 'not_applicable';
  };
  /** Number of transactions with a usable measurement. */
  sampleSize: number;
  /** Transactions that should have been measured but could not be. */
  unavailable: number;
  /** Share of the sample that complied, or null when the sample is empty. */
  compliancePercent: number | null;
  compliant: number;
  nonCompliant: number;
  target: Record<string, number>;
  observed: Record<string, number | null>;
  nonCompliantTransactions: string[];
  /** Why the result is inconclusive; empty otherwise. */
  inconclusiveReasons: string[];
  explanation: string;
}

export interface WorkflowSlaResult {
  workflow: string;
  description: string | null;
  status: SlaStatus;
  window: { start: string; end: string; completeness: WindowCompleteness };
  transactions: { supplied: number; inWindow: number; outsideWindow: number; unplaced: number };
  objectives: SlaObjectiveResult[];
}

export interface TxSlaReport {
  schemaVersion: typeof TX_SLA_SCHEMA_VERSION;
  evaluatedAt: string;
  horizonUrl: string | null;
  /** Ledger history the endpoint could answer for; null when it was not needed or not available. */
  networkHistory: HistoryRange | null;
  status: SlaStatus;
  workflows: WorkflowSlaResult[];
  measurements: TransactionMeasurement[];
  findings: SlaFinding[];
  /** Observations whose workflow has no configuration; they are not evaluated. */
  unconfiguredWorkflows: Record<string, number>;
  assumptions: string[];
  readOnly: true;
}

export interface HistoryRange {
  oldestLedgerClosedAt: string;
  latestLedgerClosedAt: string;
}

export interface TxSlaDeps extends LedgerInclusionDeps {
  getHistoryRange: () => Promise<HistoryRange>;
}

export interface TxSlaOptions {
  config: TxSlaConfig;
  observations: TxObservationSet;
  /** When omitted, only supplied observations are used and no request is made. */
  horizonUrl?: string;
  /** Replaces every configured window. */
  window?: TxSlaWindow;
  asOf?: Date;
  deps?: TxSlaDeps;
}

export const TX_SLA_ASSUMPTIONS = [
  'Submission times come from the local application clock; clock error directly affects durations.',
  'Ledger close times have one-second resolution, so durations are approximate to about a second.',
  'Stellar does not guarantee a confirmation time; objectives are your own operational targets.',
  'A transaction that Horizon does not return is not proof that it failed or was never included.',
  'Results describe only the supplied transactions within the stated measurement period.',
];

/** Ledger close times are whole seconds, so a same-second inclusion can look slightly negative. */
const CLOSE_TIME_RESOLUTION_MS = 1000;
const LOOKUP_CONCURRENCY = 5;
const EPSILON = 1e-9;

const iso = (ms: number): string => new Date(ms).toISOString();

export function defaultTxSlaDeps(horizonUrl: string): TxSlaDeps {
  const server = new Horizon.Server(normalizeHorizonUrl(horizonUrl));
  const closedAt = async (order: 'asc' | 'desc'): Promise<string> => {
    const page = await server.ledgers().order(order).limit(1).call();
    return page.records[0].closed_at;
  };
  return {
    ...defaultLedgerInclusionDeps(horizonUrl),
    getHistoryRange: async () => {
      const [oldestLedgerClosedAt, latestLedgerClosedAt] = await Promise.all([
        closedAt('asc'),
        closedAt('desc'),
      ]);
      return { oldestLedgerClosedAt, latestLedgerClosedAt };
    },
  };
}

// ---------------------------------------------------------------------------
// Combining records for the same transaction
// ---------------------------------------------------------------------------

type AddFinding = (code: string, message: string) => void;

interface MergedObservation {
  submittedAt: number | null;
  includedAt: number | null;
  ledger: number | null;
  outcome: SuppliedOutcome | null;
  observedAt: number | null;
}

function mergeObservations(records: TxObservation[], add: AddFinding): MergedObservation {
  const times = (field: 'submittedAt' | 'includedAt' | 'observedAt'): number[] => {
    const values = new Set<number>();
    for (const record of records) {
      const value = record[field];
      if (value === undefined) continue;
      const parsed = parseSlaTimestamp(value);
      if (parsed === null) {
        add('INVALID_TIMESTAMP', `${field} "${value}" is not ISO-8601 with a timezone; ignored.`);
      } else values.add(parsed);
    }
    return [...values];
  };
  const single = <T>(field: string, values: T[]): T | null => {
    if (values.length <= 1) return values[0] ?? null;
    add(
      'CONFLICTING_RECORDS',
      `Records for this transaction disagree on ${field}; it is treated as unavailable.`,
    );
    return null;
  };

  const outcomes = [...new Set(records.flatMap((r) => (r.outcome ? [r.outcome] : [])))];
  // A pending record followed by a final one is normal progress, not a conflict.
  const finalOutcomes = outcomes.filter((outcome) => outcome !== 'pending');
  const observed = times('observedAt');
  return {
    submittedAt: single('submittedAt', times('submittedAt')),
    includedAt: single('includedAt', times('includedAt')),
    ledger: single('ledger', [...new Set(records.flatMap((r) => (r.ledger ? [r.ledger] : [])))]),
    outcome:
      finalOutcomes.length > 0
        ? single('outcome', finalOutcomes)
        : outcomes.length
          ? 'pending'
          : null,
    observedAt: observed.length > 0 ? Math.max(...observed) : null,
  };
}

// ---------------------------------------------------------------------------
// Network lookups
// ---------------------------------------------------------------------------

type Lookup =
  | {
      kind: 'found';
      includedAt: number | null;
      field: 'ledger_closed_at' | 'transaction_created_at';
      ledger: number | null;
      successful: boolean | null;
    }
  | { kind: 'not_found' }
  | { kind: 'unavailable'; reason: string };

async function lookupTransaction(url: string, hash: string, deps: TxSlaDeps): Promise<Lookup> {
  const { status, evidence, findings } = await verifyLedgerInclusion(url, hash, deps);
  if (status === 'not_found') return { kind: 'not_found' };
  if (!evidence.transactionFound || findings.some((f) => f.code === 'HASH_MISMATCH')) {
    return {
      kind: 'unavailable',
      reason: findings[0]?.message ?? 'The transaction lookup was inconclusive.',
    };
  }
  const closedAt = evidence.ledgerSequenceMatches
    ? parseSlaTimestamp(evidence.ledgerClosedAt)
    : null;
  return {
    kind: 'found',
    includedAt: closedAt ?? parseSlaTimestamp(evidence.transactionCreatedAt),
    field: closedAt !== null ? 'ledger_closed_at' : 'transaction_created_at',
    ledger: evidence.transactionLedger,
    successful: evidence.transactionSuccessful,
  };
}

async function lookupAll(
  url: string,
  hashes: string[],
  deps: TxSlaDeps,
): Promise<Map<string, Lookup>> {
  const results = new Map<string, Lookup>();
  const queue = [...hashes];
  const worker = async (): Promise<void> => {
    for (let hash = queue.shift(); hash !== undefined; hash = queue.shift()) {
      results.set(hash, await lookupTransaction(url, hash, deps));
    }
  };
  await Promise.all(Array.from({ length: LOOKUP_CONCURRENCY }, worker));
  return results;
}

// ---------------------------------------------------------------------------
// Measuring one transaction
// ---------------------------------------------------------------------------

interface Measured {
  view: TransactionMeasurement;
  submittedMs: number | null;
  /** Time that places the transaction in a window: submission, otherwise inclusion. */
  anchorMs: number | null;
}

function measure(
  workflow: string,
  transaction: string,
  merged: MergedObservation,
  lookup: Lookup | undefined,
  history: HistoryRange | null,
  asOfMs: number,
  add: AddFinding,
): Measured {
  const submittedMs = merged.submittedAt;
  let inclusionMs = merged.includedAt;
  let inclusion: TransactionMeasurement['inclusion'] =
    inclusionMs === null
      ? null
      : {
          timestamp: iso(inclusionMs),
          source: 'supplied',
          field: 'supplied_included_at',
          ledger: merged.ledger,
        };
  let outcome = merged.outcome === 'pending' ? null : merged.outcome;
  let outcomeSource: EvidenceSource | null = outcome ? 'supplied' : null;
  let included =
    inclusionMs !== null ||
    merged.ledger !== null ||
    outcome === 'succeeded' ||
    outcome === 'failed';

  if (lookup?.kind === 'found') {
    if (lookup.includedAt !== null) {
      if (inclusionMs !== null && inclusionMs !== lookup.includedAt) {
        add(
          'INCLUSION_TIME_CONFLICT',
          `Supplied includedAt ${iso(inclusionMs)} differs from the network time ` +
            `${iso(lookup.includedAt)}; the network time is used.`,
        );
      }
      inclusionMs = lookup.includedAt;
      inclusion = {
        timestamp: iso(lookup.includedAt),
        source: 'network',
        field: lookup.field,
        ledger: lookup.ledger,
      };
    }
    if (lookup.successful !== null) {
      const observed = lookup.successful ? 'succeeded' : 'failed';
      if (outcome && outcome !== observed) {
        add(
          'OUTCOME_CONFLICT',
          `Supplied outcome "${outcome}" differs from the network result "${observed}"; ` +
            'the network result is used.',
        );
      }
      outcome = observed;
      outcomeSource = 'network';
    } else if (outcome === 'rejected') {
      add('OUTCOME_CONFLICT', 'Supplied as rejected, but the network reports it as included.');
      outcome = null;
      outcomeSource = null;
    }
    included = true;
  } else if (lookup?.kind === 'unavailable') {
    add('LOOKUP_UNAVAILABLE', lookup.reason);
  }

  if (outcome === 'rejected' && included) {
    add('OUTCOME_CONFLICT', 'Supplied as rejected and as included; the outcome is unavailable.');
    outcome = null;
    outcomeSource = null;
  }

  // The latest moment at which there is actual evidence that the transaction was unresolved.
  let unresolvedAsOf: number | null = null;
  if (!included && outcome !== 'rejected') {
    if (merged.outcome === 'pending') {
      if (merged.observedAt === null) {
        add('MISSING_OBSERVED_AT', 'Supplied as pending without a usable observedAt time.');
      } else unresolvedAsOf = Math.min(asOfMs, merged.observedAt);
    }
    if (lookup?.kind === 'not_found') {
      const oldest = parseSlaTimestamp(history?.oldestLedgerClosedAt);
      const latest = parseSlaTimestamp(history?.latestLedgerClosedAt);
      if (oldest === null || latest === null) {
        add(
          'HISTORY_RANGE_UNKNOWN',
          'Not returned by Horizon, and the history it retains could not be established.',
        );
      } else if (submittedMs === null || submittedMs < oldest) {
        add(
          'OUTSIDE_NETWORK_HISTORY',
          `Not returned by Horizon, but it may predate the oldest ledger this endpoint retains ` +
            `(${iso(oldest)}), so its absence shows nothing.`,
        );
      } else {
        unresolvedAsOf = Math.max(unresolvedAsOf ?? -Infinity, Math.min(asOfMs, latest));
      }
    }
  }

  let durationMs: number | null = null;
  if (submittedMs !== null && inclusionMs !== null) {
    const difference = inclusionMs - submittedMs;
    if (difference > -CLOSE_TIME_RESOLUTION_MS) durationMs = Math.max(0, difference);
    else {
      add(
        'SUBMISSION_AFTER_INCLUSION',
        `Local submission time ${iso(submittedMs)} is after inclusion at ${iso(inclusionMs)}; ` +
          'the duration is unavailable.',
      );
    }
  }
  const submission: TransactionMeasurement['submission'] =
    submittedMs === null ? null : { timestamp: iso(submittedMs), source: 'local' };
  // A contradicted local time must not decide which window the transaction belongs to.
  const anchorMs =
    submittedMs !== null && (inclusionMs === null || durationMs !== null)
      ? submittedMs
      : inclusionMs;

  if (submittedMs === null) add('MISSING_SUBMISSION_TIME', 'No usable local submission time.');
  if (included && inclusionMs === null) {
    add('MISSING_INCLUSION_TIME', 'Included, but no usable inclusion time is available.');
  }
  if (included && outcome === null) {
    add('MISSING_OUTCOME', 'Included, but no usable success or failure result is available.');
  }
  const state = included
    ? 'included'
    : outcome === 'rejected'
      ? 'rejected'
      : unresolvedAsOf !== null
        ? 'unresolved'
        : 'unknown';
  if (state === 'unknown') {
    add('STATE_UNKNOWN', 'The evidence does not establish whether this transaction was resolved.');
  }

  return {
    submittedMs,
    anchorMs,
    view: {
      transaction,
      workflow,
      submission,
      inclusion,
      submissionToInclusionMs: durationMs,
      state,
      outcome,
      outcomeSource,
      unresolvedAsOf: unresolvedAsOf === null ? null : iso(unresolvedAsOf),
      unresolvedAgeMs:
        unresolvedAsOf === null || submittedMs === null
          ? null
          : Math.max(0, unresolvedAsOf - submittedMs),
    },
  };
}

// ---------------------------------------------------------------------------
// Objectives
// ---------------------------------------------------------------------------

type Period = SlaObjectiveResult['measurementPeriod'];

const percent = (part: number, total: number): number | null =>
  total === 0 ? null : (part / total) * 100;
const showPercent = (value: number | null): string =>
  value === null ? 'n/a' : `${Number(value.toFixed(3))}%`;

function judgeWindowed(input: {
  violatedAtBest: boolean;
  metAtWorst: boolean;
  sampleSize: number;
  minSamples: number;
  unavailable: number;
  completeness: WindowCompleteness;
}): { status: SlaStatus; reasons: string[] } {
  const reasons: string[] = [];
  if (input.sampleSize === 0) reasons.push('No transaction in the window could be measured.');
  else if (input.sampleSize < input.minSamples) {
    reasons.push(`Sample size ${input.sampleSize} is below the minimum of ${input.minSamples}.`);
  }
  if (input.completeness === 'incomplete') {
    reasons.push('Recorded coverage does not span the whole measurement window.');
  }
  if (reasons.length === 0) {
    if (input.violatedAtBest) return { status: 'violated', reasons };
    if (input.metAtWorst) return { status: 'met', reasons };
  }
  if (input.unavailable > 0) {
    reasons.push(`${input.unavailable} unavailable measurement(s) could change the result.`);
  }
  return { status: 'inconclusive', reasons };
}

function explain(status: SlaStatus, observed: string, target: string, reasons: string[]): string {
  if (status === 'violated') return `Violated: ${observed}; ${target}.`;
  if (status === 'met') return `Met: ${observed}; ${target}.`;
  return `Inconclusive: ${observed}; ${target}. ${reasons.join(' ')}`;
}

function evaluateDuration(
  objective: InclusionDurationObjective,
  candidates: Measured[],
  period: Period & { completeness: WindowCompleteness },
): SlaObjectiveResult {
  // A rejected transaction never reaches a ledger, so it has no duration to miss.
  const relevant = candidates.filter((item) => item.view.state !== 'rejected');
  const measured = relevant.filter((item) => item.view.submissionToInclusionMs !== null);
  const durations = measured
    .map((item) => item.view.submissionToInclusionMs as number)
    .sort((a, b) => a - b);
  const slow = measured.filter(
    (item) => (item.view.submissionToInclusionMs as number) > objective.maxMs,
  );
  const compliant = measured.length - slow.length;
  const unavailable = relevant.length - measured.length;
  const best = percent(compliant + unavailable, relevant.length) ?? 100;
  const worst = percent(compliant, relevant.length) ?? 0;
  const { status, reasons } = judgeWindowed({
    violatedAtBest: best < objective.targetPercent - EPSILON,
    metAtWorst: worst >= objective.targetPercent - EPSILON,
    sampleSize: measured.length,
    minSamples: objective.minSamples,
    unavailable,
    completeness: period.completeness,
  });
  const rank = (p: number): number | null =>
    durations.length === 0 ? null : durations[Math.max(0, Math.ceil(durations.length * p) - 1)];
  const compliancePercent = percent(compliant, measured.length);
  return {
    objective: 'inclusion_duration',
    status,
    measurementPeriod: period,
    sampleSize: measured.length,
    unavailable,
    compliancePercent,
    compliant,
    nonCompliant: slow.length,
    target: { ...objective },
    observed: {
      minMs: durations[0] ?? null,
      p50Ms: rank(0.5),
      p95Ms: rank(0.95),
      maxMs: durations[durations.length - 1] ?? null,
    },
    nonCompliantTransactions: slow.map((item) => item.view.transaction),
    inconclusiveReasons: reasons,
    explanation: explain(
      status,
      `${compliant} of ${measured.length} measured transaction(s) ` +
        `(${showPercent(compliancePercent)}) were included within ${objective.maxMs} ms`,
      `the target is ${objective.targetPercent}%`,
      reasons,
    ),
  };
}

function evaluateFailures(
  objective: FailureRatioObjective,
  candidates: Measured[],
  period: Period & { completeness: WindowCompleteness },
): SlaObjectiveResult {
  // An outcome that cannot be placed in the window is not evidence about the window.
  const known = candidates.filter((item) => item.anchorMs !== null && item.view.outcome !== null);
  const failures = known.filter((item) => item.view.outcome !== 'succeeded');
  const rejected = failures.filter((item) => item.view.outcome === 'rejected').length;
  const unavailable = candidates.length - known.length;
  const ratio = known.length === 0 ? null : failures.length / known.length;
  const best = candidates.length === 0 ? 0 : failures.length / candidates.length;
  const worst = candidates.length === 0 ? 1 : (failures.length + unavailable) / candidates.length;
  const { status, reasons } = judgeWindowed({
    violatedAtBest: best > objective.maxRatio + EPSILON,
    metAtWorst: worst <= objective.maxRatio + EPSILON,
    sampleSize: known.length,
    minSamples: objective.minSamples,
    unavailable,
    completeness: period.completeness,
  });
  return {
    objective: 'failure_ratio',
    status,
    measurementPeriod: period,
    sampleSize: known.length,
    unavailable,
    compliancePercent: percent(known.length - failures.length, known.length),
    compliant: known.length - failures.length,
    nonCompliant: failures.length,
    target: { ...objective },
    observed: {
      failureRatio: ratio,
      successRatio: ratio === null ? null : 1 - ratio,
      failedOnLedger: failures.length - rejected,
      rejectedBeforeInclusion: rejected,
    },
    nonCompliantTransactions: failures.map((item) => item.view.transaction),
    inconclusiveReasons: reasons,
    explanation: explain(
      status,
      `${failures.length} of ${known.length} transaction(s) with a known outcome failed ` +
        `(${showPercent(ratio === null ? null : ratio * 100)})`,
      `the maximum is ${showPercent(objective.maxRatio * 100)}`,
      reasons,
    ),
  };
}

function evaluateUnresolved(
  objective: UnresolvedAgeObjective,
  all: Measured[],
  asOfMs: number,
): SlaObjectiveResult {
  const overdue: Measured[] = [];
  let determined = 0;
  let undetermined = 0;
  let unresolved = 0;
  let oldest: number | null = null;
  for (const item of all) {
    const { state, unresolvedAgeMs } = item.view;
    if (state === 'included' || state === 'rejected') {
      determined++;
      continue;
    }
    if (state === 'unresolved') unresolved++;
    if (unresolvedAgeMs !== null) oldest = Math.max(oldest ?? 0, unresolvedAgeMs);
    if (unresolvedAgeMs !== null && unresolvedAgeMs > objective.maxMs) {
      overdue.push(item);
      determined++;
    } else if (item.submittedMs !== null && asOfMs - item.submittedMs <= objective.maxMs) {
      // Too recent to be overdue, whatever its state turns out to be.
      determined++;
    } else undetermined++;
  }

  const reasons: string[] = [];
  let status: SlaStatus = 'met';
  if (overdue.length > objective.maxCount) status = 'violated';
  else if (determined === 0 || overdue.length + undetermined > objective.maxCount) {
    status = 'inconclusive';
    reasons.push(
      undetermined > 0
        ? `${undetermined} transaction(s) may be overdue, but the evidence does not show it.`
        : 'No transactions were supplied for this workflow.',
    );
  }
  return {
    objective: 'unresolved_age',
    status,
    measurementPeriod: { start: null, end: iso(asOfMs), completeness: 'not_applicable' },
    sampleSize: determined,
    unavailable: undetermined,
    compliancePercent: percent(determined - overdue.length, determined),
    compliant: determined - overdue.length,
    nonCompliant: overdue.length,
    target: { ...objective },
    observed: { unresolved, overdue: overdue.length, oldestUnresolvedAgeMs: oldest },
    nonCompliantTransactions: overdue.map((item) => item.view.transaction),
    inconclusiveReasons: reasons,
    explanation: explain(
      status,
      `${overdue.length} of ${determined} assessed transaction(s) were unresolved for more than ` +
        `${objective.maxMs} ms`,
      `the maximum is ${objective.maxCount}`,
      reasons,
    ),
  };
}

// ---------------------------------------------------------------------------
// Workflows and report
// ---------------------------------------------------------------------------

function combine(statuses: SlaStatus[]): SlaStatus {
  if (statuses.includes('violated')) return 'violated';
  return statuses.includes('inconclusive') ? 'inconclusive' : 'met';
}

function evaluateWorkflow(
  workflow: TxSlaWorkflow,
  window: TxSlaWindow,
  coverage: TxObservationSet['coverage'],
  measured: Measured[],
  asOfMs: number,
): WorkflowSlaResult {
  const [start, end] =
    window.type === 'rolling'
      ? [asOfMs - window.durationMs, asOfMs]
      : [parseSlaTimestamp(window.start) as number, parseSlaTimestamp(window.end) as number];

  let completeness: WindowCompleteness = 'unknown';
  if (end > asOfMs) completeness = 'incomplete';
  else if (coverage) {
    const spans =
      (parseSlaTimestamp(coverage.start) as number) <= start &&
      (parseSlaTimestamp(coverage.end) as number) >= end;
    completeness = spans ? 'complete' : 'incomplete';
  }

  const inWindow = measured.filter(
    ({ anchorMs }) => anchorMs !== null && anchorMs >= start && anchorMs < end,
  );
  const unplaced = measured.filter((item) => item.anchorMs === null);
  // Unplaced transactions might belong to the window, so they count as missing measurements.
  const candidates = [...inWindow, ...unplaced];
  const period = { start: iso(start), end: iso(end), completeness };
  const { inclusionDuration, failureRatio, unresolvedAge } = workflow.objectives;
  const objectives: SlaObjectiveResult[] = [];
  if (inclusionDuration) objectives.push(evaluateDuration(inclusionDuration, candidates, period));
  if (failureRatio) objectives.push(evaluateFailures(failureRatio, candidates, period));
  if (unresolvedAge) objectives.push(evaluateUnresolved(unresolvedAge, measured, asOfMs));

  return {
    workflow: workflow.id,
    description: workflow.description ?? null,
    status: combine(objectives.map((objective) => objective.status)),
    window: period,
    transactions: {
      supplied: measured.length,
      inWindow: inWindow.length,
      outsideWindow: measured.length - candidates.length,
      unplaced: unplaced.length,
    },
    objectives,
  };
}

export async function monitorTransactionSla(options: TxSlaOptions): Promise<TxSlaReport> {
  const { config, observations } = options;
  const asOfMs = (options.asOf ?? new Date()).getTime();
  if (!Number.isFinite(asOfMs)) throw new Error('The evaluation time is not a valid date');

  const configured = new Set(config.workflows.map((workflow) => workflow.id));
  const unconfigured = new Map<string, number>();
  const groups = new Map<string, TxObservation[]>();
  for (const record of observations.observations) {
    if (!configured.has(record.workflow)) {
      unconfigured.set(record.workflow, (unconfigured.get(record.workflow) ?? 0) + 1);
      continue;
    }
    const key = JSON.stringify([
      record.workflow,
      record.hash ?? null,
      record.hash ? null : record.id,
    ]);
    const group = groups.get(key);
    if (group) group.push(record);
    else groups.set(key, [record]);
  }

  let lookups = new Map<string, Lookup>();
  let history: HistoryRange | null = null;
  const horizonUrl = options.horizonUrl ? normalizeHorizonUrl(options.horizonUrl) : null;
  if (horizonUrl) {
    const deps = options.deps ?? defaultTxSlaDeps(horizonUrl);
    const hashes = new Set([...groups.values()].flatMap(([first]) => first.hash ?? []));
    // Read before the lookups: a ledger closing in between must not count as evidence of absence.
    if (hashes.size > 0) history = await deps.getHistoryRange().catch(() => null);
    lookups = await lookupAll(horizonUrl, [...hashes], deps);
  }

  const findings: SlaFinding[] = [];
  const byWorkflow = new Map<string, Measured[]>();
  for (const records of groups.values()) {
    const { workflow, hash, id } = records[0];
    const transaction = (hash ?? id) as string;
    const add: AddFinding = (code, message) =>
      findings.push({ code, workflow, transaction, message });
    const measured = measure(
      workflow,
      transaction,
      mergeObservations(records, add),
      hash ? lookups.get(hash) : undefined,
      history,
      asOfMs,
      add,
    );
    const group = byWorkflow.get(workflow);
    if (group) group.push(measured);
    else byWorkflow.set(workflow, [measured]);
  }

  const workflows = config.workflows.map((workflow) =>
    evaluateWorkflow(
      workflow,
      options.window ?? workflow.window,
      observations.coverage,
      byWorkflow.get(workflow.id) ?? [],
      asOfMs,
    ),
  );
  return {
    schemaVersion: TX_SLA_SCHEMA_VERSION,
    evaluatedAt: iso(asOfMs),
    horizonUrl,
    networkHistory: history,
    status: combine(workflows.map((workflow) => workflow.status)),
    workflows,
    measurements: [...byWorkflow.values()].flat().map((item) => item.view),
    findings,
    unconfiguredWorkflows: Object.fromEntries(unconfigured),
    assumptions: TX_SLA_ASSUMPTIONS,
    readOnly: true,
  };
}
