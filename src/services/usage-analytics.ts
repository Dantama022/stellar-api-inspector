import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

/**
 * Versioned local usage analytics for Stellar API Inspector.
 *
 * Privacy guarantees:
 * - Collection is DISABLED by default and must be explicitly enabled.
 * - Only documented command execution metadata is recorded:
 *   command name, timestamp, standardized outcome/exit-code category, and duration.
 * - Account identifiers, transaction contents, private keys, API credentials,
 *   and request/response payloads are excluded by construction.
 * - All data is stored locally and is never transmitted automatically.
 */

export const ANALYTICS_SCHEMA_VERSION = 1;

export type ExecutionOutcome = 'success' | 'failure' | 'cancelled';

export type ExitCodeCategory =
  | 'ok'
  | 'usage_error'
  | 'runtime_error'
  | 'cancelled'
  | 'unknown';

export interface AnalyticsEvent {
  /** Schema version of the event record. */
  schemaVersion: number;
  /** Command name (e.g. "inspect", "account"). */
  command: string;
  /** Command category (e.g. "inspection", "account", "diagnostics"). */
  category: string;
  /** ISO-8601 timestamp of execution start. */
  timestamp: string;
  /** Standardized execution outcome. */
  outcome: ExecutionOutcome;
  /** Standardized exit code category. */
  exitCodeCategory: ExitCodeCategory;
  /** Execution duration in milliseconds, when available. */
  durationMs?: number;
}

export interface AnalyticsStore {
  schemaVersion: number;
  events: AnalyticsEvent[];
}

export interface AnalyticsOptions {
  /** Explicitly enable or disable local analytics collection. Default: false. */
  enabled?: boolean;
  /** Directory where analytics data is stored. Default: ~/.stellar-api-inspector/analytics */
  storageDir?: string;
  /** Maximum number of retained events. Default: 10000. */
  maxEvents?: number;
  /** Maximum age of retained events in days. Default: 90. */
  retentionDays?: number;
}

export interface AnalyticsFilter {
  /** Inclusive start date (ISO string or Date). */
  from?: string | Date;
  /** Inclusive end date (ISO string or Date). */
  to?: string | Date;
  /** Filter by command category. */
  category?: string;
  /** Filter by command name. */
  command?: string;
}

export interface OutcomeSummary {
  success: number;
  failure: number;
  cancelled: number;
  total: number;
}

export interface DurationSummary {
  count: number;
  minMs: number;
  maxMs: number;
  avgMs: number;
  medianMs: number;
  p95Ms: number;
}

export interface CommandFrequencyEntry {
  command: string;
  category: string;
  count: number;
  outcomes: OutcomeSummary;
  duration?: DurationSummary;
}

export interface AnalyticsSummary {
  schemaVersion: number;
  generatedAt: string;
  totalEvents: number;
  outcomes: OutcomeSummary;
  commands: CommandFrequencyEntry[];
  durationByCommand: Record<string, DurationSummary>;
}

export interface AnalyticsDiagnostic {
  level: 'info' | 'warning' | 'error';
  message: string;
}

const DEFAULT_MAX_EVENTS = 10000;
const DEFAULT_RETENTION_DAYS = 90;
const STORE_FILENAME = 'usage-analytics.json';

export function getDefaultStorageDir(): string {
  return path.join(os.homedir(), '.stellar-api-inspector', 'analytics');
}

export function classifyExitCode(exitCode: number | undefined | null): ExitCodeCategory {
  if (exitCode === undefined || exitCode === null) {
    return 'unknown';
  }
  if (exitCode === 0) {
    return 'ok';
  }
  if (exitCode === 2) {
    return 'usage_error';
  }
  if (exitCode === 130 || exitCode === 143) {
    return 'cancelled';
  }
  return 'runtime_error';
}

