import { createHash } from 'crypto';

/**
 * Soroban RPC client service.
 *
 * This module provides a JSON-RPC client for Soroban RPC endpoints with:
 *  - In-flight request deduplication (ISSUE-365)
 *  - HTTP response size diagnostics (ISSUE-366)
 *  - Request/response header diagnostics (ISSUE-368)
 *
 * All diagnostics are optional and passive: they never alter request or
 * response semantics, never retain response payloads, and never expose
 * credentials or sensitive header values.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SorobanRpcConfig {
  /** Base URL of the Soroban RPC endpoint (e.g. https://rpc.stellar.org). */
  url: string;
  /** Optional timeout in milliseconds for a single RPC call. */
  timeoutMs?: number;
  /** Optional maximum number of concurrent in-flight RPC calls. */
  maxConcurrency?: number;
  /** Optional custom fetch implementation (defaults to global fetch). */
  fetch?: typeof fetch;
  /** Optional headers sent with every request (may include auth). */
  headers?: Record<string, string>;
  /** Optional network passphrase used to scope deduplication identity. */
  networkPassphrase?: string;
  /** Optional diagnostics configuration. */
  diagnostics?: SorobanDiagnosticsConfig;
}

export interface SorobanDiagnosticsConfig {
  /** Enable in-flight request deduplication. Defaults to true. */
  deduplication?: boolean;
  /** Enable response size measurement. Defaults to false. */
  responseSize?: boolean;
  /** Enable header capture. Defaults to false. */
  headers?: boolean;
  /** Threshold (bytes) above which a response is flagged as large. */
  largeResponseThresholdBytes?: number;
  /** Optional sink for diagnostic events. */
  onDiagnostic?: (event: SorobanDiagnosticEvent) => void;
}

export type SorobanDiagnosticEvent =
  | { type: 'dedup'; key: string; shared: boolean }
  | { type: 'response-size'; method: string; decompressedBytes: number | null; compressedBytes: number | null; large: boolean }
  | { type: 'headers'; direction: 'request' | 'response'; headers: Record<string, string | string[] | null> };

export interface SorobanRpcError extends Error {
  code?: number;
  data?: unknown;
  status?: number;
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse<T = unknown> {
  jsonrpc: '2.0';
  id: string | number;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
}

export interface SorobanCallOptions {
  /** Per-call abort signal. Cancelling one caller does not cancel shared work. */
  signal?: AbortSignal;
  /** Per-call timeout override in milliseconds. */
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Header allowlist & redaction (ISSUE-368)
// ---------------------------------------------------------------------------

/**
 * Allowlist of response headers considered safe for diagnostic display.
 * Header names are compared case-insensitively.
 */
export const SAFE_RESPONSE_HEADERS: ReadonlySet<string> = new Set([
  'content-type',
  'content-encoding',
  'content-length',
  'cache-control',
  'date',
  'server',
  'server-timing',
  'vary',
  'etag',
  'last-modified',
  'x-request-id',
  'x-correlation-id',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'retry-after',
  'transfer-encoding',
]);

/**
 * Allowlist of request headers considered safe for diagnostic display.
 * Authorization, cookie, and token headers are never included.
 */
export const SAFE_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  'accept',
  'accept-encoding',
  'content-type',
  'content-length',
  'user-agent',
  'x-request-id',
  'x-correlation-id',
]);

/** Header names whose values must always be redacted. */
const SENSITIVE_HEADER_PATTERN = /^(authorization|cookie|set-cookie|x-api-key|x-auth-token|proxy-authorization)$/i;

function normalizeHeaderName(name: string): string {
  return name.trim().toLowerCase();
}

function redactHeaderValue(name: string, value: string): string {
  if (SENSITIVE_HEADER_PATTERN.test(name)) {
    return '[REDACTED]';
  }
  return value;
}

/**
 * Capture allowlisted headers from a Headers-like object.
 * Missing headers are represented as `null`; empty values as `''`.
 */
