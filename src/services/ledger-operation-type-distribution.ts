/**
 * Ledger Operation Type Distribution Service (ISSUE-321)
 *
 * Analyzes the distribution of Stellar operation types across one or more
 * supported ledger transaction artifacts.
 *
 * Counting rules
 * --------------
 * - An "operation" is a single operation entry inside a transaction envelope.
 * - `operationCount` counts every occurrence of an operation type, including
 *   repeated occurrences of the same type within a single transaction.
 * - `distinctTransactionCount` counts the number of distinct transactions that
 *   contain at least one operation of the given type. A transaction with three
 *   `payment` operations contributes 3 to `operationCount` and 1 to
 *   `distinctTransactionCount`.
 * - `percentageShare` is `operationCount / totalOperations * 100`, rounded to
 *   `percentagePrecision` decimal places (default 4) using deterministic
 *   half-up rounding on the scaled integer value.
 * - Operation source accounts are irrelevant to this report; only the
 *   operation type is classified.
 *
 * Supported XDR versions
 * ----------------------
 * - `ENVELOPE_TYPE_TX` (TransactionEnvelope v1)
 * - `ENVELOPE_TYPE_TX_V0` (TransactionEnvelope v0)
 * - `ENVELOPE_TYPE_TX_FEE_BUMP` (FeeBumpTransactionEnvelope, inner v1 tx only)
 *
 * Unsupported envelope types, unknown operation switch names, and malformed or
 * incomplete XDR are reported as diagnostics and are never fabricated into a
 * classification.
 */

import { xdr } from '@stellar/stellar-sdk';

/** A single ledger transaction artifact supplied for analysis. */
export interface LedgerTransactionArtifact {
  /** Base64-encoded transaction envelope XDR. */
  envelopeXdr: string;
  /** Optional ledger sequence the artifact belongs to. */
  ledgerSequence?: number;
  /** Optional human-readable label for the artifact. */
  label?: string;
}

/** Options controlling analysis behavior. */
export interface OperationTypeDistributionOptions {
  /** Group statistics by ledger sequence (default: true when sequences exist). */
  groupByLedger?: boolean;
  /** Filter results to a single ledger sequence. */
  ledgerSequence?: number;
  /** Filter results to one or more operation type names (case-insensitive). */
  operationTypes?: string[];
  /** Include transaction hash references for selected operation records. */
  includeTransactionHashes?: boolean;
  /** Maximum number of transaction hash references per operation type. */
  maxTransactionHashes?: number;
  /** Decimal places for percentage shares (default: 4). */
  percentagePrecision?: number;
}

/** Per-operation-type statistics for a single scope (ledger or aggregate). */
export interface OperationTypeStats {
  operationType: string;
  operationCount: number;
  distinctTransactionCount: number;
  percentageShare: number;
  transactionHashes?: string[];
}

/** Statistics for a single ledger sequence. */
export interface LedgerOperationTypeDistribution {
  ledgerSequence: number | null;
  transactionCount: number;
  operationCount: number;
  operationTypes: OperationTypeStats[];
  mixedOperationTransactions: MixedOperationTransaction[];
}

/** A transaction containing more than one distinct operation type. */
export interface MixedOperationTransaction {
  transactionHash: string | null;
  ledgerSequence: number | null;
  operationCount: number;
  operationTypes: string[];
}

/** Diagnostic describing an unsupported or undecodable artifact/operation. */
export interface OperationDistributionDiagnostic {
  code:
    | 'MALFORMED_XDR'
    | 'EMPTY_XDR'
    | 'UNSUPPORTED_ENVELOPE_TYPE'
    | 'INCOMPLETE_FEE_BUMP'
    | 'UNSUPPORTED_OPERATION_TYPE'
    | 'UNDECODABLE_OPERATION';
  message: string;
  artifactIndex: number;
  ledgerSequence: number | null;
  transactionHash: string | null;
  operationIndex?: number;
  operationSwitchName?: string;
}

