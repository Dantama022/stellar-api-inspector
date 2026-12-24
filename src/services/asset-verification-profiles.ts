/**
 * Asset Trust and Metadata Verification Profiles (ISSUE-375)
 *
 * This module implements a configurable, read-only asset verification system that
 * evaluates Stellar assets against developer-defined trust and metadata requirements.
 *
 * IMPORTANT LIMITATIONS / DISCLAIMER
 * ----------------------------------
 * Verification performed by this module is a set of *technical consistency checks*
 * against a developer-supplied profile. It is NOT a subjective trust decision and
 * MUST NOT be interpreted as an endorsement that an asset is "safe".
 *
 * - A passing result only means the observed on-chain / TOML evidence matched the
 *   configured expectations at the time of evaluation.
 * - Metadata (SEP-1 / stellar.toml) is self-published by the issuer and is not
 *   authenticated by the Stellar network. It can be stale, incomplete, or
 *   misleading.
 * - Missing or unavailable evidence is reported as `inconclusive`, never as a pass.
 * - Issuer authorization flags describe account configuration, not asset quality.
 *
 * All operations in this module are strictly read-only: no transactions are built,
 * signed, or submitted, and no ledger state is modified.
 */

import { Horizon } from '@stellar/stellar-sdk';
import { Asset } from '@stellar/stellar-sdk';

/* -------------------------------------------------------------------------- */
/*                                   Types                                    */
/* -------------------------------------------------------------------------- */

export const ASSET_VERIFICATION_PROFILE_SCHEMA_VERSION = '1.0.0' as const;

export type VerificationStatus = 'passed' | 'failed' | 'warning' | 'inconclusive';

export type RequirementKind =
  | 'asset_code'
  | 'issuer'
  | 'authorization'
  | 'home_domain'
  | 'metadata';

export interface VerificationEvidence {
  /** Human-readable description of what was observed. */
  summary: string;
  /** Optional structured details (raw observed values, sources, etc.). */
  details?: Record<string, unknown>;
  /** Source of the evidence, e.g. "horizon", "stellar.toml", "profile". */
  source?: string;
}

export interface RequirementResult {
  /** Stable identifier of the requirement within the profile. */
  requirementId: string;
  /** Category of the requirement. */
  kind: RequirementKind;
  /** Classification of the result. */
  status: VerificationStatus;
  /** Human-readable explanation of the result. */
  message: string;
  /** Supporting evidence for the classification. */
  evidence: VerificationEvidence[];
}

export interface AssetVerificationResult {
  /** Asset code evaluated. */
  assetCode: string;
  /** Issuer public key evaluated. */
  issuer: string;
  /** Overall classification derived from individual requirement results. */
  status: VerificationStatus;
  /** Per-requirement results. */
  results: RequirementResult[];
  /** Timestamp (ISO 8601) when evaluation occurred. */
  evaluatedAt: string;
  /** Non-authoritative disclaimer attached to every result. */
  disclaimer: string;
}

export interface VerificationReport {
  profileName: string;
  profileVersion: string;
  schemaVersion: string;
  generatedAt: string;
  results: AssetVerificationResult[];
  disclaimer: string;
}

export interface AuthorizationRequirement {
  /** Require issuer account to have auth_required flag set. */
  authRequired?: boolean;
  /** Require issuer account to have auth_revocable flag set. */
  authRevocable?: boolean;
  /** Require issuer account to have auth_immutable flag set. */
  authImmutable?: boolean;
  /** Require issuer account to have auth_clawback_enabled flag set. */
  authClawbackEnabled?: boolean;
}

export interface HomeDomainRequirement {
  /** Expected home domain (exact match, case-insensitive). */
  expected?: string;
  /** Require that the issuer account has a non-empty home domain. */
  required?: boolean;
}

export interface MetadataRequirement {
  /** Require that a stellar.toml is reachable for the issuer's home domain. */
  requireToml?: boolean;
  /** Require that the asset code appears in the TOML's [[CURRENCIES]] section. */
  requireCurrencyEntry?: boolean;
  /** Require that the currency entry's issuer matches the asset issuer. */
  requireIssuerMatch?: boolean;
  /** Require that the currency entry declares an anchor asset / token type. */
  requireAnchorAsset?: boolean;
  /** Require that the currency entry declares a status of "live". */
  requireLiveStatus?: boolean;
}

