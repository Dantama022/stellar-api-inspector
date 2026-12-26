/**
 * Shared network timeout policy.
 *
 * Three independent deadlines are enforced:
 *
 *  - connect:  time allowed to establish the connection and receive the
 *              response headers. (SDK/axios clients enforce this on the
 *              socket connect phase itself.)
 *  - response: time allowed for ONE request, from the moment it is sent until
 *              its body has been fully read.
 *  - overall:  time allowed for the whole diagnostic operation, shared by every
 *              request made inside it (pagination, multi-request workflows).
 *              The overall deadline is absolute: it is never restarted per request.
 *
 * Operations are scoped with {@link withOperationDeadline}; the scope travels
 * through async calls via AsyncLocalStorage, so deep helpers such as
 * paginators inherit the remaining time without passing parameters around.
 */
import { AsyncLocalStorage } from 'async_hooks';
import http from 'http';
import https from 'https';
import { Horizon, rpc } from '@stellar/stellar-sdk';
import { CancellationError, getCancellation } from './cancellation';
import { getConcurrencyManager, type PoolName, type Release } from './concurrency';

export type TimeoutKind = 'connect' | 'response' | 'overall';

export interface TimeoutPolicy {
  /** Max ms to establish a connection / receive response headers. */
  connectMs: number;
  /** Max ms for a single request, until its body is fully read. */
  responseMs: number;
  /** Max ms for the whole operation (all requests combined). */
  overallMs: number;
}

export const DEFAULT_TIMEOUT_POLICY: Readonly<TimeoutPolicy> = Object.freeze({
  connectMs: 10_000,
  responseMs: 30_000,
  overallMs: 120_000,
});

/** Largest value setTimeout supports (~24.8 days). */
export const MAX_TIMEOUT_MS = 2_147_483_647;

export const TIMEOUT_ENV_VARS = {
  connectMs: 'STELLAR_INSPECTOR_CONNECT_TIMEOUT',
  responseMs: 'STELLAR_INSPECTOR_RESPONSE_TIMEOUT',
  overallMs: 'STELLAR_INSPECTOR_OVERALL_TIMEOUT',
} as const;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class TimeoutError extends Error {
  readonly code = 'TIMEOUT';
  readonly kind: TimeoutKind;
  readonly limitMs: number;
  readonly elapsedMs: number;
  readonly operation: string;
  readonly endpoint?: string;

  constructor(init: {
    kind: TimeoutKind;
    limitMs: number;
    elapsedMs: number;
    operation: string;
    endpoint?: string;
  }) {
    const where = init.endpoint ? ` at ${init.endpoint}` : '';
    super(
      `Timeout (${init.kind}): "${init.operation}"${where} exceeded the ${init.kind} timeout of ` +
        `${init.limitMs}ms after ${init.elapsedMs}ms`,
    );
    this.name = 'TimeoutError';
    this.kind = init.kind;
    this.limitMs = init.limitMs;
    this.elapsedMs = init.elapsedMs;
    this.operation = init.operation;
    this.endpoint = init.endpoint;
  }

  /** Safe, serialisable diagnostics (no request headers, bodies or query strings). */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      kind: this.kind,
      limitMs: this.limitMs,
      elapsedMs: this.elapsedMs,
      operation: this.operation,
      endpoint: this.endpoint,
      message: this.message,
    };
  }
}

/**
 * Recently raised timeouts, keyed by message. Some SDK clients (Horizon's call
 * builders) re-wrap transport errors as `new Error(error.message)`, which drops
 * the class and `cause`; the message embeds operation, endpoint and elapsed
 * time, so it identifies the original TimeoutError.
 */
const recentTimeouts = new Map<string, TimeoutError>();

function rememberTimeout(err: TimeoutError): TimeoutError {
  recentTimeouts.set(err.message, err);
  if (recentTimeouts.size > 100) {
    const oldest = recentTimeouts.keys().next().value;
    if (oldest !== undefined) recentTimeouts.delete(oldest);
  }
  return err;
}

/** Finds a TimeoutError in an error, its `cause` chain, or a re-wrapped copy of one. */
export function findTimeoutError(err: unknown): TimeoutError | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (current instanceof TimeoutError) return current;
    current = (current as { cause?: unknown }).cause;
  }
  if (err instanceof Error || (typeof err === 'object' && err !== null && 'message' in err)) {
    return recentTimeouts.get(String((err as { message: unknown }).message));
  }
  return undefined;
}

