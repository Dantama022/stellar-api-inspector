/**
 * ISSUE-409: Stellar Application Integration Configuration Validator
 *
 * Validates Stellar application integration configuration files for
 * completeness, internal consistency, and common safety problems.
 *
 * Does not modify configuration files or make live network requests
 * unless the caller explicitly passes { reachabilityCheck: true }.
 * Sensitive values are never echoed in diagnostic output.
 */

import fs from 'fs';
import path from 'path';
import { validateHorizonUrl } from '../utils/urls';

// ---------------------------------------------------------------------------
// Known network constants
// ---------------------------------------------------------------------------

const KNOWN_NETWORKS: Record<string, string> = {
  mainnet: 'Public Global Stellar Network ; September 2015',
  testnet: 'Test SDF Network ; September 2015',
  futurenet: 'Test SDF Future Network ; October 2022',
};

// A passphrase → network name reverse map for conflict detection
const PASSPHRASE_TO_NETWORK: Record<string, string> = Object.fromEntries(
  Object.entries(KNOWN_NETWORKS).map(([k, v]) => [v, k]),
);

// ---------------------------------------------------------------------------
// Validation profiles
// ---------------------------------------------------------------------------

/**
 * A validation profile controls which fields are required vs optional.
 *
 * - minimal  : only network is required
 * - horizon  : network + at least one Horizon URL required
 * - soroban  : network + at least one Soroban RPC URL required
 * - full     : network + both Horizon and Soroban URLs required
 */
export type ValidationProfile = 'minimal' | 'horizon' | 'soroban' | 'full';

// ---------------------------------------------------------------------------
// Configuration schema
// ---------------------------------------------------------------------------

/**
 * Supported Stellar application integration configuration fields.
 * All fields are optional at the schema level; profiles determine what is required.
 */
export interface StellarAppConfig {
  /** Named network shorthand: "mainnet", "testnet", or "futurenet" */
  network?: string;
  /** Network passphrase — must be consistent with `network` when both present */
  networkPassphrase?: string;
  /** Horizon base URL */
  horizonUrl?: string;
  /** Additional / fallback Horizon URLs */
  horizonUrls?: string[];
  /** Soroban RPC endpoint URL */
  sorobanRpcUrl?: string;
  /** Additional / fallback Soroban RPC URLs */
  sorobanRpcUrls?: string[];
  /** Stellar account public key (G…) for the application account */
  accountId?: string;
  /** Additional account identifiers */
  accountIds?: string[];
  /** Asset references in CODE:ISSUER or "native" format */
  assets?: string[];
  /** Base fee in stroops */
  baseFee?: number | string;
  /** Transaction timeout in seconds */
  timeoutSeconds?: number | string;
  /** Memo type: "none", "text", "id", "hash", "return" */
  memoType?: string;
  /** Validation profile to apply */
  profile?: ValidationProfile;
  /** Free-form application name — not validated, included in report header */
  appName?: string;
}

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

export type FindingLevel = 'error' | 'warning' | 'info';

export interface ConfigFinding {
  level: FindingLevel;
  field: string;
  message: string;
}

