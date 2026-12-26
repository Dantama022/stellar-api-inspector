/**
 * ISSUE-362: Diagnostic Baseline and Regression Comparison
 *
 * Provides utilities for:
 *   1. Creating a versioned baseline file from a diagnostic report.
 *   2. Comparing a later report against a saved baseline, classifying
 *      findings as new, resolved, unchanged, or modified.
 *
 * Volatile fields (timestamps, execution durations, run IDs) are stripped
 * before comparison so they never produce false regressions.
 * Baseline files are never modified during a comparison.
 */

import crypto from 'crypto';

// ---------------------------------------------------------------------------
// Schema version
// ---------------------------------------------------------------------------

export const BASELINE_SCHEMA_VERSION = '1';

// ---------------------------------------------------------------------------
// Finding representation
// ---------------------------------------------------------------------------

/**
 * A normalized finding extracted from a diagnostic report.
 * Volatile fields (timestamps, latencies, run-specific metadata) are omitted.
 */
export interface BaselineFinding {
  /** Stable identifier derived from kind + scope + field + message template. */
  id: string;
  /** Finding category / rule key, e.g. "rate-limit", "ssl-expiry". */
  kind: string;
  /** The inspected scope: endpoint URL, account ID, asset, etc. */
  scope: string;
  /** Severity: "error" | "warning" | "info". */
  severity: string;
  /** Normalized message with volatile tokens removed. */
  message: string;
  /** Original raw message before normalization (for display). */
  rawMessage: string;
}

// ---------------------------------------------------------------------------
// Baseline file schema
// ---------------------------------------------------------------------------

export interface DiagnosticBaseline {
  version: '1';
  /** ISO-8601 timestamp when this baseline was created. */
  createdAt: string;
  /** Free-form label, e.g. the inspection command name. */
  label: string;
  /** Inspection scope descriptor (endpoint, account, etc.) — used for compatibility checks. */
  scope?: string;
  /** Total finding count at baseline time. */
  findingCount: number;
  findings: BaselineFinding[];
}

// ---------------------------------------------------------------------------
// Comparison result types
// ---------------------------------------------------------------------------

export type FindingClassification = 'new' | 'resolved' | 'unchanged' | 'modified';

export interface ComparedFinding {
  classification: FindingClassification;
  id: string;
  kind: string;
  scope: string;
  /** Severity in the current report (or baseline for resolved). */
  severity: string;
  /** Severity in the baseline (populated for modified and resolved). */
  baselineSeverity?: string;
  message: string;
  baselineMessage?: string;
}

export type RegressionThreshold = 'error' | 'warning' | 'info' | 'none';

export interface BaselineComparisonReport {
  compatible: boolean;
  baselineLabel: string;
  baselineCreatedAt: string;
  baselineScope?: string;
  currentScope?: string;
  scopeMismatch: boolean;
  totalBaseline: number;
  totalCurrent: number;
  newCount: number;
  resolvedCount: number;
  unchangedCount: number;
  modifiedCount: number;
  findings: ComparedFinding[];
  warnings: string[];
  limitations: string[];
  /** true when the comparison meets the configured regression threshold. */
  hasRegression: boolean;
}

// ---------------------------------------------------------------------------
// Volatile-field normalization
// ---------------------------------------------------------------------------

/** Patterns for numbers that look like timestamps (Unix ms) or durations (ms). */
const TIMESTAMP_PATTERN = /\b\d{13}\b/g;
const DURATION_PATTERN = /\b\d+(\.\d+)?\s*ms\b/gi;
const ISO_DATE_PATTERN = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g;
const LEDGER_SEQ_PATTERN = /\bledger\s+#?\d+\b/gi;
const RUN_ID_PATTERN = /\brun[-_]?id[:\s]+\S+/gi;

function normalizeMessage(raw: string): string {
  return raw
    .replace(TIMESTAMP_PATTERN, '<TIMESTAMP>')
    .replace(ISO_DATE_PATTERN, '<DATE>')
    .replace(DURATION_PATTERN, '<DURATION>')
    .replace(LEDGER_SEQ_PATTERN, '<LEDGER>')
    .replace(RUN_ID_PATTERN, '<RUN_ID>')
    .trim();
}

