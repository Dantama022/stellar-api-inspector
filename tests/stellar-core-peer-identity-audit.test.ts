import { Keypair, Networks } from '@stellar/stellar-sdk';
import {
  auditPeerIdentities,
  fetchPeerSource,
  formatPeerIdentityReport,
  parsePeerFile,
} from '../src/services/stellar-core-peer-identity-audit';

const A = Keypair.random().publicKey();
const B = Keypair.random().publicKey();
const peer = (id: unknown, address = '10.0.0.1:11625', extra: object = {}) => ({
  id,
  address,
  ver: 'v22.0.0',
  olver: 35,
  latency: 20,
  elapsed: 100,
  ...extra,
});
const response = (outbound: unknown[] | null, inbound: unknown[] | null = null, network?: string) =>
  JSON.stringify({
    authenticated_peers: { inbound, outbound },
    pending_peers: { inbound: null, outbound: null },
    ...(network ? { info: { network } } : {}),
  });
const file = (text: string, reference = 'peers.json') => parsePeerFile(text, reference);
const codes = (r: ReturnType<typeof auditPeerIdentities>) => r.findings.map((f) => f.code);

describe('peer identity audit', () => {
  it('separates identity, connection and protocol data', () => {
    const r = auditPeerIdentities([file(response([peer(A)], [peer(B, '10.0.0.2:11625')]))]);
    expect(r.findings).toEqual([]);
    expect(r.summary).toMatchObject({ peerCount: 2, distinctPublicKeys: 2 });
    expect(r.peers[0]).toEqual({
      observation: {
        source: 'peers.json',
        retrievedAt: null,
        direction: 'outbound',
        state: 'authenticated',
        index: 0,
      },
      identity: { status: 'public-key', publicKey: A, reported: A },
      connection: { address: '10.0.0.1:11625', latencyMs: 20, elapsedSeconds: 100 },
      protocol: { softwareVersion: 'v22.0.0', overlayVersion: 35 },
    });
  });

  it('classifies identities that are not full public keys', () => {
    const muxed = `M${'A'.repeat(68)}`;
    const r = auditPeerIdentities([
      file(response([`${A.slice(0, -1)}!`, A.slice(0, 5), 'sdf1', muxed, null, 7].map((id) => peer(id)))),
    ]);
    expect(r.peers.map((p) => p.identity.status)).toEqual([
      'alias',
      'abbreviated',
      'alias',
      'unsupported',
      'missing',
      'unsupported',
    ]);
    const broken = auditPeerIdentities([file(response([peer(A.slice(0, 50))]))]);
    expect(codes(broken)).toEqual(['malformed-identity']);
    expect(broken.peers[0].identity.publicKey).toBeNull();
  });

  it('never repeats a secret seed', () => {
    const seed = Keypair.random().secret();
    const r = auditPeerIdentities([file(response([peer(seed)]))]);
    expect(codes(r)).toEqual(['malformed-identity']);
    expect(JSON.stringify(r)).not.toContain(seed);
  });

  it('finds duplicates by normalized key, not by address', () => {
    const r = auditPeerIdentities([
      file(response([peer(A, '10.0.0.1:11625')], [peer(A.toLowerCase(), 'node.example:11625')])),
    ]);
    expect(codes(r)).toEqual(['duplicate-identity', 'non-canonical-identity']);
    expect(r.findings[0]).toMatchObject({ severity: 'warning', publicKey: A });
    expect(r.findings[0].observations).toHaveLength(2);

    const shared = auditPeerIdentities([file(response([peer(A), peer(B)]))]);
    expect(shared.findings).toMatchObject([{ severity: 'info', code: 'shared-address' }]);
  });

  it('treats missing metadata as information only', () => {
    const r = auditPeerIdentities([file(response([{ id: A }, { address: '10.0.0.1:11625' }]))], {
      network: 'public',
    });
    expect(r.summary.warnings).toBe(0);
    expect(codes(r).sort()).toEqual([
      'identity-missing',
      'network-unavailable',
      'protocol-metadata-missing',
    ]);
  });

  it('compares the reported network and overlay version with expectations', () => {
    const source = () => file(response([peer(A)], null, Networks.TESTNET));
    expect(auditPeerIdentities([source()], { network: 'testnet' }).findings).toEqual([]);
    expect(auditPeerIdentities([source()], { network: Networks.TESTNET }).findings).toEqual([]);
    expect(codes(auditPeerIdentities([source()], { network: 'public' }))).toEqual([
      'network-mismatch',
    ]);
    expect(codes(auditPeerIdentities([source()], { overlayVersion: 34 }))).toEqual([
      'overlay-version-mismatch',
    ]);
  });

  it('reports disagreement between sources', () => {
    const r = auditPeerIdentities([
      file(response([peer(A)]), 'one.json'),
      file(response([peer(A, '10.0.0.9:11625', { olver: 34 })]), 'two.json'),
    ]);
    expect(codes(r)).toEqual(['inconsistent-across-sources']);
    expect(r.findings[0].message).toContain('address, overlay version');
    expect(r.findings[0].observations.map((o) => o.source)).toEqual(['one.json', 'two.json']);
  });

  it('handles empty inventories and pending peers', () => {
    expect(codes(auditPeerIdentities([file(response(null))]))).toEqual(['empty-inventory']);
    const pending = JSON.stringify({ pending_peers: { outbound: ['10.0.0.5:11625'] } });
    const r = auditPeerIdentities([file(pending)]);
    expect(r.peers[0]).toMatchObject({
      observation: { state: 'pending' },
      identity: { status: 'missing' },
      connection: { address: '10.0.0.5:11625' },
    });
    expect(r.findings).toEqual([]);
  });

  it('rejects data that is not a peers response', () => {
    expect(() => file('{bad')).toThrow(/invalid JSON/);
    expect(() => auditPeerIdentities([file('{"peers":[]}')])).toThrow(/authenticated_peers/);
    expect(() => auditPeerIdentities([file('{"exception":"x"}')])).toThrow(/exception/);
  });

  it('contacts only the peers and info commands of the endpoint', async () => {
    const requested: string[] = [];
    const fetchMock = (async (url: string) => {
      requested.push(url);
      const body = url.endsWith('/info')
        ? { info: { network: Networks.TESTNET } }
        : JSON.parse(response([peer(A)]));
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;
    const source = await fetchPeerSource('http://127.0.0.1:11626/', 1000, fetchMock);
    const r = auditPeerIdentities([source], { network: 'testnet' });
    expect(requested).toEqual([
      'http://127.0.0.1:11626/peers?fullkeys=true',
      'http://127.0.0.1:11626/info',
    ]);
    expect(r.findings).toEqual([]);
    expect(r.sources[0]).toMatchObject({
      kind: 'endpoint',
      networkPassphrase: Networks.TESTNET,
    });
    expect(r.sources[0].retrievedAt).not.toBeNull();
  });

  it('handles endpoint failures', async () => {
    const failing = (failInfoOnly: boolean) =>
      (async (url: string) => ({
        ok: failInfoOnly && !url.endsWith('/info'),
        status: 500,
        json: async () => JSON.parse(response([peer(A)])),
      })) as unknown as typeof fetch;
    await expect(fetchPeerSource('http://node:11626', 1000, failing(false))).rejects.toThrow(
      /HTTP 500/,
    );
    const source = await fetchPeerSource('http://node:11626', 1000, failing(true));
    expect(auditPeerIdentities([source]).sources[0].networkPassphrase).toBeNull();
    await expect(fetchPeerSource('ftp://node', 1000)).rejects.toThrow(/http or https/);
    await expect(fetchPeerSource('http://user:pw@node', 1000)).rejects.toThrow(/credentials/);
  });

  it('formats the same findings without trust claims', () => {
    const r = auditPeerIdentities([file(response([peer(A)], [peer(A)]))]);
    const text = formatPeerIdentityReport(r);
    for (const f of r.findings) expect(text).toContain(`[${f.severity}] ${f.code}`);
    expect(text).toContain('does not show whether a peer is trustworthy or malicious');
  });
});
