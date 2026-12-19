/**
 * ISSUE-332: Asset authorization flag transition inspector.
 *
 * Explains an issuer account's authorization-related flags and, when a previous
 * saved account response is supplied, how those flags changed between the two
 * observations. Read-only.
 *
 * Scope limits:
 * - Does not reconstruct historical trustline states.
 * - Does not analyse clawback capability in depth (see account-auth-clawback-audit).
 * - Does not inspect signers.
 *
 * Operational consequences are labelled as "inferred" in all output. Observed
 * configuration (flag values read from the account response) is kept separate.
 */

import { Horizon, StrKey } from '@stellar/stellar-sdk';
import { normalizeHorizonUrl } from '../utils/urls';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export const AUTH_FLAG_KEYS = [
  'auth_required',
  'auth_revocable',
  'auth_immutable',
  'auth_clawback_enabled',
] as const;

export type AuthFlagKey = (typeof AUTH_FLAG_KEYS)[number];
export type AuthFlags = Record<AuthFlagKey, boolean>;

export type DiagnosticSeverity = 'error' | 'warning' | 'info';
export type DiagnosticScope = 'current' | 'previous' | 'comparison';

export interface AuthFlagDiagnostic {
  code: string;
  severity: DiagnosticSeverity;
  scope: DiagnosticScope;
  message: string;
}

export interface ParsedAccountSnapshot {
  accountId: string | null;
  /** All four flags, or null when any flag is missing or malformed */
  flags: AuthFlags | null;
  /** Explicit notes about missing or malformed account metadata */
  metadataIssues: string[];
}

export interface FlagTransition {
  flag: AuthFlagKey;
  before: boolean;
  after: boolean;
  change: 'added' | 'removed';
  /** Observed configuration change */
  observed: string;
  /** Inferred operational consequence (not a reconstructed historical state) */
  inferred: string;
}

export type ComparisonStatus = 'unchanged' | 'changed' | 'inconclusive' | 'failed';

export interface FlagComparison {
  previousAccountId: string | null;
  status: ComparisonStatus;
  addedFlags: AuthFlagKey[];
  removedFlags: AuthFlagKey[];
  unchangedFlags: AuthFlagKey[];
  transitions: FlagTransition[];
}

export type ReportStatus = 'ok' | 'warning' | 'error' | 'inconclusive';

export interface IssuerAuthFlagReport {
  issuer: string;
  source: 'horizon' | 'file';
  horizonUrl: string | null;
  generatedAt: string;
  status: ReportStatus;
  current: {
    accountId: string | null;
    /** Observed flag values for the current configuration */
    flags: AuthFlags | null;
  };
  comparison: FlagComparison | null;
  diagnostics: AuthFlagDiagnostic[];
  /** Explicit notes about missing or malformed account metadata */
  metadataIssues: string[];
  scopeNote: string;
}

interface FlagDefinition {
  label: string;
  /** Protocol-level meaning of the flag */
  definition: string;
  /** Inferred consequence when the flag becomes set */
  whenEnabled: string;
  /** Inferred consequence when the flag becomes cleared */
  whenDisabled: string;
}

// ---------------------------------------------------------------------------
// Flag metadata
// ---------------------------------------------------------------------------

