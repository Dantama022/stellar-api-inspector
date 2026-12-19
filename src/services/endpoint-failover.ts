/**
 * Endpoint failover policy module for Stellar API Inspector.
 *
 * Provides grouped Horizon / Soroban RPC endpoint configuration bound to an
 * explicitly identified network profile, configurable selection strategies,
 * retry classification, and a failover executor that respects network
 * identity, authentication requirements, endpoint capabilities, request
 * semantics, cancellation, and overall deadlines.
 */

export type EndpointKind = 'horizon' | 'soroban-rpc';

export type NetworkIdentity = 'mainnet' | 'testnet' | 'futurenet' | 'custom';

export type SelectionStrategy = 'primary-first' | 'ordered-fallback' | 'round-robin';

export interface EndpointAuthConfig {
  /** Whether this endpoint requires authentication. */
  required: boolean;
  /** Optional header name used to carry the credential (e.g. "Authorization"). */
  headerName?: string;
  /** Optional environment variable name that holds the credential value. */
  credentialEnvVar?: string;
  /** Optional static credential value (discouraged; prefer env var). */
  credential?: string;
}

export interface EndpointCapabilities {
  /** Supported endpoint kinds. */
  kinds?: EndpointKind[];
  /** Whether the endpoint supports Soroban RPC simulation. */
  supportsSimulation?: boolean;
  /** Whether the endpoint supports event streaming / subscriptions. */
  supportsStreaming?: boolean;
  /** Whether the endpoint supports transaction submission. */
  supportsSubmission?: boolean;
  /** Arbitrary capability tags. */
  tags?: string[];
}

export interface EndpointConfig {
  /** Stable identifier for the endpoint within its group. */
  id: string;
  /** Base URL of the endpoint (e.g. https://horizon.stellar.org). */
  url: string;
  /** Endpoint kind. */
  kind: EndpointKind;
  /** Explicit network identity this endpoint serves. */
  network: NetworkIdentity;
  /** Optional custom network passphrase for `custom` networks. */
  networkPassphrase?: string;
  /** Priority within the group (lower = tried earlier). */
  priority?: number;
  /** Whether the endpoint is enabled. */
  enabled?: boolean;
  /** Authentication requirements. */
  auth?: EndpointAuthConfig;
  /** Declared capabilities. */
  capabilities?: EndpointCapabilities;
  /** Per-attempt timeout in milliseconds. */
  timeoutMs?: number;
  /** Optional human-readable label. */
  label?: string;
}

export interface EndpointGroupConfig {
  /** Group identifier. */
  id: string;
  /** Explicit network profile for the group. */
  network: NetworkIdentity;
  /** Optional custom network passphrase for `custom` networks. */
  networkPassphrase?: string;
  /** Selection strategy for this group. */
  strategy?: SelectionStrategy;
  /** Endpoints belonging to this group. */
  endpoints: EndpointConfig[];
  /** Overall deadline for the entire failover sequence, in milliseconds. */
  overallDeadlineMs?: number;
  /** Maximum number of endpoint attempts (defaults to all eligible endpoints). */
  maxAttempts?: number;
}

export interface FailoverPolicyConfig {
  /** Configured endpoint groups. */
  groups: EndpointGroupConfig[];
  /** Default selection strategy. */
  defaultStrategy?: SelectionStrategy;
  /** Default overall deadline in milliseconds. */
  defaultOverallDeadlineMs?: number;
  /** Default per-attempt timeout in milliseconds. */
  defaultTimeoutMs?: number;
}

export interface RequestSemantics {
  /** HTTP method. */
  method?: string;
  /** Whether the request is safe to retry (idempotent). */
  idempotent?: boolean;
  /** Whether the request mutates state (e.g. transaction submission). */
  mutatesState?: boolean;
  /** Whether the request requires simulation capability. */
  requiresSimulation?: boolean;
  /** Whether the request requires streaming capability. */
  requiresStreaming?: boolean;
  /** Whether the request requires submission capability. */
  requiresSubmission?: boolean;
  /** Required endpoint kind. */
  requiredKind?: EndpointKind;
  /** Required capability tags. */
  requiredTags?: string[];
}