export function isTimeoutError(err: unknown): err is TimeoutError {
  return findTimeoutError(err) !== undefined;
}

// ---------------------------------------------------------------------------
// Parsing & validation
// ---------------------------------------------------------------------------

/**
 * Parse a duration such as `5000`, `5000ms`, `30s`, `2m` into milliseconds.
 * Throws an actionable Error for anything invalid, zero or negative.
 */
export function parseTimeoutValue(raw: string | number, flag: string): number {
  const text = String(raw).trim();
  const match = /^(\d+(?:\.\d+)?)(ms|s|m)?$/i.exec(text);
  if (!match) {
    const hint = /^-/.test(text) || Number(text) <= 0 ? ' It must be greater than zero.' : '';
    throw new Error(
      `Invalid ${flag} value "${text}".${hint} Use a positive duration such as 5000, 5000ms, 30s or 2m.`,
    );
  }
  const unit = (match[2] ?? 'ms').toLowerCase();
  const factor = unit === 'm' ? 60_000 : unit === 's' ? 1_000 : 1;
  const ms = Math.round(Number(match[1]) * factor);
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new Error(`Invalid ${flag} value "${text}". It must be greater than zero.`);
  }
  if (ms > MAX_TIMEOUT_MS) {
    throw new Error(`Invalid ${flag} value "${text}". The maximum is ${MAX_TIMEOUT_MS}ms.`);
  }
  return ms;
}

export interface TimeoutOptionInput {
  connectTimeout?: string | number;
  responseTimeout?: string | number;
  overallTimeout?: string | number;
}

/** Validate CLI-style options into a partial policy (undefined fields are unset). */
export function parseTimeoutOptions(input: TimeoutOptionInput = {}): Partial<TimeoutPolicy> {
  const out: Partial<TimeoutPolicy> = {};
  if (input.connectTimeout !== undefined) {
    out.connectMs = parseTimeoutValue(input.connectTimeout, '--connect-timeout');
  }
  if (input.responseTimeout !== undefined) {
    out.responseMs = parseTimeoutValue(input.responseTimeout, '--response-timeout');
  }
  if (input.overallTimeout !== undefined) {
    out.overallMs = parseTimeoutValue(input.overallTimeout, '--overall-timeout');
  }
  return out;
}

/** Read timeout settings from environment variables (validated). */
export function timeoutOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Partial<TimeoutPolicy> {
  const out: Partial<TimeoutPolicy> = {};
  for (const key of Object.keys(TIMEOUT_ENV_VARS) as Array<keyof typeof TIMEOUT_ENV_VARS>) {
    const name = TIMEOUT_ENV_VARS[key];
    const value = env[name];
    if (value !== undefined && value !== '') out[key] = parseTimeoutValue(value, name);
  }
  return out;
}

/**
 * Merge policy layers. Later layers win: built-in defaults < environment <
 * global CLI options < command-level options.
 */
export function resolveTimeoutPolicy(
  ...layers: Array<Partial<TimeoutPolicy> | undefined>
): TimeoutPolicy {
  const merged: TimeoutPolicy = { ...DEFAULT_TIMEOUT_POLICY };
  for (const layer of layers) {
    if (!layer) continue;
    if (layer.connectMs !== undefined) merged.connectMs = layer.connectMs;
    if (layer.responseMs !== undefined) merged.responseMs = layer.responseMs;
    if (layer.overallMs !== undefined) merged.overallMs = layer.overallMs;
  }
  return merged;
}

let defaultPolicy: TimeoutPolicy = { ...DEFAULT_TIMEOUT_POLICY };
let explicitKeys = new Set<keyof TimeoutPolicy>();

/**
 * Set the process-wide default policy. `explicit` lists the fields the user
 * configured (via env or CLI) as opposed to built-in defaults, so commands with
 * their own historical defaults can tell the difference.
 */
export function setDefaultTimeoutPolicy(
  policy: TimeoutPolicy,
  explicit: Array<keyof TimeoutPolicy> = [],
): void {
  defaultPolicy = { ...policy };
  explicitKeys = new Set(explicit);
}

export function isTimeoutExplicit(key: keyof TimeoutPolicy): boolean {
  return explicitKeys.has(key);
}

export function getDefaultTimeoutPolicy(): TimeoutPolicy {
  return { ...defaultPolicy };
}

