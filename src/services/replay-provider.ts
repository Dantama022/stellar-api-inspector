/**
 * ISSUE-360: Offline Diagnostic Replay Mode — Replay Data Provider
 *
 * Provides deterministic fixture lookup for Horizon and Soroban RPC requests
 * during offline replay. Consumes a loaded ReplayManifest and serves responses
 * in the order they were captured, with strict error behaviour when a fixture
 * is missing or ambiguous.
 *
 * Key invariants:
 *   - No live network requests are ever made when the provider is active.
 *   - Missing fixtures throw ReplayMissingFixtureError.
 *   - Ambiguous matches throw ReplayAmbiguousFixtureError.
 *   - Every response is tagged as a replayed diagnostic to prevent confusion
 *     with live observations.
 */

import {
  HorizonFixture,
  ReplayManifest,
  SorobanFixture,
} from './replay-manifest';

// ---------------------------------------------------------------------------
// Error types
// ---------------------------------------------------------------------------

export class ReplayMissingFixtureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayMissingFixtureError';
  }
}

export class ReplayAmbiguousFixtureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayAmbiguousFixtureError';
  }
}

export class ReplayUnsupportedCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayUnsupportedCommandError';
  }
}

// ---------------------------------------------------------------------------
// Replay envelope
// ---------------------------------------------------------------------------

/** Wraps any replayed response so callers can distinguish it from live data. */
export interface ReplayedResponse<T> {
  /** The response body/result. */
  data: T;
  /** Always true — indicates this is replayed data, not a live observation. */
  isReplayed: true;
  /** Label that must appear in CLI output: "⏮ REPLAYED DIAGNOSTIC DATA" */
  replayLabel: '[REPLAYED DIAGNOSTIC DATA]';
  /** ISO-8601 timestamp when the fixture was originally captured (if recorded). */
  capturedAt?: string;
  /** Original HTTP status code (Horizon fixtures only). */
  httpStatus?: number;
  /** Whether this response was originally an RPC error (Soroban fixtures only). */
  wasRpcError?: boolean;
}

function wrapHorizon<T>(fixture: HorizonFixture): ReplayedResponse<T> {
  return {
    data: fixture.body as T,
    isReplayed: true,
    replayLabel: '[REPLAYED DIAGNOSTIC DATA]',
    capturedAt: fixture.capturedAt,
    httpStatus: fixture.httpStatus,
  };
}

function wrapSoroban<T>(fixture: SorobanFixture): ReplayedResponse<T> {
  return {
    data: (fixture.isError ? fixture.error : fixture.result) as T,
    isReplayed: true,
    replayLabel: '[REPLAYED DIAGNOSTIC DATA]',
    capturedAt: fixture.capturedAt,
    wasRpcError: fixture.isError,
  };
}

// ---------------------------------------------------------------------------
// Matching helpers
// ---------------------------------------------------------------------------