export interface FailoverRequest {
  /** Group to select endpoints from. */
  groupId: string;
  /** Request semantics used for eligibility and retry decisions. */
  semantics?: RequestSemantics;
  /** Optional explicit network identity that must match the group. */
  expectedNetwork?: NetworkIdentity;
  /** Optional explicit network passphrase that must match the group. */
  expectedNetworkPassphrase?: string;
  /** Optional per-request overall deadline in milliseconds. */
  overallDeadlineMs?: number;
  /** Optional per-request attempt timeout in milliseconds. */
  timeoutMs?: number;
}

export interface EndpointAttempt {
  endpointId: string;
  url: string;
  network: NetworkIdentity;
  attempt: number;
  startedAt: number;
  durationMs: number;
  outcome: 'success' | 'retryable-failure' | 'non-retryable-failure' | 'skipped';
  statusCode?: number;
  errorCode?: string;
  errorMessage?: string;
  skipReason?: string;
}

export interface FailoverResult<T> {
  success: boolean;
  data?: T;
  /** Endpoint that supplied the successful response. */
  endpointId?: string;
  endpointUrl?: string;
  network?: NetworkIdentity;
  attempts: EndpointAttempt[];
  /** Summary of all failures when failover is exhausted. */
  failureSummary?: string;
  errorCode?: string;
  errorMessage?: string;
  cancelled?: boolean;
  deadlineExceeded?: boolean;
}

export interface FailoverExecutionContext {
  /** Abort signal for cancellation across the entire failover sequence. */
  signal?: AbortSignal;
  /** Optional logger callback. */
  onAttempt?: (attempt: EndpointAttempt) => void;
}

export type EndpointExecutor<T> = (
  endpoint: EndpointConfig,
  request: FailoverRequest,
  context: { signal?: AbortSignal; timeoutMs: number }
) => Promise<EndpointExecutionResult<T>>;

export interface EndpointExecutionResult<T> {
  success: boolean;
  data?: T;
  statusCode?: number;
  errorCode?: string;
  errorMessage?: string;
  /** Whether the failure is retryable (connection/transient server error). */
  retryable?: boolean;
  /** Whether the failure is a network identity mismatch. */
  networkMismatch?: boolean;
  /** Whether the failure is an authentication failure. */
  authFailure?: boolean;
}

const RETRYABLE_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ECONNABORTED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'FETCH_FAILED',
  'NETWORK_ERROR',
  'TIMEOUT',
]);

const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);

const NON_RETRYABLE_STATUS_CODES = new Set([400, 401, 403, 404, 405, 409, 410, 422]);

export function isRetryableStatusCode(statusCode?: number): boolean {
  if (statusCode === undefined) return false;
  return RETRYABLE_STATUS_CODES.has(statusCode);
}

export function isNonRetryableStatusCode(statusCode?: number): boolean {
  if (statusCode === undefined) return false;
  return NON_RETRYABLE_STATUS_CODES.has(statusCode);
}

export function isRetryableErrorCode(errorCode?: string): boolean {
  if (!errorCode) return false;
  return RETRYABLE_ERROR_CODES.has(errorCode.toUpperCase());
}

/**
 * Classify whether a failure is eligible for failover.
 * Connection failures and transient server errors are retryable; invalid
 * requests and non-retryable application errors are not.
 */
export function classifyFailure(result: EndpointExecutionResult<unknown>): {
  retryable: boolean;
  reason: string;
} {
  if (result.success) {
    return { retryable: false, reason: 'success' };
  }
  if (result.networkMismatch) {
    return { retryable: true, reason: 'network-identity-mismatch' };
  }
  if (result.authFailure) {
    return { retryable: true, reason: 'authentication-failure' };
  }
  if (result.retryable === true) {
    return { retryable: true, reason: 'explicitly-retryable' };
  }
  if (result.retryable === false) {
    return { retryable: false, reason: 'explicitly-non-retryable' };
  }
  if (isNonRetryableStatusCode(result.statusCode)) {
    return { retryable: false, reason: `non-retryable-status-${result.statusCode}` };
  }
  if (isRetryableStatusCode(result.statusCode)) {
    return { retryable: true, reason: `retryable-status-${result.statusCode}` };
  }
  if (isRetryableErrorCode(result.errorCode)) {
    return { retryable: true, reason: `retryable-error-${result.errorCode}` };
  }
  return { retryable: false, reason: 'unclassified-failure' };
}

