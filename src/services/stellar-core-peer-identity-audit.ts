/**
 * ISSUE-354: Stellar Core peer identity and node recognition audit.
 *
 * Reads the documented `peers` response of a node's administrative HTTP interface, live or saved,
 * and optionally its `info` response for the network passphrase. It never contacts a peer and
 * makes no claim about whether a peer is trustworthy.
 */

import { Networks, StrKey } from '@stellar/stellar-sdk';

export interface PeerSource {
  reference: string;
  kind: 'file' | 'endpoint';
  /** When the data was retrieved; null for files, which do not record it. */
  retrievedAt: string | null;
  peers: unknown;
  info: unknown;
}

export type IdentityStatus =
  /** Valid full public key. */
  | 'public-key'
  /** Five-character prefix, shown when the node was queried without fullkeys. */
  | 'abbreviated'
  /** Validator name from the node's configuration. */
  | 'alias'
  | 'malformed'
  | 'unsupported'
  | 'missing';

export interface Observation {
  source: string;
  retrievedAt: string | null;
  direction: 'inbound' | 'outbound';
  state: 'authenticated' | 'pending';
  /** Position within the direction's list. */
  index: number;
}

export interface PeerRecord {
  observation: Observation;
  identity: { status: IdentityStatus; publicKey: string | null; reported: string | null };
  connection: { address: string | null; latencyMs: number | null; elapsedSeconds: number | null };
  protocol: { softwareVersion: string | null; overlayVersion: number | null };
}

export interface PeerIdentityFinding {
  severity: 'warning' | 'info';
  code: string;
  message: string;
  publicKey: string | null;
  observations: Observation[];
}

export interface PeerIdentityReport {
  sources: {
    reference: string;
    kind: PeerSource['kind'];
    retrievedAt: string | null;
    networkPassphrase: string | null;
    peerCount: number;
  }[];
  expectedNetwork: string | null;
  expectedOverlayVersion: number | null;
  summary: { peerCount: number; distinctPublicKeys: number; warnings: number; info: number };
  peers: PeerRecord[];
  findings: PeerIdentityFinding[];
  notes: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const NETWORK_ALIASES: Record<string, string> = {
  public: Networks.PUBLIC,
  testnet: Networks.TESTNET,
  futurenet: Networks.FUTURENET,
};

/** Accepts a network passphrase, or public, testnet or futurenet. */
export const resolveNetwork = (value: string): string =>
  NETWORK_ALIASES[value.trim().toLowerCase()] ?? value.trim();

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

/** Reads a saved `peers` response, which may also contain the node's `info` object. */
export function parsePeerFile(text: string, reference: string): PeerSource {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `${reference}: invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return {
    reference,
    kind: 'file',
    retrievedAt: null,
    peers: parsed,
    info: isRecord(parsed) ? parsed.info : undefined,
  };
}

/** Queries only the `peers` and `info` commands of the given administrative endpoint. */
export async function fetchPeerSource(
  baseUrl: string,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<PeerSource> {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new Error('The administrative endpoint must be a valid URL.');
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new Error('The administrative endpoint must use http or https.');
  }
  if (base.username || base.password) {
    throw new Error('Remove the credentials from the administrative endpoint URL.');
  }
  const reference = `${base.origin}${base.pathname.replace(/\/+$/, '')}`;
  const get = async (command: string): Promise<unknown> => {
    const response = await fetchImpl(`${reference}/${command}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };

  let peers: unknown;
  try {
    peers = await get('peers?fullkeys=true');
  } catch (err) {
    throw new Error(
      `${reference}: the peers command failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  // The network is optional context, so a failure here only leaves it unavailable.
  const infoResponse = await get('info').catch(() => undefined);
  return {
    reference,
    kind: 'endpoint',
    retrievedAt: new Date().toISOString(),
    peers,
    info: isRecord(infoResponse) ? infoResponse.info : undefined,
  };
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

function normalizeIdentity(raw: unknown): PeerRecord['identity'] {
  if (raw === undefined || raw === null || raw === '') {
    return { status: 'missing', publicKey: null, reported: null };
  }
  if (typeof raw !== 'string') return { status: 'unsupported', publicKey: null, reported: null };
  const text = raw.trim();
  const upper = text.toUpperCase();
  if (StrKey.isValidEd25519PublicKey(upper)) {
    return { status: 'public-key', publicKey: upper, reported: raw };
  }
  // Never repeat a secret seed that was put in the wrong place.
  if (/S[A-Z2-7]{55}/.test(upper)) return { status: 'malformed', publicKey: null, reported: null };
  if (/^G[A-Z2-7]{4}$/.test(text)) return { status: 'abbreviated', publicKey: null, reported: raw };
  if (/^[MCTXP][A-Z2-7]{50,}$/.test(text)) {
    return { status: 'unsupported', publicKey: null, reported: raw };
  }
  if (/^G[A-Z0-9]{20,}$/.test(upper)) return { status: 'malformed', publicKey: null, reported: raw };
  return { status: 'alias', publicKey: null, reported: raw };
}

const stringOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const numberOrNull = (v: unknown): number | null => (typeof v === 'number' ? v : null);

function readPeers(source: PeerSource): PeerRecord[] {
  const { peers: response, reference, retrievedAt } = source;
  if (isRecord(response) && typeof response.exception === 'string') {
    throw new Error(`${reference}: Stellar Core returned an exception instead of peer data.`);
  }
  if (!isRecord(response) || !('authenticated_peers' in response || 'pending_peers' in response)) {
    throw new Error(
      `${reference}: expected a Stellar Core peers response with authenticated_peers or pending_peers.`,
    );
  }

  const records: PeerRecord[] = [];
  for (const state of ['authenticated', 'pending'] as const) {
    const group = response[`${state}_peers`];
    for (const direction of ['outbound', 'inbound'] as const) {
      // Stellar Core writes null when a list is empty.
      const list = isRecord(group) ? group[direction] : null;
      if (!Array.isArray(list)) continue;
      list.forEach((raw: unknown, index) => {
        // Pending peers are plain addresses, because they have not identified themselves yet.
        const peer = isRecord(raw) ? raw : { address: raw };
        records.push({
          observation: { source: reference, retrievedAt, direction, state, index },
          identity: normalizeIdentity(peer.id),
          connection: {
            address: stringOrNull(peer.address),
            latencyMs: numberOrNull(peer.latency),
            elapsedSeconds: numberOrNull(peer.elapsed),
          },
          protocol: {
            softwareVersion: stringOrNull(peer.ver),
            overlayVersion: numberOrNull(peer.olver),
          },
        });
      });
    }
  }
  return records;
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

function groupBy(records: PeerRecord[], keyOf: (r: PeerRecord) => string | null) {
  const groups = new Map<string, PeerRecord[]>();
  for (const record of records) {
    const key = keyOf(record);
    if (key === null) continue;
    const group = groups.get(key);
    if (group) group.push(record);
    else groups.set(key, [record]);
  }
  return groups;
}

const distinct = <T>(values: (T | null)[]): T[] => [
  ...new Set(values.filter((v): v is T => v !== null)),
];

export function auditPeerIdentities(
  sources: PeerSource[],
  expected: { network?: string; overlayVersion?: number } = {},
): PeerIdentityReport {
  if (sources.length === 0) throw new Error('At least one peer data source is required.');
  const expectedNetwork = expected.network === undefined ? null : resolveNetwork(expected.network);
  const expectedOverlayVersion = expected.overlayVersion ?? null;

  const findings: PeerIdentityFinding[] = [];
  const add = (
    severity: PeerIdentityFinding['severity'],
    code: string,
    message: string,
    records: PeerRecord[] = [],
    publicKey: string | null = null,
  ) =>
    findings.push({
      severity,
      code,
      message,
      publicKey,
      observations: records.map((r) => r.observation),
    });

  const peers: PeerRecord[] = [];
  const sourceReports = sources.map((source): PeerIdentityReport['sources'][number] => {
    const records = readPeers(source);
    peers.push(...records);
    const { reference } = source;
    const networkPassphrase = isRecord(source.info) ? stringOrNull(source.info.network) : null;

    if (records.length === 0) add('info', 'empty-inventory', `${reference} reports no peers.`);
    if (expectedNetwork !== null) {
      if (networkPassphrase === null) {
        add(
          'info',
          'network-unavailable',
          `${reference} does not include the node's network, so it was not compared.`,
        );
      } else if (networkPassphrase !== expectedNetwork) {
        add(
          'warning',
          'network-mismatch',
          `${reference} reports network "${networkPassphrase}", expected "${expectedNetwork}".`,
          records,
        );
      }
    }
    for (const [key, group] of groupBy(records, (r) => r.identity.publicKey)) {
      if (group.length > 1) {
        const addresses = distinct(group.map((r) => r.connection.address));
        add(
          'warning',
          'duplicate-identity',
          `${reference} lists this public key ${group.length} times (addresses: ${addresses.join(', ') || 'unavailable'}).`,
          group,
          key,
        );
      }
    }
    for (const [address, group] of groupBy(records, (r) => r.connection.address)) {
      const keys = distinct(group.map((r) => r.identity.publicKey));
      if (keys.length > 1) {
        add(
          'info',
          'shared-address',
          `${keys.length} public keys use address ${address}. This can be legitimate and does not make them the same node.`,
          group,
        );
      }
    }
    return {
      reference,
      kind: source.kind,
      retrievedAt: source.retrievedAt,
      networkPassphrase,
      peerCount: records.length,
    };
  });

  for (const record of peers) {
    const { status, publicKey, reported } = record.identity;
    if (status === 'malformed') {
      add('warning', 'malformed-identity', 'The peer ID is not a valid public key.', [record]);
    } else if (status === 'unsupported') {
      add('warning', 'unsupported-identity', 'The peer ID is not an Ed25519 public key (G...).', [
        record,
      ]);
    } else if (publicKey !== null && reported !== publicKey) {
      add(
        'info',
        'non-canonical-identity',
        'The public key was reported with different letter case or whitespace.',
        [record],
        publicKey,
      );
    }
  }

  const authenticated = peers.filter((r) => r.observation.state === 'authenticated');
  const shortened = authenticated.filter((r) =>
    ['abbreviated', 'alias'].includes(r.identity.status),
  );
  if (shortened.length > 0) {
    add(
      'info',
      'identity-not-verifiable',
      `${shortened.length} peer(s) are shown by short key or name and were left out of duplicate checks. Query peers with fullkeys=true.`,
      shortened,
    );
  }
  const missingIdentity = authenticated.filter((r) => r.identity.status === 'missing');
  if (missingIdentity.length > 0) {
    add(
      'info',
      'identity-missing',
      `${missingIdentity.length} authenticated peer record(s) have no ID.`,
      missingIdentity,
    );
  }
  const missingProtocol = authenticated.filter(
    (r) => r.protocol.overlayVersion === null || r.protocol.softwareVersion === null,
  );
  if (missingProtocol.length > 0) {
    add(
      'info',
      'protocol-metadata-missing',
      `${missingProtocol.length} authenticated peer record(s) lack a software or overlay version.`,
      missingProtocol,
    );
  }
  if (expectedOverlayVersion !== null) {
    const different = authenticated.filter(
      (r) =>
        r.protocol.overlayVersion !== null && r.protocol.overlayVersion !== expectedOverlayVersion,
    );
    if (different.length > 0) {
      add(
        'warning',
        'overlay-version-mismatch',
        `${different.length} peer(s) report an overlay version other than ${expectedOverlayVersion}.`,
        different,
      );
    }
  }

  for (const [key, group] of groupBy(peers, (r) => r.identity.publicKey)) {
    if (distinct(group.map((r) => r.observation.source)).length < 2) continue;
    const differences = [
      ['address', distinct(group.map((r) => r.connection.address))],
      ['software version', distinct(group.map((r) => r.protocol.softwareVersion))],
      ['overlay version', distinct(group.map((r) => r.protocol.overlayVersion))],
    ].filter(([, values]) => values.length > 1);
    if (differences.length > 0) {
      add(
        'info',
        'inconsistent-across-sources',
        `Sources disagree on this peer's ${differences.map(([name]) => name).join(', ')}. The data may be from different times.`,
        group,
        key,
      );
    }
  }

  const warnings = findings.filter((f) => f.severity === 'warning').length;
  return {
    sources: sourceReports,
    expectedNetwork,
    expectedOverlayVersion,
    summary: {
      peerCount: peers.length,
      distinctPublicKeys: distinct(peers.map((r) => r.identity.publicKey)).length,
      warnings,
      info: findings.length - warnings,
    },
    peers,
    findings,
    notes: [
      'An address shows where a connection was observed; only the public key identifies a node.',
      'Identity information alone does not show whether a peer is trustworthy or malicious.',
      'The network is reported by the queried node, not by each peer.',
    ],
  };
}

