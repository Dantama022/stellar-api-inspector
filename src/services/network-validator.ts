import { Networks } from '@stellar/stellar-sdk';

export interface StellarNetworkDefinition {
  id: string;
  name: string;
  passphrase: string;
  aliases: string[];
}

export interface NetworkInspectionResult {
  ok: true;
  input: string | null;
  availableNetworks: StellarNetworkDefinition[];
  matchedNetwork: StellarNetworkDefinition | null;
  known: boolean;
  networkName: string;
  passphrase: string;
  isCustom: boolean;
}

export interface NetworkInspectionError {
  ok: false;
  error: string;
}

export type NetworkInspectionOutcome = NetworkInspectionResult | NetworkInspectionError;

/**
 * Explicit network profile used to bind endpoint failover groups to a single
 * network identity. Profiles are intentionally free of credentials so they can
 * be logged, serialized, and compared safely.
 */
export interface NetworkProfile {
  /** Stable identifier for the profile (e.g. "public", "testnet", "my-custom"). */
  id: string;
  /** Human-readable name for diagnostics. */
  name: string;
  /** Canonical Stellar network passphrase for this profile. */
  passphrase: string;
  /** Optional aliases accepted when resolving a profile by name. */
  aliases?: string[];
  /** Whether the profile was derived from a known built-in network. */
  isCustom?: boolean;
}

export interface ResolvedNetworkProfile {
  ok: true;
  profile: NetworkProfile;
  known: boolean;
  isCustom: boolean;
}

export interface NetworkProfileResolutionError {
  ok: false;
  error: string;
}

export type NetworkProfileResolution = ResolvedNetworkProfile | NetworkProfileResolutionError;

export interface NetworkIdentityComparison {
  compatible: boolean;
  reason?: string;
  expectedPassphrase: string;
  actualPassphrase: string;
}

export function getAvailableNetworks(): StellarNetworkDefinition[] {
  return [
    {
      id: 'public',
      name: 'Public Network',
      passphrase: Networks.PUBLIC,
      aliases: ['public', 'mainnet', 'pub', 'public network', 'stellar'],
    },
    {
      id: 'testnet',
      name: 'Testnet',
      passphrase: Networks.TESTNET,
      aliases: ['testnet', 'test', 'test-net', 'test network'],
    },
    {
      id: 'futurenet',
      name: 'Futurenet',
      passphrase: Networks.FUTURENET,
      aliases: ['futurenet', 'future', 'future-net', 'future network'],
    },
  ];
}

function normalizeInput(value: string): string {
  return value.trim().toLowerCase();
}

export function inspectNetworkPassphrase(input?: string): NetworkInspectionOutcome {
  if (input === undefined) {
    return {
      ok: true,
      input: null,
      availableNetworks: getAvailableNetworks(),
      matchedNetwork: null,
      known: false,
      networkName: 'Available Networks',
      passphrase: '',
      isCustom: false,
    };
  }

  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'Passphrase must not be empty.',
    };
  }

  const availableNetworks = getAvailableNetworks();
  const normalizedInput = normalizeInput(trimmed);
  const matchedNetwork = availableNetworks.find((network) => {
    if (normalizeInput(network.passphrase) === normalizedInput) {
      return true;
    }

    return network.aliases.some((alias) => normalizeInput(alias) === normalizedInput);
  });

  if (matchedNetwork) {
    return {
      ok: true,
      input: trimmed,
      availableNetworks,
      matchedNetwork,
      known: true,
      networkName: matchedNetwork.name,
      passphrase: matchedNetwork.passphrase,
      isCustom: false,
    };
  }

  return {
    ok: true,
    input: trimmed,
    availableNetworks,
    matchedNetwork: null,
    known: false,
    networkName: 'Custom Network',
    passphrase: trimmed,
    isCustom: true,
  };
}

function normalizePassphrase(value: string): string {
  return value.trim();
}

/**
 * Resolve a network profile from either a built-in network identifier/alias or
 * an explicit passphrase. Never includes secrets; only the passphrase and
 * descriptive metadata are returned.
 */