/**
 * Determine whether a request's semantics make retry unsafe.
 */
export function isRetrySafe(request: FailoverRequest): boolean {
  const semantics = request.semantics;
  if (!semantics) return true;
  if (semantics.idempotent === false) return false;
  if (semantics.mutatesState === true && semantics.idempotent !== true) return false;
  const method = (semantics.method ?? 'GET').toUpperCase();
  if (method === 'POST' && semantics.idempotent !== true) {
    // POST is generally unsafe to retry unless explicitly marked idempotent.
    return false;
  }
  return true;
}

/**
 * Validate that an endpoint matches the group's network identity.
 */
export function validateNetworkIdentity(
  endpoint: EndpointConfig,
  group: EndpointGroupConfig,
  request: FailoverRequest
): { valid: boolean; reason?: string } {
  if (endpoint.network !== group.network) {
    return {
      valid: false,
      reason: `endpoint network "${endpoint.network}" does not match group network "${group.network}"`,
    };
  }
  if (request.expectedNetwork && endpoint.network !== request.expectedNetwork) {
    return {
      valid: false,
      reason: `endpoint network "${endpoint.network}" does not match expected network "${request.expectedNetwork}"`,
    };
  }
  if (group.network === 'custom') {
    if (!group.networkPassphrase) {
      return { valid: false, reason: 'custom network requires a network passphrase' };
    }
    if (endpoint.networkPassphrase && endpoint.networkPassphrase !== group.networkPassphrase) {
      return {
        valid: false,
        reason: 'endpoint network passphrase does not match group network passphrase',
      };
    }
    if (
      request.expectedNetworkPassphrase &&
      request.expectedNetworkPassphrase !== group.networkPassphrase
    ) {
      return {
        valid: false,
        reason: 'group network passphrase does not match expected network passphrase',
      };
    }
  }
  return { valid: true };
}

/**
 * Validate that an endpoint satisfies authentication requirements.
 */
export function validateAuth(endpoint: EndpointConfig): { valid: boolean; reason?: string } {
  const auth = endpoint.auth;
  if (!auth || !auth.required) {
    return { valid: true };
  }
  if (auth.credentialEnvVar) {
    const value = process.env[auth.credentialEnvVar];
    if (!value) {
      return {
        valid: false,
        reason: `missing credential environment variable "${auth.credentialEnvVar}"`,
      };
    }
    return { valid: true };
  }
  if (auth.credential) {
    return { valid: true };
  }
  return { valid: false, reason: 'endpoint requires authentication but no credential is configured' };
}

/**
 * Validate that an endpoint satisfies the request's capability requirements.
 */
export function validateCapabilities(
  endpoint: EndpointConfig,
  request: FailoverRequest
): { valid: boolean; reason?: string } {
  const semantics = request.semantics;
  if (!semantics) return { valid: true };
  const caps = endpoint.capabilities ?? {};

  if (semantics.requiredKind && endpoint.kind !== semantics.requiredKind) {
    return {
      valid: false,
      reason: `endpoint kind "${endpoint.kind}" does not match required kind "${semantics.requiredKind}"`,
    };
  }
  if (caps.kinds && semantics.requiredKind && !caps.kinds.includes(semantics.requiredKind)) {
    return {
      valid: false,
      reason: `endpoint does not declare capability for kind "${semantics.requiredKind}"`,
    };
  }
  if (semantics.requiresSimulation && caps.supportsSimulation === false) {
    return { valid: false, reason: 'endpoint does not support simulation' };
  }
  if (semantics.requiresStreaming && caps.supportsStreaming === false) {
    return { valid: false, reason: 'endpoint does not support streaming' };
  }
  if (semantics.requiresSubmission && caps.supportsSubmission === false) {
    return { valid: false, reason: 'endpoint does not support submission' };
  }
  if (semantics.requiredTags && semantics.requiredTags.length > 0) {
    const tags = caps.tags ?? [];
    for (const tag of semantics.requiredTags) {
      if (!tags.includes(tag)) {
        return { valid: false, reason: `endpoint missing required capability tag "${tag}"` };
      }
    }
  }
  return { valid: true };
}