export function resetDefaultTimeoutPolicy(): void {
  defaultPolicy = { ...DEFAULT_TIMEOUT_POLICY };
  explicitKeys = new Set();
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

/**
 * Reduce a URL to a safe description: origin + path only. Credentials
 * (user:pass@), query strings and fragments are dropped, and long opaque path
 * segments (API keys, tokens) are truncated.
 */
export function describeEndpoint(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname
      .split('/')
      .map((seg) => (seg.length > 24 ? `${seg.slice(0, 4)}…` : seg))
      .join('/');
    return `${parsed.origin}${path === '/' ? '' : path}`;
  } catch {
    return '[invalid-url]';
  }
}

// ---------------------------------------------------------------------------
// Operation scope
// ---------------------------------------------------------------------------

interface Scope {
  operation: string;
  policy: TimeoutPolicy;
  startedAt: number;
  deadlineAt: number;
  controller: AbortController;
}

const storage = new AsyncLocalStorage<Scope>();

function overallError(scope: Scope, endpoint?: string): TimeoutError {
  return new TimeoutError({
    kind: 'overall',
    limitMs: scope.policy.overallMs,
    elapsedMs: Date.now() - scope.startedAt,
    operation: scope.operation,
    endpoint,
  });
}

/**
 * Run `fn` under an operation deadline. Every request made inside (including
 * nested helpers) draws from the same overall budget. If a scope is already
 * active, the new scope can only tighten its deadline, never extend it.
 */
export async function withOperationDeadline<T>(
  operation: string,
  fn: () => Promise<T>,
  overrides: Partial<TimeoutPolicy> = {},
): Promise<T> {
  const parent = storage.getStore();
  const now = Date.now();
  const policy = resolveTimeoutPolicy(parent?.policy ?? defaultPolicy, overrides);
  const ownDeadline = now + policy.overallMs;
  const scope: Scope = {
    operation,
    policy,
    startedAt: now,
    deadlineAt: parent ? Math.min(parent.deadlineAt, ownDeadline) : ownDeadline,
    controller: new AbortController(),
  };

  const remaining = Math.max(0, scope.deadlineAt - now);
  const timer = setTimeout(() => scope.controller.abort(overallError(scope)), remaining);
  const onParentAbort = () => scope.controller.abort(parent?.controller.signal.reason);
  parent?.controller.signal.addEventListener('abort', onParentAbort, { once: true });
  const cancel = getCancellation();
  const onCancel = () => scope.controller.abort(cancel.signal.reason);
  if (cancel.isCancelled) onCancel();
  else cancel.signal.addEventListener('abort', onCancel, { once: true });

  try {
    return await storage.run(scope, () =>
      Promise.race([fn(), abortPromise<T>(scope.controller.signal)]),
    );
  } finally {
    clearTimeout(timer);
    parent?.controller.signal.removeEventListener('abort', onParentAbort);
    cancel.signal.removeEventListener('abort', onCancel);
    // Cancel anything still in flight when the operation ends.
    if (!scope.controller.signal.aborted) scope.controller.abort(new Error('operation finished'));
  }
}

/** Remaining overall budget (ms) for the active scope, or undefined outside one. */
export function remainingOperationMs(): number | undefined {
  const scope = storage.getStore();
  return scope ? Math.max(0, scope.deadlineAt - Date.now()) : undefined;
}

/**
 * After a user interruption the aborted work gets a brief moment to reject on
 * its own, because it knows which partial results it had collected; the
 * operation then fails with that richer CancellationError instead of the bare one.
 */
const CANCEL_UNWIND_GRACE_MS = 100;

function abortPromise<T>(signal: AbortSignal): Promise<T> {
  return new Promise<T>((_, reject) => {
    const fail = () => {
      if (signal.reason instanceof CancellationError) {
        setTimeout(() => reject(signal.reason), CANCEL_UNWIND_GRACE_MS).unref?.();
      } else {
        reject(signal.reason);
      }
    };
    if (signal.aborted) return fail();
    signal.addEventListener('abort', fail, { once: true });
  });
}

// ---------------------------------------------------------------------------
// Concurrency slots
// ---------------------------------------------------------------------------

/**
 * Wait for a request slot in `pool`. Time spent queued counts against the
 * operation's overall deadline (connect/response timers start only once the
 * request actually begins) and the wait is abandoned on cancellation. An
 * abandoned request is removed from the queue and never sent.
 */
