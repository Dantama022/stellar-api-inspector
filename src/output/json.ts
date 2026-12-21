/**
 * Shared JSON output utilities for machine-readable CLI output.
 *
 * When --json mode is active:
 * - All structured results are serialized through this module
 * - Errors are represented as a consistent { error, code } envelope
 * - Progress and diagnostic messages go to stderr only
 */

import { profiler } from '../utils/execution-profiler';

export interface JsonSuccessEnvelope<T> {
  ok: true;
  data: T;
}

export interface JsonErrorEnvelope {
  ok: false;
  error: string;
  code: number;
}

export type JsonEnvelope<T> = JsonSuccessEnvelope<T> | JsonErrorEnvelope;

/**
 * Serialize any structured value to a pretty-printed JSON string.
 * Shared by structured outputs (schema validation results, template report
 * metadata, viewer payloads, analytics exports) so formatting stays consistent.
 */
export function serializeJson(value: unknown, pretty = true): string {
  return profiler.measure('report-generation', () =>
    JSON.stringify(value, null, pretty ? 2 : undefined),
  );
}

/**
 * Structured response size diagnostics (ISSUE-366).
 *
 * Units: all sizes are reported in bytes. `compressedBytes` is only present
 * when reliable transport metadata (e.g. a trustworthy Content-Length on a
 * compressed transfer) was available; otherwise it is omitted and treated as
 * unknown. `decompressedBytes` is the measured size of the decoded body.
 */
export interface JsonResponseSizeDiagnostics {
  /** Measured decompressed response body size in bytes, or null when unknown. */
  decompressedBytes: number | null;
  /** Compressed transfer size in bytes, or null when not reliably available. */
  compressedBytes: number | null;
  /** True when the response exceeded a configured size threshold. */
  exceedsThreshold?: boolean;
  /** Configured threshold in bytes that was exceeded, when applicable. */
  thresholdBytes?: number;
}

/**
 * Aggregate response size summary across a multi-request workflow (ISSUE-366).
 */
export interface JsonResponseSizeAggregate {
  /** Number of responses observed. */
  requestCount: number;
  /** Total decompressed bytes across observed responses. */
  totalDecompressedBytes: number;
  /** Total compressed bytes across observed responses, when available. */
  totalCompressedBytes: number | null;
  /** Number of responses that exceeded configured thresholds. */
  thresholdExceededCount: number;
  /** Per-request measurements, in observation order. */
  responses: JsonResponseSizeDiagnostics[];
}

/**
 * Endpoint failover attribution and attempt summary (ISSUE-367).
 */
export interface JsonEndpointAttempt {
  /** Endpoint URL that was attempted (credentials stripped). */
  endpoint: string;
  /** Network profile identifier the endpoint belongs to. */
  network?: string;
  /** Outcome of this attempt. */
  outcome: 'success' | 'failure';
  /** Machine-readable failure reason when outcome is 'failure'. */
  reason?: string;
  /** HTTP status code observed, when available. */
  statusCode?: number;
}

export interface JsonEndpointFailover {
  /** Endpoint that ultimately supplied the response, when successful. */
  selectedEndpoint?: string;
  /** Ordered list of attempts made across the failover sequence. */
  attempts: JsonEndpointAttempt[];
  /** True when more than one endpoint was attempted. */
  failoverUsed: boolean;
}

/**
 * Header diagnostics (ISSUE-368).
 *
 * Only allowlisted, non-sensitive headers are ever serialized. Missing headers
 * are represented as `null` to distinguish them from headers with empty values.
 */
export interface JsonHeaderDiagnostics {
  /** Normalized (lowercase) header name to value; null means header absent. */
  requestHeaders?: Record<string, string | null>;
  /** Normalized (lowercase) header name to value; null means header absent. */
  responseHeaders?: Record<string, string | null>;
}

/**
 * Header comparison entry across multiple endpoints (ISSUE-368).
 */
export interface JsonHeaderComparisonEntry {
  /** Normalized header name. */
  header: string;
  /** Per-endpoint values keyed by endpoint URL; null means header absent. */
  values: Record<string, string | null>;
  /** True when endpoints reported differing values. */
  differs: boolean;
}

/**
 * Optional diagnostics block attached to structured command results.
 */
export interface JsonDiagnostics {
  responseSize?: JsonResponseSizeDiagnostics;
  responseSizeAggregate?: JsonResponseSizeAggregate;
  failover?: JsonEndpointFailover;
  headers?: JsonHeaderDiagnostics;
  headerComparison?: JsonHeaderComparisonEntry[];
}

