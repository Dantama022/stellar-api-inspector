/**
 * Shared request concurrency control.
 *
 * Every network request made through the shared request layer (timedFetch and
 * the Stellar SDK axios clients) first acquires a slot from a {@link PoolName}
 * limiter. When all slots are taken the request waits in a FIFO queue; nothing
 * is ever dropped. Horizon and Soroban RPC have independent pools.
 *
 * Slots are held for ONE request only and are never held while waiting for
 * another slot, so the limiter cannot deadlock on itself. Queue waits are
 * abortable (operation deadline, Ctrl+C): an aborted waiter is removed from the
 * queue and its request is never sent. Release is idempotent.
 *
 * This module only limits SIMULTANEOUS work. It does not measure throughput,
 * retry, or back off (see rate-limit.ts for header parsing).
 */

export type PoolName = 'horizon' | 'soroban';

export interface ConcurrencyConfig {
  horizon: number;
  soroban: number;
}

export const DEFAULT_CONCURRENCY: Readonly<ConcurrencyConfig> = Object.freeze({
  horizon: 6,
  soroban: 4,
});

/** Upper bound; larger values are almost certainly typos and exhaust sockets. */
export const MAX_CONCURRENCY = 256;

export const CONCURRENCY_ENV_VARS = {
  horizon: 'STELLAR_INSPECTOR_HORIZON_CONCURRENCY',
  soroban: 'STELLAR_INSPECTOR_SOROBAN_CONCURRENCY',
} as const;

const ALL_ENV_VAR = 'STELLAR_INSPECTOR_CONCURRENCY';

// ---------------------------------------------------------------------------
// Errors & parsing
// ---------------------------------------------------------------------------

export class ConcurrencyConfigError extends Error {
  readonly code = 'CONCURRENCY_CONFIG';
  constructor(message: string) {
    super(message);
    this.name = 'ConcurrencyConfigError';
  }
}

/** Parse a concurrency limit; throws an actionable {@link ConcurrencyConfigError}. */
export function parseConcurrencyValue(raw: string | number, source: string): number {
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    throw new ConcurrencyConfigError(
      `Invalid ${source} value "${text}". Use a whole number between 1 and ${MAX_CONCURRENCY} ` +
        `(for example 4). Use 1 to run requests one at a time.`,
    );
  }
  const n = Number(text);
  if (n < 1) {
    throw new ConcurrencyConfigError(
      `Invalid ${source} value "${text}". It must be at least 1; use 1 to run requests one at a time.`,
    );
  }
  if (n > MAX_CONCURRENCY) {
    throw new ConcurrencyConfigError(
      `Invalid ${source} value "${text}". The maximum is ${MAX_CONCURRENCY}.`,
    );
  }
  return n;
}

export interface ConcurrencyOptionInput {
  /** Applies to both pools unless a pool-specific value is also given. */
  concurrency?: string | number;
  horizonConcurrency?: string | number;
  sorobanConcurrency?: string | number;
}

/** Validate CLI-style options into a partial config. Pool-specific beats `--concurrency`. */
export function parseConcurrencyOptions(
  input: ConcurrencyOptionInput = {},
): Partial<ConcurrencyConfig> {
  const out: Partial<ConcurrencyConfig> = {};
  if (input.concurrency !== undefined) {
    const n = parseConcurrencyValue(input.concurrency, '--concurrency');
    out.horizon = n;
    out.soroban = n;
  }
  if (input.horizonConcurrency !== undefined) {
    out.horizon = parseConcurrencyValue(input.horizonConcurrency, '--horizon-concurrency');
  }
  if (input.sorobanConcurrency !== undefined) {
    out.soroban = parseConcurrencyValue(input.sorobanConcurrency, '--soroban-concurrency');
  }
  return out;
}

/** Read limits from the environment (validated). Pool-specific vars beat the shared one. */
export function concurrencyOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Partial<ConcurrencyConfig> {
  const out: Partial<ConcurrencyConfig> = {};
  const all = env[ALL_ENV_VAR];
  if (all !== undefined && all !== '') {
    const n = parseConcurrencyValue(all, ALL_ENV_VAR);
    out.horizon = n;
    out.soroban = n;
  }
  for (const pool of Object.keys(CONCURRENCY_ENV_VARS) as PoolName[]) {
    const name = CONCURRENCY_ENV_VARS[pool];
    const value = env[name];
    if (value !== undefined && value !== '') out[pool] = parseConcurrencyValue(value, name);
  }
  return out;
}

