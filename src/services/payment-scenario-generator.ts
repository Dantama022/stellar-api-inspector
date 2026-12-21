/**
 * Stellar Payment Integration Test Scenario Generator (ISSUE-403).
 *
 * Generates repeatable payment test scenarios (valid, boundary and invalid)
 * from a developer-supplied configuration and a seed. Every scenario carries:
 *
 * - `local`: whether the SDK accepts the payment operation and memo. This is
 *   computed deterministically during generation, offline.
 * - `expected`: the configured expectation for the network outcome. It is an
 *   assumption (`basis: "configured-expectation"`), not a network result.
 * - `assumptions`: ledger conditions the expectation depends on.
 *
 * Generation never creates accounts, signs, submits, or contacts a network.
 * `checkScenariosOnNetwork` is an optional, explicitly requested, read-only
 * Horizon lookup that records observed ledger state next to each expectation.
 */

import { createHash } from 'crypto';
import { Asset, Memo, Networks, Operation, StrKey } from '@stellar/stellar-sdk';

export const SCENARIO_SCHEMA_VERSION = '1.0.0';

export type ScenarioCategory = 'valid' | 'boundary' | 'invalid';
export type MemoKind = 'none' | 'text' | 'id' | 'hash' | 'return';
export type TrustlineState = 'present' | 'missing' | 'unauthorized';

export interface ScenarioAssetConfig {
  code: string;
  issuer?: string;
  /** Destination trustline state assumed for this asset. Default: present. */
  trustline?: TrustlineState;
  /** Destination trustline limit, used for limit boundary cases. */
  limit?: string;
}

export interface NetworkExpectation {
  outcome: 'success' | 'failure';
  /** Horizon operation result code expected on failure, e.g. op_no_trust. */
  resultCode?: string;
}

export interface PaymentScenarioConfig {
  seed: number | string;
  /** Valid scenarios generated per asset. Default 3. */
  count?: number;
  sources: string[];
  destinations: string[];
  assets?: (ScenarioAssetConfig | 'native')[];
  memoTypes?: MemoKind[];
  amount?: { min?: string; max?: string };
  categories?: ScenarioCategory[];
  /** Override the expected network outcome for a rule, keyed by rule id. */
  expectations?: Record<string, NetworkExpectation>;
}

export interface ScenarioPayment {
  source: string;
  destination: string;
  asset: { type: 'native' } | { type: 'issued'; code: string; issuer: string };
  amount: string;
  memo: { type: MemoKind; value?: string };
}

export interface PaymentScenario {
  id: string;
  category: ScenarioCategory;
  rule: string;
  description: string;
  payment: ScenarioPayment;
  local: { valid: boolean; error?: string };
  /** Null when the payment cannot be built, so it can never reach the network. */
  expected: (NetworkExpectation & { basis: 'configured-expectation' }) | null;
  assumptions: string[];
}

export interface ScenarioFixture {
  schemaVersion: string;
  generator: 'payment-scenario-generator';
  seed: string;
  configHash: string;
  scenarios: PaymentScenario[];
  summary: Record<ScenarioCategory, number> & { total: number };
}

const STROOPS_PER_UNIT = 10_000_000n;
const MAX_INT64 = 9223372036854775807n;
const MAX_UINT64 = 18446744073709551615n;
const CATEGORIES: ScenarioCategory[] = ['valid', 'boundary', 'invalid'];
const MEMO_KINDS: MemoKind[] = ['none', 'text', 'id', 'hash', 'return'];

// ---------------------------------------------------------------------------
// Config validation
// ---------------------------------------------------------------------------

function isAmount(value: unknown): value is string {
  return typeof value === 'string' && /^\d+(\.\d{1,7})?$/.test(value);
}

function toStroops(amount: string): bigint {
  const [whole, frac = ''] = amount.split('.');
  return BigInt(whole) * STROOPS_PER_UNIT + BigInt(frac.padEnd(7, '0'));
}