export const AUTH_FLAG_DEFINITIONS: Record<AuthFlagKey, FlagDefinition> = {
  auth_required: {
    label: 'Authorization required',
    definition:
      'Trustlines to this issuer must be explicitly authorized by the issuer before the holder can transact.',
    whenEnabled:
      'Inferred: trustlines created from now on need issuer approval before holders can send or receive the asset. This comparison does not show which existing trustlines were authorized.',
    whenDisabled:
      'Inferred: new trustlines no longer need issuer approval. This flag alone does not change existing trustline authorization.',
  },
  auth_revocable: {
    label: 'Authorization revocable',
    definition:
      'The issuer can revoke trustline authorization (or reduce it to maintain-liabilities only) on existing trustlines.',
    whenEnabled:
      'Inferred: the issuer gains the ability to revoke trustline authorization later. No revocation is implied by this change.',
    whenDisabled:
      'Inferred: the issuer can no longer revoke trustline authorization. Revocations already made are not reversed by this change.',
  },
  auth_immutable: {
    label: 'Authorization immutable',
    definition:
      'Locks auth_required, auth_revocable and auth_clawback_enabled so they cannot be changed.',
    whenEnabled:
      'Inferred: the authorization configuration is permanently locked from this point on. This transition cannot be undone.',
    whenDisabled:
      'Inferred: not permitted by protocol rules once set. A cleared flag suggests the snapshots do not come from the same account history.',
  },
  auth_clawback_enabled: {
    label: 'Clawback enabled',
    definition:
      'The issuer can claw back asset balances from holder trustlines. Requires auth_revocable to be set.',
    whenEnabled:
      'Inferred: the issuer gains clawback capability for future operations. Use the account-auth-clawback-audit command for capability analysis.',
    whenDisabled: 'Inferred: the issuer loses clawback capability for future operations.',
  },
};

const SCOPE_NOTE =
  'Observed values come from the supplied or live account response. Inferred consequences describe what the flag change permits going forward; historical trustline states are not reconstructed.';

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extracts account ID and authorization flags from a Horizon account response
 * (live or saved). Never throws; problems are reported in metadataIssues.
 */
export function parseAccountSnapshot(raw: unknown): ParsedAccountSnapshot {
  if (!isRecord(raw)) {
    return {
      accountId: null,
      flags: null,
      metadataIssues: ['Account response is not a JSON object; account_id and flags are missing.'],
    };
  }

  const metadataIssues: string[] = [];
  let accountId: string | null = null;
  const rawId = raw.id ?? raw.account_id;
  if (typeof rawId !== 'string' || rawId.length === 0) {
    metadataIssues.push('account_id is missing.');
  } else if (!StrKey.isValidEd25519PublicKey(rawId)) {
    metadataIssues.push(`account_id is not a valid Stellar account ID: ${rawId}`);
  } else {
    accountId = rawId;
  }

  if (!isRecord(raw.flags)) {
    metadataIssues.push('flags object is missing.');
    return { accountId, flags: null, metadataIssues };
  }

  const flags: Partial<AuthFlags> = {};
  let complete = true;
  for (const key of AUTH_FLAG_KEYS) {
    const value = raw.flags[key];
    if (value === undefined) {
      metadataIssues.push(`flags.${key} is missing.`);
      complete = false;
    } else if (typeof value !== 'boolean') {
      metadataIssues.push(`flags.${key} is not a boolean.`);
      complete = false;
    } else {
      flags[key] = value;
    }
  }

  return {
    accountId,
    flags: complete ? (flags as AuthFlags) : null,
    metadataIssues,
  };
}

// ---------------------------------------------------------------------------
// Validation and transitions
// ---------------------------------------------------------------------------

/** Account IDs are the issuer identifier; only G-addresses can issue assets. */
export function isValidIssuerId(issuer: string): boolean {
  return StrKey.isValidEd25519PublicKey(issuer);
}

/**
 * Checks a single configuration against Stellar protocol rules.
 * Returns invalid combinations as errors and allowed-but-unusual combinations as warnings.
 */
export function evaluateFlagConsistency(
  flags: AuthFlags,
  scope: DiagnosticScope,
): AuthFlagDiagnostic[] {
  const diagnostics: AuthFlagDiagnostic[] = [];

  if (flags.auth_clawback_enabled && !flags.auth_revocable) {
    diagnostics.push({
      code: 'CLAWBACK_REQUIRES_REVOCABLE',
      severity: 'error',
      scope,
      message:
        'auth_clawback_enabled is set but auth_revocable is not. Stellar protocol only allows clawback on accounts with revocable authorization, so this combination is invalid. Verify the account response source.',
    });
  }

  if (flags.auth_revocable && !flags.auth_required) {
    diagnostics.push({
      code: 'REVOCABLE_WITHOUT_REQUIRED',
      severity: 'warning',
      scope,
      message:
        'auth_revocable is set without auth_required. The protocol allows this, but trustlines are not gated on issuer approval, so revocation is the only authorization control.',
    });
  }

  return diagnostics;
}