/** Later layers win: defaults < environment < global CLI options < command options. */
export function resolveConcurrency(
  ...layers: Array<Partial<ConcurrencyConfig> | undefined>
): ConcurrencyConfig {
  const merged: ConcurrencyConfig = { ...DEFAULT_CONCURRENCY };
  for (const layer of layers) {
    if (!layer) continue;
    if (layer.horizon !== undefined) merged.horizon = layer.horizon;
    if (layer.soroban !== undefined) merged.soroban = layer.soroban;
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Limiter
// ---------------------------------------------------------------------------

export type Release = () => void;

export interface LimiterStats {
  limit: number;
  active: number;
  queued: number;
  /** Highest simultaneous `active` ever observed (since the last reset). */
  peakActive: number;
}

interface Waiter {
  resolve: (release: Release) => void;
  reject: (reason: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export class ConcurrencyLimiter {
  private limitValue: number;
  private active = 0;
  private peak = 0;
  private readonly queue: Waiter[] = [];

  constructor(limit: number) {
    this.limitValue = ConcurrencyLimiter.check(limit);
  }

  private static check(limit: number): number {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CONCURRENCY) {
      throw new ConcurrencyConfigError(
        `Invalid concurrency limit ${limit}. Use a whole number between 1 and ${MAX_CONCURRENCY}.`,
      );
    }
    return limit;
  }

  get limit(): number {
    return this.limitValue;
  }

  /** Change the limit. Raising it immediately starts queued waiters. */
  setLimit(limit: number): void {
    this.limitValue = ConcurrencyLimiter.check(limit);
    this.drain();
  }

  stats(): LimiterStats {
    return {
      limit: this.limitValue,
      active: this.active,
      queued: this.queue.length,
      peakActive: this.peak,
    };
  }

  resetPeak(): void {
    this.peak = this.active;
  }

  /**
   * Wait for a slot. Resolves with an idempotent release function. If `signal`
   * aborts first, the waiter is removed from the queue and the promise rejects
   * with `signal.reason`; a request that was cancelled while queued never runs.
   */
  acquire(signal?: AbortSignal): Promise<Release> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.active < this.limitValue && this.queue.length === 0) {
      return Promise.resolve(this.take());
    }
    return new Promise<Release>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, signal };
      if (signal) {
        waiter.onAbort = () => {
          const i = this.queue.indexOf(waiter);
          if (i === -1) return;
          this.queue.splice(i, 1);
          reject(signal.reason);
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.queue.push(waiter);
    });
  }

  /** Run `fn` while holding a slot; the slot is released even if `fn` throws. */
  async run<T>(fn: () => Promise<T> | T, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private take(): Release {
    this.active += 1;
    if (this.active > this.peak) this.peak = this.active;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
      this.drain();
    };
  }

  private drain(): void {
    while (this.active < this.limitValue && this.queue.length > 0) {
      const waiter = this.queue.shift() as Waiter;
      if (waiter.signal && waiter.onAbort) {
        waiter.signal.removeEventListener('abort', waiter.onAbort);
      }
      if (waiter.signal?.aborted) {
        waiter.reject(waiter.signal.reason);
        continue;
      }
      waiter.resolve(this.take());
    }
  }
}

// ---------------------------------------------------------------------------
// Process-wide manager
// ---------------------------------------------------------------------------

export class ConcurrencyManager {
  private readonly pools: Record<PoolName, ConcurrencyLimiter>;
  private explicitPools = new Set<PoolName>();

  constructor(config: ConcurrencyConfig = DEFAULT_CONCURRENCY) {
    this.pools = {
      horizon: new ConcurrencyLimiter(config.horizon),
      soroban: new ConcurrencyLimiter(config.soroban),
    };
  }

  pool(name: PoolName): ConcurrencyLimiter {
    return this.pools[name];
  }

