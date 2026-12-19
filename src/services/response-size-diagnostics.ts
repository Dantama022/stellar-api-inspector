/**
 * Shared HTTP response size diagnostics utility.
 *
 * This module provides stream-aware measurement of HTTP response body sizes
 * for Horizon and Soroban RPC operations. It is designed to:
 *
 *  - Measure received response body bytes without buffering or retaining the
 *    full response body (measurement is done by observing chunks as they pass
 *    through, never by collecting them).
 *  - Distinguish compressed transfer size from decompressed body size only when
 *    reliable transport metadata (e.g. `content-length` / `content-encoding`)
 *    is available. When metadata is missing or unreliable, the corresponding
 *    size is reported as `unknown` rather than fabricated.
 *  - Record per-request measurements and aggregate them across multi-request
 *    inspection workflows.
 *  - Flag unusually large responses using configurable thresholds, emitting
 *    diagnostic warnings without modifying or truncating the response data.
 *  - Integrate with existing execution profiling output.
 *  - Never retain payload contents or credentials.
 *
 * Measurement units
 * -----------------
 * All sizes are reported in **bytes** (non-negative integers). Sizes that could
 * not be reliably determined are represented as `null` in structured output and
 * as `"unknown"` in human-readable output.
 *
 * Threshold behavior
 * ------------------
 * Thresholds are expressed in bytes. A response is flagged as unusually large
 * when its measured (or, if unavailable, its declared) size is greater than or
 * equal to the configured threshold. Thresholds only produce warnings; they
 * never alter, truncate, or reject response data.
 *
 * Transport limitations
 * ---------------------
 * - `content-length` describes the *encoded* (transfer) body length. It is only
 *   trustworthy when the response is not chunked and no transfer-level
 *   transformations (e.g. transparent decompression by the runtime) have
 *   occurred. When `transfer-encoding: chunked` is present, the declared length
 *   is treated as unreliable.
 * - `content-encoding` (e.g. `gzip`, `br`) indicates the body was compressed on
 *   the wire. The compressed transfer size can only be reliably known from a
 *   trustworthy `content-length`; otherwise it is `unknown`.
 * - The decompressed body size is measured from the bytes actually delivered to
 *   the consumer after any transport-level decompression. If the runtime does
 *   not expose decompressed bytes (e.g. the body is never consumed), the
 *   decompressed size is `unknown`.
 * - Streaming/chunked responses are measured incrementally as chunks are read;
 *   no full-body buffering is performed.
 */

/** A size value in bytes, or `null` when unknown/unavailable. */
export type ByteSize = number | null;

/**
 * Structured per-request response size record.
 *
 * JSON field shape:
 * ```json
 * {
 *   "requestId": "string",
 *   "operation": "horizon.getTransactions",
 *   "url": "https://horizon.example/transactions?limit=200",
 *   "status": 200,
 *   "transferBytes": 12345,        // compressed/encoded size, or null
 *   "decompressedBytes": 45678,    // decoded body size, or null
 *   "declaredContentLength": 12345,// raw content-length header, or null
 *   "contentEncoding": "gzip",     // raw content-encoding header, or null
 *   "chunked": false,              // true when transfer-encoding: chunked
 *   "sizeKnown": true,             // true when at least one size is known
 *   "exceedsThreshold": false,     // true when a threshold was exceeded
 *   "thresholdBytes": 1048576,     // threshold applied, or null
 *   "warnings": ["..."],           // diagnostic warnings (no payload data)
 *   "durationMs": 42               // optional request duration, or null
 * }
 * ```
 */
export interface ResponseSizeRecord {
  requestId: string;
  operation: string;
  url: string;
  status: number | null;
  transferBytes: ByteSize;
  decompressedBytes: ByteSize;
  declaredContentLength: ByteSize;
  contentEncoding: string | null;
  chunked: boolean;
  sizeKnown: boolean;
  exceedsThreshold: boolean;
  thresholdBytes: ByteSize;
  warnings: string[];
  durationMs: number | null;
}

/**
 * Structured aggregate summary across multiple requests.
 *
 * JSON field shape:
 * ```json
 * {
 *   "requestCount": 5,
 *   "measuredCount": 4,
 *   "unknownCount": 1,
 *   "totalTransferBytes": 50000,
 *   "totalDecompressedBytes": 120000,
 *   "maxTransferBytes": 20000,
 *   "maxDecompressedBytes": 60000,
 *   "thresholdBytes": 1048576,
 *   "exceededCount": 0,
 *   "warnings": ["..."],
 *   "records": [ /* ResponseSizeRecord[] *\/ ]
 * }
 * ```
 */
