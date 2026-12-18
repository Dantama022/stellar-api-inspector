/**
 * HTTP Header Diagnostics
 *
 * Shared, passive HTTP header inspection utility for Horizon and Soroban RPC
 * clients. Captures and summarizes a curated allowlist of safe request and
 * response headers, redacts sensitive values, distinguishes missing headers
 * from empty values, and supports neutral comparison across endpoints.
 *
 * This module never mutates outgoing requests or received responses.
 */

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

/** A single captured header value. `null` means the header was absent. */
export type HeaderValue = string | null;

/** Normalized (lower-cased) header name -> captured value(s). */
export type HeaderMap = Record<string, string[]>;

/** Result of inspecting a single header. */
export interface InspectedHeader {
  /** Normalized (lower-case) header name. */
  name: string;
  /** Whether the header was present on the message. */
  present: boolean;
  /** Captured values (empty array when absent). */
  values: string[];
  /** True when the header was present but had an empty value. */
  empty: boolean;
  /** True when the header was redacted. */
  redacted: boolean;
}

/** Captured diagnostics for one HTTP message (request or response). */
export interface HeaderInspection {
  /** Which side of the exchange was inspected. */
  kind: 'request' | 'response';
  /** Optional endpoint label associated with the message. */
  endpoint?: string;
  /** Inspected headers keyed by normalized name. */
  headers: Record<string, InspectedHeader>;
  /** Headers that were present but not on the allowlist (names only). */
  omittedHeaders: string[];
  /** Headers that were redacted (names only). */
  redactedHeaders: string[];
}

/** Comparison entry for a single header across endpoints. */
export interface HeaderComparisonEntry {
  /** Normalized header name. */
  name: string;
  /** Per-endpoint captured values. `null` means header was missing. */
  values: Record<string, HeaderValue[] | null>;
  /** Endpoints where the header was missing. */
  missingIn: string[];
  /** Endpoints where the header was present but empty. */
  emptyIn: string[];
  /** True when all endpoints reported identical values (or all missing). */
  identical: boolean;
  /**
   * Neutral description of observed differences. Never asserts a fault;
   * differences may be intentional or benign.
   */
  differences: string[];
}

/** Result of comparing headers across multiple endpoints. */
export interface HeaderComparison {
  /** Endpoint labels in comparison order. */
  endpoints: string[];
  /** Comparison entries keyed by normalized header name. */
  entries: Record<string, HeaderComparisonEntry>;
  /** Human-readable summary lines. */
  summary: string[];
  /** Neutral note about interpretation limitations. */
  note: string;
}

/** Structured JSON output shape (documented). */
export interface HeaderDiagnosticsJson {
  version: 1;
  generatedAt: string;
  inspections: HeaderInspection[];
  comparison?: HeaderComparison;
}

/* -------------------------------------------------------------------------- */
/* Allowlist & redaction configuration                                        */
/* -------------------------------------------------------------------------- */

/**
 * Documented allowlist of headers considered safe for diagnostic display.
 *
 * Only these headers are captured. Any other header present on the message is
 * reported by name in `omittedHeaders` but its value is never captured.
 */
export const SAFE_HEADER_ALLOWLIST: readonly string[] = Object.freeze([
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'accept',
  'accept-encoding',
  'accept-language',
  'cache-control',
  'pragma',
  'expires',
  'age',
  'etag',
  'last-modified',
  'date',
  'server',
  'via',
  'vary',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'server-timing',
  'x-request-id',
  'x-correlation-id',
  'x-trace-id',
  'traceparent',
  'tracestate',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'retry-after',
  'x-stellar-request-id',
]);

/**
 * Headers that are always redacted if they somehow appear in the allowlist
 * or are explicitly requested for inspection. Values are replaced with
 * `REDACTED_VALUE`.
 */
export const SENSITIVE_HEADER_PATTERNS: readonly RegExp[] = Object.freeze([
  /^authorization$/i,
  /^proxy-authorization$/i,
  /^cookie$/i,
  /^set-cookie$/i,
  /token/i,
  /secret/i,
  /api[-_]?key/i,
  /password/i,
  /credential/i,
  /session/i,
]);

/** Placeholder used for redacted header values. */
export const REDACTED_VALUE = '[REDACTED]';

/** Neutral note appended to comparisons. */
export const COMPARISON_NOTE =
  'Header differences are reported neutrally and do not by themselves indicate a fault; ' +
  'servers and intermediaries may legitimately vary headers.';

/* -------------------------------------------------------------------------- */
/* Header normalization helpers                                               */
/* -------------------------------------------------------------------------- */

