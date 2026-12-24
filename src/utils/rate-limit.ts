/**
 * Utilities for parsing and formatting Horizon rate limit headers.
 *
 * Horizon exposes quota information through three HTTP response headers:
 *
 *   X-Ratelimit-Limit     — total requests allowed per window
 *   X-Ratelimit-Remaining — requests remaining in the current window
 *   X-Ratelimit-Reset     — seconds until the window resets
 *
 * These headers are optional — not all Horizon deployments expose them.
 * Every function in this module handles missing / malformed values safely
 * and never throws.
 */

/** Threshold below which the remaining quota is considered low (10 %). */
export const RATE_LIMIT_LOW_THRESHOLD_PCT = 10;

export interface RateLimitInfo {
  /** Total requests allowed per window. null when the header is absent. */
  limit: number | null;
  /** Requests remaining in the current window. null when absent. */
  remaining: number | null;
  /** Seconds until the current window resets. null when absent. */
  resetSeconds: number | null;
  /**
   * Percentage of the quota that has been consumed (0–100).
   * null when either limit or remaining is unavailable, or when limit is 0.
   */
  usedPercent: number | null;
  /**
   * Percentage of the quota still available (0–100).
   * Complement of usedPercent.
   */
  remainingPercent: number | null;
  /**
   * True when remaining is defined and is below RATE_LIMIT_LOW_THRESHOLD_PCT
   * percent of limit.  False when headers are absent.
   */
  isLow: boolean;
  /** True when all three headers are present and valid. */
  hasRateLimitInfo: boolean;
}

/**
 * Parse a raw header string value into a non-negative integer.
 * Returns null when the value is absent, empty, non-numeric, or negative.
 */
export function parseRateLimitHeader(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value.trim() === '') return null;
  const n = parseInt(value.trim(), 10);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

/**
 * Build a `RateLimitInfo` object from raw header strings.
 *
 * All three parameters may be null/undefined (header absent) or any
 * arbitrary string (header present but malformed) — both cases are handled.
 */
export function parseRateLimitHeaders(
  limitRaw: string | null | undefined,
  remainingRaw: string | null | undefined,
  resetRaw: string | null | undefined,
): RateLimitInfo {
  const limit = parseRateLimitHeader(limitRaw);
  const remaining = parseRateLimitHeader(remainingRaw);
  const resetSeconds = parseRateLimitHeader(resetRaw);

  let usedPercent: number | null = null;
  let remainingPercent: number | null = null;
  let isLow = false;

  if (limit !== null && remaining !== null && limit > 0) {
    const used = limit - remaining;
    usedPercent = Math.min(100, Math.max(0, Math.round((used / limit) * 100)));
    remainingPercent = 100 - usedPercent;
    isLow = remainingPercent < RATE_LIMIT_LOW_THRESHOLD_PCT;
  }

  const hasRateLimitInfo = limit !== null && remaining !== null && resetSeconds !== null;

  return {
    limit,
    remaining,
    resetSeconds,
    usedPercent,
    remainingPercent,
    isLow,
    hasRateLimitInfo,
  };
}

/**
 * Format the reset countdown into a human-readable string.
 *
 * Examples:
 *   formatResetTime(0)   → "now"
 *   formatResetTime(45)  → "45s"
 *   formatResetTime(90)  → "1m 30s"
 *   formatResetTime(null) → "Unknown"
 */
export function formatResetTime(resetSeconds: number | null): string {
  if (resetSeconds === null) return 'Unknown';
  if (resetSeconds <= 0) return 'now';
  if (resetSeconds < 60) return `${resetSeconds}s`;
  const m = Math.floor(resetSeconds / 60);
  const s = resetSeconds % 60;
  return s === 0 ? `${m}m` : `${m}m ${s}s`;
}

/**
 * Format the remaining quota as a display string that includes the
 * percentage when both limit and remaining are known.
 *
 * Examples:
 *   formatRemainingQuota({ remaining: 3400, remainingPercent: 94 })
 *     → "3400 (94%)"
 *   formatRemainingQuota({ remaining: null, ... })
 *     → "Unknown"
 */
export function formatRemainingQuota(info: RateLimitInfo): string {
  if (info.remaining === null) return 'Unknown';
  if (info.remainingPercent !== null) {
    return `${info.remaining} (${info.remainingPercent}%)`;
  }
  return String(info.remaining);
}

/**
 * Minimal shape of a rate-limit-aware response used by the deduplication and
 * failover layers.  Only the headers are inspected; the body is untouched.
 */
export interface RateLimitHeaderCarrier {
  headers?: Record<string, string | string[] | undefined> | null;
}

/** Header names (lower-cased) that carry Horizon quota information. */
const RATE_LIMIT_HEADER_NAMES = {
  limit: 'x-ratelimit-limit',
  remaining: 'x-ratelimit-remaining',
  reset: 'x-ratelimit-reset',
} as const;