  configure(config: ConcurrencyConfig, explicit: PoolName[] = []): void {
    this.pools.horizon.setLimit(config.horizon);
    this.pools.soroban.setLimit(config.soroban);
    this.explicitPools = new Set(explicit);
  }

  isExplicit(name: PoolName): boolean {
    return this.explicitPools.has(name);
  }

  getConfig(): ConcurrencyConfig {
    return { horizon: this.pools.horizon.limit, soroban: this.pools.soroban.limit };
  }

  stats(): Record<PoolName, LimiterStats> {
    return { horizon: this.pools.horizon.stats(), soroban: this.pools.soroban.stats() };
  }

  reset(): void {
    this.configure({ ...DEFAULT_CONCURRENCY });
    this.pools.horizon.resetPeak();
    this.pools.soroban.resetPeak();
  }
}

const manager = new ConcurrencyManager();

export function getConcurrencyManager(): ConcurrencyManager {
  return manager;
}

export function getConcurrencyConfig(): ConcurrencyConfig {
  return manager.getConfig();
}

export function setConcurrencyConfig(config: ConcurrencyConfig, explicit: PoolName[] = []): void {
  manager.configure(config, explicit);
}

export function resetConcurrencyConfig(): void {
  manager.reset();
}

// ---------------------------------------------------------------------------
// Workflow helpers
// ---------------------------------------------------------------------------

/**
 * Run independent tasks concurrently and return results in INPUT order.
 * Request-level limits (the pools above) bound network concurrency; `limit`
 * additionally bounds how many tasks are in flight at once (useful for very
 * large batches). Nothing is dropped: if any task rejects, the first rejection
 * is thrown after all started tasks settle, and no new tasks start.
 */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => Promise<R>,
  limit: number = Number.POSITIVE_INFINITY,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: { error: unknown } | undefined;
  const workerCount = Math.max(1, Math.min(items.length, limit));
  const worker = async () => {
    while (!failure && next < items.length) {
      const i = next;
      next += 1;
      try {
        results[i] = await fn(items[i], i);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: workerCount }, worker));
  if (failure) throw failure.error;
  return results;
}

export interface DependentTask<T = unknown> {
  id: string;
  /** Ids that must finish successfully before this task starts. */
  dependsOn?: readonly string[];
  run: (dependencies: Record<string, unknown>) => Promise<T>;
}

/**
 * Run tasks with explicit dependencies: a task starts only after everything in
 * `dependsOn` resolved (and receives those results); tasks without a dependency
 * relationship run concurrently. Rejects on unknown ids or cycles before
 * starting anything. If a task fails, its dependents never start and the first
 * failure is thrown once running tasks settle.
 */
export async function runDependentTasks(
  tasks: readonly DependentTask[],
): Promise<Record<string, unknown>> {
  const byId = new Map<string, DependentTask>();
  for (const t of tasks) {
    if (byId.has(t.id)) throw new Error(`Duplicate task id "${t.id}".`);
    byId.set(t.id, t);
  }
  for (const t of tasks) {
    for (const dep of t.dependsOn ?? []) {
      if (!byId.has(dep)) throw new Error(`Task "${t.id}" depends on unknown task "${dep}".`);
    }
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string, path: string[]) => {
    if (done.has(id)) return;
    if (visiting.has(id))
      throw new Error(`Circular task dependency: ${[...path, id].join(' -> ')}.`);
    visiting.add(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) visit(dep, [...path, id]);
    visiting.delete(id);
    done.add(id);
  };
  for (const t of tasks) visit(t.id, []);

  const results: Record<string, unknown> = {};
  const promises = new Map<string, Promise<unknown>>();
  const start = (id: string): Promise<unknown> => {
    let p = promises.get(id);
    if (p) return p;
    const task = byId.get(id) as DependentTask;
    p = (async () => {
      await Promise.all((task.dependsOn ?? []).map(start));
      const deps: Record<string, unknown> = {};
      for (const d of task.dependsOn ?? []) deps[d] = results[d];
      results[id] = await task.run(deps);
      return results[id];
    })();
    promises.set(id, p);
    return p;
  };
  const settled = await Promise.allSettled(tasks.map((t) => start(t.id)));
  const rejected = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
  if (rejected) throw rejected.reason;
  return results;
}