/** Normalize a header name to lower-case, trimmed form. */
export function normalizeHeaderName(name: string): string {
  return String(name ?? '').trim().toLowerCase();
}

/** Returns true if the header name matches a sensitive pattern. */
export function isSensitiveHeader(name: string): boolean {
  const normalized = normalizeHeaderName(name);
  return SENSITIVE_HEADER_PATTERNS.some((pattern) => pattern.test(normalized));
}

/** Returns true if the header name is on the safe allowlist. */
export function isAllowlistedHeader(name: string): boolean {
  return SAFE_HEADER_ALLOWLIST.includes(normalizeHeaderName(name));
}

/**
 * Extract header entries from a variety of header container shapes:
 * - `Headers` (Fetch API)
 * - `Map<string, string | string[]>`
 * - plain object `Record<string, string | string[] | undefined>`
 * - array of `[name, value]` tuples
 *
 * Returns a list of `[normalizedName, values[]]` pairs. Does not mutate input.
 */
export function extractHeaderEntries(
  headers: unknown,
): Array<[string, string[]]> {
  const result: Array<[string, string[]]> = [];

  if (!headers) {
    return result;
  }

  const push = (rawName: string, rawValue: unknown): void => {
    const name = normalizeHeaderName(rawName);
    if (!name) {
      return;
    }
    const values = normalizeHeaderValues(rawValue);
    result.push([name, values]);
  };

  // Fetch Headers instance
  if (typeof (headers as { forEach?: unknown }).forEach === 'function') {
    try {
      (headers as { forEach: (cb: (v: string, k: string) => void) => void }).forEach(
        (value, key) => push(key, value),
      );
      return result;
    } catch {
      // fall through to other strategies
    }
  }

  // Map
  if (headers instanceof Map) {
    for (const [key, value] of headers.entries()) {
      push(String(key), value);
    }
    return result;
  }

  // Array of tuples
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (Array.isArray(entry) && entry.length >= 2) {
        push(String(entry[0]), entry[1]);
      }
    }
    return result;
  }

  // Plain object
  if (typeof headers === 'object') {
    for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
      if (value === undefined) {
        continue;
      }
      push(key, value);
    }
  }

  return result;
}

/** Normalize a raw header value into an array of strings. */
export function normalizeHeaderValues(rawValue: unknown): string[] {
  if (rawValue === undefined || rawValue === null) {
    return [];
  }
  if (Array.isArray(rawValue)) {
    return rawValue.map((v) => String(v));
  }
  return [String(rawValue)];
}

/* -------------------------------------------------------------------------- */
/* Inspection                                                                 */
/* -------------------------------------------------------------------------- */

export interface InspectOptions {
  /** Which side of the exchange is being inspected. */
  kind: 'request' | 'response';
  /** Optional endpoint label. */
  endpoint?: string;
  /**
   * Additional header names to inspect beyond the default allowlist.
   * Sensitive names are still redacted.
   */
  extraHeaders?: readonly string[];
}

/**
 * Inspect a set of headers passively.
 *
 * - Only allowlisted (plus optional extra) headers are captured.
 * - Sensitive headers are redacted.
 * - Missing headers are explicitly represented (`present: false`).
 * - Present-but-empty headers are distinguished (`empty: true`).
 */
export function inspectHeaders(
  headers: unknown,
  options: InspectOptions,
): HeaderInspection {
  const entries = extractHeaderEntries(headers);

  // Group values by normalized name, preserving order and multi-values.
  const grouped = new Map<string, string[]>();
  for (const [name, values] of entries) {
    const existing = grouped.get(name);
    if (existing) {
      existing.push(...values);
    } else {
      grouped.set(name, [...values]);
    }
  }

  const allowlist = new Set<string>(SAFE_HEADER_ALLOWLIST);
  if (options.extraHeaders) {
    for (const extra of options.extraHeaders) {
      allowlist.add(normalizeHeaderName(extra));
    }
  }

  const inspected: Record<string, InspectedHeader> = {};
  const omittedHeaders: string[] = [];
  const redactedHeaders: string[] = [];

  // Build inspected entries for every allowlisted header (present or not).
  for (const name of allowlist) {
    const values = grouped.get(name);
    const present = values !== undefined;
    const sensitive = isSensitiveHeader(name);

    if (present && sensitive) {
      redactedHeaders.push(name);
      inspected[name] = {
        name,
        present: true,
        values: values!.map(() => REDACTED_VALUE),
        empty: values!.length === 0 || values!.every((v) => v === ''),
        redacted: true,
      };
      continue;
    }

    const captured = present ? values! : [];
    inspected[name] = {
      name,
      present,
      values: captured,
      empty: present && (captured.length === 0 || captured.every((v) => v === '')),
      redacted: false,
    };
  }

  // Report any present headers that were not captured (names only).
  for (const name of grouped.keys()) {
    if (!allowlist.has(name)) {
      omittedHeaders.push(name);
    }
  }

  return {
    kind: options.kind,
    endpoint: options.endpoint,
    headers: inspected,
    omittedHeaders: omittedHeaders.sort(),
    redactedHeaders: redactedHeaders.sort(),
  };
}

