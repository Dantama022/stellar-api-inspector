/**
 * Stellar Core Transaction Processing Throughput and Capacity Trend Analysis
 *
 * ISSUE-302: Add Stellar Core Transaction Processing Throughput and Capacity Trend Analysis
 *
 * Analyzes Stellar Core transaction processing throughput over time using
 * caller-supplied metrics observations.  Calculates throughput rates, identifies
 * trend direction and anomalies, and distinguishes submitted, received, processed,
 * applied, and failed counts where available.
 *
 * Safety contract:
 * - All inputs are caller-supplied; no live node connections are opened.
 * - No data is modified.
 * - Only reliable, present metrics are used in calculations.
 */

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

/**
 * A snapshot of Stellar Core transaction-related metrics at a point in time.
 * All counter fields are optional because availability varies by version and
 * configuration.  Callers should populate only the fields they can reliably
 * observe; absent fields are excluded from analysis rather than treated as zero.
 */
export interface TxMetricsObservation {
  /**
   * Observation timestamp (ISO-8601 or Unix epoch seconds).
   * Required for time-window calculations.
   */
  timestamp: string | number;
  /** An optional label for the data source (e.g. node hostname). */
  source?: string;

  // Stellar Core Prometheus metric equivalents (all optional):

  /** stellar_core_tx_flat_set_size_ops: total transactions submitted to the node. */
  txSubmitted?: number;
  /** stellar_core_overlay_message_read (tx type): transactions received over overlay. */
  txReceived?: number;
  /** stellar_core_ledger_transaction_count: transactions processed (closed in ledgers). */
  txProcessed?: number;
  /** stellar_core_app_state_num_ledgers (applied ledger count, used to derive rates). */
  txApplied?: number;
  /** stellar_core_transaction_queue_size_ops: transactions currently queued. */
  txQueued?: number;
  /** Failed transaction count, if surfaced by the metrics endpoint. */
  txFailed?: number;

  /** Ledger sequence at the time of the observation. */
  ledgerSeq?: number;
}

export interface TxThroughputWindow {
  /** Label describing the window (e.g. "1-minute", "10-minute", "full-range"). */
  label: string;
  /** ISO-8601 start of the window. */
  windowStart: string;
  /** ISO-8601 end of the window. */
  windowEnd: string;
  /** Duration of the window in seconds. */
  durationSeconds: number;
  /** Transactions processed per second over this window (null when unavailable). */
  processedTps?: number;
  /** Transactions submitted per second over this window (null when unavailable). */
  submittedTps?: number;
  /** Net change in txProcessed over this window. */
  deltaProcessed?: number;
  /** Net change in txSubmitted over this window. */
  deltaSubmitted?: number;
  /** Number of observations in this window. */
  observationCount: number;
}

export type TrendDirection = 'increasing' | 'decreasing' | 'stable' | 'insufficient-data';

export interface TxThroughputTrend {
  /** Metric the trend applies to. */
  metric: 'processed' | 'submitted' | 'failed';
  direction: TrendDirection;
  /** Percentage change between first and last window, if calculable. */
  changePercent?: number;
  description: string;
}

export type ThroughputFindingSeverity = 'info' | 'warning' | 'error';

export interface ThroughputFinding {
  id: string;
  severity: ThroughputFindingSeverity;
  category:
    | 'throughput-decline'
    | 'high-failure-rate'
    | 'queue-growth'
    | 'insufficient-data'
    | 'metric-unavailable'
    | 'note';
  title: string;
  description: string;
}

export interface TxThroughputAnalysisReport {
  generatedAt: string;
  observationsSupplied: number;
  observationTimeRange?: {
    earliest: string;
    latest: string;
    durationSeconds: number;
  };
  windows: TxThroughputWindow[];
  trends: TxThroughputTrend[];
  findings: ThroughputFinding[];
  summary: {
    overallProcessedTps?: number;
    overallSubmittedTps?: number;
    totalProcessedDelta?: number;
    totalFailedDelta?: number;
    warningCount: number;
    errorCount: number;
  };
  scope: {
    description: string;
  };
}

