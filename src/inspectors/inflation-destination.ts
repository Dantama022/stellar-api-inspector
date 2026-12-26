/**
 * ISSUE-339: Legacy Inflation Destination Inspector
 *
 * Inspects the legacy account-level inflation destination field found in
 * Horizon account responses and historical account snapshots. The inflation
 * mechanism was removed from the Stellar protocol, so every result is labelled
 * as legacy and inactive. A valid destination does not imply any current
 * inflation reward behaviour.
 */

import { Horizon, StrKey } from '@stellar/stellar-sdk';
import { logger } from '../utils/logger';
import { normalizeHorizonUrl } from '../utils/urls';
import { recordHandledError } from '../cli/exit-codes';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type InflationDestinationStatus = 'absent' | 'valid' | 'malformed' | 'unsupported';

export interface InflationDestinationInspection {
  accountId: string | null;
  accountIdValid: boolean | null;
  source: 'horizon' | 'offline';
  fieldPresent: boolean;
  fieldName: string | null;
  originalValue: string | null;
  validation: {
    status: InflationDestinationStatus;
    valid: boolean;
    diagnostic: string;
  };
  legacyStatus: {
    mechanism: 'inflation';
    active: false;
    explanation: string;
  };
  boundaries: string[];
}

export interface OfflineInflationDestinationResult {
  inspection: InflationDestinationInspection | null;
  error?: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Field names under which an inflation destination has appeared across
 * Horizon versions and stellar-core style snapshots. Checked in order.
 */
const FIELD_CANDIDATES = [
  'inflation_destination',
  'inflation_dest',
  'inflationDestination',
  'inflationDest',
] as const;

const ACCOUNT_ID_CANDIDATES = ['id', 'account_id', 'accountId'] as const;

const LEGACY_EXPLANATION =
  'Account-level inflation destinations (SetOptions inflationDest) nominated where legacy protocol ' +
  'inflation payouts were directed. Inflation was deactivated in protocol version 12 and the ' +
  'inflation operation is no longer supported. This value is historical account configuration: it ' +
  'does not enable inflation rewards and does not indicate any current protocol behaviour.';

const BOUNDARIES = [
  'Inflation has been removed from the Stellar protocol; this field is legacy data only.',
  'A valid destination does not mean the account can receive inflation rewards.',
  'Modern Horizon responses usually omit this field; its absence is not an error.',
  'Validation checks StrKey format and checksum only. It does not confirm that the destination account exists.',
];

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function redactSecretSeed(value: string): string {
  return `${value.slice(0, 1)}[REDACTED]`;
}

function classifyDestination(value: unknown): {
  status: InflationDestinationStatus;
  valid: boolean;
  diagnostic: string;
  originalValue: string | null;
} {
  if (typeof value !== 'string') {
    return {
      status: 'malformed',
      valid: false,
      diagnostic: `Inflation destination must be a string account ID; received ${typeof value}.`,
      originalValue: JSON.stringify(value) ?? null,
    };
  }

  if (value.length === 0) {
    return {
      status: 'malformed',
      valid: false,
      diagnostic: 'Inflation destination is an empty string. Remove the field or supply a G-address.',
      originalValue: value,
    };
  }

  if (StrKey.isValidEd25519PublicKey(value)) {
    return {
      status: 'valid',
      valid: true,
      diagnostic: 'Valid Ed25519 account ID (G-address). Legacy inflation is inactive.',
      originalValue: value,
    };
  }

  if (StrKey.isValidEd25519SecretSeed(value)) {
    return {
      status: 'unsupported',
      valid: false,
      diagnostic:
        'Value is a secret seed (S...), not an account ID. Do not store or share it; rotate the key if it was exposed.',
      originalValue: redactSecretSeed(value),
    };
  }

  if (StrKey.isValidMed25519PublicKey(value)) {
    return {
      status: 'unsupported',
      valid: false,
      diagnostic:
        'Muxed account (M...) is not accepted as an inflation destination. Use the underlying G-address.',
      originalValue: value,
    };
  }

  if (StrKey.isValidContract(value)) {
    return {
      status: 'unsupported',
      valid: false,
      diagnostic:
        'Contract address (C...) is not an Ed25519 account ID and cannot be an inflation destination.',
      originalValue: value,
    };
  }

  let reason: string;
  if (value.length !== 56) {
    reason = `length is ${value.length}, expected 56 characters`;
  } else if (!value.startsWith('G')) {
    reason = `prefix is "${value.charAt(0)}", expected "G"`;
  } else {
    reason = 'checksum or base32 encoding is invalid (check for copy or transcription errors)';
  }
  return {
    status: 'malformed',
    valid: false,
    diagnostic: `Not a valid account ID: ${reason}.`,
    originalValue: value,
  };
}

// ---------------------------------------------------------------------------
// Record extraction
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function buildInspection(
  record: Record<string, unknown>,
  source: 'horizon' | 'offline',
): InflationDestinationInspection {
  const fieldName = FIELD_CANDIDATES.find(
    (key) => record[key] !== undefined && record[key] !== null,
  );

  const rawAccountId = ACCOUNT_ID_CANDIDATES.map((key) => record[key]).find(
    (v): v is string => typeof v === 'string',
  );
  const accountId = rawAccountId ?? null;
  const accountIdValid =
    accountId === null ? null : StrKey.isValidEd25519PublicKey(accountId);

  if (fieldName === undefined) {
    return {
      accountId,
      accountIdValid,
      source,
      fieldPresent: false,
      fieldName: null,
      originalValue: null,
      validation: {
        status: 'absent',
        valid: false,
        diagnostic:
          'No inflation destination field is present. This is expected for modern responses and is not an error.',
      },
      legacyStatus: { mechanism: 'inflation', active: false, explanation: LEGACY_EXPLANATION },
      boundaries: BOUNDARIES,
    };
  }

  const classified = classifyDestination(record[fieldName]);
  return {
    accountId,
    accountIdValid,
    source,
    fieldPresent: true,
    fieldName,
    originalValue: classified.originalValue,
    validation: {
      status: classified.status,
      valid: classified.valid,
      diagnostic: classified.diagnostic,
    },
    legacyStatus: { mechanism: 'inflation', active: false, explanation: LEGACY_EXPLANATION },
    boundaries: BOUNDARIES,
  };
}

/**
 * Accepts a single account object, a Horizon collection page
 * (`_embedded.records`), or a one-element array of accounts.
 */
function extractAccountRecord(raw: unknown): { record?: Record<string, unknown>; error?: string } {
  if (Array.isArray(raw)) {
    if (raw.length !== 1 || !isRecord(raw[0])) {
      return { error: 'Expected exactly one account record in the fixture array.' };
    }
    return { record: raw[0] };
  }

  if (!isRecord(raw)) {
    return { error: 'Fixture must be a JSON object or array of account records.' };
  }

  const embedded = raw._embedded;
  if (isRecord(embedded) && Array.isArray(embedded.records)) {
    if (embedded.records.length !== 1 || !isRecord(embedded.records[0])) {
      return { error: 'Expected exactly one account record in _embedded.records.' };
    }
    return { record: embedded.records[0] };
  }

  return { record: raw };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Inspects an inflation destination from a previously captured account
 * response or snapshot. Performs no network access.
 */
export function inspectInflationDestinationOffline(
  raw: unknown,
): OfflineInflationDestinationResult {
  const extracted = extractAccountRecord(raw);
  if (!extracted.record) {
    return { inspection: null, error: extracted.error ?? 'Unable to read account record.' };
  }
  return { inspection: buildInspection(extracted.record, 'offline') };
}

/**
 * Retrieves an account from Horizon and inspects its inflation destination
 * field. Returns null when the account cannot be loaded.
 */
export async function inspectInflationDestination(
  horizonUrl: string,
  accountId: string,
): Promise<InflationDestinationInspection | null> {
  if (!StrKey.isValidEd25519PublicKey(accountId)) {
    logger.error(`Invalid Stellar account ID: ${accountId}`);
    return null;
  }

  try {
    const server = new Horizon.Server(normalizeHorizonUrl(horizonUrl));
    const acc = await server.loadAccount(accountId);
    return buildInspection(acc as unknown as Record<string, unknown>, 'horizon');
  } catch (err: unknown) {
    recordHandledError(err);
    const message = err instanceof Error ? err.message : String(err);
    logger.debug(`Inflation destination inspection failed for ${accountId}: ${message}`);
    return null;
  }
}