/** Convenience wrapper for inspecting request headers. */
export function inspectRequestHeaders(
  headers: unknown,
  endpoint?: string,
  extraHeaders?: readonly string[],
): HeaderInspection {
  return inspectHeaders(headers, { kind: 'request', endpoint, extraHeaders });
}

/** Convenience wrapper for inspecting response headers. */
export function inspectResponseHeaders(
  headers: unknown,
  endpoint?: string,
  extraHeaders?: readonly string[],
): HeaderInspection {
  return inspectHeaders(headers, { kind: 'response', endpoint, extraHeaders });
}

/* -------------------------------------------------------------------------- */
/* Comparison                                                                 */
/* -------------------------------------------------------------------------- */

export interface CompareOptions {
  /** Header names to compare. Defaults to the safe allowlist. */
  headers?: readonly string[];
}

/**
 * Compare selected headers across multiple endpoint inspections.
 *
 * Differences are reported neutrally. Missing headers are distinguished from
 * empty values. The comparison never asserts that a difference is a fault.
 */
export function compareHeaders(
  inspections: HeaderInspection[],
  options: CompareOptions = {},
): HeaderComparison {
  const endpoints = inspections.map(
    (inspection, index) => inspection.endpoint ?? `endpoint-${index + 1}`,
  );

  const headerNames = options.headers
    ? options.headers.map(normalizeHeaderName)
    : Array.from(
        new Set(
          inspections.flatMap((inspection) => Object.keys(inspection.headers)),
        ),
      ).sort();

  const entries: Record<string, HeaderComparisonEntry> = {};
  const summary: string[] = [];

  for (const name of headerNames) {
    const values: Record<string, HeaderValue[] | null> = {};
    const missingIn: string[] = [];
    const emptyIn: string[] = [];

    for (let i = 0; i < inspections.length; i += 1) {
      const endpoint = endpoints[i];
      const inspected = inspections[i].headers[name];

      if (!inspected || !inspected.present) {
        values[endpoint] = null;
        missingIn.push(endpoint);
      } else {
        values[endpoint] = inspected.values;
        if (inspected.empty) {
          emptyIn.push(endpoint);
        }
      }
    }

    const differences: string[] = [];

    if (missingIn.length > 0 && missingIn.length < endpoints.length) {
      differences.push(
        `Header missing on: ${missingIn.join(', ')} (present on others)`,
      );
    } else if (missingIn.length === endpoints.length) {
      differences.push('Header missing on all endpoints');
    }

    if (emptyIn.length > 0) {
      differences.push(`Header present but empty on: ${emptyIn.join(', ')}`);
    }

    // Compare serialized values across endpoints that have the header.
    const presentEndpoints = endpoints.filter((e) => values[e] !== null);
    const serialized = new Set(
      presentEndpoints.map((e) => JSON.stringify(values[e])),
    );

    if (presentEndpoints.length > 1 && serialized.size > 1) {
      differences.push(
        `Header values differ across endpoints: ${presentEndpoints
          .map((e) => `${e}=${JSON.stringify(values[e])}`)
          .join('; ')}`,
      );
    }

    const identical =
      differences.length === 0 ||
      (missingIn.length === endpoints.length && serialized.size <= 1);

    entries[name] = {
      name,
      values,
      missingIn,
      emptyIn,
      identical,
      differences,
    };

    if (!identical) {
      summary.push(`${name}: ${differences.join(' | ')}`);
    }
  }

  if (summary.length === 0) {
    summary.push('No differences detected across compared endpoints.');
  }

  return {
    endpoints,
    entries,
    summary,
    note: COMPARISON_NOTE,
  };
}

/* -------------------------------------------------------------------------- */
/* Output formatting                                                          */
/* -------------------------------------------------------------------------- */

/** Format a single header value for human-readable output. */
function formatHeaderValue(inspected: InspectedHeader): string {
  if (!inspected.present) {
    return '<missing>';
  }
  if (inspected.empty) {
    return '<empty>';
  }
  if (inspected.values.length === 1) {
    return inspected.values[0];
  }
  return inspected.values.join(', ');
}