export interface AssetVerificationProfile {
  /** Schema version of this profile document. */
  schemaVersion: string;
  /** Human-readable profile name (unique within a profile store). */
  name: string;
  /** Profile version (semver-ish string). */
  version: string;
  /** Optional description. */
  description?: string;
  /** Expected asset codes (exact match). */
  expectedAssetCodes?: string[];
  /** Expected issuer public keys (exact match). */
  expectedIssuers?: string[];
  /** Configurable issuer authorization flag requirements. */
  authorization?: AuthorizationRequirement;
  /** Optional home-domain requirements. */
  homeDomain?: HomeDomainRequirement;
  /** Optional asset metadata (SEP-1 / stellar.toml) requirements. */
  metadata?: MetadataRequirement;
}

export interface ProfileValidationResult {
  valid: boolean;
  errors: string[];
}

export interface ProfileStore {
  profiles: Record<string, AssetVerificationProfile>;
}

/* -------------------------------------------------------------------------- */
/*                              Constants / Helpers                           */
/* -------------------------------------------------------------------------- */

export const VERIFICATION_DISCLAIMER =
  'This verification report reflects technical consistency checks against a ' +
  'developer-defined profile. It is not a subjective trust decision and does ' +
  'not certify that an asset is safe. Metadata is self-published by issuers ' +
  'and is not authenticated by the Stellar network.';

const STELLAR_PUBLIC_KEY_REGEX = /^G[A-Z2-7]{55}$/;
const ASSET_CODE_REGEX = /^[A-Za-z0-9]{1,12}$/;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidPublicKey(value: unknown): value is string {
  return typeof value === 'string' && STELLAR_PUBLIC_KEY_REGEX.test(value);
}

function isValidAssetCode(value: unknown): value is string {
  return typeof value === 'string' && ASSET_CODE_REGEX.test(value);
}