// ---------------------------------------------------------------------------
// Stable ID generation
// ---------------------------------------------------------------------------

function stableId(kind: string, scope: string, normalizedMessage: string): string {
  const input = `${kind}|${scope}|${normalizedMessage}`;
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------
// Generic finding extraction
// ---------------------------------------------------------------------------

/**
 * Shape that most diagnostic report findings conform to.
 * Fields are all optional so we degrade gracefully for unknown formats.
 */
interface RawFinding {
  kind?: string;
  type?: string;
  category?: string;
  level?: string;
  severity?: string;
  scope?: string;
  field?: string;
  endpoint?: string;
  target?: string;
  message?: string;
  description?: string;
  detail?: string;
  [key: string]: unknown;
}

function extractKind(f: RawFinding): string {
  return String(f.kind ?? f.type ?? f.category ?? 'finding');
}

function extractSeverity(f: RawFinding): string {
  const raw = String(f.severity ?? f.level ?? 'info').toLowerCase();
  if (raw === 'error') return 'error';
  if (raw === 'warning' || raw === 'warn') return 'warning';
  return 'info';
}

function extractScope(f: RawFinding, reportScope?: string): string {
  return String(f.scope ?? f.field ?? f.endpoint ?? f.target ?? reportScope ?? '');
}

function extractMessage(f: RawFinding): string {
  return String(f.message ?? f.description ?? f.detail ?? JSON.stringify(f));
}

/**
 * Walk a parsed report object and collect all leaf finding objects.
 * Supports:
 *   - { findings: [...] }
 *   - { results: [...] }
 *   - { items: [...] }
 *   - top-level array
 *   - { data: { findings: [...] } }  (JSON output envelope)
 */
function extractFindings(report: unknown): RawFinding[] {
  if (Array.isArray(report)) return report as RawFinding[];

  if (typeof report !== 'object' || report === null) return [];

  const obj = report as Record<string, unknown>;

  // Unwrap JSON output envelope
  if (obj['ok'] && obj['data']) return extractFindings(obj['data']);

  for (const key of ['findings', 'results', 'items', 'entries', 'checks']) {
    if (Array.isArray(obj[key])) return obj[key] as RawFinding[];
  }

  // Collect from nested objects one level deep
  const collected: RawFinding[] = [];
  for (const val of Object.values(obj)) {
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
          collected.push(item as RawFinding);
        }
      }
    }
  }
  return collected;
}

function extractReportScope(report: unknown): string | undefined {
  if (typeof report !== 'object' || report === null) return undefined;
  const obj = report as Record<string, unknown>;
  const unwrapped = obj['ok'] ? (obj['data'] as Record<string, unknown>) ?? obj : obj;
  return String(
    unwrapped['scope'] ??
      unwrapped['endpoint'] ??
      unwrapped['url'] ??
      unwrapped['target'] ??
      unwrapped['subject'] ??
      '',
  ) || undefined;
}

function extractReportLabel(report: unknown): string {
  if (typeof report !== 'object' || report === null) return 'unknown';
  const obj = report as Record<string, unknown>;
  const unwrapped = obj['ok'] ? (obj['data'] as Record<string, unknown>) ?? obj : obj;
  return String(
    unwrapped['command'] ??
      unwrapped['label'] ??
      unwrapped['name'] ??
      unwrapped['type'] ??
      'diagnostic-report',
  );
}

// ---------------------------------------------------------------------------
// Public API: create baseline
// ---------------------------------------------------------------------------

export interface CreateBaselineOptions {
  /** Override auto-detected label. */
  label?: string;
  /** Override auto-detected scope. */
  scope?: string;
}

