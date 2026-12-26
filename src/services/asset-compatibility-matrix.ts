import { StrKey } from '@stellar/stellar-sdk';
import { normalizeHorizonUrl } from '../utils/urls';

export const ASSET_COMPATIBILITY_SCHEMA_VERSION = '1.0.0' as const;

export type CompatibilityStatus = 'compatible' | 'incompatible' | 'warning' | 'inconclusive';

export interface AssetCompatibilityProfile {
  schemaVersion: typeof ASSET_COMPATIBILITY_SCHEMA_VERSION;
  name: string;
  supportedAssetCodes?: string[];
  supportedIssuers?: string[];
  authorization?: {
    allowAuthRequired?: boolean;
    allowAuthRevocable?: boolean;
    allowAuthImmutable?: boolean;
    allowClawback?: boolean;
  };
}

export interface AssetCompatibilityRequest {
  code: string;
  issuer: string;
}

export interface AssetCompatibilityCheck {
  id: string;
  status: CompatibilityStatus;
  message: string;
}

export interface AssetCompatibilityEntry {
  asset: AssetCompatibilityRequest;
  status: CompatibilityStatus;
  applicationStatus: CompatibilityStatus;
  accountStatus: CompatibilityStatus | null;
  checks: AssetCompatibilityCheck[];
}

export interface AssetCompatibilityReport {
  schemaVersion: typeof ASSET_COMPATIBILITY_SCHEMA_VERSION;
  profileName: string;
  accountId: string | null;
  results: AssetCompatibilityEntry[];
  readOnly: true;
  disclaimer: string;
}

interface HorizonAsset {
  asset_code?: string;
  asset_issuer?: string;
}

interface HorizonAccount {
  flags?: {
    auth_required?: boolean;
    auth_revocable?: boolean;
    auth_immutable?: boolean;
    auth_clawback_enabled?: boolean;
  };
  balances?: Array<{
    asset_type?: string;
    asset_code?: string;
    asset_issuer?: string;
    is_authorized?: boolean;
    is_authorized_to_maintain_liabilities?: boolean;
  }>;
}

export type CompatibilityFetch = (url: string) => Promise<Response>;

const DISCLAIMER =
  'Compatibility describes only the supplied profile and current Horizon evidence. It does not guarantee future payment or trade success.';

function classify(checks: AssetCompatibilityCheck[]): CompatibilityStatus {
  if (checks.some((check) => check.status === 'incompatible')) return 'incompatible';
  if (checks.some((check) => check.status === 'inconclusive')) return 'inconclusive';
  if (checks.some((check) => check.status === 'warning')) return 'warning';
  return 'compatible';
}

async function getJson<T>(url: string, fetchFn: CompatibilityFetch): Promise<T> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`Horizon request failed: HTTP ${response.status}`);
  return (await response.json()) as T;
}

