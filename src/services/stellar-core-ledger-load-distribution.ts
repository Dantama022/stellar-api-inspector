/**
 * Stellar Core Ledger Transaction Set and Execution Load Distribution Analysis
 *
 * ISSUE-437: Add Stellar Core Ledger Transaction Set and Execution Load Distribution Analysis
 *
 * Analyzes how transaction processing load is distributed across a range of
 * Stellar Core ledgers. Accepts caller-supplied ledger records derived from
 * local sources or XDR artifacts. Calculates per-ledger transaction counts,
 * operation counts, transaction size distributions, and resource consumption
 * summaries where available.
 *
 * Safety contract:
 * - All inputs are caller-supplied; no live node connections are opened.
 * - No data is modified.
 * - Execution/resource measurements are reported separately from transaction
 *   volume and are never conflated with Stellar Core processing time.
 * - A higher transaction count is never assumed to mean higher execution cost.
 */

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

/**
 * Resource consumption figures for a single transaction, when available.
 * All fields are optional because availability varies by protocol version and
 * whether the transaction is a classic or Soroban transaction.
 */
export interface TxResourceMetrics {
  /** CPU instructions consumed, if reported. */
  cpuInstructions?: number;
  /** Read bytes, if reported. */
  readBytes?: number;
  /** Write bytes, if reported. */
  writeBytes?: number;
  /** Number of ledger entries read. */
  readLedgerEntries?: number;
  /** Number of ledger entries written. */
  writeLedgerEntries?: number;
  /** Transaction size in bytes, as reported or encoded. */
  txSizeBytes?: number;
  /** Fee charged for this transaction, in stroops. */
  feeCharged?: number;
  /** Whether the transaction succeeded. */
  succeeded?: boolean;
}

/**
 * A single transaction within a ledger's transaction set.
 */
export interface LedgerTxEntry {
  /** Transaction hash (hex), if available. */
  hash?: string;
  /** Number of operations in this transaction. */
  operationCount?: number;
  /** Source account, if available. */
  sourceAccount?: string;
  /** Transaction type: 'classic' | 'soroban' | 'unknown'. */
  txType?: 'classic' | 'soroban' | 'unknown';
  /** Resource metrics, present only when execution data is available. */
  resources?: TxResourceMetrics;
}

/**
 * A single ledger's transaction set and associated metadata.
 */
export interface LedgerLoadRecord {
  /** Ledger sequence number. */
  ledgerSeq: number;
  /** Close timestamp (Unix epoch seconds), if available. */
  closeTime?: number;
  /** Protocol version active in this ledger, if available. */
  ledgerVersion?: number;
  /** Base fee in stroops, if available. */
  baseFee?: number;
  /** Transactions in this ledger's transaction set. */
  transactions: LedgerTxEntry[];
}

export interface LedgerLoadDistributionOptions {
  /**
   * Ledger records to analyze. The service sorts them by ledgerSeq internally.
   */
  ledgers: LedgerLoadRecord[];
  /**
   * Percentiles to compute for numeric distributions (0–100).
   * Default: [25, 50, 75, 90, 99].
   */
  percentiles?: number[];
  /**
   * Transaction count above which a ledger is flagged as unusually high load.
   * Default: none (auto-derive from distribution).
   */
  highTxCountThreshold?: number;
}

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

export type LoadFindingSeverity = 'info' | 'warning' | 'error';

export interface NumericDistribution {
  min: number;
  max: number;
  mean: number;
  /** Requested percentile values keyed by "p<N>" (e.g. "p50"). */
  percentiles: Record<string, number>;
  total: number;
  sampleCount: number;
}

export interface LedgerLoadSummary {
  ledgerSeq: number;
  closeTime?: number;
  ledgerVersion?: number;
  txCount: number;
  operationCount: number;
  /** null when no size data is available. */
  totalTxSizeBytes?: number;
  /** Resource totals — present only when at least one transaction has resource data. */
  totalCpuInstructions?: number;
  totalReadBytes?: number;
  totalWriteBytes?: number;
  succeededTxCount?: number;
  failedTxCount?: number;
  classicTxCount?: number;
  sorobanTxCount?: number;
}

export interface LoadFinding {
  id: string;
  severity: LoadFindingSeverity;
  category:
    | 'high-tx-count'
    | 'high-operation-count'
    | 'high-resource-usage'
    | 'sequence-gap'
    | 'no-data'
    | 'insufficient-data'
    | 'note';
  ledgerSeq?: number;
  title: string;
  description: string;
}