export function formatPeerIdentityReport(r: PeerIdentityReport): string {
  const lines = [
    'Stellar Core Peer Identity Audit',
    `Peers: ${r.summary.peerCount} records, ${r.summary.distinctPublicKeys} distinct public keys`,
    `Findings: ${r.summary.warnings} warnings, ${r.summary.info} info`,
    '',
    'Sources:',
  ];
  for (const s of r.sources) {
    lines.push(
      `  ${s.reference} (${s.kind}${s.retrievedAt ? `, ${s.retrievedAt}` : ''}): ${s.peerCount} peers, network ${s.networkPassphrase ?? 'unavailable'}`,
    );
  }
  if (r.expectedNetwork !== null) lines.push(`Expected network: ${r.expectedNetwork}`);
  if (r.expectedOverlayVersion !== null) {
    lines.push(`Expected overlay version: ${r.expectedOverlayVersion}`);
  }
  lines.push('', 'Peers:');
  for (const p of r.peers) {
    const { source, state, direction, index } = p.observation;
    lines.push(
      `  ${p.identity.publicKey ?? p.identity.reported ?? 'no identity'} [${p.identity.status}]`,
      `    Connection: ${p.connection.address ?? 'address unavailable'} (${state} ${direction} #${index}, ${source})`,
      `    Version: ${p.protocol.softwareVersion ?? 'unavailable'}, overlay ${p.protocol.overlayVersion ?? 'unavailable'}`,
    );
  }
  lines.push('', 'Findings:');
  for (const f of r.findings) {
    lines.push(`  [${f.severity}] ${f.code}: ${f.message}${f.publicKey ? ` ${f.publicKey}` : ''}`);
    for (const o of f.observations) {
      lines.push(`    - ${o.source}: ${o.state} ${o.direction} #${o.index}`);
    }
  }
  if (r.findings.length === 0) lines.push('  none');
  lines.push('', ...r.notes.map((n) => `Note: ${n}`));
  return lines.join('\n');
}
