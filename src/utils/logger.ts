import chalk from 'chalk';
import { getCancellation } from './cancellation';

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type DiagnosticCategory =
  | 'dedup'
  | 'response-size'
  | 'failover'
  | 'headers';

export interface DiagnosticRecord {
  category: DiagnosticCategory;
  message: string;
  data?: Record<string, unknown>;
}

const SENSITIVE_KEY_PATTERN =
  /(authorization|cookie|token|secret|password|passwd|api[-_]?key|credential|signature|private[-_]?key)/i;

const MAX_DIAGNOSTIC_STRING_LENGTH = 512;

/**
 * Recursively redacts values whose keys look sensitive and truncates long
 * strings so diagnostic output never leaks credentials or full payloads.
 */
function sanitizeDiagnosticValue(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    return '[truncated]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return value.length > MAX_DIAGNOSTIC_STRING_LENGTH
      ? `${value.slice(0, MAX_DIAGNOSTIC_STRING_LENGTH)}…[truncated]`
      : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDiagnosticValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = '[redacted]';
      } else {
        result[key] = sanitizeDiagnosticValue(val, depth + 1);
      }
    }
    return result;
  }
  return '[unserializable]';
}

class Logger {
  private level: LogLevel = 'info';
  private jsonMode = false;
  private diagnosticsEnabled = false;
  private diagnosticCounters: Record<string, number> = {};
=======

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  /**
   * Enable JSON mode. When active, all log output is redirected to stderr
   * so that stdout remains a clean JSON stream for consumers.
   */
  setJsonMode(enabled: boolean): void {
    this.jsonMode = enabled;
  }

  isJsonMode(): boolean {
    return this.jsonMode;
  }

  /**
   * Enable or disable optional diagnostic output (deduplication counters,
   * response size warnings, failover attempts, header diagnostics).
   */
  setDiagnosticsEnabled(enabled: boolean): void {
    this.diagnosticsEnabled = enabled;
  }

  isDiagnosticsEnabled(): boolean {
    return this.diagnosticsEnabled;
  }

  /**
   * Increment a named diagnostic counter. Counters are only emitted when
   * diagnostics are enabled.
   */
  incrementDiagnosticCounter(name: string, delta = 1): void {
    this.diagnosticCounters[name] = (this.diagnosticCounters[name] ?? 0) + delta;
  }

  getDiagnosticCounters(): Record<string, number> {
    return { ...this.diagnosticCounters };
  }

  resetDiagnosticCounters(): void {
    this.diagnosticCounters = {};
  }

  /**
   * Emit a structured diagnostic record. In JSON mode the record is written
   * as a single JSON line to stderr so stdout stays a clean JSON stream.
   * Sensitive keys are redacted and long values truncated.
   */
  diagnostic(record: DiagnosticRecord): void {
    if (!this.diagnosticsEnabled) {
      return;
    }
    const safeData = record.data
      ? (sanitizeDiagnosticValue(record.data) as Record<string, unknown>)
      : undefined;

    if (this.jsonMode) {
      const payload = {
        level: 'diagnostic',
        category: record.category,
        message: record.message,
        ...(safeData ? { data: safeData } : {}),
      };
      process.stderr.write(JSON.stringify(payload) + '\n');
      return;
    }

    const prefix = chalk.magenta(`[DIAG:${record.category}]`);
    const suffix = safeData ? ` ${JSON.stringify(safeData)}` : '';
    process.stderr.write(`${prefix} ${record.message}${suffix}\n`);
  }

  /**
   * Emit a diagnostic warning (e.g. response size threshold exceeded).
   */
  diagnosticWarning(category: DiagnosticCategory, message: string, data?: Record<string, unknown>): void {
    this.diagnostic({ category, message, data });
  }

  private shouldLog(msgLevel: LogLevel): boolean {
    const levels: Record<LogLevel, number> = {
      debug: 0,
      info: 1,
      warn: 2,
      error: 3,
    };
    return levels[msgLevel] >= levels[this.level];
  }

  debug(msg: string): void {
    if (this.shouldLog('debug')) {
      const formatted = chalk.gray(`[DEBUG] ${msg}`);
      if (this.jsonMode) {
        process.stderr.write(formatted + '\n');
      } else {
        process.stdout.write(formatted + '\n');
      }
    }
  }

  info(msg: string): void {
    if (this.shouldLog('info')) {
      const formatted = chalk.blue(`[INFO] ${msg}`);
      if (this.jsonMode) {
        process.stderr.write(formatted + '\n');
      } else {
        process.stdout.write(formatted + '\n');
      }
    }
  }

  warn(msg: string): void {
    if (this.shouldLog('warn')) {
      const formatted = chalk.yellow(`[WARN] ${msg}`);
      process.stderr.write(formatted + '\n');
    }
  }

  error(msg: string): void {
    // After an interruption, errors from aborted work are noise; the CLI prints
    // one explicit cancellation notice instead.
    if (getCancellation().isCancelled) return;
    if (this.shouldLog('error')) {
      const formatted = chalk.red(`[ERROR] ${msg}`);
      process.stderr.write(formatted + '\n');
    }
  }

  success(msg: string): void {
    const formatted = chalk.green(`[SUCCESS] ${msg}`);
    if (this.jsonMode) {
      process.stderr.write(formatted + '\n');
    } else {
      process.stdout.write(formatted + '\n');
    }
  }

  /**
   * Emit the accumulated diagnostic counters. In JSON mode this is written
   * as a structured record to stderr.
   */
  flushDiagnosticCounters(): void {
    if (!this.diagnosticsEnabled) {
      return;
    }
    const counters = this.getDiagnosticCounters();
    if (Object.keys(counters).length === 0) {
      return;
    }
    this.diagnostic({
      category: 'dedup',
      message: 'Diagnostic counters',
      data: { counters },
    });
  }
}

export const logger = new Logger();