function normalizeDomain(domain: string): string {
  return domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

/* -------------------------------------------------------------------------- */
/*                        Profile Creation & Validation                       */
/* -------------------------------------------------------------------------- */

/**
 * Create a new verification profile with defaults applied.
 */
export function createVerificationProfile(
  input: Partial<AssetVerificationProfile> & { name: string },
): AssetVerificationProfile {
  return {
    schemaVersion: input.schemaVersion ?? ASSET_VERIFICATION_PROFILE_SCHEMA_VERSION,
    name: input.name,
    version: input.version ?? '1.0.0',
    description: input.description,
    expectedAssetCodes: input.expectedAssetCodes,
    expectedIssuers: input.expectedIssuers,
    authorization: input.authorization,
    homeDomain: input.homeDomain,
    metadata: input.metadata,
  };
}

/**
 * Validate a verification profile. Returns a structured validation result.
 */
export function validateVerificationProfile(
  profile: unknown,
): ProfileValidationResult {
  const errors: string[] = [];

  if (typeof profile !== 'object' || profile === null) {
    return { valid: false, errors: ['Profile must be an object.'] };
  }

  const p = profile as Record<string, unknown>;

  if (!isNonEmptyString(p.schemaVersion)) {
    errors.push('schemaVersion is required and must be a non-empty string.');
  } else if (p.schemaVersion !== ASSET_VERIFICATION_PROFILE_SCHEMA_VERSION) {
    errors.push(
      `Unsupported schemaVersion "${String(p.schemaVersion)}". ` +
        `Expected "${ASSET_VERIFICATION_PROFILE_SCHEMA_VERSION}".`,
    );
  }

  if (!isNonEmptyString(p.name)) {
    errors.push('name is required and must be a non-empty string.');
  }

  if (!isNonEmptyString(p.version)) {
    errors.push('version is required and must be a non-empty string.');
  }

  if (p.expectedAssetCodes !== undefined) {
    if (!Array.isArray(p.expectedAssetCodes)) {
      errors.push('expectedAssetCodes must be an array of asset codes.');
    } else {
      p.expectedAssetCodes.forEach((code, idx) => {
        if (!isValidAssetCode(code)) {
          errors.push(
            `expectedAssetCodes[${idx}] is not a valid asset code: ${String(code)}.`,
          );
        }
      });
    }
  }

  if (p.expectedIssuers !== undefined) {
    if (!Array.isArray(p.expectedIssuers)) {
      errors.push('expectedIssuers must be an array of issuer public keys.');
    } else {
      p.expectedIssuers.forEach((issuer, idx) => {
        if (!isValidPublicKey(issuer)) {
          errors.push(
            `expectedIssuers[${idx}] is not a valid Stellar public key: ${String(issuer)}.`,
          );
        }
      });
    }
  }

  if (p.authorization !== undefined) {
    if (typeof p.authorization !== 'object' || p.authorization === null) {
      errors.push('authorization must be an object.');
    } else {
      const auth = p.authorization as Record<string, unknown>;
      const boolFields = [
        'authRequired',
        'authRevocable',
        'authImmutable',
        'authClawbackEnabled',
      ];
      for (const field of boolFields) {
        if (auth[field] !== undefined && typeof auth[field] !== 'boolean') {
          errors.push(`authorization.${field} must be a boolean.`);
        }
      }
    }
  }

  if (p.homeDomain !== undefined) {
    if (typeof p.homeDomain !== 'object' || p.homeDomain === null) {
      errors.push('homeDomain must be an object.');
    } else {
      const hd = p.homeDomain as Record<string, unknown>;
      if (hd.expected !== undefined && !isNonEmptyString(hd.expected)) {
        errors.push('homeDomain.expected must be a non-empty string.');
      }
      if (hd.required !== undefined && typeof hd.required !== 'boolean') {
        errors.push('homeDomain.required must be a boolean.');
      }
    }
  }

  if (p.metadata !== undefined) {
    if (typeof p.metadata !== 'object' || p.metadata === null) {
      errors.push('metadata must be an object.');
    } else {
      const md = p.metadata as Record<string, unknown>;
      const boolFields = [
        'requireToml',
        'requireCurrencyEntry',
        'requireIssuerMatch',
        'requireAnchorAsset',
        'requireLiveStatus',
      ];
      for (const field of boolFields) {
        if (md[field] !== undefined && typeof md[field] !== 'boolean') {
          errors.push(`metadata.${field} must be a boolean.`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Assert that a profile is valid, throwing if not.
 */
export function assertValidProfile(profile: unknown): AssetVerificationProfile {
  const result = validateVerificationProfile(profile);
  if (!result.valid) {
    throw new Error(
      `Invalid verification profile: ${result.errors.join('; ')}`,
    );
  }
  return profile as AssetVerificationProfile;
}

/* -------------------------------------------------------------------------- */
/*                        Profile Loading & Export                            */
/* -------------------------------------------------------------------------- */

/**
 * Load a profile from a JSON string. Validates before returning.
 */
export function loadProfileFromJson(json: string): AssetVerificationProfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new Error(
      `Failed to parse verification profile JSON: ${(err as Error).message}`,
    );
  }
  return assertValidProfile(parsed);
}

/**
 * Export a profile to a pretty-printed JSON string.
 */
export function exportProfileToJson(profile: AssetVerificationProfile): string {
  assertValidProfile(profile);
  return JSON.stringify(profile, null, 2);
}

/**
 * Create an in-memory profile store supporting multiple named profiles.
 */
export function createProfileStore(
  initial: AssetVerificationProfile[] = [],
): ProfileStore {
  const store: ProfileStore = { profiles: {} };
  for (const profile of initial) {
    addProfileToStore(store, profile);
  }
  return store;
}

/**
 * Add (or replace) a named profile in a store. Validates first.
 */
export function addProfileToStore(
  store: ProfileStore,
  profile: AssetVerificationProfile,
): void {
  assertValidProfile(profile);
  store.profiles[profile.name] = profile;
}

/**
 * Retrieve a named profile from a store.
 */
export function getProfileFromStore(
  store: ProfileStore,
  name: string,
): AssetVerificationProfile | undefined {
  return store.profiles[name];
}

/**
 * List profile names in a store.
 */
export function listProfileNames(store: ProfileStore): string[] {
  return Object.keys(store.profiles);
}

/**
 * Export an entire profile store to JSON.
 */
export function exportProfileStoreToJson(store: ProfileStore): string {
  return JSON.stringify(store, null, 2);
}

/**
 * Load a profile store from JSON.
 */
export function loadProfileStoreFromJson(json: string): ProfileStore {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new Error(
      `Failed to parse profile store JSON: ${(err as Error).message}`,
    );
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as Record<string, unknown>).profiles !== 'object'
  ) {
    throw new Error('Invalid profile store JSON: missing "profiles" object.');
  }
  const rawProfiles = (parsed as { profiles: Record<string, unknown> }).profiles;
  const store: ProfileStore = { profiles: {} };
  for (const [name, profile] of Object.entries(rawProfiles)) {
    const validated = assertValidProfile(profile);
    if (validated.name !== name) {
      throw new Error(
        `Profile store key "${name}" does not match profile name "${validated.name}".`,
      );
    }
    store.profiles[name] = validated;
  }
  return store;
}

/* -------------------------------------------------------------------------- */
/*                         Inspection Capability Adapters                     */
/* -------------------------------------------------------------------------- */

/**
 * Minimal abstraction over the inspection capabilities this module reuses.
 * Default implementations use Horizon and SEP-1 TOML inspection. Tests may
 * inject fakes.
 */
export interface AssetInspectionAdapter {
  /** Fetch issuer account details (flags, home_domain) from Horizon. */
  getIssuerAccount(issuer: string): Promise<IssuerAccountInfo | null>;
  /** Fetch asset details from Horizon (optional; may be unavailable). */
  getAssetInfo(
    assetCode: string,
    issuer: string,
  ): Promise<HorizonAssetInfo | null>;
  /** Fetch and parse SEP-1 stellar.toml for a domain. */
  getStellarToml(domain: string): Promise<StellarTomlInfo | null>;
}

export interface IssuerAccountInfo {
  accountId: string;
  homeDomain?: string;
  flags: {
    authRequired: boolean;
    authRevocable: boolean;
    authImmutable: boolean;
    authClawbackEnabled: boolean;
  };
}

export interface HorizonAssetInfo {
  assetCode: string;
  assetIssuer: string;
  amount?: string;
  numAccountHolders?: number;
  flags?: {
    authRequired: boolean;
    authRevocable: boolean;
    authImmutable: boolean;
    authClawbackEnabled: boolean;
  };
}

export interface StellarTomlCurrency {
  code?: string;
  issuer?: string;
  status?: string;
  anchorAsset?: string;
  isAssetAnchored?: boolean;
  [key: string]: unknown;
}

export interface StellarTomlInfo {
  domain: string;
  currencies: StellarTomlCurrency[];
  raw?: Record<string, unknown>;
}

/**
 * Default adapter backed by Horizon and SEP-1 TOML fetching.
 * All calls are read-only.
 */
export function createDefaultInspectionAdapter(
  horizonUrl: string,
  fetchImpl: typeof fetch = fetch,
): AssetInspectionAdapter {
  const server = new Horizon.Server(horizonUrl);

  return {
    async getIssuerAccount(issuer: string): Promise<IssuerAccountInfo | null> {
      try {
        const account = await server.loadAccount(issuer);
        const flags = account.flags as unknown as Record<string, boolean>;
        return {
          accountId: account.account_id,
          homeDomain: (account as unknown as { home_domain?: string }).home_domain,
          flags: {
            authRequired: Boolean(flags?.auth_required),
            authRevocable: Boolean(flags?.auth_revocable),
            authImmutable: Boolean(flags?.auth_immutable),
            authClawbackEnabled: Boolean(flags?.auth_clawback_enabled),
          },
        };
      } catch {
        return null;
      }
    },

    async getAssetInfo(
      assetCode: string,
      issuer: string,
    ): Promise<HorizonAssetInfo | null> {
      try {
        const asset = new Asset(assetCode, issuer);
        const record = await server
          .assets()
          .forCode(asset.getCode())
          .forIssuer(asset.getIssuer())
          .call();
        const first = record.records?.[0];
        if (!first) return null;
        const flags = first.flags as unknown as Record<string, boolean>;
        return {
          assetCode: first.asset_code,
          assetIssuer: first.asset_issuer,
          amount: first.amount,
          numAccountHolders: first.num_account_holders,
          flags: {
            authRequired: Boolean(flags?.auth_required),
            authRevocable: Boolean(flags?.auth_revocable),
            authImmutable: Boolean(flags?.auth_immutable),
            authClawbackEnabled: Boolean(flags?.auth_clawback_enabled),
          },
        };
      } catch {
        return null;
      }
    },

    async getStellarToml(domain: string): Promise<StellarTomlInfo | null> {
      try {
        const normalized = normalizeDomain(domain);
        const url = `https://${normalized}/.well-known/stellar.toml`;
        const response = await fetchImpl(url);
        if (!response.ok) return null;
        const text = await response.text();
        return parseStellarToml(normalized, text);
      } catch {
        return null;
      }
    },
  };
}

/**
 * Lightweight SEP-1 stellar.toml parser. Extracts [[CURRENCIES]] entries.
 * This intentionally avoids a heavy TOML dependency; it handles the common
 * subset of TOML used by SEP-1 currency declarations.
 */
export function parseStellarToml(
  domain: string,
  tomlText: string,
): StellarTomlInfo {
  const currencies: StellarTomlCurrency[] = [];
  const lines = tomlText.split(/\r?\n/);
  let inCurrencies = false;
  let current: StellarTomlCurrency | null = null;

  const flush = () => {
    if (current) {
      currencies.push(current);
      current = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    if (line.startsWith('[[') && line.endsWith(']]')) {
      flush();
      const section = line.slice(2, -2).trim();
      inCurrencies = section === 'CURRENCIES';
      if (inCurrencies) {
        current = {};
      }
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']')) {
      flush();
      inCurrencies = false;
      continue;
    }

    if (inCurrencies && current) {
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let value = line.slice(eqIdx + 1).trim();
      // Strip surrounding quotes
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (value === 'true') {
        current[key] = true;
      } else if (value === 'false') {
        current[key] = false;
      } else {
        current[key] = value;
      }
    }
  }
  flush();

  return { domain, currencies };
}

/* -------------------------------------------------------------------------- */
/*                                Evaluation                                  */
/* -------------------------------------------------------------------------- */

function classifyOverall(results: RequirementResult[]): VerificationStatus {
  if (results.length === 0) return 'inconclusive';
  if (results.some((r) => r.status === 'failed')) return 'failed';
  if (results.some((r) => r.status === 'inconclusive')) return 'inconclusive';
  if (results.some((r) => r.status === 'warning')) return 'warning';
  return 'passed';
}

interface EvaluationContext {
  assetCode: string;
  issuer: string;
  issuerAccount: IssuerAccountInfo | null;
  assetInfo: HorizonAssetInfo | null;
  toml: StellarTomlInfo | null;
  tomlAttempted: boolean;
}

async function buildContext(
  assetCode: string,
  issuer: string,
  adapter: AssetInspectionAdapter,
  needToml: boolean,
): Promise<EvaluationContext> {
  const [issuerAccount, assetInfo] = await Promise.all([
    adapter.getIssuerAccount(issuer),
    adapter.getAssetInfo(assetCode, issuer),
  ]);

  let toml: StellarTomlInfo | null = null;
  let tomlAttempted = false;
  if (needToml && issuerAccount?.homeDomain) {
    tomlAttempted = true;
    toml = await adapter.getStellarToml(issuerAccount.homeDomain);
  }

  return { assetCode, issuer, issuerAccount, assetInfo, toml, tomlAttempted };
}

function evaluateAssetCode(
  profile: AssetVerificationProfile,
  ctx: EvaluationContext,
): RequirementResult | null {
  if (!profile.expectedAssetCodes || profile.expectedAssetCodes.length === 0) {
    return null;
  }
  const requirementId = 'asset_code';
  const matched = profile.expectedAssetCodes.includes(ctx.assetCode);
  return {
    requirementId,
    kind: 'asset_code',
    status: matched ? 'passed' : 'failed',
    message: matched
      ? `Asset code "${ctx.assetCode}" matches an expected asset code.`
      : `Asset code "${ctx.assetCode}" is not in the expected list [${profile.expectedAssetCodes.join(', ')}].`,
    evidence: [
      {
        summary: `Observed asset code: ${ctx.assetCode}`,
        source: 'profile',
        details: {
          observed: ctx.assetCode,
          expected: profile.expectedAssetCodes,
        },
      },
    ],
  };
}

function evaluateIssuer(
  profile: AssetVerificationProfile,
  ctx: EvaluationContext,
): RequirementResult | null {
  if (!profile.expectedIssuers || profile.expectedIssuers.length === 0) {
    return null;
  }
  const requirementId = 'issuer';
  const matched = profile.expectedIssuers.includes(ctx.issuer);
  return {
    requirementId,
    kind: 'issuer',
    status: matched ? 'passed' : 'failed',
    message: matched
      ? `Issuer "${ctx.issuer}" matches an expected issuer.`
      : `Issuer "${ctx.issuer}" is not in the expected issuer list.`,
    evidence: [
      {
        summary: `Observed issuer: ${ctx.issuer}`,
        source: 'profile',
        details: {
          observed: ctx.issuer,
          expected: profile.expectedIssuers,
        },
      },
    ],
  };
}

function evaluateAuthorization(
  profile: AssetVerificationProfile,
  ctx: EvaluationContext,
): RequirementResult | null {
  const req = profile.authorization;
  if (!req) return null;

  const checks: Array<{
    key: keyof AuthorizationRequirement;
    flag: keyof IssuerAccountInfo['flags'];
    label: string;
  }> = [
    { key: 'authRequired', flag: 'authRequired', label: 'auth_required' },
    { key: 'authRevocable', flag: 'authRevocable', label: 'auth_revocable' },
    { key: 'authImmutable', flag: 'authImmutable', label: 'auth_immutable' },
    {
      key: 'authClawbackEnabled',
      flag: 'authClawbackEnabled',
      label: 'auth_clawback_enabled',
    },
  ];

  const activeChecks = checks.filter((c) => req[c.key] !== undefined);
  if (activeChecks.length === 0) return null;

  const requirementId = 'authorization';

  if (!ctx.issuerAccount) {
    return {
      requirementId,
      kind: 'authorization',
      status: 'inconclusive',
      message:
        'Issuer account could not be loaded from Horizon; authorization flags cannot be verified.',
      evidence: [
        {
          summary: 'Horizon account lookup returned no data.',
          source: 'horizon',
          details: { issuer: ctx.issuer },
        },
      ],
    };
  }

  const evidence: VerificationEvidence[] = [];
  let anyFailed = false;

  for (const check of activeChecks) {
    const expected = req[check.key] as boolean;
    const observed = ctx.issuerAccount.flags[check.flag];
    const ok = observed === expected;
    if (!ok) anyFailed = true;
    evidence.push({
      summary: `${check.label}: expected ${expected}, observed ${observed}.`,
      source: 'horizon',
      details: { flag: check.label, expected, observed },
    });
  }

  return {
    requirementId,
    kind: 'authorization',
    status: anyFailed ? 'failed' : 'passed',
    message: anyFailed
      ? 'One or more issuer authorization flags did not match the profile.'
      : 'All configured issuer authorization flags matched the profile.',
    evidence,
  };
}

function evaluateHomeDomain(
  profile: AssetVerificationProfile,
  ctx: EvaluationContext,
): RequirementResult | null {
  const req = profile.homeDomain;
  if (!req) return null;
  if (req.expected === undefined && req.required === undefined) return null;

  const requirementId = 'home_domain';

  if (!ctx.issuerAccount) {
    return {
      requirementId,
      kind: 'home_domain',
      status: 'inconclusive',
      message:
        'Issuer account could not be loaded from Horizon; home domain cannot be verified.',
      evidence: [
        {
          summary: 'Horizon account lookup returned no data.',
          source: 'horizon',
          details: { issuer: ctx.issuer },
        },
      ],
    };
  }

  const observed = ctx.issuerAccount.homeDomain;
  const hasDomain = isNonEmptyString(observed);

  if (req.required && !hasDomain) {
    return {
      requirementId,
      kind: 'home_domain',
      status: 'failed',
      message: 'Issuer account has no home domain set, but one is required.',
      evidence: [
        {
          summary: 'Observed home_domain: (empty)',
          source: 'horizon',
          details: { observed: observed ?? null },
        },
      ],
    };
  }

  if (req.expected !== undefined) {
    if (!hasDomain) {
      return {
        requirementId,
        kind: 'home_domain',
        status: 'inconclusive',
        message:
          'Issuer account has no home domain set; cannot compare against expected domain.',
        evidence: [
          {
            summary: 'Observed home_domain: (empty)',
            source: 'horizon',
            details: { observed: observed ?? null, expected: req.expected },
          },
        ],
      };
    }
    const matched =
      normalizeDomain(observed as string) === normalizeDomain(req.expected);
    return {
      requirementId,
      kind: 'home_domain',
      status: matched ? 'passed' : 'failed',
      message: matched
        ? `Home domain "${observed}" matches expected domain.`
        : `Home domain "${observed}" does not match expected domain "${req.expected}".`,
      evidence: [
        {
          summary: `Observed home_domain: ${observed}`,
          source: 'horizon',
          details: { observed, expected: req.expected },
        },
      ],
    };
  }

  // Only "required" was set and it passed.
  return {
    requirementId,
    kind: 'home_domain',
    status: 'passed',
    message: `Issuer account has home domain "${observed}".`,
    evidence: [
      {
        summary: `Observed home_domain: ${observed}`,
        source: 'horizon',
        details: { observed },
      },
    ],
  };
}

function evaluateMetadata(
  profile: AssetVerificationProfile,
  ctx: EvaluationContext,
): RequirementResult | null {
  const req = profile.metadata;
  if (!req) return null;

  const active = [
    req.requireToml,
    req.requireCurrencyEntry,
    req.requireIssuerMatch,
    req.requireAnchorAsset,
    req.requireLiveStatus,
  ].some((v) => v === true);
  if (!active) return null;

  const requirementId = 'metadata';

  if (!ctx.issuerAccount) {
    return {
      requirementId,
      kind: 'metadata',
      status: 'inconclusive',
      message:
        'Issuer account could not be loaded; home domain for TOML lookup is unavailable.',
      evidence: [
        {
          summary: 'Horizon account lookup returned no data.',
          source: 'horizon',
          details: { issuer: ctx.issuer },
        },
      ],
    };
  }

  if (!isNonEmptyString(ctx.issuerAccount.homeDomain)) {
    return {
      requirementId,
      kind: 'metadata',
      status: 'inconclusive',
      message:
        'Issuer account has no home domain; stellar.toml metadata cannot be located.',
      evidence: [
        {
          summary: 'Observed home_domain: (empty)',
          source: 'horizon',
          details: { issuer: ctx.issuer },
        },
      ],
    };
  }

  if (!ctx.toml) {
    return {
      requirementId,
      kind: 'metadata',
      status: 'inconclusive',
      message: `stellar.toml could not be retrieved for domain "${ctx.issuerAccount.homeDomain}".`,
      evidence: [
        {
          summary: `TOML fetch attempted for ${ctx.issuerAccount.homeDomain} but unavailable.`,
          source: 'stellar.toml',
          details: { domain: ctx.issuerAccount.homeDomain },
        },
      ],
    };
  }

  const evidence: VerificationEvidence[] = [];
  let anyFailed = false;
  let anyWarning = false;

  const currencyEntry = ctx.toml.currencies.find(
    (c) => c.code === ctx.assetCode,
  );

  if (req.requireToml) {
    evidence.push({
      summary: `stellar.toml retrieved from ${ctx.toml.domain}.`,
      source: 'stellar.toml',
      details: { domain: ctx.toml.domain },
    });
  }

  if (req.requireCurrencyEntry) {
    if (!currencyEntry) {
      anyFailed = true;
      evidence.push({
        summary: `No [[CURRENCIES]] entry found for asset code "${ctx.assetCode}".`,
        source: 'stellar.toml',
        details: {
          assetCode: ctx.assetCode,
          availableCodes: ctx.toml.currencies.map((c) => c.code),
        },
      });
    } else {
      evidence.push({
        summary: `Found [[CURRENCIES]] entry for "${ctx.assetCode}".`,
        source: 'stellar.toml',
        details: { entry: currencyEntry },
      });
    }
  }

  if (req.requireIssuerMatch) {
    if (!currencyEntry) {
      // Missing entry is distinct from conflicting metadata.
      anyFailed = true;
      evidence.push({
        summary: `Cannot verify issuer match: no [[CURRENCIES]] entry for "${ctx.assetCode}".`,
        source: 'stellar.toml',
        details: { assetCode: ctx.assetCode },
      });
    } else if (!currencyEntry.issuer) {
      anyWarning = true;
      evidence.push({
        summary: `[[CURRENCIES]] entry for "${ctx.assetCode}" does not declare an issuer.`,
        source: 'stellar.toml',
        details: { entry: currencyEntry },
      });
    } else if (currencyEntry.issuer !== ctx.issuer) {
      anyFailed = true;
      evidence.push({
        summary: `TOML issuer "${currencyEntry.issuer}" conflicts with asset issuer "${ctx.issuer}".`,
        source: 'stellar.toml',
        details: {
          tomlIssuer: currencyEntry.issuer,
          assetIssuer: ctx.issuer,
        },
      });
    } else {
      evidence.push({
        summary: `TOML issuer matches asset issuer "${ctx.issuer}".`,
        source: 'stellar.toml',
        details: { issuer: ctx.issuer },
      });
    }
  }

  if (req.requireAnchorAsset) {
    if (!currencyEntry) {
      anyFailed = true;
      evidence.push({
        summary: `Cannot verify anchor asset: no [[CURRENCIES]] entry for "${ctx.assetCode}".`,
        source: 'stellar.toml',
        details: { assetCode: ctx.assetCode },
      });
    } else if (!currencyEntry.anchorAsset && !currencyEntry.isAssetAnchored) {
      anyWarning = true;
      evidence.push({
        summary: `[[CURRENCIES]] entry for "${ctx.assetCode}" does not declare an anchor asset.`,
        source: 'stellar.toml',
        details: { entry: currencyEntry },
      });
    } else {
      evidence.push({
        summary: `[[CURRENCIES]] entry declares anchor asset metadata.`,
        source: 'stellar.toml',
        details: { entry: currencyEntry },
      });
    }
  }

  if (req.requireLiveStatus) {
    if (!currencyEntry) {
      anyFailed = true;
      evidence.push({
        summary: `Cannot verify status: no [[CURRENCIES]] entry for "${ctx.assetCode}".`,
        source: 'stellar.toml',
        details: { assetCode: ctx.assetCode },
      });
    } else if (!currencyEntry.status) {
      anyWarning = true;
      evidence.push({
        summary: `[[CURRENCIES]] entry for "${ctx.assetCode}" does not declare a status.`,
        source: 'stellar.toml',
        details: { entry: currencyEntry },
      });
    } else if (currencyEntry.status.toLowerCase() !== 'live') {
      anyFailed = true;
      evidence.push({
        summary: `TOML status "${currencyEntry.status}" is not "live".`,
        source: 'stellar.toml',
        details: { status: currencyEntry.status },
      });
    } else {
      evidence.push({
        summary: `TOML status is "live".`,
        source: 'stellar.toml',
        details: { status: currencyEntry.status },
      });
    }
  }

  let status: VerificationStatus;
  if (anyFailed) status = 'failed';
  else if (anyWarning) status = 'warning';
  else status = 'passed';

  return {
    requirementId,
    kind: 'metadata',
    status,
    message:
      status === 'passed'
        ? 'All configured metadata requirements were satisfied.'
        : status === 'warning'
          ? 'Metadata requirements were partially satisfied with warnings.'
          : 'One or more metadata requirements failed or metadata conflicted.',
    evidence,
  };
}

/**
 * Evaluate a single asset against a profile. Strictly read-only.
 */
export async function evaluateAssetAgainstProfile(
  profile: AssetVerificationProfile,
  assetCode: string,
  issuer: string,
  adapter: AssetInspectionAdapter,
): Promise<AssetVerificationResult> {
  assertValidProfile(profile);

  const needToml = Boolean(
    profile.metadata &&
      (profile.metadata.requireToml ||
        profile.metadata.requireCurrencyEntry ||
        profile.metadata.requireIssuerMatch ||
        profile.metadata.requireAnchorAsset ||
        profile.metadata.requireLiveStatus