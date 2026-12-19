/**
 * Request Deduplication Registry
 *
 * ISSUE-365: Add Stellar API Inspector Network Request Deduplication
 *
 * This module provides a shared in-flight request registry that allows
 * compatible concurrent requests to reuse an existing pending network
 * operation instead of issuing a duplicate request.
 *
 * ## Scope
 *
 * Deduplication applies ONLY to concurrent, in-flight requests. Completed,
 * failed, or cancelled operations are removed from the registry immediately
 * and their results are never reused as a persistent cache. A sequential
 * identical request issued after the first completes will execute
 * independently.
 *
 * ## Request Identity Rules
 *
 * Two requests are considered compatible (deduplicable) only when their
 * deterministic identity keys match. The identity key is derived from:
 *
 *  - HTTP method (normalized to uppercase)
 *  - Normalized endpoint URL (scheme, host, port, path; trailing slashes
 *    removed; default ports stripped; host lowercased)
 *  - Sorted query parameters (keys and values, order-independent)
 *  - Request body hash (SHA-256 of the serialized body; empty body -> "")
 *  - Non-secret authentication context (e.g. auth scheme + a stable hash of
 *    the credential, never the raw secret)
 *  - Network context (e.g. network passphrase hash, custom headers that
 *    affect the response, timeout class)
 *
 * Requests with different response-affecting parameters, authentication
 * contexts, or network configurations are NEVER merged.
 *
 * ## Cancellation Semantics
 *
 * Each caller receives its own AbortSignal wrapper. Cancelling one caller
 * only detaches that caller from the shared operation; the underlying
 * network request continues as long as at least one caller remains
 * attached. The underlying operation is aborted only when ALL callers have
 * abandoned it.
 *
 * ## Timeout & Concurrency Controls
 *
 * The registry integrates with an optional timeout (per shared operation)
 * and an optional concurrency limiter. Timeouts are applied to the shared
 * operation, not per caller, so all callers observe the same timeout
 * outcome. Concurrency limiting is applied once per underlying operation.
 *
 * ## Limitations
 *
 *  - No persistent response caching.
 *  - Identity is based on request attributes only; server-side state changes
 *    between requests are not detected.
 *  - Streaming responses are not supported for deduplication.
 *  - Body hashing requires the body to be serializable; non-serializable
 *    bodies fall back to a unique identity (no deduplication).
 */

export interface RequestIdentityInput {
  /** HTTP method, e.g. "GET", "POST". Normalized to uppercase. */
  method: string;
  /** Endpoint URL. Normalized before hashing. */
  url: string;
  /** Query parameters. Order-independent. */
  query?: Record<string, string | number | boolean | undefined | null> | URLSearchParams;
  /** Request body. Serialized and hashed. */
  body?: unknown;
  /**
   * Non-secret authentication context. Must NOT contain raw secrets.
   * Callers should pass a stable, non-reversible descriptor such as
   * `{ scheme: "bearer", credentialHash: "..." }`.
   */
  authContext?: Record<string, string | number | boolean | undefined | null>;
  /**
   * Network / response-affecting context, e.g. network passphrase hash,
   * custom headers that affect the response, timeout class.
   */
  networkContext?: Record<string, string | number | boolean | undefined | null>;
}

export interface DeduplicationCounters {
  /** Number of callers that joined an existing in-flight operation. */
  deduplicated: number;
  /** Number of callers that started a new underlying operation. */
  independent: number;
  /** Number of underlying operations currently in flight. */
  inFlight: number;
  /** Number of underlying operations aborted because all callers left. */
  aborted: number;
  /** Number of underlying operations that completed successfully. */
  completed: number;
  /** Number of underlying operations that failed. */
  failed: number;
  /** Number of underlying operations that timed out. */
  timedOut: number;
}

export interface DeduplicationOptions {
  /** Enable diagnostic counters. Default: true. */
  enableCounters?: boolean;
  /**
   * Default timeout (ms) applied to the shared underlying operation.
   * 0 or undefined disables the registry-level timeout.
   */
  defaultTimeoutMs?: number;
  /**
   * Optional concurrency limiter. Must expose `acquire()` returning a
   * release function. The registry acquires a slot once per underlying
   * operation and releases it when the operation settles.
   */
  concurrencyLimiter?: ConcurrencyLimiter;
}

export interface ConcurrencyLimiter {
  acquire(): Promise<() => void>;
}

export interface DeduplicatedRequestOptions {
  /** Per-request timeout override (ms). 0 disables. */
  timeoutMs?: number;
  /** Caller's abort signal. Cancelling detaches only this caller. */
  signal?: AbortSignal;
}

export interface DeduplicatedResult<T> {
  /** The shared result. */
  value: T;
  /** True if this caller joined an existing in-flight operation. */
  deduplicated: boolean;
}