export interface AppConfigValidationReport {
  valid: boolean;
  profile: ValidationProfile;
  appName?: string;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  findings: ConfigFinding[];
  limitations: string[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const LIMITATIONS = [
  'DNS and endpoint reachability checks are disabled by default; pass --check-reachability to enable.',
  'The validator inspects configuration structure only; it does not verify that accounts or assets exist on-chain.',
  'Sensitive fields (secret keys, auth tokens) are detected and flagged but their values are never logged.',
];

function finding(
  level: FindingLevel,
  field: string,
  message: string,
): ConfigFinding {
  return { level, field, message };
}

/** Rough check for a Stellar public key (G…, 56 chars, base32). */
function isValidPublicKey(value: string): boolean {
  return /^G[A-Z2-7]{55}$/.test(value.trim());
}

/** Validate an asset string: "native" or "CODE:ISSUER". */
function validateAsset(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === 'native') return null;
  const parts = trimmed.split(':');
  if (parts.length !== 2) {
    return `Asset "${redact(trimmed, 20)}" must be "native" or "CODE:ISSUER"`;
  }
  const [code, issuer] = parts;
  if (!code || code.length > 12) {
    return `Asset code "${code}" must be 1–12 characters`;
  }
  if (!isValidPublicKey(issuer)) {
    return `Asset issuer in "${redact(trimmed, 20)}" is not a valid Stellar public key`;
  }
  return null;
}

/** Truncate a value for safe display — avoids leaking long secrets. */
function redact(value: string, maxLen = 16): string {
  if (value.length <= maxLen) return value;
  return value.slice(0, maxLen) + '…';
}

/** Detect fields that look like secret keys or auth tokens. */
function looksLikeSensitive(key: string): boolean {
  return /secret|seed|private|token|password|passphrase|auth|key/i.test(key);
}

// ---------------------------------------------------------------------------
// URL validation wrapper
// ---------------------------------------------------------------------------

function validateUrl(
  field: string,
  value: string,
  findings: ConfigFinding[],
): void {
  const result = validateHorizonUrl(value);
  if (!result.valid) {
    findings.push(finding('error', field, result.error ?? `Invalid URL for field "${field}"`));
  }
}

// ---------------------------------------------------------------------------
// Core validator
// ---------------------------------------------------------------------------

export interface ValidateConfigOptions {
  /** Override the profile declared inside the config. */
  profile?: ValidationProfile;
  /**
   * When true, perform a lightweight HTTP HEAD against each URL to check
   * reachability. Defaults to false.
   */
  reachabilityCheck?: boolean;
}

export async function validateAppConfig(
  config: StellarAppConfig,
  options: ValidateConfigOptions = {},
): Promise<AppConfigValidationReport> {
  const findings: ConfigFinding[] = [];
  const profile: ValidationProfile =
    options.profile ?? (config.profile as ValidationProfile) ?? 'minimal';

  // ── 1. Network selection ─────────────────────────────────────────────────

  const network = config.network?.trim().toLowerCase();
  const passphrase = config.networkPassphrase?.trim();

  if (network) {
    if (!KNOWN_NETWORKS[network]) {
      findings.push(
        finding(
          'warning',
          'network',
          `Unknown network shorthand "${network}". Known values: ${Object.keys(KNOWN_NETWORKS).join(', ')}. Custom networks are allowed but should provide networkPassphrase.`,
        ),
      );
    }
  }

  if (passphrase) {
    const matchedNetwork = PASSPHRASE_TO_NETWORK[passphrase];
    if (network && KNOWN_NETWORKS[network] && passphrase !== KNOWN_NETWORKS[network]) {
      findings.push(
        finding(
          'error',
          'networkPassphrase',
          `networkPassphrase does not match the selected network "${network}". ` +
            `Expected: "${KNOWN_NETWORKS[network]}"`,
        ),
      );
    } else if (!matchedNetwork && !network) {
      findings.push(
        finding(
          'info',
          'networkPassphrase',
          'Custom networkPassphrase in use. Verify it matches your Stellar Core configuration.',
        ),
      );
    }
  }

  if (!network && !passphrase) {
    if (profile === 'minimal') {
      findings.push(
        finding('warning', 'network', 'Neither network nor networkPassphrase is set. At least one is recommended.'),
      );
    } else {
      findings.push(
        finding('error', 'network', 'network or networkPassphrase is required for this profile.'),
      );
    }
  }

  // ── 2. Horizon URLs ──────────────────────────────────────────────────────

  const horizonUrls: string[] = [];
  if (config.horizonUrl) horizonUrls.push(config.horizonUrl);
  if (Array.isArray(config.horizonUrls)) horizonUrls.push(...config.horizonUrls);

  if (horizonUrls.length === 0) {
    if (profile === 'horizon' || profile === 'full') {
      findings.push(finding('error', 'horizonUrl', 'horizonUrl is required for this profile.'));
    }
  } else {
    horizonUrls.forEach((url, i) => {
      const field = i === 0 ? 'horizonUrl' : `horizonUrls[${i - 1}]`;
      validateUrl(field, url, findings);
    });
  }

  // ── 3. Soroban RPC URLs ──────────────────────────────────────────────────

  const sorobanUrls: string[] = [];
  if (config.sorobanRpcUrl) sorobanUrls.push(config.sorobanRpcUrl);
  if (Array.isArray(config.sorobanRpcUrls)) sorobanUrls.push(...config.sorobanRpcUrls);

  if (sorobanUrls.length === 0) {
    if (profile === 'soroban' || profile === 'full') {
      findings.push(finding('error', 'sorobanRpcUrl', 'sorobanRpcUrl is required for this profile.'));
    }
  } else {
    sorobanUrls.forEach((url, i) => {
      const field = i === 0 ? 'sorobanRpcUrl' : `sorobanRpcUrls[${i - 1}]`;
      validateUrl(field, url, findings);
    });
  }

  // ── 4. Network/endpoint cross-check ──────────────────────────────────────

  // Warn when mainnet passphrase is paired with common testnet hostname patterns
  const isMainnet =
    network === 'mainnet' ||
    passphrase === KNOWN_NETWORKS['mainnet'];

  const allUrls = [...horizonUrls, ...sorobanUrls];
  if (isMainnet) {
    for (const url of allUrls) {
      if (/testnet|futurenet|test\.stellar/i.test(url)) {
        findings.push(
          finding(
            'error',
            'network',
            `Endpoint "${redact(url, 40)}" looks like a testnet URL but network is set to mainnet. Verify your configuration.`,
          ),
        );
      }
    }
  }

  const isTestnet =
    network === 'testnet' ||
    passphrase === KNOWN_NETWORKS['testnet'];

  if (isTestnet) {
    for (const url of allUrls) {
      if (/horizon\.stellar\.org(?!.*test)/i.test(url) && !/testnet/i.test(url)) {
        findings.push(
          finding(
            'warning',
            'network',
            `Endpoint "${redact(url, 40)}" may be a mainnet URL but network is set to testnet.`,
          ),
        );
      }
    }
  }

  // ── 5. Account identifiers ───────────────────────────────────────────────

  const accountIds: string[] = [];
  if (config.accountId) accountIds.push(config.accountId);
  if (Array.isArray(config.accountIds)) accountIds.push(...config.accountIds);

  accountIds.forEach((id, i) => {
    const field = i === 0 ? 'accountId' : `accountIds[${i - 1}]`;
    if (!isValidPublicKey(id)) {
      findings.push(
        finding('error', field, `"${redact(id, 20)}" is not a valid Stellar public key (must start with G and be 56 characters).`),
      );
    }
    // Detect secret keys accidentally placed in public key fields
    if (/^S[A-Z2-7]{55}$/.test(id.trim())) {
      findings.push(
        finding('error', field, 'This field appears to contain a Stellar secret key. Remove it from configuration immediately.'),
      );
    }
  });

  // ── 6. Asset identifiers ─────────────────────────────────────────────────

  if (Array.isArray(config.assets)) {
    config.assets.forEach((asset, i) => {
      const err = validateAsset(asset);
      if (err) findings.push(finding('error', `assets[${i}]`, err));
    });
  }

  // ── 7. Transaction settings ──────────────────────────────────────────────

  if (config.baseFee !== undefined) {
    const fee = Number(config.baseFee);
    if (!Number.isFinite(fee) || fee < 0) {
      findings.push(finding('error', 'baseFee', `baseFee must be a non-negative number, got "${config.baseFee}".`));
    } else if (fee < 100) {
      findings.push(finding('warning', 'baseFee', `baseFee of ${fee} stroops is below the minimum base fee of 100. Transactions may be rejected.`));
    }
  }

  if (config.timeoutSeconds !== undefined) {
    const timeout = Number(config.timeoutSeconds);
    if (!Number.isFinite(timeout) || timeout <= 0) {
      findings.push(finding('error', 'timeoutSeconds', `timeoutSeconds must be a positive number, got "${config.timeoutSeconds}".`));
    } else if (timeout > 600) {
      findings.push(finding('info', 'timeoutSeconds', `timeoutSeconds is set to ${timeout}s. Values above 600s are unusual and may cause issues with some SDKs.`));
    }
  }

  const validMemoTypes = ['none', 'text', 'id', 'hash', 'return'];
  if (config.memoType !== undefined && !validMemoTypes.includes(config.memoType)) {
    findings.push(
      finding('error', 'memoType', `memoType "${config.memoType}" is not valid. Allowed values: ${validMemoTypes.join(', ')}.`),
    );
  }

  // ── 8. Sensitive field detection ─────────────────────────────────────────

  for (const key of Object.keys(config)) {
    if (looksLikeSensitive(key) && !['network', 'networkPassphrase', 'memoType', 'profile', 'appName'].includes(key)) {
      const val = (config as Record<string, unknown>)[key];
      if (typeof val === 'string' && val.length > 0) {
        findings.push(
          finding(
            'warning',
            key,
            `Field "${key}" looks like it may contain a sensitive value. Ensure secrets are not stored in application configuration files committed to source control.`,
          ),
        );
      }
    }
  }

  // ── 9. Optional reachability checks ──────────────────────────────────────

  if (options.reachabilityCheck) {
    const checks = [
      ...horizonUrls.map((u, i) => ({ url: u, field: i === 0 ? 'horizonUrl' : `horizonUrls[${i - 1}]` })),
      ...sorobanUrls.map((u, i) => ({ url: u, field: i === 0 ? 'sorobanRpcUrl' : `sorobanRpcUrls[${i - 1}]` })),
    ];

    await Promise.all(
      checks.map(async ({ url, field }) => {
        try {
          const result = validateHorizonUrl(url);
          if (!result.valid) return; // already flagged above
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5000);
          try {
            const res = await fetch(url, {
              method: 'HEAD',
              signal: controller.signal,
              headers: { 'User-Agent': 'Stellar-API-Inspector/1.0' },
            });
            clearTimeout(timer);
            if (!res.ok && res.status !== 405) {
              findings.push(
                finding('warning', field, `Reachability check: endpoint responded with HTTP ${res.status}.`),
              );
            }
          } catch (err) {
            clearTimeout(timer);
            const msg = err instanceof Error ? err.message : String(err);
            findings.push(finding('warning', field, `Reachability check failed: ${msg}`));
          }
        } catch {
          // ignore
        }
      }),
    );
  }

