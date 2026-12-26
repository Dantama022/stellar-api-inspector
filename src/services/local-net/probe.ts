/** Availability and identity checks for local services (ISSUE-397). */

import { LocalNetConfig, LocalService, LOCAL_SERVICES, publicNetworkName } from './config';
import { describeError, request, rpcCall, sleep } from './http';

export type ServiceState =
  | 'available'
  | 'unavailable'
  /** Reachable, but serving a different network than the one configured. */
  | 'wrong-network'
  | 'disabled';

export interface ServiceStatus {
  service: LocalService;
  url: string | null;
  state: ServiceState;
  version?: string;
  networkPassphrase?: string;
  detail: string;
  guidance?: string;
}

interface Identity {
  detail: string;
  version?: string;
  networkPassphrase?: string;
}

async function getJson(url: string, timeoutMs: number): Promise<any> {
  const { status, body } = await request(url, {}, timeoutMs);
  if (status !== 200) throw new Error(`HTTP ${status}`);
  if (typeof body !== 'object' || body === null) throw new Error('response is not JSON');
  return body;
}

const PROBES: Record<LocalService, (url: string, timeoutMs: number) => Promise<Identity>> = {
  async horizon(url, timeoutMs) {
    const root = await getJson(`${url}/`, timeoutMs);
    if (!root.network_passphrase) throw new Error('response is not a Horizon root document');
    // Two ledgers are needed before ledger scenarios can check the hash chain.
    if (!(root.history_latest_ledger > root.history_elder_ledger)) {
      throw new Error('Horizon has not ingested enough ledgers yet');
    }
    return {
      detail: `ledger ${root.history_latest_ledger}`,
      version: root.horizon_version,
      networkPassphrase: root.network_passphrase,
    };
  },
  async rpc(url, timeoutMs) {
    const health = await rpcCall(url, 'getHealth', {}, timeoutMs);
    if (health.status !== 'healthy') throw new Error(`RPC reports status "${health.status}"`);
    const network = await rpcCall(url, 'getNetwork', {}, timeoutMs);
    if (!network.passphrase) throw new Error('getNetwork returned no passphrase');
    // Informational only: older RPC releases do not implement getVersionInfo.
    const info = await rpcCall(url, 'getVersionInfo', {}, timeoutMs).catch(() => undefined);
    return {
      detail: `protocol ${network.protocolVersion}`,
      version: info?.version,
      networkPassphrase: network.passphrase,
    };
  },
  async friendbot(url, timeoutMs) {
    // Without an address Friendbot answers 400, which proves it is up without
    // creating an account. Horizon's catch-all would answer 404 instead.
    const { status } = await request(url, {}, timeoutMs);
    if (status !== 400) throw new Error(`HTTP ${status}`);
    return { detail: 'accepting requests' };
  },
  async core(url, timeoutMs) {
    const { info } = await getJson(`${url}/info`, timeoutMs);
    if (!info?.network) throw new Error('response is not a Stellar Core info document');
    if (info.state !== 'Synced!') throw new Error(`Stellar Core state is "${info.state}"`);
    return {
      detail: `ledger ${info.ledger?.num}`,
      version: info.build,
      networkPassphrase: info.network,
    };
  },
};

const LABELS: Record<LocalService, string> = {
  horizon: 'Horizon',
  rpc: 'Soroban RPC',
  friendbot: 'Friendbot',
  core: 'Stellar Core',
};

function unavailableGuidance(service: LocalService): string {
  const start = 'Start the local network with "local-net up"';
  return service === 'core'
    ? `${start}, publish port 11626 on your own container, or set endpoints.core to null`
    : `${start}, or set endpoints.${service} to the URL of a running ${LABELS[service]}`;
}

export async function checkService(
  service: LocalService,
  config: LocalNetConfig,
): Promise<ServiceStatus> {
  const url = config.endpoints[service];
  if (url === null) {
    return { service, url, state: 'disabled', detail: 'disabled in the configuration' };
  }
  try {
    const identity = await PROBES[service](url, config.timeouts.requestMs);
    const actual = identity.networkPassphrase;
    if (actual !== undefined && actual !== config.networkPassphrase) {
      const known = publicNetworkName(actual);
      return {
        service,
        url,
        state: 'wrong-network',
        ...identity,
        detail: `serves "${actual}"${known ? ` (${known})` : ''}, expected "${config.networkPassphrase}"`,
        guidance: known
          ? 'This endpoint serves a public network. Point it at a private local network'
          : 'Set networkPassphrase to match the local network, or restart it with the configured passphrase',
      };
    }
    return { service, url, state: 'available', ...identity };
  } catch (err) {
    return {
      service,
      url,
      state: 'unavailable',
      detail: describeError(err),
      guidance: unavailableGuidance(service),
    };
  }
}

export function checkServices(config: LocalNetConfig): Promise<ServiceStatus[]> {
  return Promise.all(LOCAL_SERVICES.map((service) => checkService(service, config)));
}

/** Poll until every enabled service is ready, the timeout passes, or `signal` aborts. */
export async function waitForServices(
  config: LocalNetConfig,
  signal?: AbortSignal,
  pollMs = 1_000,
): Promise<{ ready: boolean; services: ServiceStatus[] }> {
  const deadline = Date.now() + config.timeouts.startupMs;
  for (;;) {
    const services = await checkServices(config);
    const ready = services.every((s) => s.state === 'available' || s.state === 'disabled');
    // Waiting cannot turn one network into another.
    const hopeless = services.some((s) => s.state === 'wrong-network');
    if (ready || hopeless || signal?.aborted || Date.now() >= deadline) return { ready, services };
    await sleep(pollMs, signal);
  }
}