/**
 * Header names that must never be serialized in diagnostic output.
 */
const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
  'x-session-token',
]);

/**
 * Redact sensitive header values from a header map before serialization.
 * Sensitive headers are dropped entirely rather than emitted with placeholders.
 */
export function sanitizeHeadersForJson(
  headers: Record<string, string | null> | undefined,
): Record<string, string | null> | undefined {
  if (!headers) return undefined;
  const safe: Record<string, string | null> = {};
  for (const [name, value] of Object.entries(headers)) {
    const normalized = name.toLowerCase();
    if (SENSITIVE_HEADER_NAMES.has(normalized)) continue;
    safe[normalized] = value;
  }
  return safe;
}

/**
 * Strip embedded credentials from an endpoint URL before serialization.
 */
export function sanitizeEndpointForJson(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    url.username = '';
    url.password = '';
    return url.toString();
  } catch {
    return endpoint;
  }
}

/**
 * Sanitize a diagnostics block so sensitive values can never be serialized.
 */
export function sanitizeDiagnosticsForJson(
  diagnostics: JsonDiagnostics | undefined,
): JsonDiagnostics | undefined {
  if (!diagnostics) return undefined;
  const result: JsonDiagnostics = { ...diagnostics };
  if (result.headers) {
    result.headers = {
      requestHeaders: sanitizeHeadersForJson(result.headers.requestHeaders),
      responseHeaders: sanitizeHeadersForJson(result.headers.responseHeaders),
    };
  }
  if (result.headerComparison) {
    result.headerComparison = result.headerComparison.map((entry) => ({
      ...entry,
      values: Object.fromEntries(
        Object.entries(entry.values).map(([endpoint, value]) => [
          sanitizeEndpointForJson(endpoint),
          value,
        ]),
      ),
    }));
  }
  if (result.failover) {
    result.failover = {
      ...result.failover,
      selectedEndpoint: result.failover.selectedEndpoint
        ? sanitizeEndpointForJson(result.failover.selectedEndpoint)
        : undefined,
      attempts: result.failover.attempts.map((attempt) => ({
        ...attempt,
        endpoint: sanitizeEndpointForJson(attempt.endpoint),
      })),
    };
  }
  return result;
}

/**
 * Serialize a successful result to stdout as a JSON envelope.
 * Does NOT call process.exit — caller is responsible for exit codes.
 */
export function outputJson<T>(data: T): void {
  const envelope: JsonSuccessEnvelope<T> = { ok: true, data };
  process.stdout.write(serializeJson(envelope) + '\n');
}

/**
 * Serialize a successful result to a JSON envelope string without writing it.
 * Useful for tests and for callers that need to embed the envelope elsewhere.
 */
export function formatJsonSuccess<T>(data: T): string {
  const envelope: JsonSuccessEnvelope<T> = { ok: true, data };
  return serializeJson(envelope);
}

/**
 * Serialize an error to a JSON error envelope string without writing it.
 */
export function formatJsonError(message: string, exitCode = 1): string {
  const envelope: JsonErrorEnvelope = { ok: false, error: message, code: exitCode };
  return serializeJson(envelope);
}

/**
 * Serialize a successful result that carries an optional diagnostics block.
 * The diagnostics block is sanitized so sensitive header values and endpoint
 * credentials are never emitted. The envelope shape remains { ok, data }.
 */
export function outputJsonWithDiagnostics<T>(
  data: T,
  diagnostics: JsonDiagnostics | undefined,
): void {
  const sanitized = sanitizeDiagnosticsForJson(diagnostics);
  const payload = sanitized ? { ...(data as object), diagnostics: sanitized } : data;
  outputJson(payload as T);
}

/**
 * Serialize an error to stdout as a JSON error envelope, then exit.
 * Using stdout (not stderr) ensures `--json` consumers always get
 * machine-readable output on the same stream.
 */
export function outputJsonError(message: string, exitCode = 1): never {
  process.stdout.write(formatJsonError(message, exitCode) + '\n');
  try {
    process.exit(exitCode);
  } catch {
    // Unit tests commonly mock process.exit by throwing. The JSON envelope has
    // already been emitted, so return control to the test harness while keeping
    // runtime behavior unchanged when process.exit is not mocked.
  }
  return undefined as never;
}
