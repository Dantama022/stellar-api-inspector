import { Command } from 'commander';
import fs from 'fs';
import {
  ASSET_COMPATIBILITY_SCHEMA_VERSION,
  AssetCompatibilityProfile,
  AssetCompatibilityRequest,
  formatAssetCompatibilityMatrixReport,
  inspectAssetCompatibilityMatrix,
} from '../../services/asset-compatibility-matrix';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalStringArray(value: unknown, name: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`${name} must be an array of strings.`);
  }
  return value;
}

function parseInput(value: unknown): {
  horizonUrl: string;
  assets: AssetCompatibilityRequest[];
  profile: AssetCompatibilityProfile;
  accountId?: string;
} {
  if (!isObject(value) || typeof value.horizonUrl !== 'string' || !Array.isArray(value.assets)) {
    throw new Error('Input must include horizonUrl and an assets array.');
  }
  if (
    !isObject(value.profile) ||
    value.profile.schemaVersion !== ASSET_COMPATIBILITY_SCHEMA_VERSION ||
    typeof value.profile.name !== 'string'
  ) {
    throw new Error(
      `Profile must include name and schemaVersion "${ASSET_COMPATIBILITY_SCHEMA_VERSION}".`,
    );
  }
  const horizonUrl = value.horizonUrl;
  const rawProfile = value.profile;
  const profileNameValue = rawProfile.name;
  if (typeof profileNameValue !== 'string') {
    throw new Error('Profile name must be a string.');
  }
  const profileName = profileNameValue;
  const authorization: NonNullable<AssetCompatibilityProfile['authorization']> = {};
  if (rawProfile.authorization !== undefined) {
    if (!isObject(rawProfile.authorization)) {
      throw new Error('Profile authorization must be an object.');
    }
    for (const key of [
      'allowAuthRequired',
      'allowAuthRevocable',
      'allowAuthImmutable',
      'allowClawback',
    ] as const) {
      const setting = rawProfile.authorization[key];
      if (setting !== undefined && typeof setting !== 'boolean') {
        throw new Error(`Profile authorization.${key} must be a boolean.`);
      }
      if (setting !== undefined) authorization[key] = setting;
    }
  }
  const profile: AssetCompatibilityProfile = {
    schemaVersion: ASSET_COMPATIBILITY_SCHEMA_VERSION,
    name: profileName,
    supportedAssetCodes: optionalStringArray(rawProfile.supportedAssetCodes, 'supportedAssetCodes'),
    supportedIssuers: optionalStringArray(rawProfile.supportedIssuers, 'supportedIssuers'),
    authorization,
  };
  const assets = value.assets.map((asset) => {
    if (!isObject(asset) || typeof asset.code !== 'string' || typeof asset.issuer !== 'string') {
      throw new Error('Each asset must include string code and issuer fields.');
    }
    return { code: asset.code, issuer: asset.issuer };
  });
  const accountId = value.accountId;
  if (accountId !== undefined && typeof accountId !== 'string') {
    throw new Error('accountId must be a string when supplied.');
  }
  return {
    horizonUrl,
    assets,
    profile,
    accountId,
  };
}

export function registerIssue538Commands(program: Command): void {
  program
    .command('asset-compat-matrix <input.json>')
    .description('Compare assets with an application profile and optional account readiness')
    .option('--json', 'Output JSON')
    .action(async (inputPath: string, options: { json?: boolean }) => {
      try {
        const input = parseInput(JSON.parse(fs.readFileSync(inputPath, 'utf8')) as unknown);
        const report = await inspectAssetCompatibilityMatrix(input);
        process.stdout.write(
          options.json
            ? `${JSON.stringify(report, null, 2)}\n`
            : `${formatAssetCompatibilityMatrixReport(report)}\n`,
        );
      } catch (error) {
        process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
      }
    });
}
