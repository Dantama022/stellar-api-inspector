/**
 * SDK Interoperability Test Harness (ISSUE-373)
 *
 * A fixture-driven framework for evaluating whether Stellar SDK implementations
 * produce compatible results when performing equivalent operations.
 *
 * Design goals:
 *  - Observable interoperability rather than identical SDK APIs.
 *  - Versioned, externally generated fixtures.
 *  - Optional execution of installed SDK adapters.
 *  - Clear reports distinguishing genuine incompatibilities from unsupported
 *    features, missing adapters, and adapter execution failures.
 *  - No private keys or production credentials are ever required.
 */

/* -------------------------------------------------------------------------- */
/* Schema version                                                             */
/* -------------------------------------------------------------------------- */

export const INTEROP_SCHEMA_VERSION = '1.0' as const;

/* -------------------------------------------------------------------------- */
/* Operation names                                                            */
/* -------------------------------------------------------------------------- */

export const INTEROP_OPERATIONS = [
  'deriveAddress',
  'formatAsset',
  'formatLiquidityPoolId',
  'buildTransaction',
  'feeAndNetworkConfig',
  'sorobanContractAddress',
  'sorobanInvokeParams',
] as const;

export type InteropOperation = (typeof INTEROP_OPERATIONS)[number];

export function isInteropOperation(value: unknown): value is InteropOperation {
  return typeof value === 'string' && (INTEROP_OPERATIONS as readonly string[]).includes(value);
}

/* -------------------------------------------------------------------------- */
/* Fixture schema                                                             */
/* -------------------------------------------------------------------------- */

export interface InteropFixture {
  /** Schema version of this fixture document. */
  schemaVersion: string;
  /** Stable identifier for the fixture. */
  id: string;
  /** Operation the fixture exercises. */
  operation: InteropOperation;
  /** Human readable description. */
  description?: string;
  /** Shared inputs passed verbatim to every adapter. */
  inputs: Record<string, unknown>;
  /** Expected normalized output shared across SDKs. */
  expected: unknown;
  /** Optional per-field notes / tolerances. */
  notes?: string[];
}

export interface FixtureValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validate a fixture document against the versioned fixture schema.
 */