/**
 * Select and order candidate endpoints for a group according to the strategy.
 */
export function selectCandidates(
  group: EndpointGroupConfig,
  request: FailoverRequest,
  strategy: SelectionStrategy
): EndpointConfig[] {
  const enabled = group.endpoints.filter((e) => e.enabled !== false);
  const sorted = [...enabled].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));

  if (strategy === 'round-robin') {
    // Rotate the sorted list; deterministic per request group.
    const offset = Math.floor(Date.now() / 1000) % Math.max(sorted.length, 1);
    return [...sorted.slice(offset), ...sorted.slice(0, offset)];
  }
  // primary-first and ordered-fallback both use priority ordering.
  return sorted;
}

/**
 * Find a group by id.
 */
export function findGroup(
  config: FailoverPolicyConfig,
  groupId: string
): EndpointGroupConfig | undefined {
  return config.groups.find((g) => g.id === groupId);
}

/**
 * Execute a request with endpoint failover.
 */
export async function executeWithFailover<T>(
  config: FailoverPolicyConfig,
  request: FailoverRequest,
  executor: EndpointExecutor<T>,
  context: FailoverExecutionContext = {}
): Promise<FailoverResult<T>> {
  const attempts: EndpointAttempt[] = [];
  const group = findGroup(config, request.groupId);

  if (!group) {
    return {
      success: false,
      attempts,
      errorCode: 'GROUP_NOT_FOUND',
      errorMessage: `endpoint group "${request.groupId}" is not configured`,
      failureSummary: `No endpoint group found for "${request.groupId}".`,
    };
  }

  const strategy = group.strategy ?? config.defaultStrategy ?? 'primary-first';
  const overallDeadlineMs =
    request.overallDeadlineMs ?? group.overallDeadlineMs ?? config.defaultOverallDeadlineMs;
  const defaultTimeoutMs = config.defaultTimeoutMs ?? 30000;
  const deadlineAt = overallDeadlineMs ? Date.now() + overallDeadlineMs : undefined;

  const retrySafe = isRetrySafe(request);
  const candidates = selectCandidates(group, request, strategy);
  const maxAttempts = group.maxAttempts ?? candidates.length;

  if (candidates.length === 0) {
    return {
      success: false,
      attempts,
      errorCode: 'NO_ENDPOINTS',
      errorMessage: `no enabled endpoints configured for group "${group.id}"`,
      failureSummary: `No enabled endpoints available in group "${group.id}".`,
    };
  }

  let attemptCount = 0;
  let lastError: { code?: string; message?: string } = {};

  for (const endpoint of candidates) {
    if (attemptCount >= maxAttempts) break;

    if (context.signal?.aborted) {
      return {
        success: false,
        attempts,
        cancelled: true,
        errorCode: 'CANCELLED',
        errorMessage: 'operation cancelled before failover completed',
        failureSummary: summarizeFailures(attempts, 'Operation cancelled.'),
      };
    }

    if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
      return {
        success: false,
        attempts,
        deadlineExceeded: true,
        errorCode: 'DEADLINE_EXCEEDED',
        errorMessage: 'overall deadline exceeded before failover completed',
        failureSummary: summarizeFailures(attempts, 'Overall deadline exceeded.'),
      };
    }

    // Pre-flight validation: network identity, auth, capabilities.
    const networkCheck = validateNetworkIdentity(endpoint, group, request);
    if (!networkCheck.valid) {
      const attempt: EndpointAttempt = {
        endpointId: endpoint.id,
        url: endpoint.url,
        network: endpoint.network,
        attempt: attemptCount + 1,
        startedAt: Date.now(),
        durationMs: 0,
        outcome: 'skipped',
        skipReason: networkCheck.reason,
      };
      attempts.push(attempt);
      context.onAttempt?.(attempt);
      continue;
    }

    const authCheck = validateAuth(endpoint);
    if (!authCheck.valid) {
      const attempt: EndpointAttempt = {
        endpointId: endpoint.id,
        url: endpoint.url,
        network: endpoint.network,
        attempt: attemptCount + 1,
        startedAt: Date.now(),
        durationMs: 0,
        outcome: 'skipped',
        skipReason: authCheck.reason,
      };
      attempts.push(attempt);
      context.onAttempt?.(attempt);
      continue;
    }

    const capCheck = validateCapabilities(endpoint, request);
    if (!capCheck.valid) {
      const attempt: EndpointAttempt = {
        endpointId: endpoint.id,
        url: endpoint.url,
        network: endpoint.network,
        attempt: attemptCount + 1,
        startedAt: Date.now(),
        durationMs: 0,
        outcome: 'skipped',
        skipReason: capCheck.reason,
      };
      attempts.push(attempt);
      context.onAttempt?.(attempt);
      continue;
    }

    attemptCount += 1;
    const startedAt = Date.now();

    // Compute per-attempt timeout bounded by remaining overall deadline.
    let attemptTimeoutMs = endpoint.timeoutMs ?? request.timeoutMs ?? defaultTimeoutMs;
    if (deadlineAt !== undefined) {
      const remaining = deadlineAt - startedAt;
      if (remaining <= 0) {
        return {
          success: false,
          attempts,
          deadlineExceeded: true,
          errorCode: 'DEADLINE_EXCEEDED',
          errorMessage: 'overall deadline exceeded',
          failureSummary: summarizeFailures(attempts, 'Overall deadline exceeded.'),
        };
      }
      attemptTimeoutMs = Math.min(attemptTimeoutMs, remaining);
    }

    const attemptController = new AbortController();
    const onParentAbort = () => attemptController.abort();
    if (context.signal) {
      if (context.signal.aborted) {
        attemptController.abort();
      } else {
        context.signal.addEventListener('abort', onParentAbort, { once: true });
      }
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      attemptController.abort();
    }, attemptTimeoutMs);

    let result: EndpointExecutionResult<T>;
    try {
      result = await executor(endpoint, request, {
        signal: attemptController.signal,
        timeoutMs: attemptTimeoutMs,
      });
    } catch (err) {
      const error = err as Error & { code?: string };
      result = {
        success: false,
        errorCode: timedOut ? 'TIMEOUT' : error.code ?? 'EXECUTION_ERROR',
        errorMessage: error.message ?? String(err),
        retryable: timedOut || isRetryableErrorCode(error.code),
      };
    } finally {
      clearTimeout(timer);
      if (context.signal) {
        context.signal.removeEventListener('abort', onParentAbort);
      }
    }

    const durationMs = Date.now() - startedAt;

    if (result.success) {
      const attempt: EndpointAttempt = {
        endpointId: endpoint.id,
        url: endpoint.url,
        network: endpoint.network,
        attempt: attemptCount,
        startedAt,
        durationMs,
        outcome: 'success',
        statusCode: result.statusCode,
      };
      attempts.push(attempt);
      context.onAttempt?.(attempt);
      return {
        success: true,
        data: result.data,
        endpointId: endpoint.id,
        endpointUrl: endpoint.url,
        network: endpoint.network,
        attempts,
      };
    }

    const classification = classifyFailure(result);
    const attempt: EndpointAttempt = {
      endpointId: endpoint.id,
      url: endpoint.url,
      network: endpoint.network,
      attempt: attemptCount,
      startedAt,
      durationMs,
      outcome: classification.retryable ? 'retryable-failure' : 'non-retryable-failure',
      statusCode: result.statusCode,
      errorCode: result.errorCode,
      errorMessage: result.errorMessage,
    };
    attempts.push(attempt);
    context.onAttempt?.(attempt);

    lastError = { code: result.errorCode, message: result.errorMessage };

    // Cancellation check after attempt.
    if (context.signal?.aborted) {
      return {
        success: false,
        attempts,
        cancelled: true,
        errorCode: 'CANCELLED',
        errorMessage: 'operation cancelled during failover',
        failureSummary: summarizeFailures(attempts, 'Operation cancelled.'),
      };
    }

    // Non-retryable failure or unsafe-to-retry semantics: stop immediately.
    if (!classification.retryable || !retrySafe) {
      return {
        success: false,
        attempts,
        errorCode: result.errorCode ?? 'NON_RETRYABLE_FAILURE',
        errorMessage: result.errorMessage ?? 'non-retryable failure',
        failureSummary: summarizeFailures(
          attempts,
          retrySafe
            ? 'Non-retryable failure encountered.'
            : 'Request semantics make retry unsafe.'
        ),
      };
    }
  }

  // Exhausted all candidates.
  const deadlineExceeded = deadlineAt !== undefined && Date.now() >= deadlineAt;
  return {
    success: false,
    attempts,
    deadlineExceeded,
    errorCode: deadlineExceeded ? 'DEADLINE_EXCEEDED' : lastError.code ?? 'ALL_ENDPOINTS_FAILED',
    errorMessage:
      lastError.message ??
      (deadlineExceeded
        ? 'overall deadline exceeded'
        : 'all configured endpoints failed'),
    failureSummary: summarizeFailures(
      attempts,
      deadlineExceeded ? 'Overall deadline exceeded.' : 'All configured endpoints failed.'
    ),
  };
}