/** Complete analysis result. */
export interface OperationTypeDistributionResult {
  totalArtifacts: number;
  analyzedArtifacts: number;
  failedArtifacts: number;
  totalTransactions: number;
  totalOperations: number;
  aggregate: OperationTypeStats[];
  byLedger: LedgerOperationTypeDistribution[];
  mixedOperationTransactions: MixedOperationTransaction[];
  diagnostics: OperationDistributionDiagnostic[];
  options: Required<
    Pick<
      OperationTypeDistributionOptions,
      'groupByLedger' | 'includeTransactionHashes' | 'percentagePrecision'
    >
  > & {
    ledgerSequence?: number;
    operationTypes?: string[];
    maxTransactionHashes: number;
  };
}

const DEFAULT_PERCENTAGE_PRECISION = 4;
const DEFAULT_MAX_TRANSACTION_HASHES = 10;

/** Deterministic half-up rounding of a value to `precision` decimals. */
function roundHalfUp(value: number, precision: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, precision);
  return Math.round(value * factor + Number.EPSILON) / factor;
}

/** Compute percentage share deterministically. */
function percentageShare(count: number, total: number, precision: number): number {
  if (total <= 0) return 0;
  return roundHalfUp((count / total) * 100, precision);
}

/** Extract the operation type name from an operation body switch. */
function operationTypeName(operation: xdr.Operation): string | null {
  try {
    const body = operation.body();
    const sw = body.switch();
    const name = sw.name;
    if (typeof name !== 'string' || name.length === 0) return null;
    return name;
  } catch {
    return null;
  }
}

/** Extract the transaction hash (hex) from a transaction, if available. */
function transactionHashHex(tx: xdr.Transaction | xdr.TransactionV0): string | null {
  try {
    const hash = tx.hash();
    if (!hash) return null;
    return Buffer.from(hash).toString('hex');
  } catch {
    return null;
  }
}

interface DecodedTransaction {
  hash: string | null;
  operationTypes: string[];
  operationSwitchNames: string[];
  diagnostics: Array<{
    code: 'UNSUPPORTED_OPERATION_TYPE' | 'UNDECODABLE_OPERATION';
    message: string;
    operationIndex: number;
    operationSwitchName?: string;
  }>;
}

interface DecodeOutcome {
  transactions: DecodedTransaction[];
  diagnostics: Array<{
    code:
      | 'MALFORMED_XDR'
      | 'EMPTY_XDR'
      | 'UNSUPPORTED_ENVELOPE_TYPE'
      | 'INCOMPLETE_FEE_BUMP';
    message: string;
  }>;
}