export interface TxThroughputAnalysisOptions {
  /**
   * Ordered (or unordered) set of metrics observations.
   * The service sorts them by timestamp internally.
   */
  observations: TxMetricsObservation[];
  /**
   * Time-window sizes in seconds for throughput calculation.
   * Defaults to [60, 300, 900] (1 min, 5 min, 15 min).
   */
  windowSizesSeconds?: number[];
  /**
   * Percentage decline in processed TPS that triggers a warning finding.
   * Default: 25.
   */
  declineWarningPercent?: number;
  /**
   * Failure-rate threshold (failed / processed) above which a warning is raised.
   * Default: 0.05 (5 %).
   */
  failureRateWarningThreshold?: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toEpochSeconds(ts: string | number): number {
  if (typeof ts === 'number') {
    // If the number is > 1e10, assume milliseconds
    return ts > 1e10 ? ts / 1000 : ts;
  }
  return Date.parse(ts) / 1000;
}

function isoFromEpoch(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString();
}

/** Compute linear regression slope over (index, value) pairs. */
function slope(values: number[]): number {
  if (values.length < 2) return 0;
  const n = values.length;
  const sumX = (n * (n - 1)) / 2;
  const sumX2 = (n * (n - 1) * (2 * n - 1)) / 6;
  const sumY = values.reduce((a, b) => a + b, 0);
  const sumXY = values.reduce((acc, v, i) => acc + i * v, 0);
  const denom = n * sumX2 - sumX * sumX;
  if (denom === 0) return 0;
  return (n * sumXY - sumX * sumY) / denom;
}

function trendDirection(values: number[], stableThresholdPercent: number): TrendDirection {
  if (values.length < 2) return 'insufficient-data';
  const s = slope(values);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (mean === 0) return 'stable';
  const relativeSlope = Math.abs(s / mean) * 100;
  if (relativeSlope < stableThresholdPercent) return 'stable';
  return s > 0 ? 'increasing' : 'decreasing';
}

// ---------------------------------------------------------------------------
// Core analysis
// ---------------------------------------------------------------------------

export function runTxThroughputAnalysis(
  options: TxThroughputAnalysisOptions,
): TxThroughputAnalysisReport {
  const findings: ThroughputFinding[] = [];
  const declineWarning = options.declineWarningPercent ?? 25;
  const failureRateThreshold = options.failureRateWarningThreshold ?? 0.05;
  const windowSizes = options.windowSizesSeconds ?? [60, 300, 900];

  const obs = [...(options.observations ?? [])].sort(
    (a, b) => toEpochSeconds(a.timestamp) - toEpochSeconds(b.timestamp),
  );

  if (obs.length === 0) {
    findings.push({
      id: 'no-observations',
      severity: 'info',
      category: 'insufficient-data',
      title: 'No metrics observations supplied',
      description:
        'No transaction metrics observations were provided. Supply observations collected from the Stellar Core metrics endpoint or an imported metrics dataset.',
    });
    return {
      generatedAt: new Date().toISOString(),
      observationsSupplied: 0,
      windows: [],
      trends: [],
      findings,
      summary: { warningCount: 0, errorCount: 0 },
      scope: buildScope(),
    };
  }

  const earliestEpoch = toEpochSeconds(obs[0].timestamp);
  const latestEpoch = toEpochSeconds(obs[obs.length - 1].timestamp);
  const totalDuration = latestEpoch - earliestEpoch;

  if (obs.length < 2 || totalDuration < 1) {
    findings.push({
      id: 'insufficient-observations',
      severity: 'info',
      category: 'insufficient-data',
      title: 'Insufficient observations for throughput calculation',
      description: `At least two observations separated by a measurable time interval are required. Supplied: ${obs.length} observation(s) spanning ${totalDuration.toFixed(1)} second(s).`,
    });
  }

  // Metric availability notes
  const hasProcessed = obs.some((o) => o.txProcessed !== undefined);
  const hasSubmitted = obs.some((o) => o.txSubmitted !== undefined);
  const hasFailed = obs.some((o) => o.txFailed !== undefined);

  if (!hasProcessed) {
    findings.push({
      id: 'metric-txprocessed-unavailable',
      severity: 'info',
      category: 'metric-unavailable',
      title: 'txProcessed metric not present in supplied observations',
      description:
        'The txProcessed counter was absent from all supplied observations. Processing throughput cannot be calculated.',
    });
  }
  if (!hasSubmitted) {
    findings.push({
      id: 'metric-txsubmitted-unavailable',
      severity: 'info',
      category: 'metric-unavailable',
      title: 'txSubmitted metric not present in supplied observations',
      description:
        'The txSubmitted counter was absent from all supplied observations. Submission throughput cannot be calculated.',
    });
  }

  // -------------------------------------------------------------------------
  // Build throughput windows
  // -------------------------------------------------------------------------
  const windows: TxThroughputWindow[] = [];

  // Always compute the full-range window
  const allWindowDefs: Array<{ label: string; secs: number }> = [
    ...windowSizes.map((s) => ({
      label: s < 60 ? `${s}-second` : s < 3600 ? `${Math.round(s / 60)}-minute` : `${Math.round(s / 3600)}-hour`,
      secs: s,
    })),
    { label: 'full-range', secs: totalDuration },
  ];

  for (const { label, secs } of allWindowDefs) {
    if (secs <= 0) continue;
    // Slide from the latest observation backwards
    const windowEndEpoch = latestEpoch;
    const windowStartEpoch = windowEndEpoch - secs;
    const windowObs = obs.filter(
      (o) =>
        toEpochSeconds(o.timestamp) >= windowStartEpoch &&
        toEpochSeconds(o.timestamp) <= windowEndEpoch,
    );
    if (windowObs.length < 2) continue;

    const first = windowObs[0];
    const last = windowObs[windowObs.length - 1];
    const dur = toEpochSeconds(last.timestamp) - toEpochSeconds(first.timestamp);
    if (dur <= 0) continue;

    const deltaProcessed =
      first.txProcessed !== undefined && last.txProcessed !== undefined
        ? last.txProcessed - first.txProcessed
        : undefined;
    const deltaSubmitted =
      first.txSubmitted !== undefined && last.txSubmitted !== undefined
        ? last.txSubmitted - first.txSubmitted
        : undefined;

    windows.push({
      label,
      windowStart: isoFromEpoch(toEpochSeconds(first.timestamp)),
      windowEnd: isoFromEpoch(toEpochSeconds(last.timestamp)),
      durationSeconds: dur,
      processedTps:
        deltaProcessed !== undefined && deltaProcessed >= 0
          ? deltaProcessed / dur
          : undefined,
      submittedTps:
        deltaSubmitted !== undefined && deltaSubmitted >= 0
          ? deltaSubmitted / dur
          : undefined,
      deltaProcessed,
      deltaSubmitted,
      observationCount: windowObs.length,
    });
  }

  // -------------------------------------------------------------------------
  // Trend analysis (across window TPS values)
  // -------------------------------------------------------------------------
  const trends: TxThroughputTrend[] = [];
  const processedTpsValues = windows
    .filter((w) => w.processedTps !== undefined)
    .map((w) => w.processedTps!);
  const submittedTpsValues = windows
    .filter((w) => w.submittedTps !== undefined)
    .map((w) => w.submittedTps!);

  if (processedTpsValues.length >= 2) {
    const dir = trendDirection(processedTpsValues, 5);
    const first = processedTpsValues[0];
    const last = processedTpsValues[processedTpsValues.length - 1];
    const changePercent = first > 0 ? ((last - first) / first) * 100 : undefined;
    trends.push({
      metric: 'processed',
      direction: dir,
      changePercent,
      description:
        dir === 'stable'
          ? 'Processed transaction throughput is stable across the observation windows.'
          : dir === 'increasing'
          ? `Processed TPS is trending upward${changePercent !== undefined ? ` (${changePercent.toFixed(1)}% change)` : ''}.`
          : dir === 'decreasing'
          ? `Processed TPS is trending downward${changePercent !== undefined ? ` (${changePercent.toFixed(1)}% change)` : ''}.`
          : 'Insufficient data to determine trend.',
    });

    if (
      dir === 'decreasing' &&
      changePercent !== undefined &&
      Math.abs(changePercent) >= declineWarning
    ) {
      findings.push({
        id: 'throughput-decline-warning',
        severity: 'warning',
        category: 'throughput-decline',
        title: 'Significant decline in processed transaction throughput',
        description: `Processed TPS has declined by approximately ${Math.abs(changePercent).toFixed(1)}% across the observation window (threshold: ${declineWarning}%). This may indicate reduced network activity, resource contention, or a configuration change. It does not necessarily indicate a network-wide issue.`,
      });
    }
  } else if (hasProcessed) {
    trends.push({
      metric: 'processed',
      direction: 'insufficient-data',
      description: 'Insufficient window data to determine a processed-TPS trend.',
    });
  }

  if (submittedTpsValues.length >= 2) {
    const dir = trendDirection(submittedTpsValues, 5);
    const first = submittedTpsValues[0];
    const last = submittedTpsValues[submittedTpsValues.length - 1];
    const changePercent = first > 0 ? ((last - first) / first) * 100 : undefined;
    trends.push({
      metric: 'submitted',
      direction: dir,
      changePercent,
      description:
        dir === 'stable'
          ? 'Submitted transaction throughput is stable.'
          : dir === 'increasing'
          ? `Submitted TPS is trending upward${changePercent !== undefined ? ` (${changePercent.toFixed(1)}% change)` : ''}.`
          : dir === 'decreasing'
          ? `Submitted TPS is trending downward${changePercent !== undefined ? ` (${changePercent.toFixed(1)}% change)` : ''}.`
          : 'Insufficient data.',
    });
  }

  // Failure rate check (snapshot-based, last observation)
  if (hasFailed && hasProcessed) {
    const lastWithBoth = [...obs]
      .reverse()
      .find((o) => o.txFailed !== undefined && o.txProcessed !== undefined);
    if (lastWithBoth && lastWithBoth.txProcessed! > 0) {
      const failRate = lastWithBoth.txFailed! / lastWithBoth.txProcessed!;
      if (failRate >= failureRateThreshold) {
        findings.push({
          id: 'high-failure-rate',
          severity: 'warning',
          category: 'high-failure-rate',
          title: 'Elevated transaction failure rate detected',
          description: `The latest observation shows a failure rate of ${(failRate * 100).toFixed(1)}% (threshold: ${(failureRateThreshold * 100).toFixed(1)}%). This may indicate increased invalid transaction submissions, fee market pressure, or ledger capacity constraints.`,
        });
      }
      trends.push({
        metric: 'failed',
        direction: 'insufficient-data',
        description: `Latest observed failure rate: ${(failRate * 100).toFixed(1)}%.`,
      });
    }
  }

  // Queue growth check
  if (obs.length >= 2) {
    const queueValues = obs.filter((o) => o.txQueued !== undefined).map((o) => o.txQueued!);
    if (queueValues.length >= 2) {
      const dir = trendDirection(queueValues, 10);
      if (dir === 'increasing') {
        findings.push({
          id: 'queue-growth',
          severity: 'warning',
          category: 'queue-growth',
          title: 'Transaction queue size is growing',
          description:
            'The transaction queue size is trending upward across the observation period. This may indicate that the node is receiving more transactions than it can include in ledgers at the current pace.',
        });
      }
    }
  }

  // Compute overall TPS from full-range window
  const fullRangeWindow = windows.find((w) => w.label === 'full-range');

  return {
    generatedAt: new Date().toISOString(),
    observationsSupplied: obs.length,
    observationTimeRange:
      obs.length >= 2
        ? {
            earliest: isoFromEpoch(earliestEpoch),
            latest: isoFromEpoch(latestEpoch),
            durationSeconds: totalDuration,
          }
        : undefined,
    windows,
    trends,
    findings,
    summary: {
      overallProcessedTps: fullRangeWindow?.processedTps,
      overallSubmittedTps: fullRangeWindow?.submittedTps,
      totalProcessedDelta: fullRangeWindow?.deltaProcessed,
      totalFailedDelta:
        obs.length >= 2 &&
        obs[0].txFailed !== undefined &&
        obs[obs.length - 1].txFailed !== undefined
          ? obs[obs.length - 1].txFailed! - obs[0].txFailed!
          : undefined,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
      errorCount: findings.filter((f) => f.severity === 'error').length,
    },
    scope: buildScope(),
  };
}

function buildScope(): { description: string } {
  return {
    description:
      'This analysis operates on caller-supplied metrics observations. It never connects to a live node, never modifies data, and uses only metrics that are explicitly present in the supplied dataset. A decline in local transaction activity does not necessarily indicate a network-wide performance problem. Metric definitions follow Stellar Core Prometheus exposition conventions where referenced.',
  };
}