async function acquireSlot(pool: PoolName, url: string, operation?: string): Promise<Release> {
  const scope = storage.getStore();
  const cancel = getCancellation();
  const op = operation ?? scope?.operation ?? 'request';
  const queuedAt = Date.now();
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];

  const overall = (): TimeoutError =>
    rememberTimeout(
      new TimeoutError({
        kind: 'overall',
        limitMs: (scope?.policy ?? defaultPolicy).overallMs,
        elapsedMs: Date.now() - (scope?.startedAt ?? queuedAt),
        operation: `${op} (queued for a ${pool} request slot)`,
        endpoint: describeEndpoint(url),
      }),
    );

  const relay = (src: AbortSignal | undefined, reason: () => unknown) => {
    if (!src) return;
    const onAbort = () => controller.abort(reason());
    if (src.aborted) onAbort();
    else {
      src.addEventListener('abort', onAbort, { once: true });
      cleanups.push(() => src.removeEventListener('abort', onAbort));
    }
  };
  relay(cancel.signal, () => cancel.signal.reason);
  if (scope) {
    relay(scope.controller.signal, () => {
      const reason = scope.controller.signal.reason as unknown;
      return reason instanceof TimeoutError ? overall() : reason;
    });
    if (scope.deadlineAt <= Date.now()) controller.abort(overall());
  } else {
    const t = setTimeout(() => controller.abort(overall()), defaultPolicy.overallMs);
    t.unref?.();
    cleanups.push(() => clearTimeout(t));
  }

  try {
    return await getConcurrencyManager().pool(pool).acquire(controller.signal);
  } finally {
    cleanups.forEach((fn) => fn());
  }
}

// ---------------------------------------------------------------------------
// Per-request guard (shared by fetch and the SDK axios clients)
// ---------------------------------------------------------------------------

interface RequestGuard {
  signal: AbortSignal;
  policy: TimeoutPolicy;
  /** Called once response headers are available: stops the connect timer. */
  headersReceived(): void;
  /** Stops all timers (request fully finished). */
  done(): void;
  /** Translates an abort/transport failure into a TimeoutError when applicable. */
  classify(err: unknown): unknown;
}

function createRequestGuard(
  url: string,
  operation?: string,
  external?: AbortSignal,
  override?: Partial<TimeoutPolicy>,
  release?: Release,
): RequestGuard {
  const scope = storage.getStore();
  const policy = resolveTimeoutPolicy(scope?.policy ?? defaultPolicy, override);
  const op = operation ?? scope?.operation ?? 'request';
  const endpoint = describeEndpoint(url);
  const startedAt = Date.now();
  const controller = new AbortController();
  const timers: NodeJS.Timeout[] = [];
  // The concurrency slot is held for exactly this request: it is freed when the
  // request finishes OR is aborted (timeout / cancellation), so a caller that
  // never reads a response body cannot hold a slot past the response deadline.
  if (release) controller.signal.addEventListener('abort', release, { once: true });

  const fail = (kind: TimeoutKind, limitMs: number) =>
    controller.abort(
      new TimeoutError({
        kind,
        limitMs,
        elapsedMs: Date.now() - startedAt,
        operation: op,
        endpoint,
      }),
    );

  const overallRemaining = scope ? scope.deadlineAt - startedAt : policy.overallMs;
  const overallLimit = scope ? scope.policy.overallMs : policy.overallMs;

  if (overallRemaining <= 0) {
    controller.abort(
      new TimeoutError({
        kind: 'overall',
        limitMs: overallLimit,
        elapsedMs: scope ? startedAt - scope.startedAt : 0,
        operation: op,
        endpoint,
      }),
    );
  }

  const arm = (ms: number, kind: TimeoutKind, limit: number) => {
    const t = setTimeout(() => fail(kind, limit), Math.max(1, ms));
    t.unref?.();
    timers.push(t);
    return t;
  };
  const connectTimer = arm(policy.connectMs, 'connect', policy.connectMs);
  arm(policy.responseMs, 'response', policy.responseMs);
  if (overallRemaining > 0) {
    const t = setTimeout(
      () =>
        controller.abort(
          new TimeoutError({
            kind: 'overall',
            limitMs: overallLimit,
            elapsedMs: scope ? Date.now() - scope.startedAt : Date.now() - startedAt,
            operation: op,
            endpoint,
          }),
        ),
      overallRemaining,
    );
    t.unref?.();
    timers.push(t);
  }

  const relay = (src?: AbortSignal) => {
    if (!src) return;
    if (src.aborted) controller.abort(src.reason);
    else src.addEventListener('abort', () => controller.abort(src.reason), { once: true });
  };
  relay(scope?.controller.signal);
  relay(external);
  // Interruption (Ctrl+C etc.) aborts in-flight requests, and a request
  // started after cancellation never reaches the network.
  relay(getCancellation().signal);

  return {
    signal: controller.signal,
    policy,
    headersReceived: () => clearTimeout(connectTimer),
    done: () => {
      timers.forEach(clearTimeout);
      release?.();
    },
    classify: (err) => {
      const reason = controller.signal.reason as unknown;
      if (reason instanceof CancellationError) return reason;
      // SDK clients re-wrap transport errors and drop the class; once the user
      // has cancelled, any failure is the cancellation.
      if (getCancellation().isCancelled) return getCancellation().reason ?? err;
      if (reason instanceof TimeoutError) return rememberTimeout(reason);
      const found = findTimeoutError(err);
      if (found?.operation === 'connect') {
        // Raised by the socket-level connect guard, which doesn't know the operation.
        return rememberTimeout(
          new TimeoutError({
            kind: 'connect',
            limitMs: found.limitMs,
            elapsedMs: Date.now() - startedAt,
            operation: op,
            endpoint,
          }),
        );
      }
      return found ? rememberTimeout(found) : err;
    },
  };
}

