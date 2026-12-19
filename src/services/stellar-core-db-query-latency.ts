/**
 * Stellar Core Database Query Latency and Slow Query Diagnostics
 *
 * ISSUE-438: Add Stellar Core Database Query Latency and Slow Query Diagnostics
 *
 * Analyzes database query performance for a Stellar Core instance using
 * caller-supplied query statistics exported from supported database monitoring
 * interfaces (e.g., pg_stat_statements, SQLite EXPLAIN QUERY PLAN output, or
 * an imported diagnostic dataset). Summarizes execution duration, frequency,
 * available query classifications, and identifies frequently executed or
 * unusually slow query patterns.
 *
 * Safety contract:
 * - All inputs are caller-supplied; no live database or node connections are opened.
 * - No data is modified.
 * - Sensitive query parameters and confidential database contents are never
 *   collected, stored, or reported. Only normalized/fingerprinted query text
 *   (e.g. pg_stat_statements queryid or a sanitized query template) is accepted.
 * - Measured execution durations are distinguished from estimates.
 * - A slow query alone is not asserted to be the root cause of any broader
 *   Stellar Core performance issue.
 */

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

/**
 * A single query statistics record as exported from a database monitoring
 * interface. All fields except at least one of (queryId | queryFingerprint) are
 * optional because availability varies by database engine and configuration.
 *
 * IMPORTANT: Never pass raw parameterized query text with actual values.
 * Use normalized/fingerprint forms only (e.g. pg_stat_statements.query with
 * parameter placeholders, or a queryId derived from the monitoring interface).
 */
export interface QueryStatRecord {
  /**
   * Opaque query identifier (e.g. pg_stat_statements.queryid).
   * Used to group and deduplicate related records.
   */
  queryId?: string | number;
  /**
   * Normalized query template with parameter placeholders (no literal values).
   * Example: "SELECT * FROM ledgerheaders WHERE ledgerseq = $1"
   */
  queryFingerprint?: string;
  /**
   * Optional human-readable category label for grouping (e.g. "ledger-read",
   * "tx-apply", "account-lookup"). Caller-assigned; not inferred from query text.
   */
  category?: string;
  /** Total number of times this query was executed. */
  calls?: number;
  /** Total execution time in milliseconds across all calls. */
  totalTimeMs?: number;
  /** Minimum single-execution duration in milliseconds. */
  minTimeMs?: number;
  /** Maximum single-execution duration in milliseconds. */
  maxTimeMs?: number;
  /** Mean execution time in milliseconds (totalTimeMs / calls). */
  meanTimeMs?: number;
  /** Standard deviation of execution time in milliseconds, if available. */
  stddevTimeMs?: number;
  /** Total rows returned across all calls, if available. */
  rows?: number;
  /**
   * Source of the duration measurement.
   * - 'measured': directly observed wall-clock or instrumented timing.
   * - 'estimated': derived or approximated value.
   * - 'unknown': source not specified.
   */
  durationSource?: 'measured' | 'estimated' | 'unknown';
  /** Database backend this record came from: 'postgresql' | 'sqlite' | 'unknown'. */
  dbType?: 'postgresql' | 'sqlite' | 'unknown';
}

export interface DbQueryLatencyOptions {
  /**
   * Array of query stat records. The service deduplicates by queryId/fingerprint
   * and aggregates where multiple records describe the same query.
   */
  records: QueryStatRecord[];
  /**
   * Mean execution time threshold in milliseconds above which a query is
   * flagged as slow. Default: 100.
   */
  slowQueryThresholdMs?: number;
  /**
   * Call count above which a query is considered frequently executed.
   * Default: 1000.
   */
  highFrequencyThreshold?: number;
  /**
   * Top-N slowest queries to highlight in the report. Default: 10.
   */
  topSlowCount?: number;
  /**
   * Top-N most-frequently-called queries to highlight. Default: 10.
   */
  topFrequentCount?: number;
}

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

export type QueryFindingSeverity = 'info' | 'warning' | 'error';