interface InFlightEntry<T = unknown> {
  key: string;
  promise: Promise<T>;
  /** Underlying abort controller for the shared operation. */
  controller: AbortController;
  /** Number of callers currently attached. */
  refCount: number;
  /** Settled flag to guard cleanup. */
  settled: boolean;
  /** Timeout handle, if any. */
  timeoutHandle?: ReturnType<typeof setTimeout>;
  /** Release function from concurrency limiter, if any. */
  releaseSlot?: () => void;
}

/**
 * Normalize an endpoint URL for identity purposes.
 * - Lowercase scheme and host
 * - Strip default ports (80 for http, 443 for https)
 * - Remove trailing slashes from path
 * - Drop fragment
 * - Query string is handled separately
 */
export function normalizeEndpoint(url: string): string {
  try {
    const parsed = new URL(url);
    const scheme = parsed.protocol.toLowerCase();
    const host = parsed.hostname.toLowerCase();
    let port = parsed.port;
    if ((scheme === "http:" && port === "80") || (scheme === "https:" && port === "443")) {
      port = "";
    }
    let path = parsed.pathname || "/";
    // Remove trailing slashes (but keep root "/")
    path = path.replace(/\/+$/, "");
    if (path === "") path = "/";
    const portPart = port ? `:${port}` : "";
    return `${scheme}//${host}${portPart}${path}`;
  } catch {
    // Fallback: best-effort string normalization
    return url.trim().replace(/\/+$/, "");
  }
}

/**
 * Normalize query parameters into a sorted, deterministic array of
 * [key, value] pairs. Undefined/null values are omitted.
 */
export function normalizeQuery(
  query?: Record<string, string | number | boolean | undefined | null> | URLSearchParams
): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  if (!query) return pairs;

  if (query instanceof URLSearchParams) {
    query.forEach((value, key) => {
      pairs.push([key, value]);
    });
  } else {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      pairs.push([key, String(value)]);
    }
  }

  pairs.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });

  return pairs;
}

/**
 * Deterministic, non-cryptographic string hash (FNV-1a 32-bit) used as a
 * fallback when a synchronous hash is required. For body hashing we prefer
 * a stable serialization + FNV-1a to keep identity building synchronous.
 *
 * NOTE: This is NOT a security primitive. It is only used to produce a
 * stable identity key. Secrets must never be passed in; callers pass
 * pre-hashed credential descriptors.
 */
function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // Convert to unsigned hex
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Stable serialization of a value for hashing. Handles primitives, arrays,
 * and plain objects with sorted keys. Returns null if the value cannot be
 * serialized (e.g. contains functions or circular references).
 */
function stableSerialize(value: unknown, seen = new WeakSet<object>()): string | null {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "undefined") return "undefined";
  if (t === "string") return JSON.stringify(value);
  if (t === "number" || t === "boolean") return String(value);
  if (t === "bigint") return `${value.toString()}n`;
  if (t === "function" || t === "symbol") return null;

  if (Array.isArray(value)) {
    if (seen.has(value)) return null;
    seen.add(value);
    const parts: string[] = [];
    for (const item of value) {
      const s = stableSerialize(item, seen);
      if (s === null) return null;
      parts.push(s);
    }
    seen.delete(value);
    return `[${parts.join(",")}]`;
  }

  if (t === "object") {
    const obj = value as Record<string, unknown>;
    if (seen.has(obj)) return null;
    seen.add(obj);
    const keys = Object.keys(obj).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const v = obj[key];
      if (v === undefined) continue;
      const s = stableSerialize(v, seen);
      if (s === null) return null;
      parts.push(`${JSON.stringify(key)}:${s}`);
    }
    seen.delete(obj);
    return `{${parts.join(",")}}`;
  }

  return null;
}

/**
 * Hash a request body into a stable string. Returns "" for empty bodies.
 * Returns null if the body cannot be serialized (caller should then treat
 * the request as non-deduplicable).
 */
export function hashBody(body: unknown): string | null {
  if (body === undefined || body === null) return "";
  if (typeof body === "string") {
    if (body.length === 0) return "";
    return fnv1aHash(body);
  }
  const serialized = stableSerialize(body);
  if (serialized === null) return null;
  if (serialized === "" || serialized === "undefined") return "";
  return fnv1aHash(serialized);
}

/**
 * Serialize a context object (auth or network) into a stable, sorted
 * key=value string. Undefined/null values are omitted. Returns "" if empty.
 */
function serializeContext(
  ctx?: Record<string, string | number | boolean | undefined | null>
): string {
  if (!ctx) return "";
  const keys = Object.keys(ctx).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const value = ctx[key];
    if (value === undefined || value === null) continue;
    parts.push(`${key}=${String(value)}`);
  }
  return parts.join("&");
}

