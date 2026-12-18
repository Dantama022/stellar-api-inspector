/**
 * Transaction Lifecycle Timeline Reconstruction
 *
 * ISSUE-374: Presents the observable progression of a Stellar transaction as a
 * chronological timeline, combining network records (Horizon / Soroban RPC) with
 * explicitly supplied local observations.
 *
 * IMPORTANT LIMITATIONS (see also `LIFECYCLE_DATA_SOURCE_NOTES`):
 *  - Only events that are actually observable are emitted. Missing stages are
 *    reported as `missing`, never invented.
 *  - Locally recorded observations are tagged `local` and are never presented as
 *    network-confirmed.
 *  - Events whose ordering/relationship is derived (rather than directly
 *    reported by a source) are tagged `inferred`.
 *  - Timestamps are only as reliable as their source. Horizon exposes
 *    `created_at` for transactions and operations; ledger inclusion time is
 *    inferred from the transaction's `created_at` when no closer source exists.
 *  - Soroban RPC inspection is best-effort and may be unavailable; failures are
 *    reported as partial-retrieval warnings rather than fatal errors.
 */

import {
  fetchTransaction,
  fetchOperationsForTransaction,
} from './horizon';
import type { Horizon } from '@stellar/stellar-sdk';

/* -------------------------------------------------------------------------- */
/*                                   Types                                    */
/* -------------------------------------------------------------------------- */

export type LifecycleEventType =
  | 'submission_attempt'
  | 'submission_response'
  | 'ledger_inclusion'
  | 'execution_outcome'
  | 'effect';

export type LifecycleProvenance = 'confirmed' | 'inferred' | 'local';

export type LifecycleStage =
  | 'submission'
  | 'response'
  | 'inclusion'
  | 'execution'
  | 'effects';

export interface LifecycleSourceRef {
  /** Logical source of the record, e.g. "horizon", "soroban-rpc", "local". */
  source: string;
  /** Endpoint or file/record identifier the event was read from, if known. */
  reference?: string;
  /** Transaction hash as reported by the source (may differ from the target). */
  transactionHash?: string;
  /** Ledger sequence as reported by the source. */
  ledger?: number;
  /** Raw field name the timestamp was taken from, e.g. "created_at". */
  timestampField?: string;
}

export interface LifecycleEvent {
  /** Stable identifier for de-duplication and traceability. */
  id: string;
  type: LifecycleEventType;
  /** Lifecycle stage this event belongs to. */
  stage: LifecycleStage;
  /** ISO-8601 timestamp, or null when the source provides none. */
  timestamp: string | null;
  /** Ledger sequence associated with the event, when known. */
  ledger: number | null;
  /** Whether the event is network-confirmed, inferred, or locally observed. */
  provenance: LifecycleProvenance;
  /** Traceability back to the originating record. */
  source: LifecycleSourceRef;
  /** Human-readable summary. */
  summary: string;
  /** Structured detail payload (source-specific). */
  details?: Record<string, unknown>;
  /** Failure information surfaced at the relevant stage, when applicable. */
  failure?: LifecycleFailureInfo;
}

export interface LifecycleFailureInfo {
  code?: string;
  message: string;
  /** Raw result codes (e.g. transaction result codes) when available. */
  resultCodes?: string[];
  /** Whether the failure was reported by a confirmed network source. */
  confirmed: boolean;
}

export interface LocalSubmissionObservation {
  /** Transaction hash this observation refers to. */
  transactionHash: string;
  /** ISO-8601 timestamp of the observation. */
  timestamp: string;
  /** Whether this was a submission attempt or a response to one. */
  kind: 'attempt' | 'response';
  /** Optional ledger reference if the observer recorded one. */
  ledger?: number;
  /** Optional free-form note / response summary. */
  note?: string;
  /** Optional response payload (e.g. error codes, HTTP status). */
  response?: Record<string, unknown>;
  /** Optional identifier of the local record (file, log line, etc.). */
  reference?: string;
}

export interface MissingStageInfo {
  stage: LifecycleStage;
  reason: string;
}