/** Builds transitions for flags whose values differ between two snapshots. */
export function buildFlagTransitions(previous: AuthFlags, current: AuthFlags): FlagTransition[] {
  const transitions: FlagTransition[] = [];
  for (const flag of AUTH_FLAG_KEYS) {
    if (previous[flag] === current[flag]) continue;
    const enabled = current[flag];
    transitions.push({
      flag,
      before: previous[flag],
      after: current[flag],
      change: enabled ? 'added' : 'removed',
      observed: `${flag} changed from ${previous[flag]} to ${current[flag]}`,
      inferred: enabled
        ? AUTH_FLAG_DEFINITIONS[flag].whenEnabled
        : AUTH_FLAG_DEFINITIONS[flag].whenDisabled,
    });
  }
  return transitions;
}

/**
 * Compares two snapshots of the same issuer. Flags are interpreted as protocol
 * state, so changes that protocol rules forbid are reported as errors.
 */
export function compareAuthFlagSnapshots(
  previous: AuthFlags,
  current: AuthFlags,
): { comparison: Omit<FlagComparison, 'previousAccountId' | 'status'>; diagnostics: AuthFlagDiagnostic[] } {
  const transitions = buildFlagTransitions(previous, current);
  const changed = new Set(transitions.map((t) => t.flag));
  const diagnostics: AuthFlagDiagnostic[] = [];

  if (previous.auth_immutable && !current.auth_immutable) {
    diagnostics.push({
      code: 'IMMUTABLE_CLEARED',
      severity: 'error',
      scope: 'comparison',
      message:
        'auth_immutable was set in the previous snapshot but is not set in the current one. Protocol rules do not allow clearing it; the snapshots likely come from different accounts or histories.',
    });
  }

  if (previous.auth_immutable) {
    for (const flag of AUTH_FLAG_KEYS) {
      if (flag === 'auth_immutable') continue;
      if (changed.has(flag)) {
        diagnostics.push({
          code: 'FLAG_CHANGED_WHILE_IMMUTABLE',
          severity: 'error',
          scope: 'comparison',
          message: `${flag} changed while auth_immutable was set. Protocol rules forbid changing authorization flags on immutable accounts; verify snapshot provenance.`,
        });
      }
    }
  }

  return {
    comparison: {
      addedFlags: transitions.filter((t) => t.change === 'added').map((t) => t.flag),
      removedFlags: transitions.filter((t) => t.change === 'removed').map((t) => t.flag),
      unchangedFlags: AUTH_FLAG_KEYS.filter((flag) => !changed.has(flag)),
      transitions,
    },
    diagnostics,
  };
}

// ---------------------------------------------------------------------------
// Report assembly
// ---------------------------------------------------------------------------

export interface BuildIssuerAuthFlagReportInput {
  issuer: string;
  source: 'horizon' | 'file';
  horizonUrl?: string | null;
  /** Parsed current account response (live or saved) */
  current: unknown;
  /** Parsed previous account response (saved), when comparing snapshots */
  previous?: unknown;
  /** Set when the live account could not be loaded */
  currentError?: string;
  generatedAt?: string;
}

function deriveStatus(
  diagnostics: AuthFlagDiagnostic[],
  currentFlags: AuthFlags | null,
  comparison: FlagComparison | null,
): ReportStatus {
  if (diagnostics.some((d) => d.severity === 'error')) return 'error';
  if (currentFlags === null || (comparison !== null && comparison.status === 'inconclusive')) {
    return 'inconclusive';
  }
  if (diagnostics.some((d) => d.severity === 'warning')) return 'warning';
  return 'ok';
}

