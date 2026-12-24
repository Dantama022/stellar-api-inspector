import { Horizon } from '@stellar/stellar-sdk';
import { normalizeHorizonUrl } from '../utils/urls';
import {
  InFlightRequestRegistry,
  buildRequestIdentity,
  type RequestIdentityInput,
} from '../utils/request-deduplication';
import {
  measureResponseSize,
  type ResponseSizeMeasurement,
} from '../utils/response-size';
import {
  captureRequestHeaders,
  captureResponseHeaders,
  type HeaderDiagnostics,
} from '../utils/header-diagnostics';

export interface HorizonOperationRecord {
  id: string;
  transaction_hash?: string;
  source_account?: string;
  type: string;
  created_at: string;
  [key: string]: unknown;
}

export interface HorizonRequestDiagnostics {
  deduplicated?: boolean;
  responseSize?: ResponseSizeMeasurement;
  headers?: HeaderDiagnostics;
}

export interface HorizonClientOptions {
  signal?: AbortSignal;
  /** Optional shared registry; a module-level default is used when omitted. */
  registry?: InFlightRequestRegistry;
  /** Optional diagnostic sink invoked with per-request diagnostics. */
  onDiagnostics?: (diagnostics: HorizonRequestDiagnostics) => void;
}

const defaultRegistry = new InFlightRequestRegistry();

function buildHorizonIdentity(
  method: string,
  normalizedUrl: string,
  path: string,
  query?: Record<string, unknown>,
  body?: unknown,
): string {
  const input: RequestIdentityInput = {
    method,
    endpoint: `${normalizedUrl.replace(/\/+$/, '')}${path}`,
    query,
    body,
  };
  return buildRequestIdentity(input);
}

async function executeHorizonRequest<T>(
  options: HorizonClientOptions | undefined,
  identity: string,
  requestHeaders: Record<string, string>,
  perform: () => Promise<T>,
): Promise<T> {
  const registry = options?.registry ?? defaultRegistry;
  const signal = options?.signal;

  const { promise, deduplicated } = registry.execute(identity, perform, { signal });

  const result = await promise;

  // Passive diagnostics: never buffer or retain payloads.
  const diagnostics: HorizonRequestDiagnostics = { deduplicated };
  if (options?.onDiagnostics) {
    try {
      const responseSize = measureResponseSize(result as unknown);
      const headers = captureResponseHeaders(result as unknown);
      diagnostics.responseSize = responseSize;
      diagnostics.headers = {
        request: captureRequestHeaders(requestHeaders),
        response: headers,
      };
      options.onDiagnostics(diagnostics);
    } catch {
      // Diagnostics must never affect request behavior.
    }
  }

  return result;
}

export async function fetchTransaction(
  horizonUrl: string,
  hash: string,
  options?: HorizonClientOptions,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const normalizedUrl = normalizeHorizonUrl(horizonUrl);
  const path = `/transactions/${encodeURIComponent(hash)}`;
  const identity = buildHorizonIdentity('GET', normalizedUrl, path);

  return executeHorizonRequest(
    options,
    identity,
    { accept: 'application/json' },
    () => {
      const server = new Horizon.Server(normalizedUrl);
      return server.transactions().transaction(hash).call();
    },
  );
}

export async function fetchOperationsForTransaction(
  horizonUrl: string,
  hash: string,
  options?: HorizonClientOptions,
): Promise<HorizonOperationRecord[]> {
  const normalizedUrl = normalizeHorizonUrl(horizonUrl);
  const path = `/transactions/${encodeURIComponent(hash)}/operations`;
  const identity = buildHorizonIdentity('GET', normalizedUrl, path);

  const response = await executeHorizonRequest<unknown>(
    options,
    identity,
    { accept: 'application/json' },
    () => {
      const server = new Horizon.Server(normalizedUrl);
      return server.operations().forTransaction(hash).call();
    },
  );

  const records = (response as { records?: unknown })?.records;
  return (records as unknown as HorizonOperationRecord[]) ?? [];
}