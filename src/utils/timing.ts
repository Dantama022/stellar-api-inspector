export interface TimingBreakdown {
  accountFetchMs: number;
  buildMs: number;
  submissionMs: number;
  responseProcessingMs: number;
  totalMs: number;
}

export function createTimingBreakdown(
  accountFetchMs: number,
  buildMs: number,
  submissionMs: number,
  responseProcessingMs: number,
): TimingBreakdown {
  return {
    accountFetchMs,
    buildMs,
    submissionMs,
    responseProcessingMs,
    totalMs: accountFetchMs + buildMs + submissionMs + responseProcessingMs,
  };
}

export function now(): number {
  return Date.now();
}

export function elapsed(start: number): number {
  return Date.now() - start;
}

/**
 * Response size measurement for a single HTTP request.
 *
 * Units:
 * - `transferBytes`: bytes received on the wire (compressed size when the
 *   transport reliably reports it, otherwise the raw body size). `undefined`
 *   when no reliable measurement is available.
 * - `bodyBytes`: decompressed response body size in bytes. `undefined` when
 *   the body size could not be determined (e.g. streaming responses that were
 *   not fully buffered).
 * - `compressed`: `true` only when the transport reliably indicated a
 *   compressed transfer encoding; `false` when reliably uncompressed;
 *   `undefined` when unknown.
 */
export interface ResponseSizeMeasurement {
  transferBytes?: number;
  bodyBytes?: number;
  compressed?: boolean;
}

/**
 * Endpoint attribution for a request, including failover attempts.
 */
export interface EndpointAttribution {
  /** Endpoint that ultimately supplied the response, if any. */
  endpoint?: string;
  /** Network identity the endpoint was validated against, if known. */
  network?: string;
  /** Ordered list of endpoints attempted before a response was obtained. */
  attemptedEndpoints?: string[];
  /** Number of failover attempts performed (0 when the primary succeeded). */
  failoverAttempts?: number;
}

/**
 * Per-request diagnostic record combining timing, response size, and
 * endpoint attribution. All new fields are optional so existing consumers
 * of timing data are unaffected.
 */
export interface RequestDiagnostics {
  label?: string;
  timingMs?: number;
  responseSize?: ResponseSizeMeasurement;
  endpoint?: EndpointAttribution;
}

/**
 * Aggregate response size totals across multiple requests in a workflow.
 */
export interface AggregateResponseSize {
  /** Number of requests that contributed a measurement. */
  requestCount: number;
  /** Sum of known transfer sizes in bytes. */
  totalTransferBytes: number;
  /** Sum of known decompressed body sizes in bytes. */
  totalBodyBytes: number;
  /** Number of requests with a known transfer size. */
  transferMeasuredCount: number;
  /** Number of requests with a known body size. */
  bodyMeasuredCount: number;
  /** Number of requests whose size could not be determined. */
  unknownCount: number;
  /** Largest single response body size observed, if any. */
  largestBodyBytes?: number;
  /** Label of the request with the largest body size, if known. */
  largestRequestLabel?: string;
}

export function createResponseSizeMeasurement(
  transferBytes?: number,
  bodyBytes?: number,
  compressed?: boolean,
): ResponseSizeMeasurement {
  return {
    transferBytes: normalizeByteCount(transferBytes),
    bodyBytes: normalizeByteCount(bodyBytes),
    compressed,
  };
}

export function createEndpointAttribution(
  endpoint?: string,
  network?: string,
  attemptedEndpoints?: string[],
  failoverAttempts?: number,
): EndpointAttribution {
  return {
    endpoint,
    network,
    attemptedEndpoints: attemptedEndpoints ? [...attemptedEndpoints] : undefined,
    failoverAttempts,
  };
}

export function createRequestDiagnostics(
  label?: string,
  timingMs?: number,
  responseSize?: ResponseSizeMeasurement,
  endpoint?: EndpointAttribution,
): RequestDiagnostics {
  return {
    label,
    timingMs,
    responseSize,
    endpoint,
  };
}

/**
 * Aggregate response size measurements across a set of request diagnostics.
 * Missing or unavailable measurements are counted as unknown rather than
 * fabricated as zero.
 */