export function classifyOutcome(
  exitCode: number | undefined | null,
  cancelled?: boolean
): ExecutionOutcome {
  if (cancelled) {
    return 'cancelled';
  }
  const category = classifyExitCode(exitCode);
  if (category === 'ok') {
    return 'success';
  }
  if (category === 'cancelled') {
    return 'cancelled';
  }
  return 'failure';
}

export function inferCommandCategory(command: string): string {
  const normalized = command.trim().toLowerCase();
  if (!normalized) {
    return 'unknown';
  }
  const first = normalized.split(/\s+/)[0];
  const categoryMap: Record<string, string> = {
    inspect: 'inspection',
    account: 'account',
    transaction: 'transaction',
    tx: 'transaction',
    contract: 'contract',
    network: 'network',
    ledger: 'ledger',
    asset: 'asset',
    analytics: 'analytics',
    config: 'configuration',
    doctor: 'diagnostics',
    diagnose: 'diagnostics',
    help: 'meta',
    version: 'meta',
  };
  return categoryMap[first] ?? 'general';
}

function sanitizeCommandName(command: string): string {
  // Keep only the command name token(s) without arguments to avoid capturing
  // sensitive values passed on the command line.
  const trimmed = (command ?? '').trim();
  if (!trimmed) {
    return 'unknown';
  }
  const tokens = trimmed.split(/\s+/);
  // Preserve up to two leading tokens (e.g. "account balance") but drop
  // anything that looks like an argument/flag/value.
  const safeTokens: string[] = [];
  for (const token of tokens) {
    if (token.startsWith('-') || token.includes('=') || token.includes(':')) {
      break;
    }
    safeTokens.push(token);
    if (safeTokens.length >= 2) {
      break;
    }
  }
  return safeTokens.length > 0 ? safeTokens.join(' ') : 'unknown';
}

function isValidEvent(value: unknown): value is AnalyticsEvent {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const e = value as Record<string, unknown>;
  return (
    typeof e.schemaVersion === 'number' &&
    typeof e.command === 'string' &&
    typeof e.category === 'string' &&
    typeof e.timestamp === 'string' &&
    (e.outcome === 'success' || e.outcome === 'failure' || e.outcome === 'cancelled') &&
    typeof e.exitCodeCategory === 'string' &&
    (e.durationMs === undefined || typeof e.durationMs === 'number')
  );
}

export class UsageAnalytics {
  private readonly enabled: boolean;
  private readonly storageDir: string;
  private readonly maxEvents: number;
  private readonly retentionDays: number;
  private readonly storePath: string;
  private diagnostics: AnalyticsDiagnostic[] = [];