export interface LifecycleConflict {
  kind:
    | 'conflicting_timestamp'
    | 'conflicting_ledger'
    | 'inconsistent_transaction_hash'
    | 'duplicate_event';
  message: string;
  eventIds: string[];
}

export interface LifecycleWarning {
  kind: 'partial_retrieval' | 'unavailable_source' | 'unreliable_timestamp';
  message: string;
  source?: string;
}

export interface LifecycleReconstructionResult {
  /** Schema version for JSON consumers. */
  schemaVersion: string;
  transactionHash: string;
  /** Whether the transaction was found on the network. */
  foundOnNetwork: boolean;
  /** Overall reconstruction confidence. */
  confidence: 'high' | 'medium' | 'low';
  /** Chronologically ordered events. */
  events: LifecycleEvent[];
  /** Lifecycle stages for which no evidence was found. */
  missingStages: MissingStageInfo[];
  /** Detected conflicts / inconsistencies. */
  conflicts: LifecycleConflict[];
  /** Non-fatal retrieval problems. */
  warnings: LifecycleWarning[];
  /** Documented data-source limitations. */
  limitations: string[];
  /** Transaction-level failure info, if the transaction failed. */
  failure?: LifecycleFailureInfo;
  /** Generation metadata. */
  generatedAt: string;
}

export interface ReconstructLifecycleOptions {
  /** Transaction hash to reconstruct. */
  transactionHash: string;
  /** Optional locally recorded submission observations. */
  localObservations?: LocalSubmissionObservation[];
  /** Optional Soroban RPC inspection hook (best-effort). */
  sorobanInspect?: (transactionHash: string) => Promise<SorobanInspection | null>;
  /** Optional Horizon client override (defaults to shared helpers). */
  horizonClient?: unknown;
  /** Optional clock override for deterministic tests. */
  now?: () => Date;
}

export interface SorobanInspection {
  transactionHash: string;
  status?: string;
  ledger?: number;
  createdAt?: string;
  resultXdr?: string;
  resultMetaXdr?: string;
  error?: string;
  raw?: Record<string, unknown>;
}

export const LIFECYCLE_SCHEMA_VERSION = '1.0.0';

export const LIFECYCLE_DATA_SOURCE_NOTES: string[] = [
  'Only observable events are emitted; missing lifecycle stages are reported explicitly and never invented.',
  'Locally recorded observations are tagged "local" and are never presented as network-confirmed.',
  'Events whose ordering or relationship is derived rather than directly reported are tagged "inferred".',
  'Horizon exposes created_at for transactions and operations; ledger inclusion time is inferred from the transaction created_at when no closer source exists.',
  'Soroban RPC inspection is best-effort; unavailable or failing sources produce warnings rather than fatal errors.',
  'Timestamps are only as reliable as their source; conflicting timestamps are reported, not silently resolved.',
];

/* -------------------------------------------------------------------------- */
/*                              Helper utilities                              */
/* -------------------------------------------------------------------------- */

function isValidIso(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  const t = Date.parse(value);
  return !Number.isNaN(t);
}

function toIso(value: unknown): string | null {
  if (isValidIso(value)) return new Date(Date.parse(value)).toISOString();
  return null;
}

function stableId(parts: Array<string | number | null | undefined>): string {
  return parts
    .filter((p) => p !== null && p !== undefined && p !== '')
    .map((p) => String(p))
    .join(':');
}

function sortEvents(events: LifecycleEvent[]): LifecycleEvent[] {
  const stageOrder: Record<LifecycleStage, number> = {
    submission: 0,
    response: 1,
    inclusion: 2,
    execution: 3,
    effects: 4,
  };
  return [...events].sort((a, b) => {
    const ta = a.timestamp ? Date.parse(a.timestamp) : Number.POSITIVE_INFINITY;
    const tb = b.timestamp ? Date.parse(b.timestamp) : Number.POSITIVE_INFINITY;
    if (ta !== tb) return ta - tb;
    const la = a.ledger ?? Number.POSITIVE_INFINITY;
    const lb = b.ledger ?? Number.POSITIVE_INFINITY;
    if (la !== lb) return la - lb;
    const sa = stageOrder[a.stage] ?? 99;
    const sb = stageOrder[b.stage] ?? 99;
    if (sa !== sb) return sa - sb;
    return a.id.localeCompare(b.id);
  });
}

