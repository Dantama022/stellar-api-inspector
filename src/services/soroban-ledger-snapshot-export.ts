/**
 * Soroban RPC Ledger State Snapshot Export and Reproducibility Manifest
 *
 * ISSUE-428: Add Soroban RPC Ledger State Snapshot Export and Reproducibility Manifest
 *
 * Exports selected Soroban ledger state observations into a structured,
 * reproducible snapshot package. Retrieves ledger entries through the supported
 * getLedgerEntries RPC method, packages them alongside relevant metadata, and
 * generates a manifest containing hashes of exported artifacts so users can
 * verify the snapshot has not changed after export.
 *
 * Safety contract:
 * - Only read-only RPC requests are issued (getLedgerEntries, getLatestLedger,
 *   getNetwork). No transactions are submitted.
 * - The export clearly identifies unavailable or partially retrieved entries.
 * - The snapshot does NOT claim to represent a complete ledger state; it only
 *   covers the explicitly requested keys.
 */

import crypto from 'crypto';
import https from 'https';
import http from 'http';

// ---------------------------------------------------------------------------
// RPC transport helpers
// ---------------------------------------------------------------------------

let _requestIdCounter = 1;

function makeJsonRpcRequest(method: string, params: unknown): unknown {
  return {
    jsonrpc: '2.0',
    id: _requestIdCounter++,
    method,
    params,
  };
}