function captureHeaders(
  source: Headers | Record<string, string> | undefined,
  allowlist: ReadonlySet<string>,
): Record<string, string | string[] | null> {
  const result: Record<string, string | string[] | null> = {};
  if (!source) return result;

  const entries: Array<[string, string]> = [];
  if (typeof (source as Headers).forEach === 'function') {
    (source as Headers).forEach((value, key) => entries.push([key, value]));
  } else {
    for (const [key, value] of Object.entries(source as Record<string, string>)) {
      entries.push([key, value]);
    }
  }

  for (const [rawName, rawValue] of entries) {
    const name = normalizeHeaderName(rawName);
    if (!allowlist.has(name)) continue;
    const safeValue = redactHeaderValue(name, rawValue);
    if (result[name] === undefined) {
      result[name] = safeValue;
    } else if (Array.isArray(result[name])) {
      (result[name] as string[]).push(safeValue);
    } else {
      result[name] = [result[name] as string, safeValue];
    }
  }

  // Explicitly mark allowlisted headers that are absent as null.
  for (const name of allowlist) {
    if (result[name] === undefined) {
      result[name] = null;
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Deterministic request identity (ISSUE-365)
// ---------------------------------------------------------------------------

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(stableStringify).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
}

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * Build a deterministic identity for a JSON-RPC request.
 *
 * Identity includes:
 *  - HTTP method (always POST for JSON-RPC)
 *  - Normalized endpoint URL
 *  - JSON-RPC method name
 *  - Stable hash of params
 *  - Non-secret auth context (hash of auth header values, never the values)
 *  - Network passphrase (if configured)
 */
export function buildRequestIdentity(
  endpoint: string,
  method: string,
  params: unknown,
  headers: Record<string, string> | undefined,
  networkPassphrase: string | undefined,
): string {
  const normalizedEndpoint = normalizeEndpoint(endpoint);
  const paramsHash = sha256(stableStringify(params ?? null));

  // Auth context: hash sensitive header values so identity differs across
  // auth contexts without exposing secrets.
  const authParts: string[] = [];
  if (headers) {
    for (const [k, v] of Object.entries(headers)) {
      const name = normalizeHeaderName(k);
      if (SENSITIVE_HEADER_PATTERN.test(name)) {
        authParts.push(`${name}=${sha256(v)}`);
      }
    }
  }
  authParts.sort();
  const authHash = authParts.length > 0 ? sha256(authParts.join('&')) : 'none';

  const network = networkPassphrase ?? 'none';

  return sha256(
    stableStringify({
      httpMethod: 'POST',
      endpoint: normalizedEndpoint,
      rpcMethod: method,
      paramsHash,
      authHash,
      network,
    }),
  );
}

function normalizeEndpoint(url: string): string {
  try {
    const u = new URL(url);
    // Normalize: lowercase host, strip default ports, strip trailing slash.
    const protocol = u.protocol.toLowerCase();
    const host = u.hostname.toLowerCase();
    const port = u.port ? `:${u.port}` : '';
    let pathname = u.pathname.replace(/\/+$/, '');
    if (pathname === '') pathname = '/';
    // Sort query params for deterministic identity.
    const params = Array.from(u.searchParams.entries()).sort(([a], [b]) => a.localeCompare(b));
    const query = params.length > 0 ? '?' + params.map(([k, v]) => `${k}=${v}`).join('&') : '';
    return `${protocol}//${host}${port}${pathname}${query}`;
  } catch {
    return url.trim();
  }
}

// ---------------------------------------------------------------------------
// In-flight request registry (ISSUE-365)
// ---------------------------------------------------------------------------

interface InFlightEntry<T> {
  promise: Promise<T>;
  /** Number of active callers awaiting this operation. */
  refCount: number;
  /** Controller used to abort the underlying network operation. */
  controller: AbortController;
  /** Resolves when the operation settles (for cleanup). */
  settled: boolean;
}

/**
 * Shared in-flight request registry.
 *
 * Deduplicates concurrent identical requests. Completed, failed, and
 * cancelled operations are removed immediately; completed responses are
 * never reused as a persistent cache.
 */
export class InFlightRegistry {
  private entries = new Map<string, InFlightEntry<unknown>>();
  private deduplicatedCount = 0;
  private independentCount = 0;

  get stats(): { deduplicated: number; independent: number } {
    return { deduplicated: this.deduplicatedCount, independent: this.independentCount };
  }

  /**
   * Execute `operation` under `key`, sharing an existing in-flight operation
   * if one exists. Each caller receives an independent abort signal; the
   * underlying operation is only aborted when all callers have cancelled.
   */
  async execute<T>(
    key: string,
    operation: (signal: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal,
  ): Promise<T> {
    let entry = this.entries.get(key) as InFlightEntry<T> | undefined;
    let shared = false;

    if (entry && !entry.settled) {
      shared = true;
      entry.refCount += 1;
      this.deduplicatedCount += 1;
    } else {
      const controller = new AbortController();
      const newEntry: InFlightEntry<T> = {
        promise: undefined as unknown as Promise<T>,
        refCount: 1,
        controller,
        settled: false,
      };
      const promise = operation(controller.signal).finally(() => {
        newEntry.settled = true;
        if (this.entries.get(key) === newEntry) {
          this.entries.delete(key);
        }
      });
      newEntry.promise = promise;
      this.entries.set(key, newEntry as InFlightEntry<unknown>);
      entry = newEntry;
      this.independentCount += 1;
    }

    const activeEntry = entry;

    // Per-caller cancellation: when a caller aborts, decrement refCount.
    // Only abort the underlying operation when no callers remain.
    let callerAborted = false;
    const onCallerAbort = () => {
      callerAborted = true;
      activeEntry.refCount -= 1;
      if (activeEntry.refCount <= 0 && !activeEntry.settled) {
        activeEntry.controller.abort();
      }
    };

    if (callerSignal) {
      if (callerSignal.aborted) {
        onCallerAbort();
        throw createAbortError();
      }
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }

    try {
      const result = await activeEntry.promise;
      if (callerAborted) {
        throw createAbortError();
      }
      return result;
    } finally {
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  /** Number of currently in-flight operations (for diagnostics/tests). */
  get size(): number {
    return this.entries.size;
  }
}

function createAbortError(): Error {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

// ---------------------------------------------------------------------------
// Response size measurement (ISSUE-366)
// ---------------------------------------------------------------------------

interface MeasuredResponse {
  response: Response;
  decompressedBytes: number | null;
  compressedBytes: number | null;
}

/**
 * Measure response body size without buffering the full body when possible.
 *
 * - If `content-length` is present and the response is not compressed, it is
 *   used as the decompressed size.
 * - If the response is compressed, `content-length` represents the compressed
 *   transfer size; the decompressed size is measured by streaming the body
 *   through a counting transform and re-wrapping it so downstream consumers
 *   can still read it.
 * - Missing metadata is reported as `null` (unknown), never fabricated.
 */
async function measureResponseSize(response: Response): Promise<MeasuredResponse> {
  const contentLengthHeader = response.headers.get('content-length');
  const contentEncoding = (response.headers.get('content-encoding') || '').toLowerCase();
  const isCompressed = contentEncoding !== '' && contentEncoding !== 'identity';

  let compressedBytes: number | null = null;
  if (contentLengthHeader !== null) {
    const parsed = Number(contentLengthHeader);
    if (Number.isFinite(parsed) && parsed >= 0) {
      compressedBytes = isCompressed ? parsed : null;
    }
  }

  if (!response.body) {
    // No body stream available.
    return {
      response,
      decompressedBytes: compressedBytes !== null ? null : (contentLengthHeader !== null ? Number(contentLengthHeader) : null),
      compressedBytes,
    };
  }

  // Stream the body through a counting transform so downstream consumers can
  // still read it, without buffering the entire body in memory.
  const reader = response.body.getReader();
  let totalBytes = 0;

  const countingStream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (value) {
          totalBytes += value.byteLength;
          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });

  const wrapped = new Response(countingStream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });

  // We cannot know the final decompressed size until the stream is consumed.
  // Expose a getter via a proxy-like object: the caller reads `decompressedBytes`
  // after consuming the response. For simplicity, we return a mutable holder.
  const holder: MeasuredResponse = {
    response: wrapped,
    get decompressedBytes() {
      return totalBytes;
    },
    compressedBytes,
  };

  return holder;
}

// ---------------------------------------------------------------------------
// Soroban RPC client
// ---------------------------------------------------------------------------

let rpcIdCounter = 0;

export class SorobanRpcClient {
  private readonly config: SorobanRpcConfig;
  private readonly registry: InFlightRegistry;
  private readonly fetchImpl: typeof fetch;
  private activeConcurrency = 0;
  private concurrencyQueue: Array<() => void> = [];

  constructor(config: SorobanRpcConfig) {
    this.config = config;
    this.registry = new InFlightRegistry();
    this.fetchImpl = config.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /** Diagnostic counters for deduplication. */
  get deduplicationStats(): { deduplicated: number; independent: number } {
    return this.registry.stats;
  }

  /** Number of currently in-flight operations. */
  get inFlightCount(): number {
    return this.registry.size;
  }

  /**
   * Execute a JSON-RPC call.
   *
   * @param method JSON-RPC method name (e.g. "getHealth", "getLedgerEntries").
   * @param params JSON-RPC params.
   * @param options Per-call options (signal, timeout).
   */
  async call<T = unknown>(
    method: string,
    params?: unknown,
    options: SorobanCallOptions = {},
  ): Promise<T> {
    const diagnostics = this.config.diagnostics ?? {};
    const dedupEnabled = diagnostics.deduplication !== false;

    const identity = buildRequestIdentity(
      this.config.url,
      method,
      params,
      this.config.headers,
      this.config.networkPassphrase,
    );

    const execute = (signal: AbortSignal) => this.executeRequest<T>(method, params, signal, options);

    if (!dedupEnabled) {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      if (options.signal) {
        if (options.signal.aborted) throw createAbortError();
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        return await execute(controller.signal);
      } finally {
        if (options.signal) options.signal.removeEventListener('abort', onAbort);
      }
    }

    const result = await this.registry.execute(identity, execute, options.signal);
    return result;
  }

  private async executeRequest<T>(
    method: string,
    params: unknown,
    signal: AbortSignal,
    options: SorobanCallOptions,
  ): Promise<T> {
    const diagnostics = this.config.diagnostics ?? {};
    const timeoutMs = options.timeoutMs ?? this.config.timeoutMs;

    // Concurrency control.
    await this.acquireConcurrencySlot(signal);

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    signal.addEventListener('abort', onOuterAbort, { once: true });

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    if (timeoutMs !== undefined && timeoutMs > 0) {
      timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
    }

    try {
      const id = ++rpcIdCounter;
      const body: JsonRpcRequest = {
        jsonrpc: '2.0',
        id,
        method,
        params,
      };

      const requestHeaders: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(this.config.headers ?? {}),
      };

      // Header diagnostics: capture allowlisted request headers passively.
      if (diagnostics.headers) {
        const captured = captureHeaders(requestHeaders, SAFE_REQUEST_HEADERS);
        diagnostics.onDiagnostic?.({
          type: 'headers',
          direction: 'request',
          headers: captured,
        });
      }

      const response = await this.fetchImpl(this.config.url, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      // Header diagnostics: capture allowlisted response headers passively.
      if (diagnostics.headers) {
        const captured = captureHeaders(response.headers, SAFE_RESPONSE_HEADERS);
        diagnostics.onDiagnostic?.({
          type: 'headers',
          direction: 'response',
          headers: captured,
        });
      }

      // Response size diagnostics.
      let measured: MeasuredResponse | null = null;
      if (diagnostics.responseSize) {
        measured = await measureResponseSize(response);
      }

      const activeResponse = measured ? measured.response : response;

      if (!activeResponse.ok) {
        const err: SorobanRpcError = new Error(
          `Soroban RPC request failed with status ${activeResponse.status}`,
        );
        err.status = activeResponse.status;
        throw err;
      }

      const json = (await activeResponse.json()) as JsonRpcResponse<T>;

      // Emit response size diagnostic after body is consumed.
      if (diagnostics.responseSize && measured) {
        const decompressed = measured.decompressedBytes;
        const threshold = diagnostics.largeResponseThresholdBytes;
        const large =
          threshold !== undefined && decompressed !== null && decompressed > threshold;
        diagnostics.onDiagnostic?.({
          type: 'response-size',
          method,
          decompressedBytes: decompressed,
          compressedBytes: measured.compressedBytes,
          large,
        });
      }

      if (json.error) {
        const err: SorobanRpcError = new Error(json.error.message);
        err.code = json.error.code;
        err.data = json.error.data;
        throw err;
      }

      return json.result as T;
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      signal.removeEventListener('abort', onOuterAbort);
      this.releaseConcurrencySlot();
    }
  }

  private async acquireConcurrencySlot(signal: AbortSignal): Promise<void> {
    const max = this.config.maxConcurrency;
    if (max === undefined || max <= 0) return;

    if (this.activeConcurrency < max) {
      this.activeConcurrency += 1;
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = this.concurrencyQueue.indexOf(task);
        if (idx >= 0) this.concurrencyQueue.splice(idx, 1);
        reject(createAbortError());
      };
      const task = () => {
        signal.removeEventListener('abort', onAbort);
        this.activeConcurrency += 1;
        resolve();
      };
      if (signal.aborted) {
        reject(createAbortError());
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      this.concurrencyQueue.push(task);
    });
  }

  private releaseConcurrencySlot(): void {
    const max = this.config.maxConcurrency;
    if (max === undefined || max <= 0) return;
    this.activeConcurrency = Math.max(0, this.activeConcurrency - 1);
    const next = this.concurrencyQueue.shift();
    if (next) next();
  }
}

// ---------------------------------------------------------------------------
// Convenience helpers
// ---------------------------------------------------------------------------

export function createSorobanRpcClient(config: SorobanRpcConfig): SorobanRpcClient {
  return new SorobanRpcClient(config);
}

/** Common Soroban RPC methods. */
export const SorobanRpcMethods = {
  getHealth: 'getHealth',
  getNetwork: 'getNetwork',
  getLatestLedger: 'getLatestLedger',
  getLedgerEntries: 'getLedgerEntries',
  getTransaction: 'getTransaction',
  getTransactions: 'getTransactions',
  getEvents: 'getEvents',
  getContractData: 'getContractData',
  simulateTransaction: 'simulateTransaction',
  sendTransaction: 'sendTransaction',
} as const;