/** Decode a base64 transaction envelope XDR into transactions + diagnostics. */
function decodeEnvelope(envelopeXdr: string): DecodeOutcome {
  const diagnostics: DecodeOutcome['diagnostics'] = [];
  const transactions: DecodedTransaction[] = [];

  if (typeof envelopeXdr !== 'string' || envelopeXdr.trim().length === 0) {
    diagnostics.push({
      code: 'EMPTY_XDR',
      message: 'Envelope XDR is empty or not a string.',
    });
    return { transactions, diagnostics };
  }

  let envelope: xdr.TransactionEnvelope;
  try {
    envelope = xdr.TransactionEnvelope.fromXDR(envelopeXdr, 'base64');
  } catch (err) {
    diagnostics.push({
      code: 'MALFORMED_XDR',
      message: `Failed to decode transaction envelope XDR: ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
    return { transactions, diagnostics };
  }

  let envelopeTypeName: string;
  try {
    envelopeTypeName = envelope.switch().name;
  } catch (err) {
    diagnostics.push({
      code: 'MALFORMED_XDR',
      message: `Failed to read envelope type: ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
    return { transactions, diagnostics };
  }

  const decodeOperations = (
    operations: xdr.Operation[],
    hash: string | null,
  ): DecodedTransaction => {
    const operationTypes: string[] = [];
    const operationSwitchNames: string[] = [];
    const txDiagnostics: DecodedTransaction['diagnostics'] = [];

    operations.forEach((op, index) => {
      const name = operationTypeName(op);
      if (name === null) {
        let switchName: string | undefined;
        try {
          switchName = op.body().switch().name;
        } catch {
          switchName = undefined;
        }
        txDiagnostics.push({
          code: 'UNDECODABLE_OPERATION',
          message: `Operation at index ${index} could not be decoded into a known operation type.`,
          operationIndex: index,
          operationSwitchName: switchName,
        });
        return;
      }

      // Known switch names are the XDR enum member names. Anything that is not
      // a recognized operation type name is reported as unsupported.
      if (!isKnownOperationTypeName(name)) {
        txDiagnostics.push({
          code: 'UNSUPPORTED_OPERATION_TYPE',
          message: `Operation at index ${index} has unsupported operation type "${name}".`,
          operationIndex: index,
          operationSwitchName: name,
        });
        return;
      }

      operationTypes.push(name);
      operationSwitchNames.push(name);
    });

    return {
      hash,
      operationTypes,
      operationSwitchNames,
      diagnostics: txDiagnostics,
    };
  };

  try {
    switch (envelopeTypeName) {
      case 'ENVELOPE_TYPE_TX': {
        const tx = envelope.v1().tx();
        const hash = transactionHashHex(tx);
        transactions.push(decodeOperations(tx.operations(), hash));
        break;
      }
      case 'ENVELOPE_TYPE_TX_V0': {
        const tx = envelope.v0().tx();
        const hash = transactionHashHex(tx);
        transactions.push(decodeOperations(tx.operations(), hash));
        break;
      }
      case 'ENVELOPE_TYPE_TX_FEE_BUMP': {
        const feeBump = envelope.feeBump();
        const inner = feeBump.tx().innerTx();
        const innerSwitch = inner.switch().name;
        if (innerSwitch !== 'ENVELOPE_TYPE_TX') {
          diagnostics.push({
            code: 'INCOMPLETE_FEE_BUMP',
            message: `Fee-bump inner transaction envelope type "${innerSwitch}" is not supported (expected ENVELOPE_TYPE_TX).`,
          });
          break;
        }
        const innerTx = inner.v1().tx();
        const hash = transactionHashHex(innerTx);
        transactions.push(decodeOperations(innerTx.operations(), hash));
        break;
      }
      default: {
        diagnostics.push({
          code: 'UNSUPPORTED_ENVELOPE_TYPE',
          message: `Unsupported transaction envelope type "${envelopeTypeName}".`,
        });
      }
    }
  } catch (err) {
    diagnostics.push({
      code: 'MALFORMED_XDR',
      message: `Failed to extract transaction from envelope: ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
  }

  return { transactions, diagnostics };
}

/**
 * Set of operation type switch names recognized by the Stellar XDR
 * definitions. Derived from the XDR `OperationType` enum member names.
 */
const KNOWN_OPERATION_TYPE_NAMES: ReadonlySet<string> = new Set(
  Object.keys(xdr.OperationType).filter((key) => {
    // Enum members are exposed as static properties; filter out helper methods.
    return typeof (xdr.OperationType as unknown as Record<string, unknown>)[key] === 'function';
  }),
);

function isKnownOperationTypeName(name: string): boolean {
  return KNOWN_OPERATION_TYPE_NAMES.has(name);
}

interface MutableStats {
  operationCount: number;
  transactionHashes: Set<string>;
  distinctTransactions: number;
}

interface MutableLedgerBucket {
  ledgerSequence: number | null;
  transactionCount: number;
  operationCount: number;
  stats: Map<string, MutableStats>;
  mixed: MixedOperationTransaction[];
}

function createBucket(ledgerSequence: number | null): MutableLedgerBucket {
  return {
    ledgerSequence,
    transactionCount: 0,
    operationCount: 0,
    stats: new Map(),
    mixed: [],
  };
}

function recordTransaction(
  bucket: MutableLedgerBucket,
  tx: DecodedTransaction,
  ledgerSequence: number | null,
): void {
  bucket.transactionCount += 1;
  bucket.operationCount += tx.operationTypes.length;

  const distinctTypesInTx = new Set<string>();
  for (const type of tx.operationTypes) {
    distinctTypesInTx.add(type);
    let entry = bucket.stats.get(type);
    if (!entry) {
      entry = {
        operationCount: 0,
        transactionHashes: new Set<string>(),
        distinctTransactions: 0,
      };
      bucket.stats.set(type, entry);
    }
    entry.operationCount += 1;
    if (tx.hash) {
      entry.transactionHashes.add(tx.hash);
    }
  }

  // Count distinct transactions per operation type: each transaction that
  // contains the type contributes exactly once.
  for (const type of distinctTypesInTx) {
    const entry = bucket.stats.get(type);
    if (entry) {
      entry.distinctTransactions += 1;
    }
  }

  if (distinctTypesInTx.size > 1) {
    bucket.mixed.push({
      transactionHash: tx.hash,
      ledgerSequence,
      operationCount: tx.operationTypes.length,
      operationTypes: Array.from(distinctTypesInTx).sort(),
    });
  }
}

function finalizeStats(
  stats: Map<string, MutableStats>,
  totalOperations: number,
  precision: number,
  includeHashes: boolean,
  maxHashes: number,
): OperationTypeStats[] {
  const result: OperationTypeStats[] = [];
  for (const [operationType, entry] of stats.entries()) {
    const stat: OperationTypeStats = {
      operationType,
      operationCount: entry.operationCount,
      distinctTransactionCount: entry.distinctTransactions,
      percentageShare: percentageShare(entry.operationCount, totalOperations, precision),
    };
    if (includeHashes) {
      stat.transactionHashes = Array.from(entry.transactionHashes)
        .sort()
        .slice(0, maxHashes);
    }
    result.push(stat);
  }
  result.sort((a, b) => a.operationType.localeCompare(b.operationType));
  return result;
}

/**
 * Analyze operation type distribution across one or more ledger transaction
 * artifacts.
 */
export function analyzeOperationTypeDistribution(
  artifacts: LedgerTransactionArtifact[],
  options: OperationTypeDistributionOptions = {},
): OperationTypeDistributionResult {
  const precision =
    options.percentagePrecision ?? DEFAULT_PERCENTAGE_PRECISION;
  const includeHashes = options.includeTransactionHashes ?? false;
  const maxHashes = options.maxTransactionHashes ?? DEFAULT_MAX_TRANSACTION_HASHES;
  const groupByLedger = options.groupByLedger ?? true;

  const filterTypes = options.operationTypes
    ? new Set(options.operationTypes.map((t) => t.toLowerCase()))
    : null;
  const filterLedger = options.ledgerSequence;

  const diagnostics: OperationDistributionDiagnostic[] = [];
  const aggregateStats = new Map<string, MutableStats>();
  const ledgerBuckets = new Map<string, MutableLedgerBucket>();

  let totalTransactions = 0;
  let totalOperations = 0;
  let analyzedArtifacts = 0;
  let failedArtifacts = 0;

  const bucketKey = (seq: number | null): string =>
    seq === null ? '__unknown__' : String(seq);

  const getBucket = (seq: number | null): MutableLedgerBucket => {
    const key = bucketKey(seq);
    let bucket = ledgerBuckets.get(key);
    if (!bucket) {
      bucket = createBucket(seq);
      ledgerBuckets.set(key, bucket);
    }
    return bucket;
  };

  artifacts.forEach((artifact, artifactIndex) => {
    const ledgerSequence =
      typeof artifact.ledgerSequence === 'number' ? artifact.ledgerSequence : null;

    // Apply ledger filter at artifact level.
    if (filterLedger !== undefined && ledgerSequence !== filterLedger) {
      return;
    }

    const outcome = decodeEnvelope(artifact.envelopeXdr);

    if (outcome.diagnostics.length > 0 && outcome.transactions.length === 0) {
      failedArtifacts += 1;
      for (const d of outcome.diagnostics) {
        diagnostics.push({
          code: d.code,
          message: d.message,
          artifactIndex,
          ledgerSequence,
          transactionHash: null,
        });
      }
      return;
    }

    analyzedArtifacts += 1;

    for (const d of outcome.diagnostics) {
      diagnostics.push({
        code: d.code,
        message: d.message,
        artifactIndex,
        ledgerSequence,
        transactionHash: null,
      });
    }

    for (const tx of outcome.transactions) {
      // Report per-operation diagnostics.
      for (const d of tx.diagnostics) {
        diagnostics.push({
          code: d.code,
          message: d.message,
          artifactIndex,
          ledgerSequence,
          transactionHash: tx.hash,
          operationIndex: d.operationIndex,
          operationSwitchName: d.operationSwitchName,
        });
      }

      // Apply operation type filter to the transaction's operations.
      const filteredTypes = filterTypes
        ? tx.operationTypes.filter((t) => filterTypes.has(t.toLowerCase()))
        : tx.operationTypes;

      if (filterTypes && filteredTypes.length === 0) {
        continue;
      }

      const filteredTx: DecodedTransaction = {
        ...tx,
        operationTypes: filteredTypes,
      };

      totalTransactions += 1;
      totalOperations += filteredTypes.length;

      // Aggregate stats.
      const distinctTypesInTx = new Set<string>();
      for (const type of filteredTypes) {
        distinctTypesInTx.add(type);
        let entry = aggregateStats.get(type);
        if (!entry) {
          entry = {
            operationCount: 0,
            transactionHashes: new Set<string>(),
            distinctTransactions: 0,
          };
          aggregateStats.set(type, entry);
        }
        entry.operationCount += 1;
        if (tx.hash) {
          entry.transactionHashes.add(tx.hash);
        }
      }
      for (const type of distinctTypesInTx) {
        const entry = aggregateStats.get(type);
        if (entry) entry.distinctTransactions += 1;
      }

      if (groupByLedger) {
        const bucket = getBucket(ledgerSequence);
        recordTransaction(bucket, filteredTx, ledgerSequence);
      }
    }
  });

  const aggregate = finalizeStats(
    aggregateStats,
    totalOperations,
    precision,
    includeHashes,
    maxHashes,
  );

  const byLedger: LedgerOperationTypeDistribution[] = [];
  if (groupByLedger) {
    const sortedBuckets = Array.from(ledgerBuckets.values()).sort((a, b) => {
      if (a.ledgerSequence === null && b.ledgerSequence === null) return 0;
      if (a.ledgerSequence === null) return 1;
      if (b.ledgerSequence === null) return -1;
      return a.ledgerSequence - b.ledgerSequence;
    });

    for (const bucket of sortedBuckets) {
      byLedger.push({
        ledgerSequence: bucket.ledgerSequence,
        transactionCount: bucket.transactionCount,
        operationCount: bucket.operationCount,
        operationTypes: finalizeStats(
          bucket.stats,
          bucket.operationCount,
          precision,
          includeHashes,
          maxHashes,
        ),
        mixedOperationTransactions: bucket.mixed
          .slice()
          .sort((a, b) => {
            const ah = a.transactionHash ?? '';
            const bh = b.transactionHash ?? '';
            return ah.localeCompare(bh);
          }),
      });
    }
  }

  // Collect mixed-operation transactions across all ledgers (aggregate view).
  const allMixed: MixedOperationTransaction[] = [];
  if (groupByLedger) {
    for (const bucket of ledgerBuckets.values()) {
      allMixed.push(...bucket.mixed);
    }
  } else {
    // When not grouping, mixed transactions are tracked in the aggregate pass.
    // Recompute from artifacts is unnecessary; we track them below.
  }

  // When groupByLedger is false, we still want mixed-operation transactions.
  if (!groupByLedger) {
    // Re-run a lightweight pass to collect mixed transactions.
    artifacts.forEach((artifact, artifactIndex) => {
      const ledgerSequence =
        typeof artifact.ledgerSequence === 'number' ? artifact.ledgerSequence : null;
      if (filterLedger !== undefined && ledgerSequence !== filterLedger) return;
      const outcome = decodeEnvelope(artifact.envelopeXdr);
      for (const tx of outcome.transactions) {
        const filteredTypes = filterTypes
          ? tx.operationTypes.filter((t) => filterTypes.has(t.toLowerCase()))
          : tx.operationTypes;
        if (filterTypes && filteredTypes.length === 0) continue;
        const distinct = new Set(filteredTypes);
        if (distinct.size > 1) {
          allMixed.push({
            transactionHash: tx.hash,
            ledgerSequence,
            operationCount: filteredTypes.length,
            operationTypes: Array.from(distinct).sort(),
          });
        }
      }
    });
  }

  allMixed.sort((a, b) => {
    const al = a.ledgerSequence ?? Number.MAX_SAFE_INTEGER;
    const bl = b.ledgerSequence ?? Number.MAX_SAFE_INTEGER;
    if (al !== bl) return al - bl;
    return (a.transactionHash ?? '').localeCompare(b.transactionHash ?? '');
  });

  diagnostics.sort((a, b) => {
    if (a.artifactIndex !== b.artifactIndex) return a.artifactIndex - b.artifactIndex;
    const ao = a.operationIndex ?? -1;
    const bo = b.operationIndex ?? -1;
    if (ao !== bo) return ao - bo;
    return a.code.localeCompare(b.code);
  });

  return {
    totalArtifacts: artifacts.length,
    analyzedArtifacts,
    failedArtifacts,
    totalTransactions,
    totalOperations,
    aggregate,
    byLedger,
    mixedOperationTransactions: allMixed,
    diagnostics,
    options: {
      groupByLedger,
      includeTransactionHashes: includeHashes,
      percentagePrecision: precision,
      ledgerSequence: filterLedger,
      operationTypes: options.operationTypes,
      maxTransactionHashes: maxHashes,
    },
  };
}

/** Format a result as a deterministic human-readable report. */
export function formatOperationTypeDistributionReport(
  result: OperationTypeDistributionResult,
): string {
  const lines: string[] = [];
  lines.push('Stellar Ledger Operation Type Distribution Report');
  lines.push('================================================');
  lines.push(`Artifacts: ${result.totalArtifacts} (analyzed: ${result.analyzedArtifacts}, failed: ${result.failedArtifacts})`);
  lines.push(`Transactions: ${result.totalTransactions}`);
  lines.push(`Operations: ${result.totalOperations}`);
  lines.push('');

  lines.push('Aggregate Operation Type Distribution:');
  if (result.aggregate.length === 0) {
    lines.push('  (no operations)');
  } else {
    for (const stat of result.aggregate) {
      lines.push(
        `  ${stat.operationType}: operations=${stat.operationCount}, transactions=${stat.distinctTransactionCount}, share=${stat.percentageShare.toFixed(result.options.percentagePrecision)}%`,
      );
      if (stat.transactionHashes && stat.transactionHashes.length > 0) {
        lines.push(`    tx hashes: ${stat.transactionHashes.join(', ')}`);
      }
    }
  }
  lines.push('');

  if (result.byLedger.length > 0) {
    lines.push('By Ledger:');
    for (const ledger of result.byLedger) {
      const seqLabel = ledger.ledgerSequence === null ? 'unknown' : String(ledger.ledgerSequence);
      lines.push(`  Ledger ${seqLabel}: transactions=${ledger.transactionCount}, operations=${ledger.operationCount}`);
      for (const stat of ledger.operationTypes) {
        lines.push(
          `    ${stat.operationType}: operations=${stat.operationCount}, transactions=${stat.distinctTransactionCount}, share=${stat.percentageShare.toFixed(result.options.percentagePrecision)}%`,
        );
      }
      if (ledger.mixedOperationTransactions.length > 0) {
        lines.push(`    mixed-operation transactions: ${ledger.mixedOperationTransactions.length}`);
      }
    }
    lines.push('');
  }

  if (result.mixedOperationTransactions.length > 0) {
    lines.push('Mixed-Operation Transactions:');
    for (const tx of result.mixedOperationTransactions) {
      const seqLabel = tx.ledgerSequence === null ? 'unknown' : String(tx.ledgerSequence);
      lines.push(
        `  ledger=${seqLabel} hash=${tx.transactionHash ?? 'n/a'} operations=${tx.operationCount} types=[${tx.operationTypes.join(', ')}]`,
      );
    }
    lines.push('');
  }

  if (result.diagnostics.length > 0) {
    lines.push('Diagnostics:');
    for (const d of result.diagnostics) {
      const parts = [`[${d.code}]`, `artifact=${d.artifactIndex}`];
      if (d.ledgerSequence !== null) parts.push(`ledger=${d.ledgerSequence}`);
      if (d.transactionHash) parts.push(`tx=${d.transactionHash}`);
      if (d.operationIndex !== undefined) parts.push(`op=${d.operationIndex}`);
      if (d.operationSwitchName) parts.push(`switch=${d.operationSwitchName}`);
      lines.push(`  ${parts.join(' ')} ${d.message}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

/** Format a result as deterministic JSON. */
export function formatOperationTypeDistributionJson(
  result: OperationTypeDistributionResult,
): string {
  return JSON.stringify(result, null, 2);
}