export interface LedgerLoadDistributionReport {
  generatedAt: string;
  ledgersAnalyzed: number;
  ledgerRange?: { first: number; last: number };
  perLedger: LedgerLoadSummary[];
  distributions: {
    txCount: NumericDistribution | null;
    operationCount: NumericDistribution | null;
    txSizeBytes: NumericDistribution | null;
    cpuInstructions: NumericDistribution | null;
    feeCharged: NumericDistribution | null;
  };
  findings: LoadFinding[];
  summary: {
    totalTransactions: number;
    totalOperations: number;
    avgTxPerLedger: number;
    avgOpsPerLedger: number;
    ledgersWithResourceData: number;
    warningCount: number;
    errorCount: number;
  };
  scope: {
    description: string;
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function computeDistribution(
  values: number[],
  requestedPercentiles: number[],
): NumericDistribution | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const total = sorted.reduce((acc, v) => acc + v, 0);
  const mean = total / sorted.length;
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const pctMap: Record<string, number> = {};
  for (const p of requestedPercentiles) {
    const idx = Math.min(
      Math.floor((p / 100) * sorted.length),
      sorted.length - 1,
    );
    pctMap[`p${p}`] = sorted[idx];
  }
  return { min, max, mean, percentiles: pctMap, total, sampleCount: sorted.length };
}

// ---------------------------------------------------------------------------
// Core analysis
// ---------------------------------------------------------------------------

export function runLedgerLoadDistributionAnalysis(
  options: LedgerLoadDistributionOptions,
): LedgerLoadDistributionReport {
  const findings: LoadFinding[] = [];
  const pctiles = options.percentiles ?? [25, 50, 75, 90, 99];

  const rawLedgers = options.ledgers ?? [];

  if (rawLedgers.length === 0) {
    findings.push({
      id: 'no-data',
      severity: 'info',
      category: 'no-data',
      title: 'No ledger records supplied',
      description:
        'No ledger records were provided. Supply ledger data derived from local Stellar Core sources or XDR artifacts to enable load distribution analysis.',
    });
    return buildEmptyReport(findings);
  }

  const ledgers = [...rawLedgers].sort((a, b) => a.ledgerSeq - b.ledgerSeq);

  // -------------------------------------------------------------------------
  // Sequence gap detection
  // -------------------------------------------------------------------------
  for (let i = 1; i < ledgers.length; i++) {
    const prev = ledgers[i - 1];
    const curr = ledgers[i];
    if (curr.ledgerSeq !== prev.ledgerSeq + 1) {
      findings.push({
        id: `seq-gap-${prev.ledgerSeq}-${curr.ledgerSeq}`,
        severity: 'info',
        category: 'sequence-gap',
        ledgerSeq: curr.ledgerSeq,
        title: `Sequence gap between ledger ${prev.ledgerSeq} and ${curr.ledgerSeq}`,
        description: `The supplied dataset has a gap between sequence ${prev.ledgerSeq} and ${curr.ledgerSeq}. Distribution statistics cover only the supplied ledgers; the gap means the range is incomplete.`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Per-ledger summaries
  // -------------------------------------------------------------------------
  const perLedger: LedgerLoadSummary[] = [];

  for (const ledger of ledgers) {
    const txs = ledger.transactions ?? [];
    const txCount = txs.length;
    const operationCount = txs.reduce((sum, tx) => sum + (tx.operationCount ?? 0), 0);

    const sizeValues = txs
      .map((tx) => tx.resources?.txSizeBytes)
      .filter((v): v is number => v !== undefined);
    const totalTxSizeBytes = sizeValues.length > 0 ? sizeValues.reduce((a, b) => a + b, 0) : undefined;

    const hasResources = txs.some((tx) => tx.resources !== undefined);
    const totalCpuInstructions = hasResources
      ? txs.reduce((sum, tx) => sum + (tx.resources?.cpuInstructions ?? 0), 0)
      : undefined;
    const totalReadBytes = hasResources
      ? txs.reduce((sum, tx) => sum + (tx.resources?.readBytes ?? 0), 0)
      : undefined;
    const totalWriteBytes = hasResources
      ? txs.reduce((sum, tx) => sum + (tx.resources?.writeBytes ?? 0), 0)
      : undefined;

    const succeededCount = txs.filter((tx) => tx.resources?.succeeded === true).length;
    const failedCount = txs.filter((tx) => tx.resources?.succeeded === false).length;
    const classicCount = txs.filter((tx) => tx.txType === 'classic').length;
    const sorobanCount = txs.filter((tx) => tx.txType === 'soroban').length;

    perLedger.push({
      ledgerSeq: ledger.ledgerSeq,
      closeTime: ledger.closeTime,
      ledgerVersion: ledger.ledgerVersion,
      txCount,
      operationCount,
      totalTxSizeBytes,
      totalCpuInstructions: hasResources ? totalCpuInstructions : undefined,
      totalReadBytes: hasResources ? totalReadBytes : undefined,
      totalWriteBytes: hasResources ? totalWriteBytes : undefined,
      succeededTxCount: succeededCount > 0 ? succeededCount : undefined,
      failedTxCount: failedCount > 0 ? failedCount : undefined,
      classicTxCount: classicCount > 0 ? classicCount : undefined,
      sorobanTxCount: sorobanCount > 0 ? sorobanCount : undefined,
    });
  }

  // -------------------------------------------------------------------------
  // Distributions
  // -------------------------------------------------------------------------
  const txCounts = perLedger.map((l) => l.txCount);
  const opCounts = perLedger.map((l) => l.operationCount);
  const sizeSamples = perLedger
    .map((l) => l.totalTxSizeBytes)
    .filter((v): v is number => v !== undefined);
  const cpuSamples = perLedger
    .map((l) => l.totalCpuInstructions)
    .filter((v): v is number => v !== undefined);
  const feeSamples = ledgers.flatMap((l) =>
    l.transactions.map((tx) => tx.resources?.feeCharged).filter((v): v is number => v !== undefined),
  );

  const txCountDist = computeDistribution(txCounts, pctiles);
  const opCountDist = computeDistribution(opCounts, pctiles);
  const sizeDist = computeDistribution(sizeSamples, pctiles);
  const cpuDist = computeDistribution(cpuSamples, pctiles);
  const feeDist = computeDistribution(feeSamples, pctiles);

  // -------------------------------------------------------------------------
  // Findings from distributions
  // -------------------------------------------------------------------------
  const highTxThreshold =
    options.highTxCountThreshold ??
    (txCountDist ? txCountDist.percentiles['p99'] ?? txCountDist.max : undefined);

  if (highTxThreshold !== undefined && txCountDist) {
    for (const l of perLedger) {
      if (l.txCount > highTxThreshold) {
        findings.push({
          id: `high-tx-${l.ledgerSeq}`,
          severity: 'info',
          category: 'high-tx-count',
          ledgerSeq: l.ledgerSeq,
          title: `Unusually high transaction count at ledger ${l.ledgerSeq}`,
          description: `Ledger ${l.ledgerSeq} contains ${l.txCount} transactions, exceeding the high-load threshold of ${highTxThreshold}. Transaction volume alone does not indicate higher Stellar Core processing cost; execution metrics should be examined separately where available.`,
        });
      }
    }
  }

  // Flag ledgers with notably high CPU instructions (top 5% if data exists)
  if (cpuDist && cpuDist.percentiles['p90'] !== undefined) {
    const cpuThreshold = cpuDist.percentiles['p90'];
    for (const l of perLedger) {
      if (l.totalCpuInstructions !== undefined && l.totalCpuInstructions > cpuThreshold) {
        findings.push({
          id: `high-cpu-${l.ledgerSeq}`,
          severity: 'info',
          category: 'high-resource-usage',
          ledgerSeq: l.ledgerSeq,
          title: `Above-p90 CPU instruction total at ledger ${l.ledgerSeq}`,
          description: `Ledger ${l.ledgerSeq} has a total of ${l.totalCpuInstructions?.toLocaleString()} CPU instructions, which is above the p90 value of ${cpuThreshold.toLocaleString()} for this dataset. This is a relative indicator within the supplied ledger range, not an absolute performance measurement.`,
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Aggregate summary
  // -------------------------------------------------------------------------
  const totalTransactions = perLedger.reduce((sum, l) => sum + l.txCount, 0);
  const totalOperations = perLedger.reduce((sum, l) => sum + l.operationCount, 0);
  const ledgersWithResourceData = perLedger.filter(
    (l) => l.totalCpuInstructions !== undefined,
  ).length;

  return {
    generatedAt: new Date().toISOString(),
    ledgersAnalyzed: ledgers.length,
    ledgerRange:
      ledgers.length > 0
        ? { first: ledgers[0].ledgerSeq, last: ledgers[ledgers.length - 1].ledgerSeq }
        : undefined,
    perLedger,
    distributions: {
      txCount: txCountDist,
      operationCount: opCountDist,
      txSizeBytes: sizeDist,
      cpuInstructions: cpuDist,
      feeCharged: feeDist,
    },
    findings,
    summary: {
      totalTransactions,
      totalOperations,
      avgTxPerLedger: ledgers.length > 0 ? totalTransactions / ledgers.length : 0,
      avgOpsPerLedger: ledgers.length > 0 ? totalOperations / ledgers.length : 0,
      ledgersWithResourceData,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
      errorCount: findings.filter((f) => f.severity === 'error').length,
    },
    scope: {
      description:
        'This analysis operates on caller-supplied ledger records. It never connects to a live Stellar Core node. Transaction count is not used as a proxy for execution cost; resource and execution metrics are reported separately where present in the supplied data and are marked as unavailable otherwise. Findings that reference "unusually high" values are relative to the supplied ledger range only and do not imply a node-wide performance issue.',
    },
  };
}

function buildEmptyReport(findings: LoadFinding[]): LedgerLoadDistributionReport {
  return {
    generatedAt: new Date().toISOString(),
    ledgersAnalyzed: 0,
    perLedger: [],
    distributions: {
      txCount: null,
      operationCount: null,
      txSizeBytes: null,
      cpuInstructions: null,
      feeCharged: null,
    },
    findings,
    summary: {
      totalTransactions: 0,
      totalOperations: 0,
      avgTxPerLedger: 0,
      avgOpsPerLedger: 0,
      ledgersWithResourceData: 0,
      warningCount: 0,
      errorCount: 0,
    },
    scope: {
      description:
        'This analysis operates on caller-supplied ledger records. It never connects to a live Stellar Core node. Transaction count is not used as a proxy for execution cost.',
    },
  };
}