export interface ResponseSizeAggregate {
  requestCount: number;
  measuredCount: number;
  unknownCount: number;
  totalTransferBytes: ByteSize;
  totalDecompressedBytes: ByteSize;
  maxTransferBytes: ByteSize;
  maxDecompressedBytes: ByteSize;
  thresholdBytes: ByteSize;
  exceededCount: number;
  warnings: string[];
  records: ResponseSizeRecord[];
}

/** Configuration for response size diagnostics. */
export interface ResponseSizeDiagnosticsOptions {
  /**
   * Threshold in bytes above which a response is flagged as unusually large.
   * Defaults to 1 MiB. Set to `null` to disable threshold warnings.
   */
  largeResponseThresholdBytes?: number | null;
  /**
   * Optional per-operation threshold overrides (bytes). Falls back to
   * `largeResponseThresholdBytes`.
   */
  operationThresholds?: Record<string, number>;
  /** Whether to collect per-request records. Defaults to `true`. */
  collectRecords?: boolean;
  /** Optional clock function for deterministic testing. */
  now?: () => number;
}

/** Default large-response threshold: 1 MiB. */
export const DEFAULT_LARGE_RESPONSE_THRESHOLD_BYTES = 1024 * 1024;

/** Minimal shape of an HTTP response we need for measurement. */
export interface MeasurableResponse {
  status?: number;
  headers?: Headers | Record<string, string | string[] | undefined>;
  body?: ReadableStream<Uint8Array> | NodeJS.ReadableStream | null;
}

/** Minimal shape of a request descriptor. */
export interface MeasurableRequest {
  requestId?: string;
  operation: string;
  url: string;
}

/**
 * A live measurement handle for a single response. Call `finish()` once the
 * response body has been fully consumed (or abandoned) to obtain the record.
 */
export interface ResponseSizeMeasurement {
  readonly requestId: string;
  /** Incrementally observed decompressed byte count so far. */
  readonly bytesObserved: number;
  /** Finalize measurement and produce a record. Safe to call once. */
  finish(): ResponseSizeRecord;
}

function isHeadersLike(
  headers: Headers | Record<string, string | string[] | undefined> | undefined,
): headers is Headers {
  return (
    !!headers &&
    typeof (headers as Headers).get === "function"
  );
}

function getHeader(
  headers: Headers | Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | null {
  if (!headers) return null;
  if (isHeadersLike(headers)) {
    const value = headers.get(name);
    return value === null || value === undefined ? null : String(value);
  }
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      const raw = headers[key];
      if (Array.isArray(raw)) {
        return raw.length > 0 ? String(raw[0]) : null;
      }
      return raw === undefined || raw === null ? null : String(raw);
    }
  }
  return null;
}

function parseContentLength(value: string | null): ByteSize {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  // Multiple comma-separated values or non-numeric values are unreliable.
  if (trimmed.includes(",")) return null;
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

function isChunkedEncoding(value: string | null): boolean {
  if (!value) return false;
  return value
    .toLowerCase()
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "chunked");
}

function normalizeContentEncoding(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "" || trimmed === "identity") return null;
  return trimmed;
}

/**
 * Shared HTTP response size diagnostics collector.
 *
 * Usage:
 * ```ts
 * const diagnostics = new ResponseSizeDiagnostics({ largeResponseThresholdBytes: 512 * 1024 });
 * const measurement = diagnostics.begin({ operation: "horizon.getLedgers", url });
 * // ... consume response body, optionally passing chunks through observeChunk ...
 * const record = measurement.finish();
 * const summary = diagnostics.aggregate();
 * ```
 */
export class ResponseSizeDiagnostics {
  private readonly thresholdBytes: ByteSize;
  private readonly operationThresholds: Record<string, number>;
  private readonly collectRecords: boolean;
  private readonly now: () => number;
  private readonly records: ResponseSizeRecord[] = [];
  private readonly aggregateWarnings: string[] = [];
  private sequence = 0;