export function aggregateResponseSizes(
  requests: RequestDiagnostics[],
): AggregateResponseSize {
  let requestCount = 0;
  let totalTransferBytes = 0;
  let totalBodyBytes = 0;
  let transferMeasuredCount = 0;
  let bodyMeasuredCount = 0;
  let unknownCount = 0;
  let largestBodyBytes: number | undefined;
  let largestRequestLabel: string | undefined;

  for (const request of requests) {
    requestCount += 1;
    const size = request.responseSize;
    const transfer = normalizeByteCount(size?.transferBytes);
    const body = normalizeByteCount(size?.bodyBytes);

    if (transfer !== undefined) {
      totalTransferBytes += transfer;
      transferMeasuredCount += 1;
    }
    if (body !== undefined) {
      totalBodyBytes += body;
      bodyMeasuredCount += 1;
      if (largestBodyBytes === undefined || body > largestBodyBytes) {
        largestBodyBytes = body;
        largestRequestLabel = request.label;
      }
    }
    if (transfer === undefined && body === undefined) {
      unknownCount += 1;
    }
  }

  return {
    requestCount,
    totalTransferBytes,
    totalBodyBytes,
    transferMeasuredCount,
    bodyMeasuredCount,
    unknownCount,
    largestBodyBytes,
    largestRequestLabel,
  };
}

/**
 * Normalize a byte count, treating negative, non-finite, or non-numeric
 * values as unknown (`undefined`).
 */
export function normalizeByteCount(value: number | undefined): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.floor(value);
}

/**
 * Format a byte count for human-readable output.
 */
export function formatBytes(bytes: number | undefined): string {
  const normalized = normalizeByteCount(bytes);
  if (normalized === undefined) {
    return 'unknown';
  }
  if (normalized < 1024) {
    return `${normalized} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = normalized / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(2)} ${units[unitIndex]}`;
}

/**
 * Threshold configuration for identifying unusually large responses.
 */
export interface ResponseSizeThresholds {
  /** Warn when a single response body exceeds this many bytes. */
  warningBytes?: number;
  /** Warn when aggregate body size across a workflow exceeds this many bytes. */
  aggregateWarningBytes?: number;
}

export interface ResponseSizeWarning {
  kind: 'single' | 'aggregate';
  label?: string;
  bytes: number;
  thresholdBytes: number;
  message: string;
}

/**
 * Evaluate response size measurements against configured thresholds.
 * Returns warnings without modifying any measurement or inspection data.
 */
export function evaluateResponseSizeThresholds(
  requests: RequestDiagnostics[],
  thresholds: ResponseSizeThresholds,
): ResponseSizeWarning[] {
  const warnings: ResponseSizeWarning[] = [];
  const singleThreshold = normalizeByteCount(thresholds.warningBytes);
  const aggregateThreshold = normalizeByteCount(thresholds.aggregateWarningBytes);

  if (singleThreshold !== undefined) {
    for (const request of requests) {
      const body = normalizeByteCount(request.responseSize?.bodyBytes);
      if (body !== undefined && body > singleThreshold) {
        warnings.push({
          kind: 'single',
          label: request.label,
          bytes: body,
          thresholdBytes: singleThreshold,
          message: `Response${request.label ? ` "${request.label}"` : ''} size ${formatBytes(body)} exceeds warning threshold ${formatBytes(singleThreshold)}`,
        });
      }
    }
  }

  if (aggregateThreshold !== undefined) {
    const aggregate = aggregateResponseSizes(requests);
    if (aggregate.totalBodyBytes > aggregateThreshold) {
      warnings.push({
        kind: 'aggregate',
        bytes: aggregate.totalBodyBytes,
        thresholdBytes: aggregateThreshold,
        message: `Aggregate response size ${formatBytes(aggregate.totalBodyBytes)} across ${aggregate.requestCount} request(s) exceeds warning threshold ${formatBytes(aggregateThreshold)}`,
      });
    }
  }

  return warnings;
}

/**
 * Extended profiling output combining existing timing breakdown with
 * optional response size and endpoint attribution diagnostics.
 */
export interface ProfilingOutput extends TimingBreakdown {
  requests?: RequestDiagnostics[];
  aggregateResponseSize?: AggregateResponseSize;
  responseSizeWarnings?: ResponseSizeWarning[];
}

export function createProfilingOutput(
  timing: TimingBreakdown,
  requests?: RequestDiagnostics[],
  thresholds?: ResponseSizeThresholds,
): ProfilingOutput {
  const output: ProfilingOutput = { ...timing };
  if (requests && requests.length > 0) {
    output.requests = requests;
    output.aggregateResponseSize = aggregateResponseSizes(requests);
    if (thresholds) {
      output.responseSizeWarnings = evaluateResponseSizeThresholds(requests, thresholds);
    }
  }
  return output;
}