function readHeaderValue(
  headers: Record<string, string | string[] | undefined> | null | undefined,
  name: string,
): string | null {
  if (!headers) return null;
  const direct = headers[name];
  if (direct !== undefined) {
    return Array.isArray(direct) ? (direct[0] ?? null) : direct;
  }
  // Case-insensitive fallback for plain object header bags.
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name) {
      const value = headers[key];
      return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
    }
  }
  return null;
}

/**
 * Extract rate-limit information from a response-like object.
 *
 * Returns null when the object carries no rate-limit headers at all, so
 * callers can cheaply skip quota bookkeeping for non-Horizon responses.
 */
export function extractRateLimitInfo(
  response: RateLimitHeaderCarrier | null | undefined,
): RateLimitInfo | null {
  const headers = response?.headers;
  if (!headers) return null;
  const limitRaw = readHeaderValue(headers, RATE_LIMIT_HEADER_NAMES.limit);
  const remainingRaw = readHeaderValue(headers, RATE_LIMIT_HEADER_NAMES.remaining);
  const resetRaw = readHeaderValue(headers, RATE_LIMIT_HEADER_NAMES.reset);
  if (limitRaw === null && remainingRaw === null && resetRaw === null) return null;
  return parseRateLimitHeaders(limitRaw, remainingRaw, resetRaw);
}

/**
 * Tracks rate-limit observations for deduplicated and failover requests.
 *
 * A shared in-flight request performs exactly one network call, so it must
 * consume exactly one unit of quota.  Callers that join an existing pending
 * request are therefore recorded as "shared" and never charged again.
 * Failover retries are charged per attempt because each attempt is a real
 * network call against a (possibly different) endpoint.
 */
export interface RateLimitAccountingSnapshot {
  /** Network calls that were actually issued (dedup misses + failover retries). */
  networkCalls: number;
  /** Callers that reused an existing in-flight request (no extra quota). */
  sharedCallers: number;
  /** Failover retries issued after a qualifying failure. */
  failoverRetries: number;
  /** Most recent rate-limit observation, if any. */
  lastInfo: RateLimitInfo | null;
  /** True when the most recent observation reported a low remaining quota. */
  lowQuotaObserved: boolean;
}

export class RateLimitAccounting {
  private networkCalls = 0;
  private sharedCallers = 0;
  private failoverRetries = 0;
  private lastInfo: RateLimitInfo | null = null;
  private lowQuotaObserved = false;

  /** Record a real network call (dedup miss or failover attempt). */
  recordNetworkCall(): void {
    this.networkCalls += 1;
  }

  /** Record a caller that joined an existing in-flight request. */
  recordSharedCaller(): void {
    this.sharedCallers += 1;
  }

  /** Record a failover retry against a fallback endpoint. */
  recordFailoverRetry(): void {
    this.failoverRetries += 1;
    this.networkCalls += 1;
  }

  /**
   * Record rate-limit headers observed on a response.  Shared callers should
   * not call this again for the same underlying response.
   */
  recordResponse(response: RateLimitHeaderCarrier | null | undefined): RateLimitInfo | null {
    const info = extractRateLimitInfo(response);
    if (!info) return null;
    this.lastInfo = info;
    if (info.isLow) this.lowQuotaObserved = true;
    return info;
  }

  snapshot(): RateLimitAccountingSnapshot {
    return {
      networkCalls: this.networkCalls,
      sharedCallers: this.sharedCallers,
      failoverRetries: this.failoverRetries,
      lastInfo: this.lastInfo,
      lowQuotaObserved: this.lowQuotaObserved,
    };
  }

  reset(): void {
    this.networkCalls = 0;
    this.sharedCallers = 0;
    this.failoverRetries = 0;
    this.lastInfo = null;
    this.lowQuotaObserved = false;
  }
}

/**
 * Decide whether a failover retry is permitted given the last observed
 * rate-limit state.  Retries are suppressed when the quota is exhausted
 * (remaining === 0) so failover does not amplify rate limiting; low-but-nonzero
 * quota still allows a single retry attempt.
 */
export function canRetryUnderRateLimit(info: RateLimitInfo | null): boolean {
  if (!info) return true;
  if (info.remaining === null) return true;
  return info.remaining > 0;
}

/**
 * Compute a delay (in milliseconds) to wait before a failover retry when the
 * quota is low.  Returns 0 when no delay is required.  The value is capped so
 * failover never blocks longer than the caller's overall deadline budget.
 */
export function computeFailoverRetryDelayMs(
  info: RateLimitInfo | null,
  maxDelayMs = 1000,
): number {
  if (!info || !info.isLow) return 0;
  const resetMs = info.resetSeconds !== null ? info.resetSeconds * 1000 : maxDelayMs;
  return Math.max(0, Math.min(maxDelayMs, resetMs));
}