  constructor(options: ResponseSizeDiagnosticsOptions = {}) {
    this.thresholdBytes =
      options.largeResponseThresholdBytes === undefined
        ? DEFAULT_LARGE_RESPONSE_THRESHOLD_BYTES
        : options.largeResponseThresholdBytes;
    this.operationThresholds = options.operationThresholds ?? {};
    this.collectRecords = options.collectRecords ?? true;
    this.now = options.now ?? (() => Date.now());
  }

  /** Resolve the effective threshold for an operation. */
  public thresholdFor(operation: string): ByteSize {
    if (Object.prototype.hasOwnProperty.call(this.operationThresholds, operation)) {
      const override = this.operationThresholds[operation];
      if (typeof override === "number" && Number.isFinite(override) && override >= 0) {
        return override;
      }
    }
    return this.thresholdBytes;
  }

  /**
   * Begin measuring a response. This inspects only response metadata and does
   * not read or buffer the body. Call `observeChunk` for each chunk delivered
   * to the consumer, then `finish()`.
   */
  public begin(
    request: MeasurableRequest,
    response?: MeasurableResponse,
  ): ResponseSizeMeasurement {
    const requestId =
      request.requestId ?? `req-${++this.sequence}`;
    const startedAt = this.now();

    const headers = response?.headers;
    const rawContentLength = getHeader(headers, "content-length");
    const rawTransferEncoding = getHeader(headers, "transfer-encoding");
    const rawContentEncoding = getHeader(headers, "content-encoding");

    const chunked = isChunkedEncoding(rawTransferEncoding);
    const declaredContentLength = parseContentLength(rawContentLength);
    const contentEncoding = normalizeContentEncoding(rawContentEncoding);

    // A declared content-length is only trustworthy when the response is not
    // chunked. Otherwise it is unreliable and treated as unknown.
    const reliableDeclaredLength = chunked ? null : declaredContentLength;

    let bytesObserved = 0;
    let finished = false;

    const self = this;

    const measurement: ResponseSizeMeasurement = {
      requestId,
      get bytesObserved() {
        return bytesObserved;
      },
      finish(): ResponseSizeRecord {
        if (finished) {
          // Return the already-recorded result if available, otherwise build.
          const existing = self.records.find((r) => r.requestId === requestId);
          if (existing) return existing;
        }
        finished = true;

        const durationMs = Math.max(0, self.now() - startedAt);

        // Decompressed size: bytes actually delivered to the consumer.
        // If nothing was observed and the body was never consumed, we cannot
        // claim a known decompressed size unless the declared length is
        // reliable and no encoding was applied.
        let decompressedBytes: ByteSize;
        if (bytesObserved > 0) {
          decompressedBytes = bytesObserved;
        } else if (
          reliableDeclaredLength !== null &&
          contentEncoding === null
        ) {
          // Unencoded, non-chunked, reliable content-length, and the consumer
          // observed zero bytes (e.g. empty body or body not streamed through
          // observeChunk). Trust the declared length.
          decompressedBytes = reliableDeclaredLength;
        } else {
          decompressedBytes = null;
        }

        // Transfer (compressed/encoded) size: only reliably known from a
        // trustworthy content-length. When chunked or missing, it is unknown.
        let transferBytes: ByteSize;
        if (reliableDeclaredLength !== null) {
          transferBytes = reliableDeclaredLength;
        } else if (contentEncoding === null && bytesObserved > 0) {
          // No encoding and no reliable declared length: the observed bytes
          // are the transfer bytes as well.
          transferBytes = bytesObserved;
        } else {
          transferBytes = null;
        }

        const sizeKnown = transferBytes !== null || decompressedBytes !== null;

        const threshold = self.thresholdFor(request.operation);
        const warnings: string[] = [];

        // Determine the size used for threshold comparison. Prefer the largest
        // known size so unusually large responses are not missed.
        const comparableSizes = [transferBytes, decompressedBytes].filter(
          (v): v is number => v !== null,
        );
        const comparisonSize =
          comparableSizes.length > 0 ? Math.max(...comparableSizes) : null;

        let exceedsThreshold = false;
        if (threshold !== null && comparisonSize !== null) {
          if (comparisonSize >= threshold) {
            exceedsThreshold = true;
            warnings.push(
              `Response for ${request.operation} (${requestId}) is unusually large: ` +
                `${comparisonSize} bytes >= threshold ${threshold} bytes.`,
            );
          }
        }

        if (!sizeKnown) {
          warnings.push(
            `Response size for ${request.operation} (${requestId}) is unknown ` +
              `(missing or unreliable content-length and no observed body bytes).`,
          );
        }

        const record: ResponseSizeRecord = {
          requestId,
          operation: request.operation,
          url: request.url,
          status: response?.status ?? null,
          transferBytes,
          decompressedBytes,
          declaredContentLength,
          contentEncoding,
          chunked,
          sizeKnown,
          exceedsThreshold,
          thresholdBytes: threshold,
          warnings,
          durationMs,
        };

        if (self.collectRecords) {
          self.records.push(record);
        }
        for (const warning of warnings) {
          self.aggregateWarnings.push(warning);
        }

        return record;
      },
    };

    // Expose an internal observer via a symbol-free closure method.
    (measurement as ResponseSizeMeasurement & {
      observeChunk?: (chunk: Uint8Array | string | Buffer) => void;
    }).observeChunk = (chunk: Uint8Array | string | Buffer) => {
      if (finished) return;
      if (chunk == null) return;
      if (typeof chunk === "string") {
        bytesObserved += byteLengthOfString(chunk);
      } else if (typeof (chunk as Uint8Array).byteLength === "number") {
        bytesObserved += (chunk as Uint8Array).byteLength;
      }
    };

    return measurement;
  }