function fromStroops(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_UNIT;
  const frac = (stroops % STROOPS_PER_UNIT).toString().padStart(7, '0');
  return `${whole}.${frac}`;
}

/** Returns a list of problems; an empty list means the config is usable. */
export function validateScenarioConfig(input: unknown): string[] {
  const errors: string[] = [];
  const c = input as Partial<PaymentScenarioConfig> | null;
  if (!c || typeof c !== 'object') return ['Configuration must be a JSON object.'];

  if (typeof c.seed !== 'number' && (typeof c.seed !== 'string' || c.seed === '')) {
    errors.push('seed is required (number or non-empty string) so scenarios are reproducible.');
  }
  if (c.count !== undefined && (!Number.isInteger(c.count) || c.count < 1 || c.count > 1000)) {
    errors.push('count must be an integer between 1 and 1000.');
  }
  for (const key of ['sources', 'destinations'] as const) {
    const list = c[key];
    if (!Array.isArray(list) || list.length === 0) {
      errors.push(`${key} must be a non-empty array of account IDs.`);
      continue;
    }
    list.forEach((id, i) => {
      const ok =
        StrKey.isValidEd25519PublicKey(id) ||
        (key === 'destinations' && StrKey.isValidMed25519PublicKey(id));
      if (!ok) errors.push(`${key}[${i}] "${String(id)}" is not a valid account ID.`);
    });
  }
  (c.assets ?? []).forEach((a, i) => {
    if (a === 'native') return;
    if (!a || typeof a !== 'object') {
      errors.push(`assets[${i}] must be "native" or an object.`);
      return;
    }
    if (!/^[a-zA-Z0-9]{1,12}$/.test(a.code ?? '')) {
      errors.push(`assets[${i}].code must be 1-12 alphanumeric characters.`);
    }
    if (a.code !== 'XLM' && !StrKey.isValidEd25519PublicKey(a.issuer ?? '')) {
      errors.push(`assets[${i}].issuer must be a valid account ID.`);
    }
    if (a.trustline && !['present', 'missing', 'unauthorized'].includes(a.trustline)) {
      errors.push(`assets[${i}].trustline must be present, missing or unauthorized.`);
    }
    if (a.limit !== undefined && !isAmount(a.limit)) {
      errors.push(`assets[${i}].limit must be a decimal amount with at most 7 decimals.`);
    }
  });
  for (const m of c.memoTypes ?? []) {
    if (!MEMO_KINDS.includes(m)) errors.push(`Unsupported memo type "${m}".`);
  }
  for (const cat of c.categories ?? []) {
    if (!CATEGORIES.includes(cat)) errors.push(`Unsupported category "${cat}".`);
  }
  const { min, max } = c.amount ?? {};
  if (min !== undefined && !isAmount(min)) errors.push('amount.min must be a decimal amount.');
  if (max !== undefined && !isAmount(max)) errors.push('amount.max must be a decimal amount.');
  if (isAmount(min) && isAmount(max) && toStroops(min) > toStroops(max)) {
    errors.push('amount.min must not exceed amount.max.');
  }
  if (isAmount(min) && toStroops(min) === 0n) errors.push('amount.min must be greater than zero.');
  for (const [rule, exp] of Object.entries(c.expectations ?? {})) {
    if (!exp || !['success', 'failure'].includes(exp.outcome)) {
      errors.push(`expectations.${rule}.outcome must be "success" or "failure".`);
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Deterministic randomness
// ---------------------------------------------------------------------------

/** mulberry32 seeded from SHA-256 of the seed, so string and number seeds work. */
function createRng(seed: string): () => number {
  let state = createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

/** Build the payment with the SDK to determine whether it is locally valid. */
export function validatePaymentLocally(payment: ScenarioPayment): {
  valid: boolean;
  error?: string;
} {
  try {
    const asset =
      payment.asset.type === 'native'
        ? Asset.native()
        : new Asset(payment.asset.code, payment.asset.issuer);
    Operation.payment({ destination: payment.destination, asset, amount: payment.amount });
    const { type, value } = payment.memo;
    if (type === 'id' && !(/^\d+$/.test(value ?? '') && BigInt(value as string) <= MAX_UINT64)) {
      throw new Error(`memo id "${value}" is not an unsigned 64-bit integer`);
    }
    const memo = type === 'none' ? Memo.none() : new Memo(type, value ?? '');
    // Encoding catches limits the constructors do not check.
    memo.toXDRObject().toXDR();
    return { valid: true };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as any)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Generate a scenario fixture. Throws if the configuration is invalid; call
 * `validateScenarioConfig` first to report problems without throwing.
 */
export function generatePaymentScenarios(config: PaymentScenarioConfig): ScenarioFixture {
  const errors = validateScenarioConfig(config);
  if (errors.length > 0)
    throw new Error(`Invalid scenario configuration:\n- ${errors.join('\n- ')}`);

  const seed = String(config.seed);
  const rng = createRng(seed);
  const pick = <T>(list: T[]): T => list[Math.floor(rng() * list.length)];
  const count = config.count ?? 3;
  const categories = new Set(config.categories ?? CATEGORIES);
  const memoKinds = config.memoTypes ?? MEMO_KINDS;
  const minStroops = toStroops(config.amount?.min ?? '1');
  const maxStroops = toStroops(config.amount?.max ?? '1000');
  const assets = (config.assets ?? ['native']).map(
    (a): ScenarioAssetConfig =>
      a === 'native' || a.code === 'XLM' ? { code: 'XLM' } : { trustline: 'present', ...a },
  );

  const randomAmount = () => {
    const span = maxStroops - minStroops;
    const offset = BigInt(Math.floor(rng() * Number(span + 1n)));
    return fromStroops(minStroops + offset);
  };
  const randomMemo = (): ScenarioPayment['memo'] => {
    const type = pick(memoKinds);
    if (type === 'none') return { type };
    if (type === 'text') return { type, value: `test-${Math.floor(rng() * 1e8)}` };
    if (type === 'id') return { type, value: String(Math.floor(rng() * 2 ** 32)) };
    const bytes = Buffer.alloc(32);
    for (let i = 0; i < 32; i++) bytes[i] = Math.floor(rng() * 256);
    return { type, value: bytes.toString('hex') };
  };
  const assetOf = (a: ScenarioAssetConfig): ScenarioPayment['asset'] =>
    a.code === 'XLM'
      ? { type: 'native' }
      : { type: 'issued', code: a.code, issuer: a.issuer as string };
  const label = (a: ScenarioAssetConfig) => (a.code === 'XLM' ? 'XLM' : a.code);
  const basePayment = (a: ScenarioAssetConfig): ScenarioPayment => ({
    source: pick(config.sources),
    destination: pick(config.destinations),
    asset: assetOf(a),
    amount: randomAmount(),
    memo: randomMemo(),
  });

  const scenarios: PaymentScenario[] = [];
  const ruleCounters = new Map<string, number>();

  const add = (
    category: ScenarioCategory,
    rule: string,
    description: string,
    payment: ScenarioPayment,
    defaultExpectation: NetworkExpectation,
    assumptions: string[],
  ) => {
    if (!categories.has(category)) return;
    const n = (ruleCounters.get(rule) ?? 0) + 1;
    ruleCounters.set(rule, n);
    const local = validatePaymentLocally(payment);
    const expectation = config.expectations?.[rule] ?? defaultExpectation;
    scenarios.push({
      id: `${rule}-${String(n).padStart(3, '0')}`,
      category,
      rule,
      description,
      payment,
      local,
      expected: local.valid ? { ...expectation, basis: 'configured-expectation' } : null,
      assumptions: local.valid
        ? ['source account exists with sufficient balance above reserve', ...assumptions]
        : [],
    });
  };

  const SUCCESS: NetworkExpectation = { outcome: 'success' };
  const destExists = 'destination account exists';

  for (const asset of assets) {
    const native = asset.code === 'XLM';
    const trust = asset.trustline ?? 'present';
    const trustAssumption = native
      ? []
      : [
          `destination trustline for ${label(asset)} is ${trust === 'present' ? 'present and authorized' : trust}`,
        ];
    const assetKey = native ? 'native' : `issued-${asset.code.toLowerCase()}`;

    // Valid: payments whose network outcome follows from the configured trustline state.
    const trustExpectation: NetworkExpectation =
      native || trust === 'present'
        ? SUCCESS
        : {
            outcome: 'failure',
            resultCode: trust === 'missing' ? 'op_no_trust' : 'op_not_authorized',
          };
    const validCategory: ScenarioCategory =
      trustExpectation.outcome === 'success' ? 'valid' : 'invalid';
    for (let i = 0; i < count; i++) {
      add(
        validCategory,
        native ? 'payment-native' : `payment-${assetKey}-trustline-${trust}`,
        `${label(asset)} payment with a ${trust === 'present' || native ? 'ready' : trust} destination`,
        basePayment(asset),
        trustExpectation,
        [destExists, ...trustAssumption],
      );
    }

    // Boundary cases for amounts and trustline limits.
    add(
      'boundary',
      `${assetKey}-min-amount`,
      `Smallest representable ${label(asset)} amount (1 stroop)`,
      { ...basePayment(asset), amount: '0.0000001' },
      trustExpectation,
      [destExists, ...trustAssumption],
    );
    add(
      'boundary',
      `${assetKey}-max-amount`,
      `Largest representable ${label(asset)} amount (int64 stroops)`,
      { ...basePayment(asset), amount: fromStroops(MAX_INT64) },
      // The destination trustline is checked before the source balance.
      trustExpectation.outcome === 'failure'
        ? trustExpectation
        : { outcome: 'failure', resultCode: 'op_underfunded' },
      [destExists, ...trustAssumption, 'source balance is below the maximum amount'],
    );
    if (!native && asset.limit && trust === 'present') {
      add(
        'boundary',
        `${assetKey}-at-trustline-limit`,
        `${label(asset)} amount exactly at the destination trustline limit`,
        { ...basePayment(asset), amount: fromStroops(toStroops(asset.limit)) },
        SUCCESS,
        [destExists, ...trustAssumption, `destination ${label(asset)} balance is 0`],
      );
      add(
        'boundary',
        `${assetKey}-above-trustline-limit`,
        `${label(asset)} amount one stroop above the destination trustline limit`,
        { ...basePayment(asset), amount: fromStroops(toStroops(asset.limit) + 1n) },
        { outcome: 'failure', resultCode: 'op_line_full' },
        [destExists, ...trustAssumption, `destination ${label(asset)} balance is 0`],
      );
    }
  }

  // Memo boundaries and invalid inputs use the first configured asset.
  const first = assets[0];
  const firstKey = first.code === 'XLM' ? [] : ['destination trustline is present and authorized'];
  const memoBoundaries: [string, string, ScenarioPayment['memo']][] = [
    [
      'memo-text-max-length',
      'Text memo of exactly 28 bytes',
      { type: 'text', value: 'x'.repeat(28) },
    ],
    ['memo-id-max', 'Id memo at the uint64 maximum', { type: 'id', value: MAX_UINT64.toString() }],
    [
      'memo-hash-32-bytes',
      'Hash memo of exactly 32 bytes',
      { type: 'hash', value: 'ab'.repeat(32) },
    ],
  ];
  for (const [rule, description, memo] of memoBoundaries) {
    if (!memoKinds.includes(memo.type)) continue;
    add('boundary', rule, description, { ...basePayment(first), memo }, SUCCESS, [
      destExists,
      ...firstKey,
    ]);
  }

  const invalid: [string, string, Partial<ScenarioPayment>][] = [
    ['zero-amount', 'Amount of zero', { amount: '0' }],
    ['negative-amount', 'Negative amount', { amount: '-1' }],
    ['excess-precision', 'Amount with 8 decimal places', { amount: '1.00000001' }],
    ['amount-overflow', 'Amount one stroop above int64', { amount: fromStroops(MAX_INT64 + 1n) }],
    [
      'malformed-destination',
      'Destination with a corrupted checksum',
      {
        destination:
          config.destinations[0].slice(0, -1) + (config.destinations[0].endsWith('A') ? 'B' : 'A'),
      },
    ],
    ['missing-destination', 'Empty destination', { destination: '' }],
    [
      'memo-text-too-long',
      'Text memo of 29 bytes',
      { memo: { type: 'text', value: 'x'.repeat(29) } },
    ],
    [
      'memo-id-overflow',
      'Id memo above uint64',
      { memo: { type: 'id', value: (MAX_UINT64 + 1n).toString() } },
    ],
    [
      'asset-code-too-long',
      'Issued asset code longer than 12 characters',
      { asset: { type: 'issued', code: 'TOOLONGCODE13', issuer: config.sources[0] } },
    ],
  ];
  for (const [rule, description, override] of invalid) {
    add('invalid', rule, description, { ...basePayment(first), ...override }, SUCCESS, []);
  }

  const summary = {
    total: scenarios.length,
    valid: scenarios.filter((s) => s.category === 'valid').length,
    boundary: scenarios.filter((s) => s.category === 'boundary').length,
    invalid: scenarios.filter((s) => s.category === 'invalid').length,
  };
  return {
    schemaVersion: SCENARIO_SCHEMA_VERSION,
    generator: 'payment-scenario-generator',
    seed,
    configHash: createHash('sha256').update(canonicalJson(config)).digest('hex'),
    scenarios,
    summary,
  };
}

// ---------------------------------------------------------------------------
// Fixture schema validation
// ---------------------------------------------------------------------------

/** Validate a scenario fixture (for example one loaded from disk) against the schema. */
export function validateScenarioFixture(input: unknown): string[] {
  const errors: string[] = [];
  const f = input as Partial<ScenarioFixture> | null;
  if (!f || typeof f !== 'object') return ['Fixture must be a JSON object.'];
  if (f.schemaVersion !== SCENARIO_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${SCENARIO_SCHEMA_VERSION}.`);
  }
  if (f.generator !== 'payment-scenario-generator')
    errors.push('generator must be payment-scenario-generator.');
  if (typeof f.seed !== 'string') errors.push('seed must be a string.');
  if (!Array.isArray(f.scenarios)) return [...errors, 'scenarios must be an array.'];
  const ids = new Set<string>();
  f.scenarios.forEach((s: any, i) => {
    const at = `scenarios[${i}]`;
    if (typeof s?.id !== 'string' || ids.has(s.id))
      errors.push(`${at}.id must be a unique string.`);
    else ids.add(s.id);
    if (!CATEGORIES.includes(s?.category)) errors.push(`${at}.category is invalid.`);
    if (typeof s?.rule !== 'string') errors.push(`${at}.rule must be a string.`);
    const p = s?.payment;
    if (
      !p ||
      typeof p.source !== 'string' ||
      typeof p.destination !== 'string' ||
      typeof p.amount !== 'string'
    ) {
      errors.push(`${at}.payment must have string source, destination and amount.`);
    }
    if (!p?.asset || !['native', 'issued'].includes(p.asset.type))
      errors.push(`${at}.payment.asset is invalid.`);
    if (!p?.memo || !MEMO_KINDS.includes(p.memo.type))
      errors.push(`${at}.payment.memo is invalid.`);
    if (typeof s?.local?.valid !== 'boolean') errors.push(`${at}.local.valid must be a boolean.`);
    if (s?.local?.valid && s?.expected?.basis !== 'configured-expectation') {
      errors.push(`${at}.expected must be a configured expectation for locally valid scenarios.`);
    }
    if (s?.local?.valid === false && s?.expected !== null) {
      errors.push(`${at}.expected must be null for locally invalid scenarios.`);
    }
    if (!Array.isArray(s?.assumptions)) errors.push(`${at}.assumptions must be an array.`);
  });
  return errors;
}

// ---------------------------------------------------------------------------
// Optional read-only network check
// ---------------------------------------------------------------------------

export interface NetworkObservation {
  scenarioId: string;
  basis: 'observed-ledger-state';
  destinationExists: boolean | null;
  trustline: TrustlineState | 'not-applicable' | null;
  /** Whether the observed state matches the scenario's ledger assumptions. */
  assumptionsHold: boolean | null;
  error?: string;
}

const PUBLIC_HORIZON_HOSTS = ['horizon.stellar.org', 'horizon.stellar.lobstr.co'];

/**
 * Look up destination accounts and trustlines for locally valid scenarios on a
 * test network. Read-only: nothing is signed or submitted. Public network
 * endpoints and the public passphrase are refused.
 */
export async function checkScenariosOnNetwork(
  fixture: ScenarioFixture,
  options: { horizonUrl: string; networkPassphrase?: string; fetchFn?: typeof fetch },
): Promise<NetworkObservation[]> {
  const host = new URL(options.horizonUrl).hostname;
  if (PUBLIC_HORIZON_HOSTS.includes(host) || options.networkPassphrase === Networks.PUBLIC) {
    throw new Error('Network checks are limited to test networks; the public network is refused.');
  }
  const fetchFn = options.fetchFn ?? fetch;
  const base = options.horizonUrl.replace(/\/+$/, '');
  const cache = new Map<string, Promise<{ balances: any[] } | null>>();
  const load = (id: string) => {
    if (!cache.has(id)) {
      cache.set(
        id,
        fetchFn(`${base}/accounts/${id}`).then(async (res) => {
          if (res.status === 404) return null;
          if (!res.ok) throw new Error(`Horizon responded with HTTP ${res.status}`);
          return (await res.json()) as { balances: any[] };
        }),
      );
    }
    return cache.get(id) as Promise<{ balances: any[] } | null>;
  };

  const observations: NetworkObservation[] = [];
  for (const s of fixture.scenarios) {
    if (!s.local.valid) continue;
    const obs: NetworkObservation = {
      scenarioId: s.id,
      basis: 'observed-ledger-state',
      destinationExists: null,
      trustline: null,
      assumptionsHold: null,
    };
    try {
      const destination = StrKey.isValidMed25519PublicKey(s.payment.destination)
        ? StrKey.encodeEd25519PublicKey(
            StrKey.decodeMed25519PublicKey(s.payment.destination).subarray(0, 32),
          )
        : s.payment.destination;
      const account = await load(destination);
      obs.destinationExists = account !== null;
      const asset = s.payment.asset;
      if (asset.type === 'native') {
        obs.trustline = 'not-applicable';
      } else if (account) {
        const line = account.balances.find(
          (b: any) => b.asset_code === asset.code && b.asset_issuer === asset.issuer,
        );
        obs.trustline = !line
          ? 'missing'
          : line.is_authorized === false
            ? 'unauthorized'
            : 'present';
      }
      const expectedTrust = s.assumptions
        .find((a) => a.startsWith('destination trustline'))
        ?.match(/is (present|missing|unauthorized)/)?.[1];
      obs.assumptionsHold =
        obs.destinationExists === true &&
        (expectedTrust === undefined || obs.trustline === expectedTrust);
    } catch (err) {
      obs.error = err instanceof Error ? err.message : String(err);
    }
    observations.push(obs);
  }
  return observations;
}