/**
 * Build a human-readable summary of all attempted endpoints and failures.
 */
export function summarizeFailures(attempts: EndpointAttempt[], prefix?: string): string {
  const lines: string[] = [];
  if (prefix) lines.push(prefix);
  if (attempts.length === 0) {
    lines.push('No endpoint attempts were made.');
    return lines.join('\n');
  }
  lines.push(`Attempted ${attempts.length} endpoint(s):`);
  for (const a of attempts) {
    const status = a.statusCode !== undefined ? ` status=${a.statusCode}` : '';
    const code = a.errorCode ? ` code=${a.errorCode}` : '';
    const skip = a.skipReason ? ` skipped: ${a.skipReason}` : '';
    const msg = a.errorMessage ? ` message=${a.errorMessage}` : '';
    lines.push(
      `  - [${a.attempt}] ${a.endpointId} (${a.url}, network=${a.network}) -> ${a.outcome}${status}${code}${msg}${skip} (${a.durationMs}ms)`
    );
  }
  return lines.join('\n');
}

/**
 * Format a failover result as human-readable text.
 */
export function formatFailoverResultHuman<T>(result: FailoverResult<T>): string {
  const lines: string[] = [];
  if (result.success) {
    lines.push('Request succeeded.');
    lines.push(`Supplied by endpoint: ${result.endpointId} (${result.endpointUrl})`);
    lines.push(`Network: ${result.network}`);
    lines.push(`Attempts: ${result.attempts.length}`);
    for (const a of result.attempts) {
      lines.push(
        `  - [${a.attempt}] ${a.endpointId} -> ${a.outcome} (${a.durationMs}ms)`
      );
    }
  } else {
    lines.push('Request failed.');
    if (result.errorCode) lines.push(`Error code: ${result.errorCode}`);
    if (result.errorMessage) lines.push(`Error message: ${result.errorMessage}`);
    if (result.cancelled) lines.push('Status: cancelled');
    if (result.deadlineExceeded) lines.push('Status: deadline exceeded');
    if (result.failureSummary) {
      lines.push('');
      lines.push(result.failureSummary);
    }
  }
  return lines.join('\n');
}

/**
 * Format a failover result as structured JSON.
 */
export function formatFailoverResultJson<T>(result: FailoverResult<T>): string {
  return JSON.stringify(
    {
      success: result.success,
      endpointId: result.endpointId ?? null,
      endpointUrl: result.endpointUrl ?? null,
      network: result.network ?? null,
      attempts: result.attempts,
      failureSummary: result.failureSummary ?? null,
      errorCode: result.errorCode ?? null,
      errorMessage: result.errorMessage ?? null,
      cancelled: result.cancelled ?? false,
      deadlineExceeded: result.deadlineExceeded ?? false,
    },
    null,
    2
  );
}

/**
 * Normalize a legacy single-endpoint configuration into a failover policy
 * configuration without altering its behavior.
 */
export function normalizeSingleEndpointConfig(
  endpoint: EndpointConfig,
  groupId = 'default'
): FailoverPolicyConfig {
  return {
    groups: [
      {
        id: groupId,
        network: endpoint.network,
        networkPassphrase: endpoint.networkPassphrase,
        strategy: 'primary-first',
        endpoints: [{ ...endpoint, enabled: endpoint.enabled !== false }],
      },
    ],
    defaultStrategy: 'primary-first',
  };
}