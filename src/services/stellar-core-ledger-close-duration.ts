/**
 * Stellar Core Ledger Close Processing Duration Analysis
 *
 * ISSUE-429: Add Stellar Core Ledger Close Processing Duration Analysis
 *
 * Analyzes the time Stellar Core spends processing and closing ledgers.
 * Collects supported ledger close timing metrics from caller-supplied
 * observations and summarizes processing duration distribution, identifies
 * unusually slow closes, recurring performance spikes, and changes over time.
 *
 * Safety contract:
 * - All inputs are caller-supplied; no live node connections are opened.
 * - No data is modified.
 * - The service explicitly distinguishes actual processing-duration measurements
 *   from the interval between consecutive ledger close timestamps. The difference
 *   between successive close timestamps is NOT treated as the internal processing
 *   duration of a ledger.
 */

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

/**
 * A single ledger close observation.
 *
 * Fields come from Stellar Core Prometheus metrics or an exported metrics
 * dataset. Callers should populate only the fields they can reliably observe.
 *
 * Key distinction:
 * - `processingDurationMs` is the actual time measured by Stellar Core for
 *   closing/processing a ledger (e.g. from stellar_core_ledger_close_duration_seconds
 *   or equivalent).
 * - `closeTimestamp` is the wall-clock time the ledger closed. The difference
 *   between successive closeTimestamp values is the inter-ledger interval and
 *   MUST NOT be used as a proxy for processing duration.
 */
export interface LedgerCloseObservation {
  /** Ledger sequence number (required). */
  sequence: number;
  /**
   * Wall-clock time the ledger closed (ISO-8601 or Unix epoch seconds).
   * Used for time-series ordering and interval analysis only.
   * NOT used to derive processing duration.
   */
  closeTimestamp?: string | number;
  /**
   * Actual ledger processing duration measured by Stellar Core, in milliseconds.
   * This is the only field used for processing-duration analysis.
   * When absent, duration analysis for this observation is skipped.
   */
  processingDurationMs?: number;
  /**
   * Phase-level breakdown, if available.
   * Keys are phase names (e.g. "apply", "ledgerCloseComplete"); values are ms.
   */
  phaseBreakdownMs?: Record<string, number>;
  /** Free-form label for the data source (e.g. node hostname). */
  source?: string;
}

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

export type DurationFindingSeverity = 'error' | 'warning' | 'info';

export interface DurationFinding {
  id: string;
  severity: DurationFindingSeverity;
  category:
    | 'slow-close'
    | 'performance-spike'
    | 'duration-trend'
    | 'insufficient-data'
    | 'metric-unavailable'
    | 'estimation-warning'
    | 'note';
  title: string;
  description: string;
  affectedSequences?: number[];
}

export interface DurationDistribution {
  count: number;
  minMs: number;
  maxMs: number;
  meanMs: number;
  medianMs: number;
  p90Ms: number;
  p95Ms: number;
  p99Ms: number;
  stdDevMs: number;
}

export interface DurationBucket {
  /** Lower bound of this bucket in ms (inclusive). */
  lowerMs: number;
  /** Upper bound of this bucket in ms (exclusive, except for the last bucket). */
  upperMs: number;
  count: number;
  label: string;
}

export type TrendDirection = 'increasing' | 'decreasing' | 'stable' | 'insufficient-data';

export interface DurationTrend {
  direction: TrendDirection;
  /** Percentage change from the first to the last measurement, if calculable. */
  changePercent?: number;
  description: string;
}

