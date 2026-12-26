/**
 * Configuration for the local Stellar integration environment (ISSUE-397).
 *
 * Validation is the first of three barriers that keep integration scenarios
 * away from public networks: endpoints must be loopback addresses, and the
 * passphrase must not belong to a public network. The other two are the live
 * identity check (probe.ts) and the socket-level guard (guard.ts).
 */

import fs from 'fs';
import { getAvailableNetworks } from '../network-validator';
import { isLoopbackHostname, normalizeHorizonUrl } from '../../utils/urls';

export type LocalService = 'horizon' | 'rpc' | 'friendbot' | 'core';

export const LOCAL_SERVICES: readonly LocalService[] = ['core', 'horizon', 'rpc', 'friendbot'];

export interface LocalNetConfig {
  networkPassphrase: string;
  /** Service base URLs. `null` disables a service and the scenarios needing it. */
  endpoints: Record<LocalService, string | null>;
  container: { image: string };
  timeouts: { requestMs: number; scenarioMs: number; startupMs: number };
}

/** Immutable Quickstart tag, so every run uses the same service versions. */
export const DEFAULT_IMAGE = 'stellar/quickstart:v697-b1725.1-latest';

export const DEFAULT_CONFIG: LocalNetConfig = {
  networkPassphrase: 'Standalone Network ; February 2017',
  endpoints: {
    horizon: 'http://127.0.0.1:8000',
    rpc: 'http://127.0.0.1:8000/rpc',
    friendbot: 'http://127.0.0.1:8000/friendbot',
    core: 'http://127.0.0.1:11626',
  },
  container: { image: DEFAULT_IMAGE },
  timeouts: { requestMs: 5_000, scenarioMs: 60_000, startupMs: 180_000 },
};

/** Environment overrides. Deliberately distinct from HORIZON_URL and friends. */
export const ENV_OVERRIDES = {
  networkPassphrase: 'LOCAL_STELLAR_NETWORK_PASSPHRASE',
  horizon: 'LOCAL_STELLAR_HORIZON_URL',
  rpc: 'LOCAL_STELLAR_RPC_URL',
  friendbot: 'LOCAL_STELLAR_FRIENDBOT_URL',
  core: 'LOCAL_STELLAR_CORE_URL',
  image: 'LOCAL_STELLAR_IMAGE',
} as const;

export class LocalNetConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid local network configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'LocalNetConfigError';
  }
}

/** Returns the public network a passphrase belongs to, if any. */
export function publicNetworkName(passphrase: string): string | undefined {
  const wanted = passphrase.trim().toLowerCase();
  return getAvailableNetworks().find((n) => n.passphrase.toLowerCase() === wanted)?.name;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateEndpoint(service: LocalService, value: unknown): string[] {
  const label = `endpoints.${service}`;
  if (value === null) return [];
  if (typeof value !== 'string' || !value.trim()) {
    return [`${label} must be a URL string, or null to disable the service`];
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return [`${label} is not a valid URL: "${value}"`];
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return [`${label} must use http or https, not "${url.protocol}"`];
  }
  if (url.username || url.password || url.search || url.hash) {
    return [`${label} must not contain credentials, a query string or a fragment`];
  }
  if (!isLoopbackHostname(url.hostname)) {
    return [
      `${label} points to "${url.hostname}", which is not a loopback address. ` +
        'Local integration tests only run against localhost, 127.0.0.0/8 or [::1]',
    ];
  }
  return [];
}

/** Merge raw settings over the defaults, rejecting anything unknown or unsafe. */
export function resolveConfig(raw: unknown, env: NodeJS.ProcessEnv = {}): LocalNetConfig {
  const problems: string[] = [];
  if (!isRecord(raw)) {
    throw new LocalNetConfigError(['the configuration must be a JSON object']);
  }

  const section = (name: string, allowed: string[]): Record<string, unknown> => {
    const value = raw[name];
    if (value === undefined) return {};
    if (!isRecord(value)) {
      problems.push(`${name} must be an object`);
      return {};
    }
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) problems.push(`unknown setting "${name}.${key}"`);
    }
    return value;
  };

  for (const key of Object.keys(raw)) {
    if (!(key in DEFAULT_CONFIG)) problems.push(`unknown setting "${key}"`);
  }

  const endpoints: Record<string, unknown> = {
    ...DEFAULT_CONFIG.endpoints,
    ...section('endpoints', [...LOCAL_SERVICES]),
  };
  for (const service of LOCAL_SERVICES) {
    const override = env[ENV_OVERRIDES[service]]?.trim();
    if (override) endpoints[service] = override;
    problems.push(...validateEndpoint(service, endpoints[service]));
  }

  const passphrase =
    env[ENV_OVERRIDES.networkPassphrase]?.trim() ||
    (raw.networkPassphrase ?? DEFAULT_CONFIG.networkPassphrase);
  if (typeof passphrase !== 'string' || !passphrase.trim()) {
    problems.push('networkPassphrase must be a non-empty string');
  } else if (publicNetworkName(passphrase)) {
    problems.push(
      `networkPassphrase belongs to the ${publicNetworkName(passphrase)}. ` +
        'Local integration tests must use a private network passphrase',
    );
  }

  const container = { ...DEFAULT_CONFIG.container, ...section('container', ['image']) };
  const image = env[ENV_OVERRIDES.image]?.trim() || container.image;
  // The leading character rule stops a value from being read as a docker flag.
  if (typeof image !== 'string' || !/^[a-z0-9][\w./:@-]*$/i.test(image)) {
    problems.push('container.image must be a valid image reference');
  }

  const timeouts: Record<string, unknown> = {
    ...DEFAULT_CONFIG.timeouts,
    ...section('timeouts', Object.keys(DEFAULT_CONFIG.timeouts)),
  };
  for (const [key, value] of Object.entries(timeouts)) {
    // The upper bound is the largest delay setTimeout accepts.
    if (!Number.isInteger(value) || (value as number) <= 0 || (value as number) > 2 ** 31 - 1) {
      problems.push(`timeouts.${key} must be a positive integer (milliseconds)`);
    }
  }

  if (problems.length > 0) throw new LocalNetConfigError(problems);

  const normalize = (service: LocalService): string | null => {
    const value = endpoints[service] as string | null;
    return value === null ? null : normalizeHorizonUrl(new URL(value).toString());
  };
  return {
    networkPassphrase: passphrase as string,
    endpoints: {
      core: normalize('core'),
      horizon: normalize('horizon'),
      rpc: normalize('rpc'),
      friendbot: normalize('friendbot'),
    },
    container: { image: image as string },
    timeouts: timeouts as unknown as LocalNetConfig['timeouts'],
  };
}

/** Load a config file (or the defaults) and apply environment overrides. */
export function loadConfig(
  filePath?: string,
  env: NodeJS.ProcessEnv = process.env,
): LocalNetConfig {
  if (!filePath) return resolveConfig({}, env);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new LocalNetConfigError([`unable to load "${filePath}": ${reason}`]);
  }
  return resolveConfig(raw, env);
}