function fetchRpc(url: string, body: unknown, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const mod = url.startsWith('https') ? https : http;
    const req = mod.request(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (e) {
            reject(new Error(`Invalid JSON from ${url}: ${(e as Error).message}`));
          }
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Request to ${url} timed out after ${timeoutMs} ms`));
    });
    req.write(payload);
    req.end();
  });
}

type RpcResponse = { result?: Record<string, unknown>; error?: { code: number; message: string } };

async function callRpc(
  url: string,
  method: string,
  params: unknown,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const resp = (await fetchRpc(url, makeJsonRpcRequest(method, params), timeoutMs)) as RpcResponse;
  if (resp.error) {
    throw new Error(`RPC error (${resp.error.code}): ${resp.error.message}`);
  }
  if (!resp.result || typeof resp.result !== 'object') {
    throw new Error(`Unexpected RPC response shape from ${method}`);
  }
  return resp.result;
}

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

/**
 * A ledger key to retrieve. Exactly as it would be passed to getLedgerEntries.
 * Either an XDR base64-encoded LedgerKey string, or a typed descriptor.
 */
export type LedgerKeyInput =
  | string  // XDR base64 LedgerKey
  | {
      /** Human-readable label for this key (shown in the manifest). */
      label?: string;
      /** XDR base64-encoded LedgerKey */
      xdr: string;
    };

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

export interface SnapshotEntry {
  /** Key as supplied by the caller (xdr). */
  keyXdr: string;
  /** Optional human-readable label. */
  label?: string;
  /** Retrieved entry value XDR (base64), if available. */
  entryXdr?: string;
  /** Entry TTL / expiration ledger sequence, if returned by the RPC. */
  expirationLedger?: number;
  /** SHA-256 of the entryXdr value, hex-encoded, for manifest integrity. */
  entryHash?: string;
  /** Whether this entry was successfully retrieved. */
  retrieved: boolean;
  /** Reason the entry could not be retrieved, if applicable. */
  unavailableReason?: string;
}

export interface SnapshotManifest {
  /** SHA-256 of the full snapshot JSON (excluding this manifestHash field), hex. */
  snapshotHash: string;
  /** SHA-256 of the entries array JSON, hex. */
  entriesHash: string;
  /** SHA-256 of the metadata JSON, hex. */
  metadataHash: string;
  /** ISO-8601 timestamp when the manifest was generated. */
  generatedAt: string;
  /** Number of entries successfully retrieved. */
  retrievedCount: number;
  /** Number of entries that could not be retrieved. */
  unavailableCount: number;
}

export interface SnapshotMetadata {
  /** RPC endpoint used. */
  rpcUrl: string;
  /** Network passphrase reported by the RPC at snapshot time. */
  networkPassphrase?: string;
  /** Network ID (hex SHA-256 of the passphrase) if available. */
  networkId?: string;
  /** Ledger sequence at which entries were retrieved. */
  ledgerSequence: number;
  /** ISO-8601 close time of the ledger at which entries were retrieved. */
  ledgerCloseTime?: string;
  /** ISO-8601 wall-clock observation timestamp. */
  observedAt: string;
  /** Number of keys requested. */
  requestedKeyCount: number;
  /**
   * Disclaimer: this snapshot covers only the explicitly requested keys.
   * It does not represent a complete ledger state.
   */
  disclaimer: string;
}

export interface SorobanLedgerSnapshot {
  schemaVersion: '1.0';
  metadata: SnapshotMetadata;
  entries: SnapshotEntry[];
  manifest: SnapshotManifest;
}

export type SnapshotFindingSeverity = 'error' | 'warning' | 'info';

export interface SnapshotFinding {
  id: string;
  severity: SnapshotFindingSeverity;
  category:
    | 'unavailable-entry'
    | 'rpc-error'
    | 'partial-retrieval'
    | 'network-identity'
    | 'note';
  title: string;
  description: string;
  affectedKeys?: string[];
}

export interface SorobanLedgerSnapshotReport {
  generatedAt: string;
  snapshot: SorobanLedgerSnapshot;
  findings: SnapshotFinding[];
  summary: {
    requestedKeys: number;
    retrievedEntries: number;
    unavailableEntries: number;
    errorCount: number;
    warningCount: number;
  };
  scope: { description: string };
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface SorobanLedgerSnapshotOptions {
  /** URL of the Soroban RPC endpoint. */
  rpcUrl: string;
  /** Ledger entry keys to retrieve. */
  keys: LedgerKeyInput[];
  /**
   * Expected network passphrase. When provided, the utility flags a mismatch
   * between the expected value and the passphrase reported by the RPC.
   */
  expectedNetworkPassphrase?: string;
  /** Per-request timeout in milliseconds (default: 10 000). */
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Hash helpers
// ---------------------------------------------------------------------------

function sha256Hex(data: string): string {
  return crypto.createHash('sha256').update(data, 'utf8').digest('hex');
}

function buildManifest(
  entries: SnapshotEntry[],
  metadata: SnapshotMetadata,
): SnapshotManifest {
  const entriesJson = JSON.stringify(entries);
  const metadataJson = JSON.stringify(metadata);

  // Build a preliminary snapshot object (without the manifest hash itself)
  // to hash the whole snapshot
  const preliminary = JSON.stringify({ schemaVersion: '1.0', metadata, entries });

  return {
    snapshotHash: sha256Hex(preliminary),
    entriesHash: sha256Hex(entriesJson),
    metadataHash: sha256Hex(metadataJson),
    generatedAt: new Date().toISOString(),
    retrievedCount: entries.filter((e) => e.retrieved).length,
    unavailableCount: entries.filter((e) => !e.retrieved).length,
  };
}

// ---------------------------------------------------------------------------
// Key normalization
// ---------------------------------------------------------------------------

function normalizeKey(key: LedgerKeyInput): { xdr: string; label?: string } {
  if (typeof key === 'string') return { xdr: key };
  return { xdr: key.xdr, label: key.label };
}

// ---------------------------------------------------------------------------
// Core export
// ---------------------------------------------------------------------------

export async function runSorobanLedgerSnapshotExport(
  options: SorobanLedgerSnapshotOptions,
): Promise<SorobanLedgerSnapshotReport> {
  const findings: SnapshotFinding[] = [];
  const timeoutMs = options.timeoutMs ?? 10_000;
  const normalizedKeys = (options.keys ?? []).map(normalizeKey);

  if (normalizedKeys.length === 0) {
    findings.push({
      id: 'no-keys',
      severity: 'info',
      category: 'note',
      title: 'No ledger keys supplied',
      description: 'No ledger keys were provided. Supply at least one key to export.',
    });
    return buildEmptyReport(options.rpcUrl, findings);
  }

  // -------------------------------------------------------------------------
  // 1. Identify network and ledger context
  // -------------------------------------------------------------------------
  let networkPassphrase: string | undefined;
  let networkId: string | undefined;
  let ledgerSequence: number;
  let ledgerCloseTime: string | undefined;
  const observedAt = new Date().toISOString();

  try {
    const networkResult = await callRpc(options.rpcUrl, 'getNetwork', {}, timeoutMs);
    if (typeof networkResult['passphrase'] === 'string') {
      networkPassphrase = networkResult['passphrase'];
      networkId = sha256Hex(networkPassphrase);
    }
    if (options.expectedNetworkPassphrase && networkPassphrase !== undefined) {
      if (networkPassphrase !== options.expectedNetworkPassphrase) {
        findings.push({
          id: 'network-passphrase-mismatch',
          severity: 'error',
          category: 'network-identity',
          title: 'Network passphrase mismatch',
          description:
            `The RPC endpoint reports network passphrase "${networkPassphrase}" ` +
            `but the expected passphrase is "${options.expectedNetworkPassphrase}". ` +
            'Snapshot aborted to prevent exporting data from an unexpected network.',
        });
        return buildEmptyReport(options.rpcUrl, findings);
      }
    }
  } catch (err) {
    findings.push({
      id: 'getnetwork-failed',
      severity: 'warning',
      category: 'rpc-error',
      title: 'getNetwork RPC call failed',
      description: `Unable to retrieve network identity: ${(err as Error).message}. Network metadata will be omitted from the snapshot.`,
    });
  }

  try {
    const ledgerResult = await callRpc(options.rpcUrl, 'getLatestLedger', {}, timeoutMs);
    if (typeof ledgerResult['sequence'] !== 'number') {
      throw new Error('getLatestLedger did not return a numeric sequence');
    }
    ledgerSequence = ledgerResult['sequence'];
  } catch (err) {
    findings.push({
      id: 'getlatestledger-failed',
      severity: 'error',
      category: 'rpc-error',
      title: 'getLatestLedger RPC call failed',
      description: `Unable to determine current ledger sequence: ${(err as Error).message}. Cannot proceed with snapshot export.`,
    });
    return buildEmptyReport(options.rpcUrl, findings);
  }

  // -------------------------------------------------------------------------
  // 2. Retrieve ledger entries
  // -------------------------------------------------------------------------
  const entries: SnapshotEntry[] = [];
  const keyXdrList = normalizedKeys.map((k) => k.xdr);

  let rpcEntries: Array<Record<string, unknown>> = [];
  let rpcLedger: number | undefined;

  try {
    const result = await callRpc(
      options.rpcUrl,
      'getLedgerEntries',
      { keys: keyXdrList },
      timeoutMs,
    );
    if (Array.isArray(result['entries'])) {
      rpcEntries = result['entries'] as Array<Record<string, unknown>>;
    }
    if (typeof result['latestLedger'] === 'number') {
      rpcLedger = result['latestLedger'];
      // Use the latestLedger from getLedgerEntries as it reflects the
      // snapshot point more precisely
      ledgerSequence = rpcLedger;
    }
  } catch (err) {
    findings.push({
      id: 'getledgerentries-failed',
      severity: 'error',
      category: 'rpc-error',
      title: 'getLedgerEntries RPC call failed',
      description: `Unable to retrieve ledger entries: ${(err as Error).message}.`,
    });
    return buildEmptyReport(options.rpcUrl, findings);
  }

  // Build a map from key XDR → returned entry
  const returnedByKey = new Map<string, Record<string, unknown>>();
  for (const rpcEntry of rpcEntries) {
    const k = typeof rpcEntry['key'] === 'string' ? rpcEntry['key'] : undefined;
    if (k) returnedByKey.set(k, rpcEntry);
  }

  // Build snapshot entries
  for (const nk of normalizedKeys) {
    const returned = returnedByKey.get(nk.xdr);
    if (!returned) {
      entries.push({
        keyXdr: nk.xdr,
        label: nk.label,
        retrieved: false,
        unavailableReason:
          'Entry not returned by getLedgerEntries. The entry may not exist at this ledger sequence, or the key may be invalid.',
      });
    } else {
      const entryXdr =
        typeof returned['xdr'] === 'string' ? returned['xdr'] : undefined;
      const expirationLedger =
        typeof returned['expirationLedger'] === 'number'
          ? returned['expirationLedger']
          : typeof returned['liveUntilLedgerSeq'] === 'number'
          ? returned['liveUntilLedgerSeq']
          : undefined;
      entries.push({
        keyXdr: nk.xdr,
        label: nk.label,
        entryXdr,
        expirationLedger,
        entryHash: entryXdr ? sha256Hex(entryXdr) : undefined,
        retrieved: entryXdr !== undefined,
        unavailableReason:
          entryXdr === undefined
            ? 'Entry returned by RPC but entry XDR field is absent.'
            : undefined,
      });
    }
  }

  // Findings for unavailable entries
  const unavailableEntries = entries.filter((e) => !e.retrieved);
  if (unavailableEntries.length > 0 && unavailableEntries.length < entries.length) {
    findings.push({
      id: 'partial-retrieval',
      severity: 'warning',
      category: 'partial-retrieval',
      title: `${unavailableEntries.length} of ${entries.length} entry(ies) could not be retrieved`,
      description:
        `${unavailableEntries.length} requested ledger key(s) were not returned or lacked entry XDR. ` +
        'These entries are marked as unavailable in the snapshot. ' +
        'Possible reasons: the entry does not exist at this ledger, the key is invalid, or the entry has expired.',
      affectedKeys: unavailableEntries.map((e) => e.keyXdr).slice(0, 10),
    });
  } else if (unavailableEntries.length === entries.length && entries.length > 0) {
    findings.push({
      id: 'all-entries-unavailable',
      severity: 'warning',
      category: 'unavailable-entry',
      title: 'All requested entries are unavailable',
      description:
        'None of the requested ledger keys returned entry data. ' +
        'Verify that the keys are valid base64 XDR LedgerKey values and that the entries exist at this ledger sequence.',
      affectedKeys: unavailableEntries.map((e) => e.keyXdr).slice(0, 10),
    });
  }

  // -------------------------------------------------------------------------
  // 3. Assemble metadata and manifest
  // -------------------------------------------------------------------------
  const metadata: SnapshotMetadata = {
    rpcUrl: options.rpcUrl,
    networkPassphrase,
    networkId,
    ledgerSequence,
    ledgerCloseTime,
    observedAt,
    requestedKeyCount: normalizedKeys.length,
    disclaimer:
      'This snapshot contains only the ledger entries for the explicitly requested keys. ' +
      'It does not represent a complete or authoritative ledger state snapshot.',
  };

  const manifest = buildManifest(entries, metadata);

  const snapshot: SorobanLedgerSnapshot = {
    schemaVersion: '1.0',
    metadata,
    entries,
    manifest,
  };

  return {
    generatedAt: new Date().toISOString(),
    snapshot,
    findings,
    summary: {
      requestedKeys: normalizedKeys.length,
      retrievedEntries: entries.filter((e) => e.retrieved).length,
      unavailableEntries: unavailableEntries.length,
      errorCount: findings.filter((f) => f.severity === 'error').length,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
    },
    scope: {
      description:
        'This utility exports selected Soroban ledger entries via the getLedgerEntries RPC method. ' +
        'It is strictly read-only and never submits transactions. ' +
        'The snapshot covers only the keys explicitly requested; it does not represent a complete ledger state. ' +
        'Entry hashes in the manifest allow offline verification that exported data has not changed since export. ' +
        'Unavailable entries (not found, expired, or invalid key) are explicitly identified rather than silently omitted.',
    },
  };
}

// ---------------------------------------------------------------------------
// Empty report helper
// ---------------------------------------------------------------------------

function buildEmptyReport(
  rpcUrl: string,
  findings: SnapshotFinding[],
): SorobanLedgerSnapshotReport {
  const observedAt = new Date().toISOString();
  const metadata: SnapshotMetadata = {
    rpcUrl,
    ledgerSequence: 0,
    observedAt,
    requestedKeyCount: 0,
    disclaimer:
      'This snapshot contains only the ledger entries for the explicitly requested keys. ' +
      'It does not represent a complete or authoritative ledger state snapshot.',
  };
  const entries: SnapshotEntry[] = [];
  const manifest = buildManifest(entries, metadata);

  return {
    generatedAt: observedAt,
    snapshot: { schemaVersion: '1.0', metadata, entries, manifest },
    findings,
    summary: {
      requestedKeys: 0,
      retrievedEntries: 0,
      unavailableEntries: 0,
      errorCount: findings.filter((f) => f.severity === 'error').length,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
    },
    scope: {
      description:
        'This utility exports selected Soroban ledger entries via the getLedgerEntries RPC method. ' +
        'It is strictly read-only and never submits transactions.',
    },
  };
}
