import { Horizon, rpc } from '@stellar/stellar-sdk';
import { normalizeHorizonUrl } from '../utils/urls';
import { logger } from '../utils/logger';
import type { PluginConfig, PluginLogger, PluginServices } from './types';

export interface ClientFactories {
  horizon(url: string): Horizon.Server;
  sorobanRpc(url: string): rpc.Server;
}

const defaultFactories: ClientFactories = {
  horizon: (url) => new Horizon.Server(normalizeHorizonUrl(url)),
  sorobanRpc: (url) =>
    new rpc.Server(url.trim().replace(/\/+$/, ''), { allowHttp: url.startsWith('http:') }),
};

/**
 * Host-owned client pool. Every plugin shares the same lazily-created
 * instances, so plugins never open or manage connections themselves.
 */
export function createServices(
  config: PluginConfig,
  factories: ClientFactories = defaultFactories,
): PluginServices {
  let horizon: Horizon.Server | undefined;
  let soroban: rpc.Server | undefined;
  return Object.freeze({
    horizon() {
      return (horizon ??= factories.horizon(config.horizonUrl));
    },
    sorobanRpc() {
      return (soroban ??= factories.sorobanRpc(config.rpcUrl));
    },
  });
}

/** Logger that prefixes every line with the plugin id and reuses the shared logger. */
export function createPluginLogger(pluginId: string): PluginLogger {
  const p = (m: string) => `[plugin:${pluginId}] ${m}`;
  return Object.freeze({
    debug: (m: string) => logger.debug(p(m)),
    info: (m: string) => logger.info(p(m)),
    warn: (m: string) => logger.warn(p(m)),
    error: (m: string) => logger.error(p(m)),
  });
}