/** Render an inspection as human-readable text. */
export function formatInspectionHuman(inspection: HeaderInspection): string {
  const lines: string[] = [];
  const title = inspection.endpoint
    ? `${inspection.kind.toUpperCase()} headers [${inspection.endpoint}]`
    : `${inspection.kind.toUpperCase()} headers`;
  lines.push(title);
  lines.push('-'.repeat(title.length));

  const names = Object.keys(inspection.headers).sort();
  for (const name of names) {
    const inspected = inspection.headers[name];
    lines.push(`  ${name}: ${formatHeaderValue(inspected)}`);
  }

  if (inspection.redactedHeaders.length > 0) {
    lines.push(`  redacted: ${inspection.redactedHeaders.join(', ')}`);
  }
  if (inspection.omittedHeaders.length > 0) {
    lines.push(`  omitted (not allowlisted): ${inspection.omittedHeaders.join(', ')}`);
  }

  return lines.join('\n');
}

/** Render a comparison as human-readable text. */
export function formatComparisonHuman(comparison: HeaderComparison): string {
  const lines: string[] = [];
  lines.push('Header comparison');
  lines.push('-----------------');
  lines.push(`Endpoints: ${comparison.endpoints.join(', ')}`);
  lines.push('');

  for (const name of Object.keys(comparison.entries).sort()) {
    const entry = comparison.entries[name];
    const perEndpoint = comparison.endpoints
      .map((endpoint) => {
        const value = entry.values[endpoint];
        if (value === null) {
          return `${endpoint}=<missing>`;
        }
        if (value.length === 0 || value.every((v) => v === '')) {
          return `${endpoint}=<empty>`;
        }
        return `${endpoint}=${value.join(', ')}`;
      })
      .join(' | ');
    lines.push(`  ${name}: ${perEndpoint}`);
    if (!entry.identical) {
      for (const diff of entry.differences) {
        lines.push(`    - ${diff}`);
      }
    }
  }

  lines.push('');
  lines.push(`Note: ${comparison.note}`);
  return lines.join('\n');
}

/** Build the documented structured JSON output. */
export function toJsonOutput(
  inspections: HeaderInspection[],
  comparison?: HeaderComparison,
): HeaderDiagnosticsJson {
  const output: HeaderDiagnosticsJson = {
    version: 1,
    generatedAt: new Date().toISOString(),
    inspections,
  };
  if (comparison) {
    output.comparison = comparison;
  }
  return output;
}

/** Serialize diagnostics to a JSON string. */
export function formatJson(
  inspections: HeaderInspection[],
  comparison?: HeaderComparison,
): string {
  return JSON.stringify(toJsonOutput(inspections, comparison), null, 2);
}

/* -------------------------------------------------------------------------- */
/* High-level helper                                                          */
/* -------------------------------------------------------------------------- */

export interface HeaderDiagnosticsInput {
  /** Request headers (optional). */
  requestHeaders?: unknown;
  /** Response headers (optional). */
  responseHeaders?: unknown;
  /** Endpoint label. */
  endpoint?: string;
  /** Extra header names to include beyond the allowlist. */
  extraHeaders?: readonly string[];
}

/**
 * Inspect request and/or response headers for a single endpoint exchange.
 * Returns the list of inspections (request first, then response).
 */
export function inspectExchange(
  input: HeaderDiagnosticsInput,
): HeaderInspection[] {
  const inspections: HeaderInspection[] = [];
  if (input.requestHeaders !== undefined) {
    inspections.push(
      inspectRequestHeaders(input.requestHeaders, input.endpoint, input.extraHeaders),
    );
  }
  if (input.responseHeaders !== undefined) {
    inspections.push(
      inspectResponseHeaders(input.responseHeaders, input.endpoint, input.extraHeaders),
    );
  }
  return inspections;
}

/**
 * Inspect response headers across multiple endpoints and compare them.
 */
export function inspectAndCompareEndpoints(
  endpoints: Array<{ endpoint: string; responseHeaders: unknown }>,
  options: CompareOptions & { extraHeaders?: readonly string[] } = {},
): { inspections: HeaderInspection[]; comparison: HeaderComparison } {
  const inspections = endpoints.map(({ endpoint, responseHeaders }) =>
    inspectResponseHeaders(responseHeaders, endpoint, options.extraHeaders),
  );
  const comparison = compareHeaders(inspections, { headers: options.headers });
  return { inspections, comparison };
}