const BODY_METHODS = ['json', 'text', 'arrayBuffer', 'blob', 'formData'] as const;

/**
 * fetch() with the shared timeout policy applied. Connect and overall
 * deadlines are enforced until headers arrive; response and overall deadlines
 * keep running until the body has been read through json()/text()/etc.
 * Timeouts reject with {@link TimeoutError}; the underlying request is aborted.
 * The request first waits for a slot in `options.pool` (default Horizon) so
 * simultaneous requests respect the configured concurrency limit.
 */
export async function timedFetch(
  url: string,
  init: RequestInit = {},
  options: { operation?: string; policy?: Partial<TimeoutPolicy>; pool?: PoolName } = {},
): Promise<Response> {
  const release = await acquireSlot(options.pool ?? 'horizon', url, options.operation);
  let guard: RequestGuard;
  try {
    guard = createRequestGuard(
      url,
      options.operation,
      init.signal ?? undefined,
      options.policy,
      release,
    );
  } catch (err) {
    release();
    throw err;
  }
  const aborted = abortPromise<never>(guard.signal);
  aborted.catch(() => undefined); // avoid unhandled rejection when fetch wins

  let response: Response;
  try {
    response = await Promise.race([fetch(url, { ...init, signal: guard.signal }), aborted]);
  } catch (err) {
    guard.done();
    throw guard.classify(err);
  }
  guard.headersReceived();
  // Callers routinely reject error statuses without reading the body; don't
  // hold a concurrency slot for a response nobody is waiting on.
  if (!response.ok) release();

  // Keep the response/overall timers alive until the body is consumed.
  const target = response as unknown as Record<string, unknown>;
  let anyBodyMethod = false;
  for (const name of BODY_METHODS) {
    const original = target[name];
    if (typeof original !== 'function') continue;
    anyBodyMethod = true;
    target[name] = async (...args: unknown[]) => {
      try {
        return await Promise.race([
          (original as (...a: unknown[]) => Promise<unknown>).apply(response, args),
          aborted,
        ]);
      } catch (err) {
        throw guard.classify(err);
      } finally {
        guard.done();
      }
    };
  }
  if (!anyBodyMethod) guard.done();
  return response;
}

// ---------------------------------------------------------------------------
// SDK (axios) clients: Horizon.Server and rpc.Server
// ---------------------------------------------------------------------------

const connectAgents = new Map<string, http.Agent | https.Agent>();