  /**
   * Observe a chunk of response body bytes for a measurement. This does not
   * retain the chunk; it only increments the byte counter.
   */
  public observeChunk(
    measurement: ResponseSizeMeasurement,
    chunk: Uint8Array | string | Buffer | null | undefined,
  ): void {
    if (chunk == null) return;
    const observer = (measurement as ResponseSizeMeasurement & {
      observeChunk?: (c: Uint8Array | string | Buffer) => void;
    }).observeChunk;
    if (observer) {
      observer(chunk);
    }
  }

  /**
   * Wrap a ReadableStream so that each chunk is measured as it passes through
   * to the consumer, without buffering. Returns a new stream that yields the
   * same chunks unchanged.
   */
  public wrapStream(
    measurement: ResponseSizeMeasurement,
    stream: ReadableStream<Uint8Array>,
  ): ReadableStream<Uint8Array> {
    const self = this;
    const reader = stream.getReader();
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          if (value) {
            self.observeChunk(measurement, value);
          }
          controller.enqueue(value);
        } catch (err) {
          controller.error(err);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
  }

  /**
   * Wrap a Node.js Readable stream so that each chunk is measured as it passes
   * through, without buffering. Returns the same stream instance (pass-through
   * observation) to preserve downstream behavior.
   */
  public observeNodeStream(
    measurement: ResponseSizeMeasurement,
    stream: NodeJS.ReadableStream,
  ): NodeJS.ReadableStream {
    const self = this;
    stream.on("data", (chunk: Uint8Array | string | Buffer) => {
      self.observeChunk(measurement, chunk);
    });
    return stream;
  }

  /** Return all collected per-request records (a shallow copy). */
  public getRecords(): ResponseSizeRecord[] {
    return this.records.slice();
  }

  /** Aggregate all collected records into a summary. */
  public aggregate(): ResponseSizeAggregate {
    const records = this.records;
    let measuredCount = 0;
    let unknownCount = 0;
    let totalTransfer: number | null = null;
    let totalDecompressed: number | null = null;
    let maxTransfer: number | null = null;
    let maxDecompressed: number | null = null;
    let exceededCount = 0;

    for (const record of records) {
      if (record.sizeKnown) {
        measuredCount++;
      } else {
        unknownCount++;
      }
      if (record.exceedsThreshold) {
        exceededCount++;
      }
      if (record.transferBytes !== null) {
        totalTransfer = (totalTransfer ?? 0) + record.transferBytes;
        maxTransfer =
          maxTransfer === null
            ? record.transferBytes
            : Math.max(maxTransfer, record.transferBytes);
      }
      if (record.decompressedBytes !== null) {
        totalDecompressed = (totalDecompressed ?? 0) + record.decompressedBytes;
        maxDecompressed =
          maxDecompressed === null
            ? record.decompressedBytes
            : Math.max(maxDecompressed, record.decompressedBytes);
      }
    }

    return {
      requestCount: records.length,
      measuredCount,
      unknownCount,
      totalTransferBytes: totalTransfer,
      totalDecompressedBytes: totalDecompressed,
      maxTransferBytes: maxTransfer,
      maxDecompressedBytes: maxDecompressed,
      thresholdBytes: this.thresholdBytes,
      exceededCount,
      warnings: this.aggregateWarnings.slice(),
      records: records.slice(),
    };
  }