export function createBaseline(
  report: unknown,
  options: CreateBaselineOptions = {},
): DiagnosticBaseline {
  const rawFindings = extractFindings(report);
  const reportScope = options.scope ?? extractReportScope(report);
  const label = options.label ?? extractReportLabel(report);

  const findings: BaselineFinding[] = rawFindings.map((f) => {
    const kind = extractKind(f);
    const scope = extractScope(f, reportScope);
    const severity = extractSeverity(f);
    const rawMessage = extractMessage(f);
    const message = normalizeMessage(rawMessage);
    const id = stableId(kind, scope, message);
    return { id, kind, scope, severity, message, rawMessage };
  });

  // Warn on duplicate IDs — same finding captured twice
  const idCounts = new Map<string, number>();
  for (const f of findings) idCounts.set(f.id, (idCounts.get(f.id) ?? 0) + 1);

  return {
    version: '1',
    createdAt: new Date().toISOString(),
    label,
    scope: reportScope,
    findingCount: findings.length,
    findings,
  };
}

// ---------------------------------------------------------------------------
// Public API: compare
// ---------------------------------------------------------------------------

const LIMITATIONS = [
  'Comparison is based on normalized finding messages; layout changes in diagnostic text may affect matching.',
  'Findings without a kind, scope, or message field fall back to best-effort extraction and may not match across report versions.',
  'Volatile fields (timestamps, durations, ledger sequences) are stripped before comparison; genuine changes in those values are not tracked.',
  'Scope compatibility is advisory; inspections of different endpoints can be compared but a warning is emitted.',
];

export interface CompareOptions {
  /**
   * Minimum severity that counts as a regression.
   * "none" disables regression exit behavior.
   */
  regressionThreshold?: RegressionThreshold;
}

const SEVERITY_RANK: Record<string, number> = { error: 3, warning: 2, info: 1, none: 0 };

function meetsThreshold(severity: string, threshold: RegressionThreshold): boolean {
  if (threshold === 'none') return false;
  return (SEVERITY_RANK[severity] ?? 0) >= (SEVERITY_RANK[threshold] ?? 0);
}