export function buildIssuerAuthFlagReport(input: BuildIssuerAuthFlagReportInput): IssuerAuthFlagReport {
  const diagnostics: AuthFlagDiagnostic[] = [];
  const metadataIssues: string[] = [];

  if (input.currentError) {
    metadataIssues.push(`Current account could not be loaded: ${input.currentError}`);
  }

  const currentParsed = parseAccountSnapshot(input.current);
  metadataIssues.push(...currentParsed.metadataIssues);

  if (currentParsed.flags === null) {
    diagnostics.push({
      code: 'ACCOUNT_FLAGS_UNAVAILABLE',
      severity: 'error',
      scope: 'current',
      message:
        'Authorization flags could not be read from the current account response; see metadataIssues.',
    });
  } else {
    diagnostics.push(...evaluateFlagConsistency(currentParsed.flags, 'current'));
  }

  if (currentParsed.accountId !== null && currentParsed.accountId !== input.issuer) {
    diagnostics.push({
      code: 'ISSUER_MISMATCH',
      severity: 'error',
      scope: 'current',
      message: `The current account response is for ${currentParsed.accountId}, not the requested issuer ${input.issuer}.`,
    });
  }

  let comparison: FlagComparison | null = null;
  if (input.previous !== undefined) {
    const previousParsed = parseAccountSnapshot(input.previous);
    metadataIssues.push(...previousParsed.metadataIssues.map((m) => `Previous snapshot: ${m}`));

    if (
      currentParsed.accountId !== null &&
      previousParsed.accountId !== null &&
      currentParsed.accountId !== previousParsed.accountId
    ) {
      diagnostics.push({
        code: 'SNAPSHOT_ACCOUNT_MISMATCH',
        severity: 'error',
        scope: 'comparison',
        message: `Snapshots are for different accounts (${previousParsed.accountId} vs ${currentParsed.accountId}); comparison is not meaningful.`,
      });
      comparison = {
        previousAccountId: previousParsed.accountId,
        status: 'failed',
        addedFlags: [],
        removedFlags: [],
        unchangedFlags: [],
        transitions: [],
      };
    } else if (previousParsed.flags === null || currentParsed.flags === null) {
      comparison = {
        previousAccountId: previousParsed.accountId,
        status: 'inconclusive',
        addedFlags: [],
        removedFlags: [],
        unchangedFlags: [],
        transitions: [],
      };
    } else {
      diagnostics.push(...evaluateFlagConsistency(previousParsed.flags, 'previous'));
      const result = compareAuthFlagSnapshots(previousParsed.flags, currentParsed.flags);
      diagnostics.push(...result.diagnostics);
      comparison = {
        previousAccountId: previousParsed.accountId,
        status: result.comparison.transitions.length > 0 ? 'changed' : 'unchanged',
        ...result.comparison,
      };
    }
  }

  return {
    issuer: input.issuer,
    source: input.source,
    horizonUrl: input.horizonUrl ?? null,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    status: deriveStatus(diagnostics, currentParsed.flags, comparison),
    current: {
      accountId: currentParsed.accountId,
      flags: currentParsed.flags,
    },
    comparison,
    diagnostics,
    metadataIssues,
    scopeNote: SCOPE_NOTE,
  };
}

// ---------------------------------------------------------------------------
// Live loading
// ---------------------------------------------------------------------------

/**
 * Loads the issuer account through the Horizon SDK (read-only) and returns the
 * fields this inspector uses, in the same shape as a saved Horizon response.
 */
export async function fetchIssuerAccountResponse(
  horizonUrl: string,
  issuer: string,
): Promise<{ id: string; flags: unknown }> {
  const server = new Horizon.Server(normalizeHorizonUrl(horizonUrl));
  const account = await server.loadAccount(issuer);
  return { id: account.id, flags: account.flags };
}