/* -------------------------------------------------------------------------- */
/*                          Horizon record extraction                         */
/* -------------------------------------------------------------------------- */

interface HorizonTxLike {
  hash?: string;
  id?: string;
  ledger?: number;
  created_at?: string;
  successful?: boolean;
  result_code?: number;
  result_codes?: {
    transaction?: string;
    operations?: string[];
  };
  fee_charged?: string;
  max_fee?: string;
  source_account?: string;
  memo_type?: string;
  memo?: string;
  envelope_xdr?: string;
  result_xdr?: string;
  [key: string]: unknown;
}

interface HorizonOpLike {
  id?: string;
  transaction_hash?: string;
  ledger?: number;
  created_at?: string;
  type?: string;
  source_account?: string;
  transaction_successful?: boolean;
  [key: string]: unknown;
}

function extractResultCodes(tx: HorizonTxLike): string[] {
  const codes: string[] = [];
  if (tx.result_codes?.transaction) codes.push(tx.result_codes.transaction);
  if (Array.isArray(tx.result_codes?.operations)) {
    for (const c of tx.result_codes.operations) {
      if (c) codes.push(c);
    }
  }
  return codes;
}

function buildFailureInfo(tx: HorizonTxLike): LifecycleFailureInfo | undefined {
  if (tx.successful !== false) return undefined;
  const codes = extractResultCodes(tx);
  const message =
    codes.length > 0
      ? `Transaction failed with result code(s): ${codes.join(', ')}`
      : 'Transaction failed (no result codes reported by source)';
  return {
    code: tx.result_codes?.transaction,
    message,
    resultCodes: codes.length > 0 ? codes : undefined,
    confirmed: true,
  };
}

/* -------------------------------------------------------------------------- */
/*                        Event construction helpers                          */
/* -------------------------------------------------------------------------- */

function makeEvent(
  partial: Omit<LifecycleEvent, 'id'> & { id?: string },
): LifecycleEvent {
  const id =
    partial.id ??
    stableId([
      partial.type,
      partial.source.source,
      partial.source.reference,
      partial.timestamp,
      partial.ledger,
    ]);
  return { ...partial, id };
}

/* -------------------------------------------------------------------------- */
/*                              Reconstruction                                */
/* -------------------------------------------------------------------------- */

