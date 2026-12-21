/**
 * Stellar SDK Transaction Serialization Compatibility (ISSUE-402).
 *
 * Runs curated transaction envelope fixtures through every stellar-base version
 * in the support matrix and checks that decoding and re-encoding preserves the
 * envelope byte-for-byte, the transaction hash, and the expected structure.
 *
 * Results distinguish genuine serialization defects (`mismatch`,
 * `decode-error`) from protocol features a version predates (`unsupported`).
 * Nothing is signed, submitted or fetched from the network.
 */

export const FIXTURE_SCHEMA_VERSION = '1.0.0';

/** An SDK under test. `module` is resolved with `require`. */
export interface SdkMatrixEntry {
  id: string;
  module: string;
}

/**
 * stellar-base versions covered by the compatibility suite. `@stellar/stellar-base`
 * is the version the SDK dependency resolves to; the aliased packages are dev
 * dependencies pinned to the previous and next major versions.
 */
export const SDK_SUPPORT_MATRIX: SdkMatrixEntry[] = [
  { id: 'stellar-base@12 (previous major)', module: 'stellar-base-v12' },
  { id: 'stellar-base (installed)', module: '@stellar/stellar-base' },
  { id: 'stellar-base@14 (next major)', module: 'stellar-base-v14' },
];

/**
 * Protocol features fixtures may declare, with the first stellar-base version
 * that can serialize them. A version below `since` that cannot decode the
 * fixture is reported as `unsupported`, not as a serialization failure.
 */
export const FEATURE_SUPPORT: Record<string, { since: string; description: string }> = {
  'envelope-v0': { since: '0.0.0', description: 'Legacy ENVELOPE_TYPE_TX_V0 envelopes' },
  'fee-bump': { since: '3.0.0', description: 'Fee-bump envelopes (CAP-15)' },
  'muxed-accounts': { since: '3.0.0', description: 'Muxed M... accounts (CAP-27)' },
  'preconditions-v2': { since: '7.0.0', description: 'Extended preconditions (CAP-21)' },
  soroban: { since: '10.0.0', description: 'Soroban host functions and transaction data' },
  'create-contract-v2': {
    since: '13.0.0',
    description: 'HOST_FUNCTION_TYPE_CREATE_CONTRACT_V2 with constructor arguments (protocol 22)',
  },
  'soroban-archived-entries': {
    since: '14.0.0',
    description: 'SorobanTransactionDataExt v1 archived entry indexes (protocol 23)',
  },
};

export interface FixtureExpectation {
  hash: string;
  sourceAccount: string;
  fee: string;
  sequence?: string;
  operationTypes: string[];
  memoType: string;
  signatureCount: number;
}

export interface TransactionFixture {
  id: string;
  description: string;
  provenance: string;
  envelopeType: 'envelopeTypeTx' | 'envelopeTypeTxV0' | 'envelopeTypeTxFeeBump';
  features?: string[];
  networkPassphrase: string;
  xdr: string;
  expected: FixtureExpectation;
}

export interface FixtureSet {
  schemaVersion: string;
  fixtures: TransactionFixture[];
}

export type CompatStatus = 'pass' | 'mismatch' | 'decode-error' | 'unsupported';

export interface CompatResult {
  fixtureId: string;
  sdk: string;
  sdkVersion: string;
  status: CompatStatus;
  /** Field-level differences, or the decode error message. */
  details: string[];
}

export interface SdkStatus {
  id: string;
  module: string;
  version: string | null;
  available: boolean;
  error?: string;
}

export interface CompatReport {
  schemaVersion: string;
  ok: boolean;
  sdks: SdkStatus[];
  fixtureErrors: string[];
  results: CompatResult[];
  summary: Record<CompatStatus, number> & { fixtures: number };
}

const ENVELOPE_TYPES = ['envelopeTypeTx', 'envelopeTypeTxV0', 'envelopeTypeTxFeeBump'];

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

/**
 * Validate fixture metadata before any fixture is executed. Returns the valid
 * fixtures plus one error message per rejected fixture or set-level problem.
 */
export function validateFixtureSet(input: unknown): {
  fixtures: TransactionFixture[];
  errors: string[];
} {
  const errors: string[] = [];
  const set = input as Partial<FixtureSet> | null;
  if (!set || typeof set !== 'object' || !Array.isArray(set.fixtures)) {
    return { fixtures: [], errors: ['Fixture set must be an object with a "fixtures" array.'] };
  }
  if (set.schemaVersion !== FIXTURE_SCHEMA_VERSION) {
    errors.push(
      `Unsupported schemaVersion "${String(set.schemaVersion)}" (expected ${FIXTURE_SCHEMA_VERSION}).`,
    );
    return { fixtures: [], errors };
  }

  const seen = new Set<string>();
  const fixtures: TransactionFixture[] = [];
  set.fixtures.forEach((raw: any, index) => {
    const label = typeof raw?.id === 'string' && raw.id ? raw.id : `#${index}`;
    const problems: string[] = [];
    if (typeof raw?.id !== 'string' || !raw.id) problems.push('missing id');
    else if (seen.has(raw.id)) problems.push('duplicate id');
    for (const key of ['description', 'provenance', 'networkPassphrase', 'xdr']) {
      if (typeof raw?.[key] !== 'string' || !raw[key]) problems.push(`missing ${key}`);
    }
    if (!ENVELOPE_TYPES.includes(raw?.envelopeType)) {
      problems.push(`envelopeType must be one of ${ENVELOPE_TYPES.join(', ')}`);
    }
    for (const feature of raw?.features ?? []) {
      if (!FEATURE_SUPPORT[feature]) problems.push(`unknown feature "${feature}"`);
    }
    const exp = raw?.expected;
    if (!exp || typeof exp !== 'object') {
      problems.push('missing expected');
    } else {
      for (const key of ['hash', 'sourceAccount', 'fee', 'memoType']) {
        if (typeof exp[key] !== 'string') problems.push(`expected.${key} must be a string`);
      }
      if (!Array.isArray(exp.operationTypes))
        problems.push('expected.operationTypes must be an array');
      if (typeof exp.signatureCount !== 'number')
        problems.push('expected.signatureCount must be a number');
    }
    if (problems.length > 0) {
      errors.push(`Fixture ${label}: ${problems.join('; ')}`);
    } else {
      seen.add(raw.id);
      fixtures.push(raw as TransactionFixture);
    }
  });
  return { fixtures, errors };
}