export interface LedgerCloseDurationReport {
  generatedAt: string;
  observationsSupplied: number;
  observationsWithDuration: number;
  observationTimeRange?: {
    earliest: string;
    latest: string;
  };
  distribution?: DurationDistribution;
  histogram: DurationBucket[];
  trend: DurationTrend;
  slowCloses: Array<{ sequence: number; durationMs: number; source?: string }>;
  spikes: Array<{ sequence: number; durationMs: number; deviationsAboveMean: number }>;
  findings: DurationFinding[];
  summary: {
    errorCount: number;
    warningCount: number;
    slowCloseCount: number;
    spikeCount: number;
  };
  scope: { description: string };
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface LedgerCloseDurationOptions {
  /** Ordered (or unordered) set of ledger close observations. */
  observations: LedgerCloseObservation[];
  /**
   * Processing duration threshold in milliseconds above which a ledger close
   * is considered unusually slow.
   * Default: 5 000 ms.
   */
  slowCloseThresholdMs?: number;
  /**
   * Number of standard deviations above the mean required for a close to be
   * flagged as a spike.
   * Default: 3.
   */
  spikeStdDevThreshold?: number;
  /**
   * Bucket boundaries for the histogram in milliseconds.
   * Default: [0, 500, 1000, 2000, 5000, 10000, Infinity].
   */
  histogramBucketBoundariesMs?: number[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toEpochSeconds(ts: string | number): number {
  if (typeof ts === 'number') return ts > 1e10 ? ts / 1000 : ts;
  return Date.parse(ts) / 1000;
}

function isoFromEpoch(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString();
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function stdDev(values: number[], mean: number): number {
  if (values.length < 2) return 0;
  const variance = values.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / values.length;
  return Math.sqrt(variance);
}

/** Linear regression slope over (index, value) pairs. */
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

function trendDirection(values: number[], stableThresholdPct: number): TrendDirection {
  if (values.length < 2) return 'insufficient-data';
  const s = slope(values);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (mean === 0) return 'stable';
  const relSlope = Math.abs(s / mean) * 100;
  if (relSlope < stableThresholdPct) return 'stable';
  return s > 0 ? 'increasing' : 'decreasing';
}

// ---------------------------------------------------------------------------
// Histogram builder
// ---------------------------------------------------------------------------

function buildHistogram(
  durations: number[],
  boundaries: number[],
): DurationBucket[] {
  const sorted = [...boundaries].sort((a, b) => a - b);
  const buckets: DurationBucket[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const lower = sorted[i];
    const upper = sorted[i + 1] ?? Infinity;
    const count = durations.filter(
      (d) => d >= lower && (upper === Infinity ? true : d < upper),
    ).length;
    const label =
      upper === Infinity
        ? `≥ ${lower} ms`
        : `${lower}–${upper} ms`;
    buckets.push({ lowerMs: lower, upperMs: upper, count, label });
  }

  return buckets;
}

// ---------------------------------------------------------------------------
// Core analysis
// ---------------------------------------------------------------------------

export function runLedgerCloseDurationAnalysis(
  options: LedgerCloseDurationOptions,
): LedgerCloseDurationReport {
  const findings: DurationFinding[] = [];
  const slowThreshold = options.slowCloseThresholdMs ?? 5_000;
  const spikeThreshold = options.spikeStdDevThreshold ?? 3;
  const histogramBoundaries = options.histogramBucketBoundariesMs ?? [
    0, 500, 1_000, 2_000, 5_000, 10_000,
  ];

  // Sort observations by sequence
  const obs = [...(options.observations ?? [])].sort((a, b) => a.sequence - b.sequence);

  if (obs.length === 0) {
    findings.push({
      id: 'no-observations',
      severity: 'info',
      category: 'insufficient-data',
      title: 'No ledger close observations supplied',
      description:
        'No ledger close observations were provided. Supply observations collected from the ' +
        'Stellar Core metrics endpoint or an imported metrics dataset.',
    });
    return buildReport(obs, [], [], [], findings, options, histogramBoundaries);
  }

  // Separate observations that have actual duration measurements
  const withDuration = obs.filter((o) => o.processingDurationMs !== undefined);
  const withoutDuration = obs.filter((o) => o.processingDurationMs === undefined);

  if (withoutDuration.length > 0 && withDuration.length === 0) {
    findings.push({
      id: 'metric-processing-duration-unavailable',
      severity: 'info',
      category: 'metric-unavailable',
      title: 'processingDurationMs not present in any observation',
      description:
        `None of the ${obs.length} supplied observations include the processingDurationMs field. ` +
        'Processing-duration analysis requires this field. ' +
        'Populate it from the stellar_core_ledger_close_duration_seconds metric (or equivalent) ' +
        'for each observed ledger close.',
    });
  } else if (withoutDuration.length > 0) {
    findings.push({
      id: 'metric-processing-duration-partial',
      severity: 'info',
      category: 'metric-unavailable',
      title: `${withoutDuration.length} observation(s) missing processingDurationMs`,
      description:
        `${withoutDuration.length} of ${obs.length} observations do not include processingDurationMs. ` +
        'These observations are excluded from duration analysis.',
    });
  }

  if (withDuration.length === 0) {
    return buildReport(obs, withDuration, [], [], findings, options, histogramBoundaries);
  }

  if (withDuration.length < 2) {
    findings.push({
      id: 'insufficient-duration-observations',
      severity: 'info',
      category: 'insufficient-data',
      title: 'Insufficient duration measurements for trend analysis',
      description:
        `At least two observations with processingDurationMs are required for trend and distribution analysis. ` +
        `Supplied: ${withDuration.length}.`,
    });
  }

  const durations = withDuration.map((o) => o.processingDurationMs!);
  const sortedDurations = [...durations].sort((a, b) => a - b);
  const mean = durations.reduce((a, b) => a + b, 0) / durations.length;
  const sd = stdDev(durations, mean);

  // Slow closes
  const slowCloses = withDuration
    .filter((o) => o.processingDurationMs! >= slowThreshold)
    .map((o) => ({
      sequence: o.sequence,
      durationMs: o.processingDurationMs!,
      source: o.source,
    }))
    .sort((a, b) => b.durationMs - a.durationMs);

  if (slowCloses.length > 0) {
    findings.push({
      id: 'slow-ledger-closes',
      severity: 'warning',
      category: 'slow-close',
      title: `${slowCloses.length} ledger close(s) exceeded the slow-close threshold (${slowThreshold} ms)`,
      description:
        `The following ledger sequences had processing durations ≥ ${slowThreshold} ms: ` +
        `${slowCloses
          .slice(0, 5)
          .map((s) => `seq ${s.sequence} (${s.durationMs} ms)`)
          .join(', ')}${slowCloses.length > 5 ? ` … and ${slowCloses.length - 5} more` : ''}. ` +
        'Slow closes may indicate increased transaction volume, resource contention, or configuration changes.',
      affectedSequences: slowCloses.map((s) => s.sequence),
    });
  }

  // Spikes (standard deviation-based)
  const spikes = withDuration
    .filter((o) => sd > 0 && (o.processingDurationMs! - mean) / sd >= spikeThreshold)
    .map((o) => ({
      sequence: o.sequence,
      durationMs: o.processingDurationMs!,
      deviationsAboveMean: (o.processingDurationMs! - mean) / sd,
    }))
    .sort((a, b) => b.deviationsAboveMean - a.deviationsAboveMean);

  if (spikes.length > 0) {
    findings.push({
      id: 'performance-spikes',
      severity: 'warning',
      category: 'performance-spike',
      title: `${spikes.length} processing duration spike(s) detected (≥ ${spikeThreshold}σ above mean)`,
      description:
        `${spikes.length} ledger close(s) had durations ≥ ${spikeThreshold} standard deviation(s) above the mean ` +
        `(mean: ${mean.toFixed(1)} ms, σ: ${sd.toFixed(1)} ms). ` +
        `Highest spike: seq ${spikes[0].sequence} at ${spikes[0].durationMs} ms ` +
        `(${spikes[0].deviationsAboveMean.toFixed(1)}σ). ` +
        'Recurring spikes may indicate periodic background tasks or resource contention patterns.',
      affectedSequences: spikes.map((s) => s.sequence),
    });
  }

  // Trend analysis
  const dir = trendDirection(durations, 5);
  const firstVal = durations[0];
  const lastVal = durations[durations.length - 1];
  const changePercent = firstVal > 0 ? ((lastVal - firstVal) / firstVal) * 100 : undefined;
  const trend: DurationTrend = {
    direction: dir,
    changePercent,
    description:
      dir === 'stable'
        ? 'Processing duration is stable across the observation period.'
        : dir === 'increasing'
        ? `Processing duration is trending upward${changePercent !== undefined ? ` (${changePercent.toFixed(1)}% change)` : ''}.`
        : dir === 'decreasing'
        ? `Processing duration is trending downward${changePercent !== undefined ? ` (${changePercent.toFixed(1)}% change)` : ''}.`
        : 'Insufficient data to determine trend.',
  };

  if (dir === 'increasing' && changePercent !== undefined && changePercent >= 25) {
    findings.push({
      id: 'duration-trend-increasing',
      severity: 'warning',
      category: 'duration-trend',
      title: `Ledger processing duration is trending upward (${changePercent.toFixed(1)}% increase)`,
      description:
        `Processing duration has increased by approximately ${changePercent.toFixed(1)}% across the observation period. ` +
        'A sustained upward trend may indicate growing resource pressure or increased ledger complexity. ' +
        'It does not by itself indicate a network-wide problem.',
    });
  }

  return buildReport(obs, withDuration, slowCloses, spikes, findings, options, histogramBoundaries, trend);
}

// ---------------------------------------------------------------------------
// Report builder
// ---------------------------------------------------------------------------

function buildReport(
  allObs: LedgerCloseObservation[],
  withDuration: LedgerCloseObservation[],
  slowCloses: Array<{ sequence: number; durationMs: number; source?: string }>,
  spikes: Array<{ sequence: number; durationMs: number; deviationsAboveMean: number }>,
  findings: DurationFinding[],
  _options: LedgerCloseDurationOptions,
  histogramBoundaries: number[],
  trend?: DurationTrend,
): LedgerCloseDurationReport {
  const durations = withDuration.map((o) => o.processingDurationMs!);
  const sortedDurations = [...durations].sort((a, b) => a - b);

  let distribution: DurationDistribution | undefined;
  if (durations.length >= 2) {
    const mean = durations.reduce((a, b) => a + b, 0) / durations.length;
    distribution = {
      count: durations.length,
      minMs: sortedDurations[0],
      maxMs: sortedDurations[sortedDurations.length - 1],
      meanMs: mean,
      medianMs: percentile(sortedDurations, 50),
      p90Ms: percentile(sortedDurations, 90),
      p95Ms: percentile(sortedDurations, 95),
      p99Ms: percentile(sortedDurations, 99),
      stdDevMs: stdDev(durations, mean),
    };
  }

  // Time range from all observations with timestamps
  const timestampedObs = allObs.filter((o) => o.closeTimestamp !== undefined);
  let observationTimeRange:
    | { earliest: string; latest: string }
    | undefined;
  if (timestampedObs.length >= 2) {
    const epochs = timestampedObs.map((o) => toEpochSeconds(o.closeTimestamp!));
    observationTimeRange = {
      earliest: isoFromEpoch(Math.min(...epochs)),
      latest: isoFromEpoch(Math.max(...epochs)),
    };
  }

  const histogram = buildHistogram(durations, histogramBoundaries);

  const finalTrend: DurationTrend = trend ?? {
    direction: 'insufficient-data',
    description: 'Insufficient data to determine trend.',
  };

  return {
    generatedAt: new Date().toISOString(),
    observationsSupplied: allObs.length,
    observationsWithDuration: withDuration.length,
    observationTimeRange,
    distribution,
    histogram,
    trend: finalTrend,
    slowCloses,
    spikes,
    findings,
    summary: {
      errorCount: findings.filter((f) => f.severity === 'error').length,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
      slowCloseCount: slowCloses.length,
      spikeCount: spikes.length,
    },
    scope: {
      description:
        'This analysis operates on caller-supplied ledger close observations. It never connects to a live node. ' +
        'Processing duration analysis uses only the processingDurationMs field (sourced from Stellar Core instrumented ' +
        'timing, e.g. stellar_core_ledger_close_duration_seconds). ' +
        'The difference between consecutive ledger close timestamps is NOT used as a proxy for processing duration, ' +
        'because that interval includes time spent waiting for the next ledger to arrive and does not reflect ' +
        'internal processing cost. ' +
        'Unusually slow closes and spikes are flagged relative to the supplied dataset; they do not indicate ' +
        'network-wide problems in isolation.',
    },
  };
}