export async function reconstructTransactionLifecycle(
  options: ReconstructLifecycleOptions,
): Promise<LifecycleReconstructionResult> {
  const {
    transactionHash,
    localObservations = [],
    sorobanInspect,
    now = () => new Date(),
  } = options;

  const events: LifecycleEvent[] = [];
  const conflicts: LifecycleConflict[] = [];
  const warnings: LifecycleWarning[] = [];
  const limitations = [...LIFECYCLE_DATA_SOURCE_NOTES];

  let foundOnNetwork = false;
  let txRecord: HorizonTxLike | null = null;
  let opRecords: HorizonOpLike[] = [];
  let sorobanResult: SorobanInspection | null = null;

  /* ------------------------- Fetch Horizon transaction -------------------- */
  try {
    const tx = (await fetchTransaction(transactionHash)) as unknown as HorizonTxLike | null;
    if (tx) {
      txRecord = tx;
      foundOnNetwork = true;
    }
  } catch (err) {
    warnings.push({
      kind: 'unavailable_source',
      source: 'horizon',
      message: `Failed to fetch transaction from Horizon: ${(err as Error).message}`,
    });
  }

  /* ------------------------- Fetch Horizon operations --------------------- */
  if (foundOnNetwork) {
    try {
      const ops = (await fetchOperationsForTransaction(transactionHash)) as unknown as
        | HorizonOpLike[]
        | { records?: HorizonOpLike[] }
        | null;
      if (Array.isArray(ops)) {
        opRecords = ops;
      } else if (ops && Array.isArray(ops.records)) {
        opRecords = ops.records;
      }
    } catch (err) {
      warnings.push({
        kind: 'partial_retrieval',
        source: 'horizon',
        message: `Failed to fetch operations from Horizon: ${(err as Error).message}`,
      });
    }
  }

  /* ------------------------- Soroban RPC inspection ----------------------- */
  if (sorobanInspect) {
    try {
      sorobanResult = await sorobanInspect(transactionHash);
    } catch (err) {
      warnings.push({
        kind: 'unavailable_source',
        source: 'soroban-rpc',
        message: `Soroban RPC inspection failed: ${(err as Error).message}`,
      });
    }
  }

  /* ------------------------- Correlate transaction hashes ----------------- */
  // Verify that records actually refer to the requested transaction hash.
  if (txRecord) {
    const reportedHash = txRecord.hash ?? txRecord.id;
    if (reportedHash && reportedHash !== transactionHash) {
      conflicts.push({
        kind: 'inconsistent_transaction_hash',
        message: `Horizon transaction record hash "${reportedHash}" does not match requested hash "${transactionHash}".`,
        eventIds: [],
      });
    }
  }

  const correlatedOps = opRecords.filter((op) => {
    if (!op.transaction_hash) return true;
    if (op.transaction_hash !== transactionHash) {
      conflicts.push({
        kind: 'inconsistent_transaction_hash',
        message: `Operation "${op.id ?? 'unknown'}" references transaction hash "${op.transaction_hash}" instead of "${transactionHash}".`,
        eventIds: [],
      });
      return false;
    }
    return true;
  });

  /* ------------------------- Build network events ------------------------- */

  // Ledger inclusion + execution outcome from the transaction record.
  if (txRecord) {
    const txTimestamp = toIso(txRecord.created_at);
    const ledger = typeof txRecord.ledger === 'number' ? txRecord.ledger : null;

    if (txTimestamp === null) {
      warnings.push({
        kind: 'unreliable_timestamp',
        source: 'horizon',
        message: 'Horizon transaction record did not include a parseable created_at timestamp.',
      });
    }

    events.push(
      makeEvent({
        type: 'ledger_inclusion',
        stage: 'inclusion',
        timestamp: txTimestamp,
        ledger,
        provenance: 'confirmed',
        source: {
          source: 'horizon',
          reference: `transaction:${transactionHash}`,
          transactionHash,
          ledger: ledger ?? undefined,
          timestampField: 'created_at',
        },
        summary: ledger
          ? `Transaction included in ledger ${ledger}.`
          : 'Transaction included in a ledger (ledger sequence unavailable).',
        details: {
          ledger,
          successful: txRecord.successful,
          fee_charged: txRecord.fee_charged,
          max_fee: txRecord.max_fee,
          source_account: txRecord.source_account,
        },
      }),
    );

    // Execution outcome.
    const failure = buildFailureInfo(txRecord);
    events.push(
      makeEvent({
        type: 'execution_outcome',
        stage: 'execution',
        timestamp: txTimestamp,
        ledger,
        provenance: 'confirmed',
        source: {
          source: 'horizon',
          reference: `transaction:${transactionHash}`,
          transactionHash,
          ledger: ledger ?? undefined,
          timestampField: 'created_at',
        },
        summary:
          txRecord.successful === true
            ? 'Transaction executed successfully.'
            : txRecord.successful === false
              ? failure?.message ?? 'Transaction failed.'
              : 'Transaction execution outcome reported without success flag.',
        details: {
          successful: txRecord.successful,
          result_codes: txRecord.result_codes,
          result_xdr: txRecord.result_xdr,
        },
        failure,
      }),
    );
  }

  // Soroban inspection may provide additional execution detail.
  if (sorobanResult) {
    const sTimestamp = toIso(sorobanResult.createdAt);
    const sLedger =
      typeof sorobanResult.ledger === 'number' ? sorobanResult.ledger : null;

    if (sorobanResult.error) {
      events.push(
        makeEvent({
          type: 'execution_outcome',
          stage: 'execution',
          timestamp: sTimestamp,
          ledger: sLedger,
          provenance: 'confirmed',
          source: {
            source: 'soroban-rpc',
            reference: `soroban:${transactionHash}`,
            transactionHash,
            ledger: sLedger ?? undefined,
            timestampField: 'createdAt',
          },
          summary: `Soroban RPC reported an error: ${sorobanResult.error}`,
          details: { ...sorobanResult.raw, status: sorobanResult.status },
          failure: {
            message: sorobanResult.error,
            confirmed: true,
          },
        }),
      );
    } else if (sorobanResult.status || sorobanResult.resultXdr) {
      events.push(
        makeEvent({
          type: 'execution_outcome',
          stage: 'execution',
          timestamp: sTimestamp,
          ledger: sLedger,
          provenance: 'confirmed',
          source: {
            source: 'soroban-rpc',
            reference: `soroban:${transactionHash}`,
            transactionHash,
            ledger: sLedger ?? undefined,
            timestampField: 'createdAt',
          },
          summary: `Soroban RPC reported status "${sorobanResult.status ?? 'unknown'}".`,
          details: {
            status: sorobanResult.status,
            resultXdr: sorobanResult.resultXdr,
            resultMetaXdr: sorobanResult.resultMetaXdr,
            ...sorobanResult.raw,
          },
        }),
      );
    }
  }

  // Effects derived from operations.
  for (const op of correlatedOps) {
    const opTimestamp = toIso(op.created_at);
    const opLedger = typeof op.ledger === 'number' ? op.ledger : null;
    events.push(
      makeEvent({
        type: 'effect',
        stage: 'effects',
        timestamp: opTimestamp,
        ledger: opLedger,
        provenance: 'confirmed',
        source: {
          source: 'horizon',
          reference: `operation:${op.id ?? 'unknown'}`,
          transactionHash: op.transaction_hash ?? transactionHash,
          ledger: opLedger ?? undefined,
          timestampField: 'created_at',
        },
        summary: `Operation ${op.type ?? 'unknown'} recorded${op.id ? ` (${op.id})` : ''}.`,
        details: {
          operationId: op.id,
          type: op.type,
          source_account: op.source_account,
          transaction_successful: op.transaction_successful,
        },
      }),
    );
  }

  /* ------------------------- Incorporate local observations --------------- */
  for (const obs of localObservations) {
    if (obs.transactionHash !== transactionHash) {
      conflicts.push({
        kind: 'inconsistent_transaction_hash',
        message: `Local observation references transaction hash "${obs.transactionHash}" instead of "${transactionHash}".`,
        eventIds: [],
      });
      continue;
    }

    const obsTimestamp = toIso(obs.timestamp);
    if (obsTimestamp === null) {
      warnings.push({
        kind: 'unreliable_timestamp',
        source: 'local',
        message: `Local observation for "${transactionHash}" has an unparseable timestamp and was skipped.`,
      });
      continue;
    }

    const isAttempt = obs.kind === 'attempt';
    events.push(
      makeEvent({
        type: isAttempt ? 'submission_attempt' : 'submission_response',
        stage: isAttempt ? 'submission' : 'response',
        timestamp: obsTimestamp,
        ledger: typeof obs.ledger === 'number' ? obs.ledger : null,
        provenance: 'local',
        source: {
          source: 'local',
          reference: obs.reference ?? `local:${obs.kind}:${obsTimestamp}`,
          transactionHash: obs.transactionHash,
          ledger: obs.ledger,
          timestampField: 'timestamp',
        },
        summary: isAttempt
          ? `Locally recorded submission attempt${obs.note ? `: ${obs.note}` : '.'}`
          : `Locally recorded submission response${obs.note ? `: ${obs.note}` : '.'}`,
        details: {
          note: obs.note,
          response: obs.response,
        },
      }),
    );
  }

  /* ------------------------- Infer submission from network ---------------- */
  // If we have a confirmed ledger inclusion but no submission attempt/response,
  // we do NOT invent one. We only note the missing stage below.

  /* ------------------------- Duplicate detection -------------------------- */
  const seenKeys = new Map<string, LifecycleEvent>();
  const deduped: LifecycleEvent[] = [];
  for (const ev of events) {
    const key = stableId([
      ev.type,
      ev.stage,
      ev.timestamp,
      ev.ledger,
      ev.source.source,
      ev.source.reference,
    ]);
    const existing = seenKeys.get(key);
    if (existing) {
      conflicts.push({
        kind: 'duplicate_event',
        message: `Duplicate ${ev.type} event detected (${ev.id}).`,
        eventIds: [existing.id, ev.id],
      });
      continue;
    }
    seenKeys.set(key, ev);
    deduped.push(ev);
  }

  /* ------------------------- Conflicting timestamps ----------------------- */
  const inclusionEvents = deduped.filter((e) => e.type === 'ledger_inclusion');
  if (inclusionEvents.length > 1) {
    const timestamps = new Set(
      inclusionEvents.map((e) => e.timestamp).filter((t): t is string => !!t),
    );
    if (timestamps.size > 1) {
      conflicts.push({
        kind: 'conflicting_timestamp',
        message: `Multiple ledger inclusion events report different timestamps: ${[...timestamps].join(', ')}.`,
        eventIds: inclusionEvents.map((e) => e.id),
      });
    }
    const ledgers = new Set(
      inclusionEvents.map((e) => e.ledger).filter((l): l is number => l !== null),
    );
    if (ledgers.size > 1) {
      conflicts.push({
        kind: 'conflicting_ledger',
        message: `Multiple ledger inclusion events report different ledger sequences: ${[...ledgers].join(', ')}.`,
        eventIds: inclusionEvents.map((e) => e.id),
      });
    }
  }

  // Detect local observations whose timestamp is after a confirmed inclusion
  // (possible clock skew / conflicting evidence).
  const confirmedInclusion = inclusionEvents.find((e) => e.provenance === 'confirmed');
  if (confirmedInclusion?.timestamp) {
    const inclusionTime = Date.parse(confirmedInclusion.timestamp);
    for (const ev of deduped) {
      if (ev.provenance !== 'local' || !ev.timestamp) continue;
      if (ev.type !== 'submission_attempt' && ev.type !== 'submission_response') continue;
      const t = Date.parse(ev.timestamp);
      if (t > inclusionTime) {
        conflicts.push({
          kind: 'conflicting_timestamp',
          message: `Local ${ev.type} event at ${ev.timestamp} occurs after confirmed ledger inclusion at ${confirmedInclusion.timestamp}.`,
          eventIds: [ev.id, confirmedInclusion.id],
        });
      }
    }
  }

  /* ------------------------- Missing lifecycle stages --------------------- */
  const presentStages = new Set<LifecycleStage>(deduped.map((e) => e.stage));
  const allStages: LifecycleStage[] = [
    'submission',
    'response',
    'inclusion',
    'execution',
    'effects',
  ];
  const missingStages: MissingStageInfo[] = [];
  for (const stage of allStages) {
    if (!presentStages.has(stage)) {
      missingStages.push({
        stage,
        reason: missingStageReason(stage, foundOnNetwork),
      });
    }
  }

  /* ------------------------- Ordering ------------------------------------- */
  const ordered = sortEvents(deduped);

  /* ------------------------- Confidence ----------------------------------- */
  const confidence = computeConfidence({
    foundOnNetwork,
    eventCount: ordered.length,
    confirmedCount: ordered.filter((e) => e.provenance === 'confirmed').length,
    conflictCount: conflicts.length,
    warningCount: warnings.length,
  });

  /* ------------------------- Transaction-level failure -------------------- */
  const failure =
    txRecord && txRecord.successful === false
      ? buildFailureInfo(txRecord)
      : ordered.find((e) => e.failure)?.failure;

  return {
    schemaVersion: LIFECYCLE_SCHEMA_VERSION,
    transactionHash,
    foundOnNetwork,
    confidence,
    events: ordered,
    missingStages,
    conflicts,
    warnings,
    limitations,
    failure,
    generatedAt: now().toISOString(),
  };
}