export function compareToBaseline(
  baseline: DiagnosticBaseline,
  currentReport: unknown,
  options: CompareOptions = {},
): BaselineComparisonReport {
  const warnings: string[] = [];
  const threshold = options.regressionThreshold ?? 'error';

  // ── Schema version check ────────────────────────────────────────────────
  if (baseline.version !== BASELINE_SCHEMA_VERSION) {
    return {
      compatible: false,
      baselineLabel: baseline.label,
      baselineCreatedAt: baseline.createdAt,
      baselineScope: baseline.scope,
      currentScope: undefined,
      scopeMismatch: false,
      totalBaseline: 0,
      totalCurrent: 0,
      newCount: 0,
      resolvedCount: 0,
      unchangedCount: 0,
      modifiedCount: 0,
      findings: [],
      warnings: [
        `Baseline schema version "${baseline.version}" is not supported (expected "${BASELINE_SCHEMA_VERSION}"). Re-create the baseline with the current tool.`,
      ],
      limitations: LIMITATIONS,
      hasRegression: false,
    };
  }

  // ── Build current finding set ───────────────────────────────────────────
  const currentScope = extractReportScope(currentReport);
  const rawCurrentFindings = extractFindings(currentReport);
  const reportScope = currentScope ?? baseline.scope;

  const currentFindings: BaselineFinding[] = rawCurrentFindings.map((f) => {
    const kind = extractKind(f);
    const scope = extractScope(f, reportScope);
    const severity = extractSeverity(f);
    const rawMessage = extractMessage(f);
    const message = normalizeMessage(rawMessage);
    const id = stableId(kind, scope, message);
    return { id, kind, scope, severity, message, rawMessage };
  });

  // ── Scope mismatch warning ──────────────────────────────────────────────
  const scopeMismatch =
    !!baseline.scope && !!currentScope && baseline.scope !== currentScope;
  if (scopeMismatch) {
    warnings.push(
      `Inspection scope changed: baseline was "${baseline.scope}", current is "${currentScope}". Comparison may be incomplete.`,
    );
  }

  // ── Build lookup maps ───────────────────────────────────────────────────
  const baselineMap = new Map<string, BaselineFinding>();
  for (const f of baseline.findings) {
    if (baselineMap.has(f.id)) {
      warnings.push(`Duplicate finding ID "${f.id}" in baseline (kind: ${f.kind}). First occurrence used.`);
    } else {
      baselineMap.set(f.id, f);
    }
  }

  const currentMap = new Map<string, BaselineFinding>();
  for (const f of currentFindings) {
    if (currentMap.has(f.id)) {
      warnings.push(`Duplicate finding ID "${f.id}" in current report (kind: ${f.kind}). First occurrence used.`);
    } else {
      currentMap.set(f.id, f);
    }
  }

  // ── Classify ────────────────────────────────────────────────────────────
  const compared: ComparedFinding[] = [];

  // New and modified/unchanged (present in current)
  for (const [id, curr] of currentMap) {
    const base = baselineMap.get(id);
    if (!base) {
      compared.push({
        classification: 'new',
        id,
        kind: curr.kind,
        scope: curr.scope,
        severity: curr.severity,
        message: curr.message,
      });
    } else if (base.severity !== curr.severity) {
      compared.push({
        classification: 'modified',
        id,
        kind: curr.kind,
        scope: curr.scope,
        severity: curr.severity,
        baselineSeverity: base.severity,
        message: curr.message,
        baselineMessage: base.message,
      });
    } else {
      compared.push({
        classification: 'unchanged',
        id,
        kind: curr.kind,
        scope: curr.scope,
        severity: curr.severity,
        message: curr.message,
      });
    }
  }

  // Resolved (present in baseline but not current)
  for (const [id, base] of baselineMap) {
    if (!currentMap.has(id)) {
      compared.push({
        classification: 'resolved',
        id,
        kind: base.kind,
        scope: base.scope,
        severity: base.severity,
        baselineSeverity: base.severity,
        message: base.message,
      });
    }
  }

  const newCount = compared.filter((f) => f.classification === 'new').length;
  const resolvedCount = compared.filter((f) => f.classification === 'resolved').length;
  const unchangedCount = compared.filter((f) => f.classification === 'unchanged').length;
  const modifiedCount = compared.filter((f) => f.classification === 'modified').length;

  const hasRegression =
    threshold !== 'none' &&
    compared.some(
      (f) =>
        (f.classification === 'new' || f.classification === 'modified') &&
        meetsThreshold(f.severity, threshold),
    );

  return {
    compatible: true,
    baselineLabel: baseline.label,
    baselineCreatedAt: baseline.createdAt,
    baselineScope: baseline.scope,
    currentScope,
    scopeMismatch,
    totalBaseline: baseline.findingCount,
    totalCurrent: currentFindings.length,
    newCount,
    resolvedCount,
    unchangedCount,
    modifiedCount,
    findings: compared,
    warnings,
    limitations: LIMITATIONS,
    hasRegression,
  };
}

// ---------------------------------------------------------------------------
// Baseline file I/O helpers
// ---------------------------------------------------------------------------

import fs from 'fs';
import path from 'path';

export interface LoadBaselineResult {
  baseline: DiagnosticBaseline | null;
  error?: string;
}

export function loadBaselineFile(filePath: string): LoadBaselineResult {
  let raw: string;
  try {
    raw = fs.readFileSync(path.resolve(filePath), 'utf8');
  } catch (err) {
    return {
      baseline: null,
      error: `Cannot read baseline file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      baseline: null,
      error: `Baseline file "${filePath}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj['version'] !== BASELINE_SCHEMA_VERSION) {
    return {
      baseline: null,
      error: `Unsupported baseline schema version "${obj['version']}". Expected "${BASELINE_SCHEMA_VERSION}".`,
    };
  }
  return { baseline: parsed as DiagnosticBaseline };
}

export function saveBaselineFile(filePath: string, baseline: DiagnosticBaseline): void {
  fs.writeFileSync(path.resolve(filePath), JSON.stringify(baseline, null, 2), 'utf8');
}

export function loadReportFile(filePath: string): { report: unknown; error?: string } {
  let raw: string;
  try {
    raw = fs.readFileSync(path.resolve(filePath), 'utf8');
  } catch (err) {
    return {
      report: null,
      error: `Cannot read report file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  try {
    return { report: JSON.parse(raw) };
  } catch (err) {
    return {
      report: null,
      error: `Report file "${filePath}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