  /** Reset all collected records and warnings. */
  public reset(): void {
    this.records.length = 0;
    this.aggregateWarnings.length = 0;
    this.sequence = 0;
  }

  /**
   * Produce a profiling-friendly summary object suitable for merging into
   * existing execution profiling output. Contains no payload contents.
   */
  public toProfilingSummary(): {
    responseSize: {
      requestCount: number;
      measuredCount: number;
      unknownCount: number;
      totalTransferBytes: ByteSize;
      totalDecompressedBytes: ByteSize;
      maxTransferBytes: ByteSize;
      maxDecompressedBytes: ByteSize;
      thresholdBytes: ByteSize;
      exceededCount: number;
      warnings: string[];
    };
  } {
    const agg = this.aggregate();
    return {
      responseSize: {
        requestCount: agg.requestCount,
        measuredCount: agg.measuredCount,
        unknownCount: agg.unknownCount,
        totalTransferBytes: agg.totalTransferBytes,
        totalDecompressedBytes: agg.totalDecompressedBytes,
        maxTransferBytes: agg.maxTransferBytes,
        maxDecompressedBytes: agg.maxDecompressedBytes,
        thresholdBytes: agg.thresholdBytes,
        exceededCount: agg.exceededCount,
        warnings: agg.warnings,
      },
    };
  }

  /** Render a human-readable summary of the aggregate measurements. */
  public formatHumanReadable(): string {
    const agg = this.aggregate();
    const lines: string[] = [];
    lines.push("Response Size Diagnostics");
    lines.push("-------------------------");
    lines.push(`Requests: ${agg.requestCount}`);
    lines.push(`Measured: ${agg.measuredCount}`);
    lines.push(`Unknown: ${agg.unknownCount}`);
    lines.push(
      `Total transfer size: ${formatBytes(agg.totalTransferBytes)}`,
    );
    lines.push(
      `Total decompressed size: ${formatBytes(agg.totalDecompressedBytes)}`,
    );
    lines.push(`Max transfer size: ${formatBytes(agg.maxTransferBytes)}`);
    lines.push(
      `Max decompressed size: ${formatBytes(agg.maxDecompressedBytes)}`,
    );
    lines.push(
      `Threshold: ${agg.thresholdBytes === null ? "disabled" : formatBytes(agg.thresholdBytes)}`,
    );
    lines.push(`Responses exceeding threshold: ${agg.exceededCount}`);

    if (agg.records.length > 0) {
      lines.push("");
      lines.push("Per-request:");
      for (const record of agg.records) {
        lines.push(
          `  - ${record.operation} [${record.requestId}] ` +
            `status=${record.status ?? "unknown"} ` +
            `transfer=${formatBytes(record.transferBytes)} ` +
            `decompressed=${formatBytes(record.decompressedBytes)}` +
            (record.exceedsThreshold ? " (LARGE)" : ""),
        );
      }
    }

    if (agg.warnings.length > 0) {
      lines.push("");
      lines.push("Warnings:");
      for (const warning of agg.warnings) {
        lines.push(`  ! ${warning}`);
      }
    }

    return lines.join("\n");
  }

  /** Render the aggregate as structured JSON (documented field shape). */
  public toJSON(): ResponseSizeAggregate {
    return this.aggregate();
  }
}

function byteLengthOfString(value: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(value).byteLength;
  }
  // Fallback for environments without TextEncoder.
  return Buffer.byteLength(value, "utf8");
}

/** Format a byte size for human-readable output. Unknown sizes render as "unknown". */
export function formatBytes(size: ByteSize): string {
  if (size === null) return "unknown";
  if (size < 1024) return `${size} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = size / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  return `${value.toFixed(2)} ${units[unitIndex]} (${size} B)`;
}

/**
 * Convenience helper: measure a fully-buffered response body (e.g. when the
 * caller already has the bytes) without retaining them beyond the call.
 */
export function measureBufferedResponse(
  diagnostics: ResponseSizeDiagnostics,
  request: MeasurableRequest,
  response: MeasurableResponse,
  bodyBytes: Uint8Array | string | Buffer | null | undefined,
): ResponseSizeRecord {
  const measurement = diagnostics.begin(request, response);
  if (bodyBytes != null) {
    diagnostics.observeChunk(measurement, bodyBytes);
  }
  return measurement.finish();
}