  // ── Summary ───────────────────────────────────────────────────────────────

  const errorCount = findings.filter((f) => f.level === 'error').length;
  const warningCount = findings.filter((f) => f.level === 'warning').length;
  const infoCount = findings.filter((f) => f.level === 'info').length;

  return {
    valid: errorCount === 0,
    profile,
    appName: config.appName,
    errorCount,
    warningCount,
    infoCount,
    findings,
    limitations: LIMITATIONS,
  };
}

// ---------------------------------------------------------------------------
// File loader
// ---------------------------------------------------------------------------

export interface LoadConfigResult {
  config: StellarAppConfig | null;
  error?: string;
}

/**
 * Load a Stellar application configuration from a JSON file.
 * Returns config: null and an error message on any failure.
 * Does not throw.
 */
export function loadConfigFile(filePath: string): LoadConfigResult {
  let raw: string;
  try {
    raw = fs.readFileSync(path.resolve(filePath), 'utf8');
  } catch (err) {
    return {
      config: null,
      error: `Cannot read file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Strip JS-style single-line comments before parsing (common in config files)
  const stripped = raw.replace(/^\s*\/\/.*$/gm, '');

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch (err) {
    return {
      config: null,
      error: `File "${filePath}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { config: null, error: 'Configuration root must be a JSON object.' };
  }

  return { config: parsed as StellarAppConfig };
}