export function resolveNetworkProfile(input: string): NetworkProfileResolution {
  if (typeof input !== 'string' || !input.trim()) {
    return { ok: false, error: 'Network profile identifier must not be empty.' };
  }

  const inspection = inspectNetworkPassphrase(input);
  if (!inspection.ok) {
    return { ok: false, error: inspection.error };
  }

  if (inspection.matchedNetwork) {
    const matched = inspection.matchedNetwork;
    return {
      ok: true,
      known: true,
      isCustom: false,
      profile: {
        id: matched.id,
        name: matched.name,
        passphrase: matched.passphrase,
        aliases: [...matched.aliases],
        isCustom: false,
      },
    };
  }

  const passphrase = normalizePassphrase(inspection.passphrase);
  return {
    ok: true,
    known: false,
    isCustom: true,
    profile: {
      id: `custom:${passphrase}`,
      name: inspection.networkName,
      passphrase,
      aliases: [],
      isCustom: true,
    },
  };
}

/**
 * Build a network profile from an explicit passphrase, preserving a caller
 * supplied id/name when provided. Useful for configuration files that declare
 * custom networks.
 */
export function createNetworkProfile(params: {
  id?: string;
  name?: string;
  passphrase: string;
  aliases?: string[];
}): NetworkProfileResolution {
  if (!params || typeof params.passphrase !== 'string' || !params.passphrase.trim()) {
    return { ok: false, error: 'Network profile passphrase must not be empty.' };
  }

  const passphrase = normalizePassphrase(params.passphrase);
  const inspection = inspectNetworkPassphrase(passphrase);
  const matched = inspection.ok ? inspection.matchedNetwork : null;

  const id = params.id?.trim() || matched?.id || `custom:${passphrase}`;
  const name = params.name?.trim() || matched?.name || 'Custom Network';
  const aliases = params.aliases ? [...params.aliases] : matched ? [...matched.aliases] : [];

  return {
    ok: true,
    known: Boolean(matched),
    isCustom: !matched,
    profile: {
      id,
      name,
      passphrase,
      aliases,
      isCustom: !matched,
    },
  };
}

/**
 * Compare two network identities by canonical passphrase. Failover candidates
 * must match the configured profile exactly; Mainnet, Testnet, Futurenet and
 * custom networks are never considered interchangeable.
 */
export function compareNetworkIdentity(
  expected: string | NetworkProfile,
  actual: string | NetworkProfile,
): NetworkIdentityComparison {
  const expectedPassphrase = normalizePassphrase(
    typeof expected === 'string' ? expected : expected.passphrase,
  );
  const actualPassphrase = normalizePassphrase(
    typeof actual === 'string' ? actual : actual.passphrase,
  );

  if (!expectedPassphrase || !actualPassphrase) {
    return {
      compatible: false,
      reason: 'Network passphrase is missing; identity cannot be verified.',
      expectedPassphrase,
      actualPassphrase,
    };
  }

  if (expectedPassphrase !== actualPassphrase) {
    return {
      compatible: false,
      reason: 'Endpoint network passphrase does not match the configured network profile.',
      expectedPassphrase,
      actualPassphrase,
    };
  }

  return {
    compatible: true,
    expectedPassphrase,
    actualPassphrase,
  };
}

/**
 * Convenience predicate for validating a failover candidate against a profile.
 */
export function isNetworkCompatible(
  expected: string | NetworkProfile,
  actual: string | NetworkProfile,
): boolean {
  return compareNetworkIdentity(expected, actual).compatible;
}

/**
 * Produce a redacted, log-safe representation of a network profile. Passphrases
 * are truncated so diagnostics never leak full network secrets.
 */
export function describeNetworkProfile(profile: NetworkProfile): {
  id: string;
  name: string;
  passphrasePreview: string;
  isCustom: boolean;
} {
  const passphrase = normalizePassphrase(profile.passphrase);
  const preview =
    passphrase.length <= 8
      ? `${passphrase.slice(0, 2)}…`
      : `${passphrase.slice(0, 4)}…${passphrase.slice(-4)}`;

  return {
    id: profile.id,
    name: profile.name,
    passphrasePreview: preview,
    isCustom: Boolean(profile.isCustom),
  };
}