/** Agent that destroys sockets which do not finish connecting within `ms`. */
function connectTimeoutAgent(protocol: 'http' | 'https', ms: number): http.Agent | https.Agent {
  const key = `${protocol}:${ms}`;
  let agent = connectAgents.get(key);
  if (agent) return agent;

  const Base = protocol === 'https' ? https.Agent : http.Agent;
  class ConnectTimeoutAgent extends Base {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    createConnection(options: any, callback?: any) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const socket = (super.createConnection as any)(options, callback);
      const timer = setTimeout(() => {
        socket.destroy(
          new TimeoutError({
            kind: 'connect',
            limitMs: ms,
            elapsedMs: ms,
            operation: 'connect',
            endpoint: describeEndpoint(
              `${protocol}://${options?.host ?? options?.hostname ?? 'unknown'}`,
            ),
          }),
        );
      }, ms);
      timer.unref?.();
      const clear = () => clearTimeout(timer);
      socket.once('connect', clear);
      socket.once('secureConnect', clear);
      socket.once('close', clear);
      socket.once('error', clear);
      return socket;
    }
  }
  agent = new ConnectTimeoutAgent();
  connectAgents.set(key, agent);
  return agent;
}

interface AxiosLike {
  interceptors: {
    request: { use(fn: (cfg: never) => unknown): number };
    response: { use(ok: (r: unknown) => unknown, err: (e: unknown) => unknown): number };
  };
}

const GUARD_KEY = '__timeoutGuard';
let sdkInstalled = false;

/**
 * Install timeout enforcement on the Stellar SDK's axios clients so that
 * Horizon.Server and rpc.Server calls honour the same policy. Idempotent.
 */
export function installSdkTimeouts(): void {
  if (sdkInstalled) return;
  const clients = (
    [
      ['horizon', (Horizon as unknown as { AxiosClient?: AxiosLike }).AxiosClient],
      ['soroban', (rpc as unknown as { AxiosClient?: AxiosLike }).AxiosClient],
    ] as Array<[PoolName, AxiosLike | undefined]>
  ).filter((c): c is [PoolName, AxiosLike] => Boolean(c[1]?.interceptors));
  if (clients.length === 0) return;
  sdkInstalled = true;

  for (const [pool, client] of clients) {
    client.interceptors.request.use((async (cfg: Record<string, unknown>) => {
      const base = typeof cfg.baseURL === 'string' ? cfg.baseURL : '';
      const url = typeof cfg.url === 'string' ? cfg.url : '';
      const full = /^https?:/i.test(url) ? url : `${base}${url}`;
      const release = await acquireSlot(pool, full);
      let guard: RequestGuard;
      try {
        guard = createRequestGuard(full, undefined, undefined, undefined, release);
      } catch (err) {
        release();
        throw err;
      }
      cfg[GUARD_KEY] = guard;
      cfg.signal = guard.signal;
      const protocol = /^https:/i.test(full) ? 'https' : 'http';
      cfg[protocol === 'https' ? 'httpsAgent' : 'httpAgent'] = connectTimeoutAgent(
        protocol,
        guard.policy.connectMs,
      );
      return cfg;
    }) as never);

    client.interceptors.response.use(
      (res) => {
        const guard = (res as { config?: Record<string, unknown> })?.config?.[GUARD_KEY] as
          | RequestGuard
          | undefined;
        guard?.done();
        return res;
      },
      (err) => {
        const guard = (err as { config?: Record<string, unknown> })?.config?.[GUARD_KEY] as
          | RequestGuard
          | undefined;
        guard?.done();
        // No guard: the request never started (e.g. cancelled while queued).
        const cancel = getCancellation();
        const mapped = guard
          ? guard.classify(err)
          : cancel.isCancelled
            ? (cancel.reason ?? err)
            : (findTimeoutError(err) ?? err);
        return Promise.reject(mapped);
      },
    );
  }
}

/** For "non-fatal" optional steps: an exhausted overall deadline must still fail the operation. */
export function rethrowIfOverallTimeout(err: unknown): void {
  const timeout = findTimeoutError(err);
  if (timeout?.kind === 'overall') throw timeout;
}

/**
 * Start the overall deadline for the current command. Unlike
 * {@link withOperationDeadline} this applies to the remainder of the current
 * async context (used from commander's preAction hook, which cannot wrap the
 * action). The timer is unref'd so it never keeps the process alive.
 */
export function beginCommandDeadline(
  operation: string,
  overrides: Partial<TimeoutPolicy> = {},
): void {
  const now = Date.now();
  const policy = resolveTimeoutPolicy(defaultPolicy, overrides);
  const scope: Scope = {
    operation,
    policy,
    startedAt: now,
    deadlineAt: now + policy.overallMs,
    controller: new AbortController(),
  };
  const timer = setTimeout(() => scope.controller.abort(overallError(scope)), policy.overallMs);
  timer.unref?.();
  storage.enterWith(scope);
}