function normalizeQueryParams(params?: Record<string, string>): string {
  if (!params || Object.keys(params).length === 0) return '';
  return Object.entries(params)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

function horizonMatchScore(
  fixture: HorizonFixture,
  path: string,
  method: string,
  queryParams?: Record<string, string>,
): number {
  const methodMatch = (fixture.method?.toUpperCase() ?? 'GET') === method.toUpperCase();
  if (!methodMatch) return 0;
  if (fixture.path !== path) return 0;

  const fixtureQuery = normalizeQueryParams(fixture.queryParams);
  const requestQuery = normalizeQueryParams(queryParams);
  if (fixtureQuery && requestQuery && fixtureQuery !== requestQuery) return 0;

  // Exact query match scores higher than a fixture with no query constraints
  return fixtureQuery === requestQuery ? 2 : 1;
}

function sorobanMatchScore(
  fixture: SorobanFixture,
  method: string,
  params?: unknown,
): number {
  if (fixture.method !== method) return 0;

  // If neither fixture nor request have params, that is an exact match
  if (fixture.params === undefined && params === undefined) return 2;
  if (fixture.params === undefined || params === undefined) return 1;

  return JSON.stringify(fixture.params) === JSON.stringify(params) ? 2 : 1;
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export interface ReplayProviderOptions {
  /**
   * When true, the provider checks whether the requested command is listed in
   * manifest.supportedCommands. If the manifest declares a list and the
   * command is absent, ReplayUnsupportedCommandError is thrown.
   */
  enforceCommandSupport?: boolean;
}

export class ReplayProvider {
  private readonly manifest: ReplayManifest;
  private readonly options: ReplayProviderOptions;

  /**
   * Per-key call counter used to implement ordered response delivery for
   * repeated requests (same path/method or same RPC method+params).
   */
  private readonly callCounters = new Map<string, number>();

  constructor(manifest: ReplayManifest, options: ReplayProviderOptions = {}) {
    this.manifest = manifest;
    this.options = options;
  }

  // ── Command support check ──────────────────────────────────────────────

  /**
   * Verify that a named inspection command is listed in the manifest's
   * supportedCommands. Throws ReplayUnsupportedCommandError when the manifest
   * declares a list and the command is absent.
   *
   * Call this at the start of any command that is replay-aware.
   */
  assertCommandSupported(commandName: string): void {
    const supported = this.manifest.supportedCommands;
    if (!Array.isArray(supported) || supported.length === 0) return;
    if (this.options.enforceCommandSupport === false) return;
    if (!supported.includes(commandName)) {
      throw new ReplayUnsupportedCommandError(
        `Command "${commandName}" is not listed in this manifest's supportedCommands: [${supported.join(', ')}]. ` +
          `Invoke the command without --replay to use live data, or use a dataset that includes this command.`,
      );
    }
  }

  // ── Horizon fixture lookup ─────────────────────────────────────────────

  /**
   * Retrieve the next matching Horizon fixture for the given request.
   *
   * Ordering: when the same path+method has been requested multiple times,
   * candidates are consumed in the order they appear in the manifest.
   *
   * @throws ReplayMissingFixtureError  — no fixture matches the request
   * @throws ReplayAmbiguousFixtureError — multiple equally-scored fixtures match
   */
  getHorizonFixture<T = unknown>(
    path: string,
    method = 'GET',
    queryParams?: Record<string, string>,
  ): ReplayedResponse<T> {
    const horizonFixtures = this.manifest.fixtures.filter(
      (f): f is HorizonFixture => f.kind === 'horizon',
    );

    const scored = horizonFixtures
      .map((f, globalIndex) => ({
        fixture: f,
        globalIndex,
        score: horizonMatchScore(f, path, method, queryParams),
      }))
      .filter((entry) => entry.score > 0);

    if (scored.length === 0) {
      const qs = queryParams ? `?${normalizeQueryParams(queryParams)}` : '';
      throw new ReplayMissingFixtureError(
        `No replay fixture found for Horizon request: ${method.toUpperCase()} ${path}${qs}. ` +
          `Provide a fixture in the manifest or run without --replay to contact the live endpoint.`,
      );
    }

    const maxScore = Math.max(...scored.map((e) => e.score));
    const best = scored.filter((e) => e.score === maxScore);

    // Build a stable key for the call counter
    const key = `horizon:${method.toUpperCase()}:${path}:${normalizeQueryParams(queryParams)}`;
    const callIndex = this.callCounters.get(key) ?? 0;

    if (best.length > 1 && callIndex >= best.length) {
      throw new ReplayAmbiguousFixtureError(
        `Ambiguous replay fixture for Horizon request: ${method.toUpperCase()} ${path} — ` +
          `${best.length} equally-scored fixtures match and no additional call-ordered fixture is available. ` +
          `Add more specific queryParams to the fixture to disambiguate.`,
      );
    }

    const selected =
      best.length === 1 ? best[0] : best[callIndex % best.length];

    this.callCounters.set(key, callIndex + 1);

    return wrapHorizon<T>(selected.fixture);
  }

  // ── Soroban RPC fixture lookup ─────────────────────────────────────────

  /**
   * Retrieve the next matching Soroban RPC fixture.
   *
   * @throws ReplayMissingFixtureError  — no fixture matches the method+params
   * @throws ReplayAmbiguousFixtureError — multiple equally-scored fixtures match
   */
  getSorobanFixture<T = unknown>(
    method: string,
    params?: unknown,
  ): ReplayedResponse<T> {
    const sorobanFixtures = this.manifest.fixtures.filter(
      (f): f is SorobanFixture => f.kind === 'soroban',
    );

    const scored = sorobanFixtures
      .map((f, globalIndex) => ({
        fixture: f,
        globalIndex,
        score: sorobanMatchScore(f, method, params),
      }))
      .filter((entry) => entry.score > 0);

    if (scored.length === 0) {
      throw new ReplayMissingFixtureError(
        `No replay fixture found for Soroban RPC method: "${method}"${
          params !== undefined ? ` with params ${JSON.stringify(params)}` : ''
        }. Provide a fixture in the manifest or run without --replay to contact the live endpoint.`,
      );
    }

    const maxScore = Math.max(...scored.map((e) => e.score));
    const best = scored.filter((e) => e.score === maxScore);

    const key = `soroban:${method}:${JSON.stringify(params ?? null)}`;
    const callIndex = this.callCounters.get(key) ?? 0;

    if (best.length > 1 && callIndex >= best.length) {
      throw new ReplayAmbiguousFixtureError(
        `Ambiguous replay fixture for Soroban RPC method "${method}" — ` +
          `${best.length} equally-scored fixtures match and no additional call-ordered fixture is available. ` +
          `Add params to the fixture to disambiguate.`,
      );
    }

    const selected =
      best.length === 1 ? best[0] : best[callIndex % best.length];

    this.callCounters.set(key, callIndex + 1);

    return wrapSoroban<T>(selected.fixture);
  }

  // ── Summary helpers ────────────────────────────────────────────────────

  get fixtureCount(): number {
    return this.manifest.fixtures.length;
  }

  get manifestName(): string | undefined {
    return this.manifest.name;
  }

  get isRedacted(): boolean {
    return this.manifest.redacted === true;
  }
}

/**
 * Build a replay provider from a loaded manifest.
 * Convenience wrapper for the common case.
 */
export function createReplayProvider(
  manifest: ReplayManifest,
  options?: ReplayProviderOptions,
): ReplayProvider {
  return new ReplayProvider(manifest, options);
}