  constructor(options: AnalyticsOptions = {}) {
    this.enabled = options.enabled === true;
    this.storageDir = options.storageDir ?? getDefaultStorageDir();
    this.maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
    this.retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
    this.storePath = path.join(this.storageDir, STORE_FILENAME);
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getStorePath(): string {
    return this.storePath;
  }

  public getDiagnostics(): AnalyticsDiagnostic[] {
    return [...this.diagnostics];
  }

  private addDiagnostic(level: AnalyticsDiagnostic['level'], message: string): void {
    this.diagnostics.push({ level, message });
  }

  /**
   * Record a command execution. Never throws; failures are captured as
   * diagnostics so normal command execution is unaffected.
   */
  public recordExecution(input: {
    command: string;
    exitCode?: number | null;
    cancelled?: boolean;
    durationMs?: number;
    timestamp?: string | Date;
    category?: string;
  }): AnalyticsEvent | null {
    if (!this.enabled) {
      return null;
    }
    try {
      const command = sanitizeCommandName(input.command);
      const category = input.category ?? inferCommandCategory(command);
      const outcome = classifyOutcome(input.exitCode, input.cancelled);
      const exitCodeCategory = input.cancelled
        ? 'cancelled'
        : classifyExitCode(input.exitCode);
      const timestamp =
        input.timestamp instanceof Date
          ? input.timestamp.toISOString()
          : typeof input.timestamp === 'string'
            ? input.timestamp
            : new Date().toISOString();
      const durationMs =
        typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs >= 0
          ? Math.round(input.durationMs)
          : undefined;

      const event: AnalyticsEvent = {
        schemaVersion: ANALYTICS_SCHEMA_VERSION,
        command,
        category,
        timestamp,
        outcome,
        exitCodeCategory,
        ...(durationMs !== undefined ? { durationMs } : {}),
      };

      const store = this.loadStore();
      store.events.push(event);
      this.applyRetention(store);
      this.saveStore(store);
      return event;
    } catch (err) {
      this.addDiagnostic(
        'warning',
        `Failed to record analytics event: ${(err as Error).message}`
      );
      return null;
    }
  }

  private loadStore(): AnalyticsStore {
    try {
      if (!fs.existsSync(this.storePath)) {
        return { schemaVersion: ANALYTICS_SCHEMA_VERSION, events: [] };
      }
      const raw = fs.readFileSync(this.storePath, 'utf8');
      if (!raw.trim()) {
        return { schemaVersion: ANALYTICS_SCHEMA_VERSION, events: [] };
      }
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object') {
        this.addDiagnostic('warning', 'Analytics store is malformed; starting fresh.');
        return { schemaVersion: ANALYTICS_SCHEMA_VERSION, events: [] };
      }
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.schemaVersion !== 'number') {
        this.addDiagnostic('warning', 'Analytics store missing schema version; starting fresh.');
        return { schemaVersion: ANALYTICS_SCHEMA_VERSION, events: [] };
      }
      if (obj.schemaVersion > ANALYTICS_SCHEMA_VERSION) {
        this.addDiagnostic(
          'warning',
          `Analytics store schema version ${obj.schemaVersion} is newer than supported version ${ANALYTICS_SCHEMA_VERSION}; ignoring records.`
        );
        return { schemaVersion: ANALYTICS_SCHEMA_VERSION, events: [] };
      }
      const eventsRaw = Array.isArray(obj.events) ? obj.events : [];
      const events = eventsRaw.filter(isValidEvent);
      if (events.length !== eventsRaw.length) {
        this.addDiagnostic(
          'warning',
          `Skipped ${eventsRaw.length - events.length} invalid analytics record(s).`
        );
      }
      return { schemaVersion: ANALYTICS_SCHEMA_VERSION, events };
    } catch (err) {
      this.addDiagnostic(
        'warning',
        `Analytics store could not be read (${(err as Error).message}); starting fresh.`
      );
      return { schemaVersion: ANALYTICS_SCHEMA_VERSION, events: [] };
    }
  }

  private saveStore(store: AnalyticsStore): void {
    try {
      fs.mkdirSync(this.storageDir, { recursive: true });
      const tmpPath = `${this.storePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.storePath);
    } catch (err) {
      this.addDiagnostic(
        'warning',
        `Analytics store could not be written: ${(err as Error).message}`
      );
    }
  }

  private applyRetention(store: AnalyticsStore): void {
    const now = Date.now();
    const cutoff = now - this.retentionDays * 24 * 60 * 60 * 1000;
    store.events = store.events.filter((event) => {
      const ts = Date.parse(event.timestamp);
      if (Number.isNaN(ts)) {
        return false;
      }
      return ts >= cutoff;
    });
    if (store.events.length > this.maxEvents) {
      store.events = store.events.slice(store.events.length - this.maxEvents);
    }
  }

  public getEvents(filter: AnalyticsFilter = {}): AnalyticsEvent[] {
    const store = this.loadStore();
    return this.filterEvents(store.events, filter);
  }

  private filterEvents(events: AnalyticsEvent[], filter: AnalyticsFilter): AnalyticsEvent[] {
    const fromTs = filter.from ? new Date(filter.from).getTime() : undefined;
    const toTs = filter.to ? new Date(filter.to).getTime() : undefined;
    return events.filter((event) => {
      const ts = Date.parse(event.timestamp);
      if (Number.isNaN(ts)) {
        return false;
      }
      if (fromTs !== undefined && !Number.isNaN(fromTs) && ts < fromTs) {
        return false;
      }
      if (toTs !== undefined && !Number.isNaN(toTs) && ts > toTs) {
        return false;
      }
      if (filter.category && event.category !== filter.category) {
        return false;
      }
      if (filter.command && event.command !== filter.command) {
        return false;
      }
      return true;
    });
  }

  public summarize(filter: AnalyticsFilter = {}): AnalyticsSummary {
    const events = this.getEvents(filter);
    const outcomes: OutcomeSummary = { success: 0, failure: 0, cancelled: 0, total: 0 };
    const byCommand = new Map<
      string,
      { category: string; count: number; outcomes: OutcomeSummary; durations: number[] }
    >();

    for (const event of events) {
      outcomes[event.outcome] += 1;
      outcomes.total += 1;

      const key = event.command;
      let entry = byCommand.get(key);
      if (!entry) {
        entry = {
          category: event.category,
          count: 0,
          outcomes: { success: 0, failure: 0, cancelled: 0, total: 0 },
          durations: [],
        };
        byCommand.set(key, entry);
      }
      entry.count += 1;
      entry.outcomes[event.outcome] += 1;
      entry.outcomes.total += 1;
      if (typeof event.durationMs === 'number') {
        entry.durations.push(event.durationMs);
      }
    }

    const commands: CommandFrequencyEntry[] = [];
    const durationByCommand: Record<string, DurationSummary> = {};

    for (const [command, entry] of byCommand.entries()) {
      const duration =
        entry.durations.length > 0 ? computeDurationSummary(entry.durations) : undefined;
      commands.push({
        command,
        category: entry.category,
        count: entry.count,
        outcomes: entry.outcomes,
        ...(duration ? { duration } : {}),
      });
      if (duration) {
        durationByCommand[command] = duration;
      }
    }

    commands.sort((a, b) => b.count - a.count || a.command.localeCompare(b.command));

    return {
      schemaVersion: ANALYTICS_SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      totalEvents: events.length,
      outcomes,
      commands,
      durationByCommand,
    };
  }

  public exportJson(filter: AnalyticsFilter = {}): string {
    const summary = this.summarize(filter);
    return JSON.stringify(summary, null, 2);
  }

  public clear(): void {
    try {
      if (fs.existsSync(this.storePath)) {
        fs.unlinkSync(this.storePath);
      }
      this.addDiagnostic('info', 'Local analytics cleared.');
    } catch (err) {
      this.addDiagnostic(
        'warning',
        `Failed to clear analytics: ${(err as Error).message}`
      );
    }
  }

  public cleanup(): void {
    try {
      const store = this.loadStore();
      const before = store.events.length;
      this.applyRetention(store);
      if (store.events.length !== before) {
        this.saveStore(store);
      }
    } catch (err) {
      this.addDiagnostic(
        'warning',
        `Failed to clean up analytics: ${(err as Error).message}`
      );
    }
  }
}

function computeDurationSummary(durations: number[]): DurationSummary {
  const sorted = [...durations].sort((a, b) => a - b);
  const count = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const avgMs = sum / count;
  const minMs = sorted[0];
  const maxMs = sorted[count - 1];
  const medianMs = percentile(sorted, 50);
  const p95Ms = percentile(sorted, 95);
  return {
    count,
    minMs,
    maxMs,
    avgMs: Math.round(avgMs * 100) / 100,
    medianMs,
    p95Ms,
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const index = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) {
    return sorted[lower];
  }
  const weight = index - lower;
  return Math.round((sorted[lower] * (1 - weight) + sorted[upper] * weight) * 100) / 100;
}

export function createUsageAnalytics(options: AnalyticsOptions = {}): UsageAnalytics {
  return new UsageAnalytics(options);
}