export async function inspectAssetCompatibilityMatrix(options: {
  horizonUrl: string;
  assets: AssetCompatibilityRequest[];
  profile: AssetCompatibilityProfile;
  accountId?: string;
  fetchFn?: CompatibilityFetch;
}): Promise<AssetCompatibilityReport> {
  if (options.profile.schemaVersion !== ASSET_COMPATIBILITY_SCHEMA_VERSION) {
    throw new Error(`Unsupported profile schema version: ${options.profile.schemaVersion}`);
  }
  if (!options.profile.name.trim()) throw new Error('Profile name is required.');
  if (options.accountId && !StrKey.isValidEd25519PublicKey(options.accountId)) {
    throw new Error('Invalid account ID.');
  }

  const baseUrl = normalizeHorizonUrl(options.horizonUrl);
  const fetchFn = options.fetchFn ?? ((url) => fetch(url));
  let account: HorizonAccount | undefined;
  let accountLoadError: string | undefined;
  if (options.accountId) {
    try {
      account = await getJson<HorizonAccount>(
        `${baseUrl}/accounts/${encodeURIComponent(options.accountId)}`,
        fetchFn,
      );
    } catch (error) {
      accountLoadError = error instanceof Error ? error.message : String(error);
    }
  }

  const issuerCache = new Map<string, HorizonAccount | Error>();
  const results: AssetCompatibilityEntry[] = [];

  for (const asset of options.assets) {
    const checks: AssetCompatibilityCheck[] = [];
    if (!/^[A-Za-z0-9]{1,12}$/.test(asset.code) || !StrKey.isValidEd25519PublicKey(asset.issuer)) {
      checks.push({
        id: 'asset-identifier',
        status: 'incompatible',
        message: 'Asset code or issuer is invalid.',
      });
      results.push({
        asset,
        status: 'incompatible',
        applicationStatus: 'incompatible',
        accountStatus: options.accountId ? 'inconclusive' : null,
        checks,
      });
      continue;
    }

    try {
      const query = new URLSearchParams({ asset_code: asset.code, asset_issuer: asset.issuer });
      const response = await getJson<{ _embedded?: { records?: HorizonAsset[] } }>(
        `${baseUrl}/assets?${query.toString()}`,
        fetchFn,
      );
      const found = (response._embedded?.records ?? []).some(
        (record) => record.asset_code === asset.code && record.asset_issuer === asset.issuer,
      );
      checks.push({
        id: 'asset-availability',
        status: found ? 'compatible' : 'inconclusive',
        message: found ? 'Asset is present in Horizon.' : 'Horizon did not return this asset.',
      });
    } catch (error) {
      checks.push({
        id: 'asset-availability',
        status: 'inconclusive',
        message: `Asset lookup failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }

    if (options.profile.supportedAssetCodes?.length) {
      const supported = options.profile.supportedAssetCodes.includes(asset.code);
      checks.push({
        id: 'asset-code',
        status: supported ? 'compatible' : 'incompatible',
        message: supported ? 'Asset code is supported.' : 'Asset code is not supported.',
      });
    }
    if (options.profile.supportedIssuers?.length) {
      const supported = options.profile.supportedIssuers.includes(asset.issuer);
      checks.push({
        id: 'issuer',
        status: supported ? 'compatible' : 'incompatible',
        message: supported ? 'Issuer is supported.' : 'Issuer is not supported.',
      });
    }

    let issuerAccount = issuerCache.get(asset.issuer);
    if (!issuerAccount) {
      try {
        issuerAccount = await getJson<HorizonAccount>(
          `${baseUrl}/accounts/${encodeURIComponent(asset.issuer)}`,
          fetchFn,
        );
      } catch (error) {
        issuerAccount = error instanceof Error ? error : new Error(String(error));
      }
      issuerCache.set(asset.issuer, issuerAccount);
    }
    const flags = issuerAccount instanceof Error ? undefined : issuerAccount.flags;
    if (!flags) {
      checks.push({
        id: 'authorization',
        status: 'inconclusive',
        message: `Issuer authorization flags are unavailable${issuerAccount instanceof Error ? `: ${issuerAccount.message}` : '.'}`,
      });
    } else {
      const policy = options.profile.authorization ?? {};
      const flagChecks: Array<[string, boolean | undefined, boolean | undefined]> = [
        ['auth_required', flags.auth_required, policy.allowAuthRequired],
        ['auth_revocable', flags.auth_revocable, policy.allowAuthRevocable],
        ['auth_immutable', flags.auth_immutable, policy.allowAuthImmutable],
        ['auth_clawback_enabled', flags.auth_clawback_enabled, policy.allowClawback],
      ];
      const unsupported = flagChecks
        .filter((check) => check[1] === true && check[2] === false)
        .map((check) => check[0]);
      checks.push({
        id: 'authorization',
        status: unsupported.length ? 'warning' : 'compatible',
        message: unsupported.length
          ? `Issuer enables authorization features not accepted by the profile: ${unsupported.join(', ')}.`
          : 'Issuer authorization flags meet the profile.',
      });
    }

    let accountStatus: CompatibilityStatus | null = null;
    if (options.accountId) {
      if (!account) {
        checks.push({
          id: 'account-trustline',
          status: 'inconclusive',
          message: `Account readiness could not be checked: ${accountLoadError ?? 'account data unavailable'}`,
        });
        accountStatus = 'inconclusive';
      } else {
        const trustline = account.balances?.find(
          (balance) =>
            balance.asset_type !== 'native' &&
            balance.asset_code === asset.code &&
            balance.asset_issuer === asset.issuer,
        );
        const status: CompatibilityStatus = !trustline
          ? 'warning'
          : trustline.is_authorized === false
            ? 'incompatible'
            : trustline.is_authorized_to_maintain_liabilities === true
              ? 'warning'
              : 'compatible';
        checks.push({
          id: 'account-trustline',
          status,
          message: !trustline
            ? 'Account has no trustline for this asset.'
            : trustline.is_authorized === false
              ? 'Account trustline is not authorized.'
              : trustline.is_authorized_to_maintain_liabilities === true
                ? 'Account trustline is only authorized to maintain liabilities.'
                : 'Account trustline is authorized.',
        });
        accountStatus = status;
      }
    }

    const applicationChecks = checks.filter((check) => check.id !== 'account-trustline');
    results.push({
      asset,
      status: classify(checks),
      applicationStatus: classify(applicationChecks),
      accountStatus,
      checks,
    });
  }

  return {
    schemaVersion: ASSET_COMPATIBILITY_SCHEMA_VERSION,
    profileName: options.profile.name,
    accountId: options.accountId ?? null,
    results,
    readOnly: true,
    disclaimer: DISCLAIMER,
  };
}

export function formatAssetCompatibilityMatrixReport(report: AssetCompatibilityReport): string {
  const lines = [
    `Asset compatibility profile: ${report.profileName}`,
    '',
    ...report.results.flatMap((result) => [
      `${result.asset.code}:${result.asset.issuer}`,
      `  Application: ${result.applicationStatus}`,
      ...(result.accountStatus ? [`  Account readiness: ${result.accountStatus}`] : []),
      ...result.checks.map((check) => `  ${check.status}: ${check.message}`),
    ]),
    '',
    report.disclaimer,
  ];
  return lines.join('\n');
}