export interface QueryProfile {
  /** Stable identifier for grouping (queryId or fingerprint hash). */
  key: string;
  queryFingerprint?: string;
  category?: string;
  calls?: number;
  totalTimeMs?: number;
  meanTimeMs?: number;
  minTimeMs?: number;
  maxTimeMs?: number;
  stddevTimeMs?: number;
  rows?: number;
  durationSource: 'measured' | 'estimated' | 'unknown';
  dbType?: string;
  /** Whether this query exceeds the slow-query threshold. */
  isSlow: boolean;
  /** Whether this query exceeds the high-frequency threshold. */
  isHighFrequency: boolean;
}

export interface QueryLatencyFinding {
  id: string;
  severity: QueryFindingSeverity;
  category:
    | 'slow-query'
    | 'high-frequency-slow'
    | 'high-variance'
    | 'no-data'
    | 'insufficient-data'
    | 'parameter-safety'
    | 'note';
  queryKey?: string;
  title: string;
  description: string;
}

export interface DbQueryLatencyReport {
  generatedAt: string;
  recordsSupplied: number;
  uniqueQueriesProfiled: number;
  slowQueryThresholdMs: number;
  highFrequencyThreshold: number;
  profiles: QueryProfile[];
  topSlowest: QueryProfile[];
  topMostFrequent: QueryProfile[];
  findings: QueryLatencyFinding[];
  summary: {
    slowQueryCount: number;
    highFrequencyCount: number;
    highFrequencySlowCount: number;
    totalCallsAnalyzed: number;
    totalTimeAnalyzedMs: number;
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

function deriveKey(record: QueryStatRecord): string {
  if (record.queryId !== undefined) return String(record.queryId);
  if (record.queryFingerprint) {
    // Simple stable hash — no crypto needed, just for grouping
    let h = 0;
    for (let i = 0; i < record.queryFingerprint.length; i++) {
      h = (Math.imul(31, h) + record.queryFingerprint.charCodeAt(i)) | 0;
    }
    return `fp-${h >>> 0}`;
  }
  return `idx-${Math.random().toString(36).slice(2)}`;
}

function mergeRecords(existing: QueryProfile, incoming: QueryStatRecord): QueryProfile {
  // Aggregate calls and time when multiple records share the same key
  const calls = (existing.calls ?? 0) + (incoming.calls ?? 0);
  const totalTimeMs = (existing.totalTimeMs ?? 0) + (incoming.totalTimeMs ?? 0);
  const minTimeMs =
    existing.minTimeMs !== undefined && incoming.minTimeMs !== undefined
      ? Math.min(existing.minTimeMs, incoming.minTimeMs)
      : existing.minTimeMs ?? incoming.minTimeMs;
  const maxTimeMs =
    existing.maxTimeMs !== undefined && incoming.maxTimeMs !== undefined
      ? Math.max(existing.maxTimeMs, incoming.maxTimeMs)
      : existing.maxTimeMs ?? incoming.maxTimeMs;
  const meanTimeMs = calls > 0 ? totalTimeMs / calls : undefined;

  return {
    ...existing,
    calls,
    totalTimeMs,
    minTimeMs,
    maxTimeMs,
    meanTimeMs,
    rows:
      existing.rows !== undefined && incoming.rows !== undefined
        ? existing.rows + incoming.rows
        : existing.rows ?? incoming.rows,
  };
}

// ---------------------------------------------------------------------------
// Safety check: reject records that look like they contain literal parameter values
// ---------------------------------------------------------------------------

const LITERAL_VALUE_PATTERNS = [
  /\b\d{4}-\d{2}-\d{2}\b/, // date literals
  /'[^']{1,200}'/, // quoted string literals
  /\b(?:true|false)\b/i, // boolean literals in SQL context
];

function looksLikeParameterized(fingerprint: string | undefined): boolean {
  if (!fingerprint) return true; // no text to check → pass
  // Acceptable if it contains placeholder patterns
  if (/\$\d+/.test(fingerprint) || /\?/.test(fingerprint) || /:\w+/.test(fingerprint))
    return true;
  // Fail if it contains obvious literal values
  for (const pattern of LITERAL_VALUE_PATTERNS) {
    if (pattern.test(fingerprint)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Core analysis
// ---------------------------------------------------------------------------

export function runDbQueryLatencyAnalysis(
  options: DbQueryLatencyOptions,
): DbQueryLatencyReport {
  const findings: QueryLatencyFinding[] = [];
  const slowThreshold = options.slowQueryThresholdMs ?? 100;
  const freqThreshold = options.highFrequencyThreshold ?? 1000;
  const topSlowCount = options.topSlowCount ?? 10;
  const topFrequentCount = options.topFrequentCount ?? 10;

  const rawRecords = options.records ?? [];

  if (rawRecords.length === 0) {
    findings.push({
      id: 'no-data',
      severity: 'info',
      category: 'no-data',
      title: 'No query statistics records supplied',
      description:
        'No query statistics records were provided. Export query performance data from a supported database monitoring interface (e.g. pg_stat_statements for PostgreSQL) and supply it via the records option.',
    });
    return buildEmptyReport(findings, slowThreshold, freqThreshold);
  }

  // -------------------------------------------------------------------------
  // Safety screening: reject any record where fingerprint looks like it
  // contains literal parameter values
  // -------------------------------------------------------------------------
  const safeRecords: QueryStatRecord[] = [];
  for (const r of rawRecords) {
    if (!looksLikeParameterized(r.queryFingerprint)) {
      findings.push({
        id: `param-safety-${deriveKey(r)}`,
        severity: 'warning',
        category: 'parameter-safety',
        title: 'Query fingerprint may contain literal parameter values',
        description:
          'A supplied queryFingerprint appears to contain literal date, string, or boolean values rather than parameter placeholders. This record was excluded from analysis to avoid processing sensitive data. Supply only normalized query templates with placeholders (e.g. $1, ?, :param).',
      });
      continue;
    }
    safeRecords.push(r);
  }

  if (safeRecords.length === 0) {
    findings.push({
      id: 'no-safe-records',
      severity: 'warning',
      category: 'insufficient-data',
      title: 'No safe records remained after parameter screening',
      description:
        'All supplied records were excluded during parameter safety screening. Review and re-export using normalized/fingerprinted query text only.',
    });
    return buildEmptyReport(findings, slowThreshold, freqThreshold);
  }

  // -------------------------------------------------------------------------
  // Build profiles — deduplicate and aggregate by key
  // -------------------------------------------------------------------------
  const profileMap = new Map<string, QueryProfile>();

  for (const r of safeRecords) {
    const key = deriveKey(r);
    const existing = profileMap.get(key);
    if (existing) {
      profileMap.set(key, mergeRecords(existing, r));
    } else {
      const meanTimeMs =
        r.meanTimeMs !== undefined
          ? r.meanTimeMs
          : r.totalTimeMs !== undefined && r.calls !== undefined && r.calls > 0
          ? r.totalTimeMs / r.calls
          : undefined;
      profileMap.set(key, {
        key,
        queryFingerprint: r.queryFingerprint,
        category: r.category,
        calls: r.calls,
        totalTimeMs: r.totalTimeMs,
        meanTimeMs,
        minTimeMs: r.minTimeMs,
        maxTimeMs: r.maxTimeMs,
        stddevTimeMs: r.stddevTimeMs,
        rows: r.rows,
        durationSource: r.durationSource ?? 'unknown',
        dbType: r.dbType,
        isSlow: false,
        isHighFrequency: false,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Apply threshold flags
  // -------------------------------------------------------------------------
  const profiles = [...profileMap.values()].map((p) => ({
    ...p,
    isSlow: p.meanTimeMs !== undefined && p.meanTimeMs >= slowThreshold,
    isHighFrequency: p.calls !== undefined && p.calls >= freqThreshold,
  }));

  // -------------------------------------------------------------------------
  // Generate findings
  // -------------------------------------------------------------------------
  const slowQueries = profiles.filter((p) => p.isSlow);
  const highFreqSlow = profiles.filter((p) => p.isSlow && p.isHighFrequency);

  for (const p of slowQueries) {
    findings.push({
      id: `slow-query-${p.key}`,
      severity: 'warning',
      category: 'slow-query',
      queryKey: p.key,
      title: `Slow query detected${p.category ? ` (${p.category})` : ''}`,
      description: `Query key "${p.key}"${p.queryFingerprint ? ` ("${p.queryFingerprint.slice(0, 80)}${p.queryFingerprint.length > 80 ? '…' : ''}")` : ''} has a mean execution time of ${p.meanTimeMs?.toFixed(2)}ms (threshold: ${slowThreshold}ms). Duration source: ${p.durationSource}. A slow query alone does not confirm a Stellar Core performance bottleneck; consider examining surrounding metrics for corroborating evidence.`,
    });
  }

  for (const p of highFreqSlow) {
    findings.push({
      id: `high-freq-slow-${p.key}`,
      severity: 'warning',
      category: 'high-frequency-slow',
      queryKey: p.key,
      title: `Frequently executed slow query${p.category ? ` (${p.category})` : ''}`,
      description: `Query key "${p.key}" has been called ${p.calls?.toLocaleString()} times and has a mean execution time of ${p.meanTimeMs?.toFixed(2)}ms. High-frequency slow queries have an outsized cumulative impact on total database time (total: ${p.totalTimeMs?.toFixed(0)}ms).`,
    });
  }

  // High-variance queries (stddev > mean / 2)
  for (const p of profiles) {
    if (
      p.stddevTimeMs !== undefined &&
      p.meanTimeMs !== undefined &&
      p.meanTimeMs > 0 &&
      p.stddevTimeMs > p.meanTimeMs / 2
    ) {
      findings.push({
        id: `high-variance-${p.key}`,
        severity: 'info',
        category: 'high-variance',
        queryKey: p.key,
        title: `High execution time variance for query key "${p.key}"`,
        description: `Query key "${p.key}" has a standard deviation of ${p.stddevTimeMs.toFixed(2)}ms against a mean of ${p.meanTimeMs.toFixed(2)}ms. High variance may indicate lock contention, variable result set sizes, or inconsistent caching behaviour.`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Top lists
  // -------------------------------------------------------------------------
  const topSlowest = [...profiles]
    .filter((p) => p.meanTimeMs !== undefined)
    .sort((a, b) => (b.meanTimeMs ?? 0) - (a.meanTimeMs ?? 0))
    .slice(0, topSlowCount);

  const topMostFrequent = [...profiles]
    .filter((p) => p.calls !== undefined)
    .sort((a, b) => (b.calls ?? 0) - (a.calls ?? 0))
    .slice(0, topFrequentCount);

  // -------------------------------------------------------------------------
  // Aggregate summary
  // -------------------------------------------------------------------------
  const totalCalls = profiles.reduce((sum, p) => sum + (p.calls ?? 0), 0);
  const totalTimeMs = profiles.reduce((sum, p) => sum + (p.totalTimeMs ?? 0), 0);

  return {
    generatedAt: new Date().toISOString(),
    recordsSupplied: rawRecords.length,
    uniqueQueriesProfiled: profiles.length,
    slowQueryThresholdMs: slowThreshold,
    highFrequencyThreshold: freqThreshold,
    profiles,
    topSlowest,
    topMostFrequent,
    findings,
    summary: {
      slowQueryCount: slowQueries.length,
      highFrequencyCount: profiles.filter((p) => p.isHighFrequency).length,
      highFrequencySlowCount: highFreqSlow.length,
      totalCallsAnalyzed: totalCalls,
      totalTimeAnalyzedMs: totalTimeMs,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
      errorCount: findings.filter((f) => f.severity === 'error').length,
    },
    scope: {
      description:
        'This analysis operates on caller-supplied query statistics only. It never connects to a live database or Stellar Core node. Sensitive query parameters and confidential database contents are never collected; only normalized query fingerprints or opaque query identifiers are accepted. Measured execution durations are distinguished from estimates in the durationSource field. A slow query alone is not presented as the root cause of a broader Stellar Core performance issue; additional corroborating evidence should be examined.',
    },
  };
}

function buildEmptyReport(
  findings: QueryLatencyFinding[],
  slowThreshold: number,
  freqThreshold: number,
): DbQueryLatencyReport {
  return {
    generatedAt: new Date().toISOString(),
    recordsSupplied: 0,
    uniqueQueriesProfiled: 0,
    slowQueryThresholdMs: slowThreshold,
    highFrequencyThreshold: freqThreshold,
    profiles: [],
    topSlowest: [],
    topMostFrequent: [],
    findings,
    summary: {
      slowQueryCount: 0,
      highFrequencyCount: 0,
      highFrequencySlowCount: 0,
      totalCallsAnalyzed: 0,
      totalTimeAnalyzedMs: 0,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
      errorCount: findings.filter((f) => f.severity === 'error').length,
    },
    scope: {
      description:
        'This analysis operates on caller-supplied query statistics only. It never connects to a live database or Stellar Core node.',
    },
  };
}
