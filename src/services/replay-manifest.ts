/**
 * ISSUE-360: Offline Diagnostic Replay Mode — Manifest Schema and Loader
 *
 * Defines the versioned manifest format for replay datasets and provides
 * loading, validation, and integrity-check utilities.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// ---------------------------------------------------------------------------
// Schema version
// ---------------------------------------------------------------------------

export const SUPPORTED_MANIFEST_VERSION = '1';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** HTTP status code preserved from the original Horizon response. */
export type HttpStatus = number;

/** A single captured Horizon HTTP request-response fixture. */
export interface HorizonFixture {
  /** Fixture kind discriminator. */
  kind: 'horizon';
  /**
   * URL path relative to the Horizon base URL, e.g. "/ledgers/42" or
   * "/accounts/GABC…?cursor=…". Leading slash is required.
   */
  path: string;
  /** HTTP method in upper-case (GET, POST, …). Defaults to "GET". */
  method?: string;
  /** Query parameters as a flat string-to-string map. */
  queryParams?: Record<string, string>;
  /** HTTP status code returned by the original server. */
  httpStatus: HttpStatus;
  /** The response body as a JSON value. */
  body: unknown;
  /** ISO-8601 timestamp when the exchange was captured. */
  capturedAt?: string;
  /**
   * Optional SHA-256 hex digest of JSON.stringify(body).
   * When present the loader verifies this before accepting the fixture.
   */
  bodyDigest?: string;
  /** Free-form note, useful for labelling error responses. */
  note?: string;
}

/** A single captured Soroban JSON-RPC request-response fixture. */
export interface SorobanFixture {
  /** Fixture kind discriminator. */
  kind: 'soroban';
  /** JSON-RPC method name, e.g. "getHealth" or "getLedgerEntries". */
  method: string;
  /** Request params as sent to the RPC endpoint. */
  params?: unknown;
  /** Whether the original response was a JSON-RPC error. */
  isError: boolean;
  /** RPC result value (when isError is false). */
  result?: unknown;
  /** RPC error object (when isError is true). */
  error?: { code: number; message: string; data?: unknown };
  /** ISO-8601 timestamp when the exchange was captured. */
  capturedAt?: string;
  /**
   * Optional SHA-256 hex digest of JSON.stringify(result ?? error).
   * When present the loader verifies this before accepting the fixture.
   */
  bodyDigest?: string;
  /** Free-form note. */
  note?: string;
}

export type AnyFixture = HorizonFixture | SorobanFixture;