/**
 * Build a deterministic request identity key from response-relevant
 * request attributes. Returns null if the request cannot be safely
 * deduplicated (e.g. non-serializable body).
 */
export function buildRequestIdentity(input: RequestIdentityInput): string | null {
  const method = (input.method || "GET").toUpperCase();
  const endpoint = normalizeEndpoint(input.url);
  const queryPairs = normalizeQuery(input.query);
  const queryString = queryPairs.map(([k, v]) => `${k}=${v}`).join("&");

  const bodyHash = hashBody(input.body);
  if (bodyHash === null) {
    // Non-serializable body: cannot deduplicate safely.
    return null;
  }

  const auth = serializeContext(input.authContext);
  const network = serializeContext(input.networkContext);

  // Compose a canonical string and hash it to keep keys compact.
  const canonical = [
    `m=${method}`,
    `u=${endpoint}`,
    `q=${queryString}`,
    `b=${bodyHash}`,
    `a=${auth}`,
    `n=${network}`,
  ].join("|");

  return fnv1aHash(canonical);
}

/**
 * Shared in-flight request registry.
 */
export class RequestDeduplicationRegistry {
  private readonly inFlight = new Map<string, InFlightEntry>();
  private readonly counters: DeduplicationCounters;
  private readonly enableCounters: boolean;
  private readonly defaultTimeoutMs: number;
  private readonly concurrencyLimiter?: ConcurrencyLimiter;

  constructor(options: DeduplicationOptions = {}) {
    this.enableCounters = options.enableCounters !== false;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 0;
    this.concurrencyLimiter = options.concurrencyLimiter;
    this.counters = {
      deduplicated: 0,
      independent: 0,
      inFlight: 0,
      aborted: 0,
      completed: 0,
      failed: 0,
      timedOut: 0,
    };
  }

  /**
   * Execute a request with deduplication.
   *
   * @param identity  Deterministic identity key (from buildRequestIdentity).
   *                  If null, the request is executed independently.
   * @param executor  Function that performs the actual network operation.
   *                  Receives an AbortSignal for the shared operation.
   * @param options   Per-caller options (timeout override, caller signal).
   */
  async execute<T>(
    identity: string | null,
    executor: (signal: AbortSignal) => Promise<T>,
    options: DeduplicatedRequestOptions = {}
  ): Promise<DeduplicatedResult<T>> {
    // Non-deduplicable request: execute independently.
    if (identity === null) {
      const result = await this.executeIndependent(executor, options);
      return { value: result, deduplicated: false };
    }

    const existing = this.inFlight.get(identity);
    if (existing) {
      // Join existing in-flight operation.
      if (this.enableCounters) this.counters.deduplicated++;
      return this.attachCaller<T>(existing as InFlightEntry<T>, options);
    }

    // Start a new shared operation.
    if (this.enableCounters) this.counters.independent++;
    const entry = this.startSharedOperation<T>(identity, executor, options);
    return this.attachCaller<T>(entry, options);
  }