function missingStageReason(stage: LifecycleStage, foundOnNetwork: boolean): string {
  switch (stage) {
    case 'submission':
      return 'No submission attempt was recorded locally or reported by a network source.';
    case 'response':
      return 'No submission response was recorded locally or reported by a network source.';
    case 'inclusion':
      return foundOnNetwork
        ? 'Transaction record did not include ledger inclusion information.'
        : 'Transaction was not found on the network; inclusion cannot be confirmed.';
    case 'execution':
      return foundOnNetwork
        ? 'No execution outcome was reported by available sources.'
        : 'No execution outcome available because the transaction was not found on the network.';
    case 'effects':
      return 'No operation/effect records were available for this transaction.';
  }
}

function computeConfidence(input: {
  foundOnNetwork: boolean;
  eventCount: number;
  confirmedCount: number;
  conflictCount: number;
  warningCount: number;
}): 'high' | 'medium' | 'low' {
  const { foundOnNetwork, eventCount, confirmedCount, conflictCount, warningCount } = input;
  if (!foundOnNetwork && confirmedCount === 0) return 'low';
  if (conflictCount > 0 || warningCount > 0) return 'medium';
  if (foundOnNetwork && confirmedCount >= 2 && eventCount >= 2) return 'high';
  return 'medium';
}

