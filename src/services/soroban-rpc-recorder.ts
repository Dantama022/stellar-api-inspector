/**
 * ISSUE-309: Soroban RPC Interaction Recording and Replay Harness
 *
 * Captures JSON-RPC request/response exchanges and replays them through a local
 * mock transport for debugging, testing, and regression analysis.
 *
 * Replayed responses are clearly distinguished from live network responses.
 * Sensitive-data redaction and recording validation are built in.
 * Nothing is submitted to a live network during replay.
 */

export type RecordingStatus = 'ok' | 'warning' | 'invalid' | 'incomplete';

/** A single captured JSON-RPC exchange. */
export interface RpcExchange {
  /** Sequential index within the recording (0-based). */
  index: number;
  /** JSON-RPC method name. */
  method: string;
  /** Request params as captured (after optional redaction). */
  params: unknown;
  /** Response result or error as captured. */
  response: RpcResponse;
  /** ISO-8601 timestamp of capture, if recorded. */
  capturedAt?: string;
  /** Whether this exchange was flagged incomplete (request sent, no response received). */
  incomplete: boolean;
}

export interface RpcResponse {
  /** true for a successful result, false for an error response. */
  isError: boolean;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** A validated and serialisable recording. */
export interface RpcRecording {
  version: '1';
  capturedAt: string;
  exchangeCount: number;
  exchanges: RpcExchange[];
  redacted: boolean;
  /** Fields that were redacted, e.g. ["params.auth", "result.secretKey"]. */
  redactedFields: string[];
}

/** Summary entry produced during replay. */
export interface ReplayEntry {
  index: number;
  method: string;
  /** true if the replayed response was returned successfully. */
  replayed: boolean;
  /** true for error responses (the response itself is an RPC error, not a replay failure). */
  responseIsError: boolean;
  /** true when the exchange was incomplete in the recording. */
  skipped: boolean;
  note?: string;
}

export interface RpcReplayReport {
  status: RecordingStatus;
  source: 'replay';
  totalExchanges: number;
  replayed: number;
  skipped: number;
  entries: ReplayEntry[];
  findings: string[];
  limitations: string[];
  /** Literal flag: replayed responses are NOT current ledger state. */
  isHistoricalData: true;
  readOnly: true;
}

export interface RpcRecordingReport {
  status: RecordingStatus;
  recording: RpcRecording;
  findings: string[];
  limitations: string[];
  readOnly: true;
}

const LIMITATIONS: string[] = [
  'Replayed responses are historical data captured at record time; they do not reflect current ledger or contract state.',
  'Replay does not make live network requests; recorded responses may be stale or incomplete.',
  'Sensitive-data redaction is field-path based; nested or dynamically keyed fields not explicitly listed are not redacted.',
  'Recording validation checks structural completeness only; response payload correctness against the Soroban RPC spec is not verified.',
  'Incomplete exchanges (requests without responses) are skipped during replay rather than fabricated.',
];

/** Fields redacted by default when redaction is enabled. */
const DEFAULT_REDACT_PATHS: string[] = [
  'params.auth',
  'params.sourceAccount',
  'result.secretKey',
  'result.signers',
];

function redactValue(obj: unknown, pathParts: string[]): unknown {
  if (!obj || typeof obj !== 'object' || pathParts.length === 0) return obj;
  const [head, ...tail] = pathParts;
  const record = obj as Record<string, unknown>;
  if (!(head in record)) return obj;
  if (tail.length === 0) {
    return { ...record, [head]: '[REDACTED]' };
  }
  return { ...record, [head]: redactValue(record[head], tail) };
}

function applyRedaction(exchange: RpcExchange, fields: string[]): RpcExchange {
  let params: unknown = exchange.params;
  let response: RpcResponse = exchange.response;
  const redactedFields: string[] = [];

  for (const field of fields) {
    const parts = field.split('.');
    const [scope, ...rest] = parts;
    if (scope === 'params' && rest.length > 0) {
      const before = JSON.stringify(params);
      params = redactValue(params, rest);
      if (JSON.stringify(params) !== before) redactedFields.push(field);
    } else if (scope === 'result' && rest.length > 0) {
      const before = JSON.stringify(response);
      const updated = redactValue(response, ['result', ...rest]);
      if (JSON.stringify(updated) !== before) {
        response = updated as RpcResponse;
        redactedFields.push(field);
      }
    }
  }

  return { ...exchange, params, response };
}

export interface RecordInput {
  /**
   * Raw JSON-RPC exchanges as captured from the transport layer.
   * Each entry must have at least `method` and `response`; `params` is optional.
   */
  rawExchanges: Array<{
    method?: string;
    params?: unknown;
    response?: Partial<RpcResponse>;
    capturedAt?: string;
    incomplete?: boolean;
  }>;
  /** Enable default + custom field redaction before saving. */
  redact?: boolean;
  /** Additional field paths to redact (dot-separated, e.g. "params.auth"). */
  extraRedactFields?: string[];
}

export function buildRecording(input: RecordInput): RpcRecordingReport {
  const findings: string[] = [];
  const { rawExchanges, redact = false, extraRedactFields = [] } = input;

  if (!rawExchanges || rawExchanges.length === 0) {
    return {
      status: 'invalid',
      recording: {
        version: '1',
        capturedAt: new Date().toISOString(),
        exchangeCount: 0,
        exchanges: [],
        redacted: false,
        redactedFields: [],
      },
      findings: ['No exchanges supplied; provide at least one RPC exchange to record.'],
      limitations: LIMITATIONS,
      readOnly: true,
    };
  }

  const redactFields = redact
    ? [...DEFAULT_REDACT_PATHS, ...extraRedactFields]
    : extraRedactFields;

  const allRedactedFields = new Set<string>();
  const exchanges: RpcExchange[] = [];

  for (let i = 0; i < rawExchanges.length; i++) {
    const raw = rawExchanges[i];

    if (!raw.method) {
      findings.push(`Exchange at index ${i} is missing a method name and will be recorded with method "unknown".`);
    }
    if (!raw.response) {
      findings.push(`Exchange at index ${i} has no response; it will be recorded as incomplete.`);
    }

    const incomplete = !!raw.incomplete || !raw.response;
    const response: RpcResponse = raw.response
      ? {
          isError: raw.response.isError ?? false,
          result: raw.response.result,
          error: raw.response.error,
        }
      : { isError: true, error: { code: -32000, message: 'No response captured' } };

    let exchange: RpcExchange = {
      index: i,
      method: raw.method ?? 'unknown',
      params: raw.params ?? null,
      response,
      capturedAt: raw.capturedAt,
      incomplete,
    };

    if (redactFields.length > 0) {
      const before = JSON.stringify(exchange);
      exchange = applyRedaction(exchange, redactFields);
      if (JSON.stringify(exchange) !== before) {
        for (const f of redactFields) allRedactedFields.add(f);
      }
    }

    exchanges.push(exchange);
  }

  const incompleteCount = exchanges.filter((e) => e.incomplete).length;
  if (incompleteCount > 0) {
    findings.push(
      `${incompleteCount} exchange(s) are incomplete (request captured, no response); they will be skipped during replay.`,
    );
  }

  const status: RecordingStatus = incompleteCount > 0 ? 'incomplete' : 'ok';

  return {
    status,
    recording: {
      version: '1',
      capturedAt: new Date().toISOString(),
      exchangeCount: exchanges.length,
      exchanges,
      redacted: allRedactedFields.size > 0,
      redactedFields: [...allRedactedFields],
    },
    findings,
    limitations: LIMITATIONS,
    readOnly: true,
  };
}

export interface ReplayInput {
  recording: RpcRecording;
  /** Optional list of method names to replay; if empty, all methods are replayed. */
  filterMethods?: string[];
}

export function replayRecording(input: ReplayInput): RpcReplayReport {
  const { recording, filterMethods = [] } = input;
  const findings: string[] = [];

  if (!recording || !Array.isArray(recording.exchanges)) {
    return {
      status: 'invalid',
      source: 'replay',
      totalExchanges: 0,
      replayed: 0,
      skipped: 0,
      entries: [],
      findings: ['Recording is missing or malformed; exchanges array is required.'],
      limitations: LIMITATIONS,
      isHistoricalData: true,
      readOnly: true,
    };
  }

  if (recording.version !== '1') {
    findings.push(
      `Recording version '${recording.version}' is not supported by this harness (expected '1').`,
    );
  }

  if (recording.redacted) {
    findings.push(
      `This recording has redacted fields: ${recording.redactedFields.join(', ')}. Replayed responses will not contain the original values.`,
    );
  }

  const methodFilter = new Set(filterMethods);
  const entries: ReplayEntry[] = [];
  let replayedCount = 0;
  let skippedCount = 0;

  for (const exchange of recording.exchanges) {
    const filtered = methodFilter.size > 0 && !methodFilter.has(exchange.method);
    if (filtered) {
      skippedCount++;
      entries.push({
        index: exchange.index,
        method: exchange.method,
        replayed: false,
        responseIsError: false,
        skipped: true,
        note: `Filtered out by --methods; not in replay set.`,
      });
      continue;
    }

    if (exchange.incomplete) {
      skippedCount++;
      entries.push({
        index: exchange.index,
        method: exchange.method,
        replayed: false,
        responseIsError: false,
        skipped: true,
        note: `Incomplete exchange skipped (no response was captured).`,
      });
      findings.push(
        `Exchange ${exchange.index} (${exchange.method}) was skipped: no response was captured at record time.`,
      );
      continue;
    }

    // "Replay" via mock transport: return the stored response
    replayedCount++;
    entries.push({
      index: exchange.index,
      method: exchange.method,
      replayed: true,
      responseIsError: exchange.response.isError,
      skipped: false,
      note: exchange.response.isError
        ? `RPC error response replayed: ${exchange.response.error?.message ?? 'unknown error'}`
        : undefined,
    });
  }

  const errorResponses = entries.filter((e) => e.replayed && e.responseIsError).length;
  if (errorResponses > 0) {
    findings.push(
      `${errorResponses} replayed exchange(s) contain RPC error responses; these were recorded from the original session.`,
    );
  }

  if (findings.length === 0) {
    findings.push(
      `All ${replayedCount} exchange(s) replayed successfully from the recording. These are historical responses, not current network data.`,
    );
  }

  const status: RecordingStatus =
    entries.some((e) => !e.replayed && !e.skipped) ? 'incomplete' : 'ok';

  return {
    status,
    source: 'replay',
    totalExchanges: recording.exchangeCount,
    replayed: replayedCount,
    skipped: skippedCount,
    entries,
    findings,
    limitations: LIMITATIONS,
    isHistoricalData: true,
    readOnly: true,
  };
}
