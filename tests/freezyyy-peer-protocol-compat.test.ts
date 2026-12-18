import { compareVersions, inspectPeerProtocolCompat, parseVersion } from '../src/services/freezyyy-peer-protocol-compat';

const peers = [
  { id: 'a', version: 'v21.1.0' },
  { id: 'b', version: 'stellar-core 20.0.1 (abc)' },
  { id: 'c', version: '22.0.0' },
  { id: 'd' },
  { id: 'e', version: 'banana' },
];

describe('freezyyy peer protocol compatibility', () => {
  it('parses supported version formats', () => {
    expect(parseVersion('v21.1.0')).toEqual([21, 1, 0]);
    expect(parseVersion('stellar-core 20.0.1 (abc)')).toEqual([20, 0, 1]);
    expect(parseVersion('banana')).toBeNull();
    expect(compareVersions([21, 1, 0], [21, 0, 9])).toBe(1);
  });
  it('classifies match/older/newer/unknown/invalid without inferring incompatibility', () => {
    const r = inspectPeerProtocolCompat(peers, { target: '21.1.0' });
    const by = Object.fromEntries(r.findings.map((f) => [f.peerId, f.status]));
    expect(by).toEqual({ a: 'match', b: 'older', c: 'newer', d: 'unknown', e: 'invalid_version' });
    expect(r.counts.incompatible).toBe(0);
    expect(r.unavailableMetadata).toBe(1);
    expect(r.errors).toHaveLength(1);
  });
  it('reports incompatibility only with a documented rule', () => {
    const rules = [{ id: 'R1', peerMax: '20.9.9', targetMin: '21.0.0', reference: 'test rule' }];
    const r = inspectPeerProtocolCompat(peers, { target: '21.1.0', rules });
    expect(r.findings.find((f) => f.peerId === 'b')).toMatchObject({ status: 'incompatible', ruleId: 'R1' });
    expect(r.findings.find((f) => f.peerId === 'd')?.status).toBe('unknown');
  });
  it('filters by peer and status and rejects bad target', () => {
    expect(inspectPeerProtocolCompat(peers, { target: '21.1.0', peerId: 'a' }).findings).toHaveLength(1);
    expect(inspectPeerProtocolCompat(peers, { target: '21.1.0', status: 'older' }).findings).toHaveLength(1);
    expect(inspectPeerProtocolCompat(peers, { target: 'x' }).errors).toHaveLength(1);
  });
  it('is deterministic', () => {
    expect(JSON.stringify(inspectPeerProtocolCompat(peers, { target: '21.1.0' }))).toBe(JSON.stringify(inspectPeerProtocolCompat(peers, { target: '21.1.0' })));
  });
});