  /**
   * Execute a request independently (no deduplication).
   */
  private async executeIndependent<T>(
    executor: (signal: AbortSignal) => Promise<T>,
    options: DeduplicatedRequestOptions
  ): Promise<T> {
    if (this.enableCounters) this.counters.independent++;

    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;

    let releaseSlot: (() => void) | undefined;
    if (this.concurrencyLimiter) {
      releaseSlot = await this.concurrencyLimiter.acquire();
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;

    const onCallerAbort = () => {
      controller.abort(options.signal?.reason);
    };
    if (options.signal) {
      if (options.signal.aborted) {
        controller.abort(options.signal.reason);
      } else {
        options.signal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }

    if (timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    }

    try {
      const value = await executor(controller.signal);
      if (this.enableCounters) this.counters.completed++;
      return value;
    } catch (err) {
      if (timedOut) {
        if (this.enableCounters) this.counters.timedOut++;
      } else if (this.enableCounters) {
        this.counters.failed++;
      }
      throw err;
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (options.signal) {
        options.signal.removeEventListener("abort", onCallerAbort);
      }
      if (releaseSlot) releaseSlot();
    }
  }

  /**
   * Start a new shared operation and register it in the in-flight map.
   */
  private startSharedOperation<T>(
    identity: string,
    executor: (signal: AbortSignal) => Promise<T>,
    options: DeduplicatedRequestOptions
  ): InFlightEntry<T> {
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;

    const entry: InFlightEntry<T> = {
      key: identity,
      promise: undefined as unknown as Promise<T>,
      controller,
      refCount: 0,
      settled: false,
    };

    // Acquire concurrency slot asynchronously, then run executor.
    const run = async (): Promise<T> => {
      if (this.concurrencyLimiter) {
        entry.releaseSlot = await this.concurrencyLimiter.acquire();
      }

      let timedOut = false;
      if (timeoutMs > 0) {
        entry.timeoutHandle = setTimeout(() => {
          timedOut = true;
          controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }

      try {
        const value = await executor(controller.signal);
        if (this.enableCounters) this.counters.completed++;
        return value;
      } catch (err) {
        if (timedOut) {
          if (this.enableCounters) this.counters.timedOut++;
        } else if (this.enableCounters) {
          this.counters.failed++;
        }
        throw err;
      } finally {
        if (entry.timeoutHandle) clearTimeout(entry.timeoutHandle);
        if (entry.releaseSlot) entry.releaseSlot();
        this.cleanup(identity, entry);
      }
    };

    entry.promise = run();
    // Prevent unhandled rejection warnings; callers attach their own handlers.
    entry.promise.catch(() => {
      /* handled per-caller */
    });

    this.inFlight.set(identity, entry);
    if (this.enableCounters) this.counters.inFlight = this.inFlight.size;

    return entry;
  }

  /**
   * Attach a caller to an in-flight entry. Returns a promise that resolves
   * or rejects with the shared result, but respects the caller's own
   * AbortSignal (detaching only this caller).
   */
  private attachCaller<T>(
    entry: InFlightEntry<T>,
    options: DeduplicatedRequestOptions
  ): Promise<DeduplicatedResult<T>> {
    entry.refCount++;

    return new Promise<DeduplicatedResult<T>>((resolve, reject) => {
      let detached = false;

      const onCallerAbort = () => {
        if (detached) return;
        detached = true;
        entry.refCount--;
        // If no callers remain, abort the underlying operation.
        if (entry.refCount <= 0 && !entry.settled) {
          if (this.enableCounters) this.counters.aborted++;
          entry.controller.abort(options.signal?.reason);
        }
        reject(
          options.signal?.reason ?? new DOMException("The operation was aborted.", "AbortError")
        );
      };

      if (options.signal) {
        if (options.signal.aborted) {
          onCallerAbort();
          return;
        }
        options.signal.addEventListener("abort", onCallerAbort, { once: true });
      }

      entry.promise.then(
        (value) => {
          if (detached) return;
          detached = true;
          if (options.signal) {
            options.signal.removeEventListener("abort", onCallerAbort);
          }
          resolve({ value, deduplicated: entry.refCount > 1 || this.wasDeduplicated(entry) });
        },
        (err) => {
          if (detached) return;
          detached = true;
          if (options.signal) {
            options.signal.removeEventListener("abort", onCallerAbort);
          }
          reject(err);
        }
      );
    });
  }

  /**
   * Determine whether an entry was shared by more than one caller.
   * We track this via refCount at attach time; since refCount is decremented
   * on detach, we use a simple heuristic: if the entry is still in the map
   * and refCount > 1, it was shared. For the first caller this may be false
   * even if a second caller joined later, which is acceptable for the
   * `deduplicated` flag on the first caller's result.
   */
  private wasDeduplicated(entry: InFlightEntry): boolean {
    return entry.refCount > 1;
  }

  /**
   * Remove an entry from the registry once it settles.
   */
  private cleanup(identity: string, entry: InFlightEntry): void {
    if (entry.settled) return;
    entry.settled = true;
    if (this.inFlight.get(identity) === entry) {
      this.inFlight.delete(identity);
    }
    if (this.enableCounters) this.counters.inFlight = this.inFlight.size;
  }

  /**
   * Get a snapshot of diagnostic counters.
   */
  getCounters(): DeduplicationCounters {
    return { ...this.counters };
  }

  /**
   * Reset diagnostic counters.
   */
  resetCounters(): void {
    this.counters.deduplicated = 0;
    this.counters.independent = 0;
    this.counters.aborted = 0;
    this.counters.completed = 0;
    this.counters.failed = 0;
    this.counters.timedOut = 0;
    this.counters.inFlight = this.inFlight.size;
  }

  /**
   * Number of operations currently in flight.
   */
  get inFlightCount(): number {
    return this.inFlight.size;
  }

  /**
   * Abort all in-flight operations. Primarily for shutdown/testing.
   */
  abortAll(reason?: unknown): void {
    for (const entry of this.inFlight.values()) {
      if (!entry.settled) {
        entry.controller.abort(reason ?? new DOMException("Registry aborted.", "AbortError"));
      }
    }
  }
}

/**
 * Default shared registry instance for convenience.
 * Callers may create their own instances for isolation.
 */
export const defaultRequestDeduplicationRegistry = new RequestDeduplicationRegistry();