export function validateFixture(input: unknown): FixtureValidationResult {
  const errors: string[] = [];

  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { valid: false, errors: ['Fixture must be a JSON object'] };
  }

  const fixture = input as Record<string, unknown>;

  if (typeof fixture.schemaVersion !== 'string' || fixture.schemaVersion.length === 0) {
    errors.push('schemaVersion must be a non-empty string');
  } else if (fixture.schemaVersion !== INTEROP_SCHEMA_VERSION) {
    errors.push(
      `Unsupported schemaVersion "${fixture.schemaVersion}" (expected "${INTEROP_SCHEMA_VERSION}")`,
    );
  }

  if (typeof fixture.id !== 'string' || fixture.id.trim().length === 0) {
    errors.push('id must be a non-empty string');
  }

  if (!isInteropOperation(fixture.operation)) {
    errors.push(
      `operation must be one of: ${INTEROP_OPERATIONS.join(', ')}`,
    );
  }

  if (
    fixture.inputs === null ||
    typeof fixture.inputs !== 'object' ||
    Array.isArray(fixture.inputs)
  ) {
    errors.push('inputs must be an object');
  }

  if (!('expected' in fixture)) {
    errors.push('expected is required');
  }

  if (fixture.description !== undefined && typeof fixture.description !== 'string') {
    errors.push('description must be a string when provided');
  }

  if (
    fixture.notes !== undefined &&
    (!Array.isArray(fixture.notes) || fixture.notes.some((n) => typeof n !== 'string'))
  ) {
    errors.push('notes must be an array of strings when provided');
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Parse a fixture document from a JSON string or object.
 */
export function parseFixture(input: string | unknown): InteropFixture {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch (err) {
      throw new Error(
        `Failed to parse fixture JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const validation = validateFixture(raw);
  if (!validation.valid) {
    throw new Error(`Invalid interoperability fixture: ${validation.errors.join('; ')}`);
  }

  return raw as InteropFixture;
}

/* -------------------------------------------------------------------------- */
/* Adapter interface                                                          */
/* -------------------------------------------------------------------------- */

export interface AdapterContext {
  /** Fixture being executed. */
  fixture: InteropFixture;
  /** Shared inputs (convenience alias). */
  inputs: Record<string, unknown>;
}

export interface SdkAdapter {
  /** SDK name, e.g. "js-stellar-sdk". */
  name: string;
  /** SDK version, e.g. "12.1.0". */
  version: string;
  /** Optional human readable description. */
  description?: string;
  /** Operations implemented by this adapter. */
  operations: Partial<Record<InteropOperation, (ctx: AdapterContext) => unknown | Promise<unknown>>>;
}

export interface AdapterRegistration {
  name: string;
  version: string;
  description?: string;
  operations: InteropOperation[];
}

/* -------------------------------------------------------------------------- */
/* Adapter registry                                                           */
/* -------------------------------------------------------------------------- */

export class AdapterRegistry {
  private adapters = new Map<string, SdkAdapter>();

  private key(name: string, version: string): string {
    return `${name}@${version}`;
  }

  /**
   * Register an adapter. Throws if an adapter with the same name+version exists.
   */
  register(adapter: SdkAdapter): void {
    if (!adapter.name || !adapter.version) {
      throw new Error('Adapter must declare a name and version');
    }
    const key = this.key(adapter.name, adapter.version);
    if (this.adapters.has(key)) {
      throw new Error(`Adapter already registered: ${key}`);
    }
    this.adapters.set(key, adapter);
  }

  /** Register or replace an adapter. */
  registerOrReplace(adapter: SdkAdapter): void {
    if (!adapter.name || !adapter.version) {
      throw new Error('Adapter must declare a name and version');
    }
    this.adapters.set(this.key(adapter.name, adapter.version), adapter);
  }

  get(name: string, version: string): SdkAdapter | undefined {
    return this.adapters.get(this.key(name, version));
  }

  has(name: string, version: string): boolean {
    return this.adapters.has(this.key(name, version));
  }

  list(): AdapterRegistration[] {
    return Array.from(this.adapters.values()).map((a) => ({
      name: a.name,
      version: a.version,
      description: a.description,
      operations: Object.keys(a.operations).filter(isInteropOperation),
    }));
  }

  /** All registered versions for a given SDK name. */
  versionsOf(name: string): string[] {
    return Array.from(this.adapters.values())
      .filter((a) => a.name === name)
      .map((a) => a.version)
      .sort();
  }

  clear(): void {
    this.adapters.clear();
  }
}

/* -------------------------------------------------------------------------- */
/* Normalization                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Canonicalize an output value so equivalent representations compare equal
 * without masking meaningful differences.
 *
 * Rules:
 *  - Object keys are sorted recursively.
 *  - Strings are trimmed; hex strings are lowercased and normalized to a
 *    consistent prefix-free form only when they are clearly hex.
 *  - Base64 strings are preserved (case-sensitive) but whitespace trimmed.
 *  - Numeric strings that represent integers are normalized to canonical
 *    decimal form (no leading zeros, no "+").
 *  - Arrays preserve order.
 */
export function normalizeOutput(value: unknown): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value;
    return String(value);
  }

  if (typeof value === 'boolean') return value;

  if (typeof value === 'string') {
    return normalizeString(value);
  }

  if (Array.isArray(value)) {
    return value.map((v) => normalizeOutput(v));
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = normalizeOutput(obj[key]);
    }
    return sorted;
  }

  return value;
}

const HEX_RE = /^(0x)?[0-9a-fA-F]+$/;
const INT_STRING_RE = /^[+-]?\d+$/;

function normalizeString(input: string): string {
  const trimmed = input.trim();

  // Normalize integer-like strings (e.g. "007" -> "7", "+5" -> "5").
  if (INT_STRING_RE.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isSafeInteger(n)) {
      return String(n);
    }
  }

  // Normalize hex strings: lowercase and strip 0x prefix.
  if (HEX_RE.test(trimmed) && trimmed.replace(/^0x/i, '').length >= 2) {
    return trimmed.replace(/^0x/i, '').toLowerCase();
  }

  return trimmed;
}

/**
 * Deep structural equality on normalized values.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const ak = Object.keys(ao).sort();
    const bk = Object.keys(bo).sort();
    if (ak.length !== bk.length) return false;
    return ak.every((k, i) => k === bk[i] && deepEqual(ao[k], bo[k]));
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Comparison engine                                                          */
/* -------------------------------------------------------------------------- */

export type InteropClassification =
  | 'compatible'
  | 'incompatible'
  | 'unsupported'
  | 'inconclusive';

export interface AdapterResult {
  adapter: string;
  version: string;
  classification: InteropClassification;
  /** Raw output returned by the adapter (if any). */
  rawOutput?: unknown;
  /** Normalized output used for comparison (if any). */
  normalizedOutput?: unknown;
  /** Normalized expected output. */
  normalizedExpected?: unknown;
  /** Error message if adapter execution failed. */
  error?: string;
  /** Whether the failure was an execution failure (vs compatibility). */
  executionFailed?: boolean;
  /** Human readable explanation. */
  detail?: string;
}

export interface FixtureComparison {
  fixtureId: string;
  operation: InteropOperation;
  inputs: Record<string, unknown>;
  expected: unknown;
  normalizedExpected: unknown;
  results: AdapterResult[];
  /** Overall classification across all adapters. */
  overall: InteropClassification;
}

export interface InteropReport {
  schemaVersion: string;
  generatedAt: string;
  fixtures: FixtureComparison[];
  summary: {
    totalFixtures: number;
    compatible: number;
    incompatible: number;
    unsupported: number;
    inconclusive: number;
  };
}

export interface ComparisonOptions {
  /** Adapters to run. If omitted, all registered adapters are used. */
  adapters?: Array<{ name: string; version: string }>;
  /** Optional custom fixtures to include. */
  fixtures?: InteropFixture[];
}

/**
 * Compare a single fixture across the provided adapters.
 */
export async function compareFixture(
  fixture: InteropFixture,
  registry: AdapterRegistry,
  adapterRefs?: Array<{ name: string; version: string }>,
): Promise<FixtureComparison> {
  const normalizedExpected = normalizeOutput(fixture.expected);
  const refs = adapterRefs ?? registry.list().map((a) => ({ name: a.name, version: a.version }));

  const results: AdapterResult[] = [];

  for (const ref of refs) {
    const adapter = registry.get(ref.name, ref.version);
    if (!adapter) {
      results.push({
        adapter: ref.name,
        version: ref.version,
        classification: 'inconclusive',
        error: `Adapter not registered: ${ref.name}@${ref.version}`,
        executionFailed: true,
        detail: 'Missing adapter',
      });
      continue;
    }

    const op = adapter.operations[fixture.operation];
    if (!op) {
      results.push({
        adapter: adapter.name,
        version: adapter.version,
        classification: 'unsupported',
        detail: `Adapter does not implement operation "${fixture.operation}"`,
      });
      continue;
    }

    try {
      const rawOutput = await op({ fixture, inputs: fixture.inputs });
      const normalizedOutput = normalizeOutput(rawOutput);
      const compatible = deepEqual(normalizedOutput, normalizedExpected);

      results.push({
        adapter: adapter.name,
        version: adapter.version,
        classification: compatible ? 'compatible' : 'incompatible',
        rawOutput,
        normalizedOutput,
        normalizedExpected,
        detail: compatible
          ? 'Normalized output matches expected'
          : 'Normalized output differs from expected',
      });
    } catch (err) {
      results.push({
        adapter: adapter.name,
        version: adapter.version,
        classification: 'inconclusive',
        error: err instanceof Error ? err.message : String(err),
        executionFailed: true,
        detail: 'Adapter execution failed',
      });
    }
  }

  const overall = computeOverall(results);

  return {
    fixtureId: fixture.id,
    operation: fixture.operation,
    inputs: fixture.inputs,
    expected: fixture.expected,
    normalizedExpected,
    results,
    overall,
  };
}

function computeOverall(results: AdapterResult[]): InteropClassification {
  if (results.length === 0) return 'inconclusive';
  if (results.some((r) => r.classification === 'incompatible')) return 'incompatible';
  if (results.every((r) => r.classification === 'compatible')) return 'compatible';
  if (results.every((r) => r.classification === 'unsupported')) return 'unsupported';
  return 'inconclusive';
}

/**
 * Run all fixtures against the registry and produce a machine-readable report.
 */
export async function runInteropComparison(
  registry: AdapterRegistry,
  fixtures: InteropFixture[],
  options: ComparisonOptions = {},
): Promise<InteropReport> {
  const allFixtures = [...fixtures, ...(options.fixtures ?? [])];
  const comparisons: FixtureComparison[] = [];

  for (const fixture of allFixtures) {
    comparisons.push(await compareFixture(fixture, registry, options.adapters));
  }

  const summary = {
    totalFixtures: comparisons.length,
    compatible: comparisons.filter((c) => c.overall === 'compatible').length,
    incompatible: comparisons.filter((c) => c.overall === 'incompatible').length,
    unsupported: comparisons.filter((c) => c.overall === 'unsupported').length,
    inconclusive: comparisons.filter((c) => c.overall === 'inconclusive').length,
  };

  return {
    schemaVersion: INTEROP_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    fixtures: comparisons,
    summary,
  };
}

/* -------------------------------------------------------------------------- */
/* Built-in fixtures                                                          */
/* -------------------------------------------------------------------------- */

export const BUILTIN_FIXTURES: InteropFixture[] = [
  {
    schemaVersion: INTEROP_SCHEMA_VERSION,
    id: 'address-derivation-001',
    operation: 'deriveAddress',
    description: 'Derive a Stellar public key from a deterministic seed',
    inputs: {
      seed: '0000000000000000000000000000000000000000000000000000000000000001',
    },
    expected: {
      publicKey: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    },
  },
  {
    schemaVersion: INTEROP_SCHEMA_VERSION,
    id: 'asset-format-001',
    operation: 'formatAsset',
    description: 'Format a native and a credit asset identifier',
    inputs: {
      code: 'USD',
      issuer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    },
    expected: {
      assetType: 'credit_alphanum4',
      canonical: 'USD:GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    },
  },
  {
    schemaVersion: INTEROP_SCHEMA_VERSION,
    id: 'liquidity-pool-id-001',
    operation: 'formatLiquidityPoolId',
    description: 'Represent a liquidity pool identifier in hex',
    inputs: {
      assetA: 'native',
      assetB: 'USD:GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      fee: 30,
    },
    expected: {
      poolId: '0000000000000000000000000000000000000000000000000000000000000000',
    },
  },
  {
    schemaVersion: INTEROP_SCHEMA_VERSION,
    id: 'transaction-build-001',
    operation: 'buildTransaction',
    description: 'Construct a payment transaction from equivalent inputs',
    inputs: {
      sourceAccount: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      sequence: '1',
      fee: '100',
      networkPassphrase: 'Test SDF Network ; September 2015',
      operations: [
        {
          type: 'payment',
          destination: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
          asset: 'native',
          amount: '10.0000000',
        },
      ],
    },
    expected: {
      fee: '100',
      sequence: '1',
      operationCount: 1,
    },
  },
  {
    schemaVersion: INTEROP_SCHEMA_VERSION,
    id: 'fee-network-config-001',
    operation: 'feeAndNetworkConfig',
    description: 'Resolve fee and network configuration for a test network',
    inputs: {
      networkPassphrase: 'Test SDF Network ; September 2015',
      baseFee: '100',
    },
    expected: {
      networkPassphrase: 'Test SDF Network ; September 2015',
      baseFee: '100',
    },
  },
  {
    schemaVersion: INTEROP_SCHEMA_VERSION,
    id: 'soroban-contract-address-001',
    operation: 'sorobanContractAddress',
    description: 'Derive a Soroban contract address from a deterministic input',
    inputs: {
      networkPassphrase: 'Test SDF Network ; September 2015',
      contractId: '0000000000000000000000000000000000000000000000000000000000000000',
    },
    expected: {
      contractAddress: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
    },
  },
  {
    schemaVersion: INTEROP_SCHEMA_VERSION,
    id: 'soroban-invoke-params-001',
    operation: 'sorobanInvokeParams',
    description: 'Prepare Soroban invocation parameters',
    inputs: {
      contractAddress: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
      functionName: 'transfer',
      args: ['GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '100'],
    },
    expected: {
      functionName: 'transfer',
      argCount: 2,
    },
  },
];

/* -------------------------------------------------------------------------- */
/* Convenience helpers                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Create a registry pre-populated with the provided adapters.
 */
export function createRegistry(adapters: SdkAdapter[] = []): AdapterRegistry {
  const registry = new AdapterRegistry();
  for (const adapter of adapters) {
    registry.register(adapter);
  }
  return registry;
}

/**
 * Serialize an interoperability report to a JSON string.
 */
export function serializeReport(report: InteropReport): string {
  return JSON.stringify(report, null, 2);
}