/** Top-level replay manifest document. */
export interface ReplayManifest {
  /**
   * Schema version — must equal SUPPORTED_MANIFEST_VERSION.
   * Future breaking changes bump this value so old manifests remain loadable.
   */
  version: '1';
  /** Human-readable name for this dataset (optional). */
  name?: string;
  /** ISO-8601 timestamp when this manifest was created. */
  createdAt?: string;
  /**
   * Optional list of inspection command names that this dataset supports.
   * When present, unsupported commands can be detected early.
   */
  supportedCommands?: string[];
  /** Whether any fixtures in this dataset have been redacted. */
  redacted?: boolean;
  /** The ordered list of fixtures. */
  fixtures: AnyFixture[];
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

/** Diagnostic produced during manifest loading. */
export interface ManifestDiagnostic {
  level: 'error' | 'warning';
  message: string;
  fixtureIndex?: number;
}

export interface LoadManifestResult {
  manifest: ReplayManifest | null;
  diagnostics: ManifestDiagnostic[];
  /** true when integrity checks passed (or no digests were present). */
  integrityOk: boolean;
}

function digestOf(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function validateHorizonFixture(
  f: Partial<HorizonFixture>,
  index: number,
  diagnostics: ManifestDiagnostic[],
): boolean {
  let ok = true;
  if (typeof f.path !== 'string' || !f.path.startsWith('/')) {
    diagnostics.push({
      level: 'error',
      message: `Fixture ${index}: "path" must be a string starting with "/"`,
      fixtureIndex: index,
    });
    ok = false;
  }
  if (typeof f.httpStatus !== 'number') {
    diagnostics.push({
      level: 'error',
      message: `Fixture ${index}: "httpStatus" must be a number`,
      fixtureIndex: index,
    });
    ok = false;
  }
  if (f.body === undefined) {
    diagnostics.push({
      level: 'warning',
      message: `Fixture ${index}: "body" is missing; it will be treated as null`,
      fixtureIndex: index,
    });
  }
  return ok;
}

function validateSorobanFixture(
  f: Partial<SorobanFixture>,
  index: number,
  diagnostics: ManifestDiagnostic[],
): boolean {
  let ok = true;
  if (typeof f.method !== 'string' || !f.method.trim()) {
    diagnostics.push({
      level: 'error',
      message: `Fixture ${index}: "method" must be a non-empty string`,
      fixtureIndex: index,
    });
    ok = false;
  }
  if (typeof f.isError !== 'boolean') {
    diagnostics.push({
      level: 'error',
      message: `Fixture ${index}: "isError" must be a boolean`,
      fixtureIndex: index,
    });
    ok = false;
  }
  return ok;
}

function checkIntegrity(
  f: AnyFixture,
  index: number,
  diagnostics: ManifestDiagnostic[],
): boolean {
  const declared =
    f.kind === 'horizon' ? (f as HorizonFixture).bodyDigest : (f as SorobanFixture).bodyDigest;
  if (!declared) return true;

  const payload =
    f.kind === 'horizon'
      ? (f as HorizonFixture).body
      : ((f as SorobanFixture).result ?? (f as SorobanFixture).error);
  const actual = digestOf(payload);

  if (actual !== declared) {
    diagnostics.push({
      level: 'error',
      message: `Fixture ${index}: integrity check failed — declared digest ${declared} does not match computed digest ${actual}`,
      fixtureIndex: index,
    });
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Public loader
// ---------------------------------------------------------------------------

/**
 * Load and validate a replay manifest from a file path.
 *
 * Returns `manifest: null` and error diagnostics when the file cannot be read,
 * the JSON is malformed, the schema version is unsupported, or any fixture
 * fails a mandatory check.
 */
export function loadManifest(filePath: string): LoadManifestResult {
  const diagnostics: ManifestDiagnostic[] = [];

  // ── 1. Read file ──────────────────────────────────────────────────────────
  let raw: string;
  try {
    raw = fs.readFileSync(path.resolve(filePath), 'utf8');
  } catch (err) {
    diagnostics.push({
      level: 'error',
      message: `Cannot read manifest file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
    });
    return { manifest: null, diagnostics, integrityOk: false };
  }

  // ── 2. Parse JSON ─────────────────────────────────────────────────────────
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    diagnostics.push({
      level: 'error',
      message: `Manifest is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    });
    return { manifest: null, diagnostics, integrityOk: false };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    diagnostics.push({ level: 'error', message: 'Manifest root must be a JSON object' });
    return { manifest: null, diagnostics, integrityOk: false };
  }

  const doc = parsed as Record<string, unknown>;

  // ── 3. Version check ─────────────────────────────────────────────────────
  if (doc['version'] !== SUPPORTED_MANIFEST_VERSION) {
    diagnostics.push({
      level: 'error',
      message: `Unsupported manifest version "${doc['version']}"; this tool supports version "${SUPPORTED_MANIFEST_VERSION}"`,
    });
    return { manifest: null, diagnostics, integrityOk: false };
  }

  // ── 4. Fixtures array ────────────────────────────────────────────────────
  if (!Array.isArray(doc['fixtures'])) {
    diagnostics.push({ level: 'error', message: '"fixtures" must be an array' });
    return { manifest: null, diagnostics, integrityOk: false };
  }

  const rawFixtures = doc['fixtures'] as unknown[];
  const fixtures: AnyFixture[] = [];
  let hasErrors = false;
  let integrityOk = true;

  for (let i = 0; i < rawFixtures.length; i++) {
    const f = rawFixtures[i];
    if (typeof f !== 'object' || f === null || Array.isArray(f)) {
      diagnostics.push({
        level: 'error',
        message: `Fixture ${i}: each fixture must be a JSON object`,
        fixtureIndex: i,
      });
      hasErrors = true;
      continue;
    }

    const obj = f as Record<string, unknown>;
    const kind = obj['kind'];

    if (kind !== 'horizon' && kind !== 'soroban') {
      diagnostics.push({
        level: 'error',
        message: `Fixture ${i}: "kind" must be "horizon" or "soroban", got "${kind}"`,
        fixtureIndex: i,
      });
      hasErrors = true;
      continue;
    }

    if (kind === 'horizon') {
      const valid = validateHorizonFixture(obj as Partial<HorizonFixture>, i, diagnostics);
      if (!valid) { hasErrors = true; continue; }
    } else {
      const valid = validateSorobanFixture(obj as Partial<SorobanFixture>, i, diagnostics);
      if (!valid) { hasErrors = true; continue; }
    }

    const typedFixture = f as AnyFixture;
    const digestOk = checkIntegrity(typedFixture, i, diagnostics);
    if (!digestOk) integrityOk = false;

    fixtures.push(typedFixture);
  }

  if (hasErrors) {
    return { manifest: null, diagnostics, integrityOk: false };
  }

  const manifest: ReplayManifest = {
    version: '1',
    name: typeof doc['name'] === 'string' ? doc['name'] : undefined,
    createdAt: typeof doc['createdAt'] === 'string' ? doc['createdAt'] : undefined,
    supportedCommands: Array.isArray(doc['supportedCommands'])
      ? (doc['supportedCommands'] as string[]).filter((s) => typeof s === 'string')
      : undefined,
    redacted: typeof doc['redacted'] === 'boolean' ? doc['redacted'] : undefined,
    fixtures,
  };

  return { manifest, diagnostics, integrityOk };
}