/* -------------------------------------------------------------------------- */
/*                              Human-readable                                */
/* -------------------------------------------------------------------------- */

export function formatLifecycleTimeline(result: LifecycleReconstructionResult): string {
  const lines: string[] = [];
  lines.push(`Transaction Lifecycle Timeline`);
  lines.push(`Transaction: ${result.transactionHash}`);
  lines.push(`Schema: ${result.schemaVersion}`);
  lines.push(`Generated: ${result.generatedAt}`);
  lines.push(`Found on network: ${result.foundOnNetwork ? 'yes' : 'no'}`);
  lines.push(`Confidence: ${result.confidence}`);
  lines.push('');

  lines.push('Events:');
  if (result.events.length === 0) {
    lines.push('  (no observable events)');
  } else {
    for (const ev of result.events) {
      const ts = ev.timestamp ?? 'unknown-time';
      const ledger = ev.ledger !== null ? `ledger ${ev.ledger}` : 'ledger unknown';
      lines.push(
        `  [${ts}] (${ev.provenance}) ${ev.type} — ${ev.summary} [${ledger}] (source: ${ev.source.source}${ev.source.reference ? `, ${ev.source.reference}` : ''})`,
      );
      if (ev.failure) {
        lines.push(`      failure: ${ev.failure.message}`);
      }
    }
  }
  lines.push('');

  if (result.missingStages.length > 0) {
    lines.push('Missing lifecycle stages:');
    for (const m of result.missingStages) {
      lines.push(`  - ${m.stage}: ${m.reason}`);
    }
    lines.push('');
  }

  if (result.conflicts.length > 0) {
    lines.push('Conflicts / inconsistencies:');
    for (const c of result.conflicts) {
      lines.push(`  - [${c.kind}] ${c.message}`);
    }
    lines.push('');
  }

  if (result.warnings.length > 0) {
    lines.push('Warnings:');
    for (const w of result.warnings) {
      lines.push(`  - [${w.kind}]${w.source ? ` (${w.source})` : ''} ${w.message}`);
    }
    lines.push('');
  }

  if (result.failure) {
    lines.push(`Transaction failure: ${result.failure.message}`);
    lines.push('');
  }

  lines.push('Data-source limitations:');
  for (const l of result.limitations) {
    lines.push(`  - ${l}`);
  }

  return lines.join('\n');
}

