import { getCancellation } from '../utils/cancellation';
import { inspectHorizon } from './horizon';
import { validateHorizonUrl } from '../utils/urls';
import {
  EndpointHealthResult,
  calculateLedgerLag,
  buildHealthSummary,
  HealthSummary,
} from '../utils/health-score';

export interface HealthDashboardResult {
  endpoints: EndpointHealthResult[];
  summary: HealthSummary;
  /** ISO-8601 timestamp of when the check was run */
  checkedAt: string;
}

export interface HealthDashboardOptions {
  /** Maximum number of concurrent requests (default: no cap — all parallel) */
  concurrency?: number;
}

function offlineStub(url: string): Omit<EndpointHealthResult, 'ledgerLag' | 'lagging'> {
  return {
    endpoint: url,
    normalizedUrl: url,
    status: 'offline',
    latencyMs: 0,
    latestLedger: null,
    protocolVersion: null,
    horizonVersion: null,
    networkPassphrase: null,
  };
}

/**
 * Inspect multiple Horizon endpoints concurrently and return a structured
 * health dashboard result including per-endpoint lag calculations.
 *
 * Invalid URLs are included in the result as offline entries so the caller
 * always receives a complete picture of every URL that was provided.
 */
export async function runHealthDashboard(
  urls: string[],
  _options: HealthDashboardOptions = {},
): Promise<HealthDashboardResult> {
  // Endpoints whose inspection finished BEFORE cancellation are genuine results.
  // inspectHorizon converts transport errors (including aborts) into 'offline',
  // so anything finishing after cancellation must not be reported as a finding.
  const settled: Array<Omit<EndpointHealthResult, 'ledgerLag' | 'lagging'>> = [];
  const cancel = getCancellation();
  // Fetch all endpoints concurrently
  const rawResults = await Promise.all(
    urls.map(async (url): Promise<Omit<EndpointHealthResult, 'ledgerLag' | 'lagging'>> => {
      const validation = validateHorizonUrl(url);
      if (!validation.valid) {
        const invalid = {
          endpoint: url,
          normalizedUrl: url,
          status: 'offline' as const,
          latencyMs: 0,
          latestLedger: null,
          protocolVersion: null,
          horizonVersion: null,
          networkPassphrase: null,
        };
        settled.push(invalid);
        return invalid;
      }

      // No new endpoint is started once cancellation was requested.
      if (cancel.isCancelled) return offlineStub(url);
      const info = await inspectHorizon(url);
      const result = {
        endpoint: url,
        normalizedUrl: info.url,
        status: info.status,
        latencyMs: info.latencyMs,
        latestLedger: info.historyLatestLedger ?? null,
        protocolVersion: info.protocolVersion ?? null,
        horizonVersion: info.horizonVersion ?? null,
        networkPassphrase: info.networkPassphrase ?? null,
      };
      if (!cancel.isCancelled) settled.push(result);
      return result;
    }),
  );
  cancel.throwIfCancelled({ endpoints: settled });

  const endpoints = calculateLedgerLag(rawResults);
  const summary = buildHealthSummary(endpoints);

  return {
    endpoints,
    summary,
    checkedAt: new Date().toISOString(),
  };
}