/** Load an SDK module; missing modules are reported as unavailable, not thrown. */
export function loadSdk(entry: SdkMatrixEntry): { status: SdkStatus; sdk?: any } {
  try {
    // Modules are chosen at runtime from the matrix, so a dynamic require is needed.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sdk = require(entry.module);
    let version: string | null = null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      version = require(`${entry.module}/package.json`).version;
    } catch {
      version = null;
    }
    return { status: { ...entry, version, available: true }, sdk };
  } catch (err) {
    return {
      status: {
        ...entry,
        version: null,
        available: false,
        error: err instanceof Error ? err.message.split('\n')[0] : String(err),
      },
    };
  }
}

function describeStructure(tx: any): FixtureExpectation {
  const inner = tx.innerTransaction ?? tx;
  return {
    hash: tx.hash().toString('hex'),
    sourceAccount: tx.feeSource ?? tx.source,
    fee: String(tx.fee),
    ...(tx.innerTransaction ? {} : { sequence: String(tx.sequence) }),
    operationTypes: inner.operations.map((op: { type: string }) => op.type),
    memoType: inner.memo.type,
    signatureCount: tx.signatures.length,
  };
}

function diffStructure(expected: FixtureExpectation, actual: FixtureExpectation): string[] {
  const diffs: string[] = [];
  for (const key of Object.keys(expected) as (keyof FixtureExpectation)[]) {
    const a = JSON.stringify(actual[key]);
    const e = JSON.stringify(expected[key]);
    if (a !== e) diffs.push(`${key}: expected ${e}, got ${a}`);
  }
  return diffs;
}

/** Run one fixture through one SDK. */
export function checkFixture(
  fixture: TransactionFixture,
  sdk: any,
  sdkVersion: string,
): CompatResult {
  const base = { fixtureId: fixture.id, sdk: '', sdkVersion };
  const unsupportedBy = (fixture.features ?? []).filter(
    (f) => compareVersions(sdkVersion, FEATURE_SUPPORT[f].since) < 0,
  );

  let details: string[] = [];
  try {
    const envelope = sdk.xdr.TransactionEnvelope.fromXDR(fixture.xdr, 'base64');
    if (envelope.switch().name !== fixture.envelopeType) {
      details.push(`envelopeType: expected ${fixture.envelopeType}, got ${envelope.switch().name}`);
    }
    if (envelope.toXDR('base64') !== fixture.xdr) {
      details.push('raw XDR round trip changed the encoded envelope');
    }
    const tx = sdk.TransactionBuilder.fromXDR(fixture.xdr, fixture.networkPassphrase);
    if (tx.toXDR() !== fixture.xdr) {
      details.push('TransactionBuilder round trip changed the encoded envelope');
    }
    details = details.concat(diffStructure(fixture.expected, describeStructure(tx)));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (unsupportedBy.length > 0) {
      return {
        ...base,
        status: 'unsupported',
        details: unsupportedBy.map(
          (f) => `${f} requires stellar-base >= ${FEATURE_SUPPORT[f].since} (${message})`,
        ),
      };
    }
    return { ...base, status: 'decode-error', details: [message] };
  }
  return { ...base, status: details.length === 0 ? 'pass' : 'mismatch', details };
}

/**
 * Run every valid fixture against every available SDK in the matrix. Invalid
 * fixtures and unavailable SDKs are reported but not executed; `ok` is false
 * when any fixture is invalid or any result is a mismatch or decode error.
 */
export function runSerializationCompat(
  fixtureSet: unknown,
  matrix: SdkMatrixEntry[] = SDK_SUPPORT_MATRIX,
  loader: (entry: SdkMatrixEntry) => { status: SdkStatus; sdk?: any } = loadSdk,
): CompatReport {
  const { fixtures, errors } = validateFixtureSet(fixtureSet);
  const loaded = matrix.map(loader);
  const results: CompatResult[] = [];

  for (const fixture of fixtures) {
    for (const { status, sdk } of loaded) {
      if (!status.available) continue;
      const result = checkFixture(fixture, sdk, status.version ?? '0.0.0');
      results.push({ ...result, sdk: status.id });
    }
  }

  const count = (s: CompatStatus) => results.filter((r) => r.status === s).length;
  const summary = {
    fixtures: fixtures.length,
    pass: count('pass'),
    mismatch: count('mismatch'),
    'decode-error': count('decode-error'),
    unsupported: count('unsupported'),
  };
  return {
    schemaVersion: FIXTURE_SCHEMA_VERSION,
    ok: errors.length === 0 && summary.mismatch === 0 && summary['decode-error'] === 0,
    sdks: loaded.map((l) => l.status),
    fixtureErrors: errors,
    results,
    summary,
  };
}