/* -------------------------------------------------------------------------- */
/*                                  Export                                    */
/* -------------------------------------------------------------------------- */

export function serializeLifecycleTimeline(
  result: LifecycleReconstructionResult,
): string {
  return JSON.stringify(result, null, 2);
}

export interface LifecycleExportOptions {
  format: 'json' | 'text';
  filename?: string;
}

export function exportLifecycleTimeline(
  result: LifecycleReconstructionResult,
  options: LifecycleExportOptions,
): { filename: string; content: string; mimeType: string } {
  const ext = options.format === 'json' ? 'json' : 'txt';
  const filename =
    options.filename ?? `transaction-lifecycle-${result.transactionHash}.${ext}`;
  const content =
    options.format === 'json'
      ? serializeLifecycleTimeline(result)
      : formatLifecycleTimeline(result);
  const mimeType =
    options.format === 'json' ? 'application/json' : 'text/plain';
  return { filename, content, mimeType };
}

/* -------------------------------------------------------------------------- */
/*                              JSON Schema                                   */
/* -------------------------------------------------------------------------- */

export const LIFECYCLE_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'StellarTransactionLifecycleTimeline',
  type: 'object',
  required: [
    'schemaVersion',
    'transactionHash',
    'foundOnNetwork',
    'confidence',
    'events',
    'missingStages',
    'conflicts',
    'warnings',
    'limitations',
    'generatedAt',
  ],
  properties: {
    schemaVersion: { type: 'string' },
    transactionHash: { type: 'string' },
    foundOnNetwork: { type: 'boolean' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    generatedAt: { type: 'string', format: 'date-time' },
    events: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'type', 'stage', 'timestamp', 'ledger', 'provenance', 'source', 'summary'],
        properties: {
          id: { type: 'string' },
          type: {
            type: 'string',
            enum: [
              'submission_attempt',
              'submission_response',
              'ledger_inclusion',
              'execution_outcome',
              'effect',
            ],
          },
          stage: {
            type: 'string',
            enum: ['submission', 'response', 'inclusion', 'execution', 'effects'],
          },
          timestamp: { type: ['string', 'null'], format: 'date-time' },
          ledger: { type: ['integer', 'null'] },
          provenance: { type: 'string', enum: ['confirmed', 'inferred', 'local'] },
          source: {
            type: 'object',
            required: ['source'],
            properties: {
              source: { type: 'string' },
              reference: { type: 'string' },
              transactionHash: { type: 'string' },
              ledger: { type: 'integer' },
              timestampField: { type: 'string' },
            },
          },
          summary: { type: 'string' },
          details: { type: 'object' },
          failure: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
              resultCodes: { type: 'array', items: { type: 'string' } },
              confirmed: { type: 'boolean' },
            },
          },
        },
      },
    },
    missingStages: {
      type: 'array',
      items: {
        type: 'object',
        required: ['stage', 'reason'],
        properties: {
          stage: { type: 'string' },
          reason: { type: 'string' },
        },
      },
    },
    conflicts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['kind', 'message', 'eventIds'],
        properties: {
          kind: { type: 'string' },
          message: { type: 'string' },
          eventIds: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    warnings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['kind', 'message'],
        properties: {
          kind: { type: 'string' },
          message: { type: 'string' },
          source: { type: 'string' },
        },
      },
    },
    limitations: { type: 'array', items: { type: 'string' } },
    failure: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        resultCodes: { type: 'array', items: { type: 'string' } },
        confirmed: { type: 'boolean' },
      },
    },
  },
} as const;

/* -------------------------------------------------------------------------- */
/*                          Default export object                             */
/* -------------------------------------------------------------------------- */

export const transactionLifecycleService = {
  reconstruct: reconstructTransactionLifecycle,
  format: formatLifecycleTimeline,
  serialize: serializeLifecycleTimeline,
  export: exportLifecycleTimeline,
  schema: LIFECYCLE_JSON_SCHEMA,
  schemaVersion: LIFECYCLE_SCHEMA_VERSION,
  limitations: LIFECYCLE_DATA_SOURCE_NOTES,
};

export default transactionLifecycleService;

// Re-export Horizon type for consumers that need it (kept for type-only usage).
export type { Horizon };