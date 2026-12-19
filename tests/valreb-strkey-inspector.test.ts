import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { inspectStrKey, inspectStrKeys } from '../src/services/valreb-strkey-inspector';

describe('strkey inspector', () => {
  it('validates account and contract ids', () => {
    const kp = Keypair.random();
    const r = inspectStrKey(kp.publicKey());
    expect(r.valid).toBe(true);
    expect(r.payloadHex).toBe(kp.rawPublicKey().toString('hex'));
    expect(inspectStrKey(StrKey.encodeContract(Buffer.alloc(32, 1))).type).toBe('contract ID');
  });
  it('rejects corrupted checksum and bad characters', () => {
    const pk = Keypair.random().publicKey();
    const bad = pk.slice(0, -1) + (pk.endsWith('A') ? 'B' : 'A');
    expect(inspectStrKey(bad).valid).toBe(false);
    expect(inspectStrKey('G' + '1'.repeat(55)).error).toMatch(/base32/);
  });
  it('never echoes secret seeds', () => {
    const secret = Keypair.random().secret();
    const out = JSON.stringify(inspectStrKeys([secret]));
    expect(out).not.toContain(secret);
    expect(inspectStrKey(secret).sensitive).toBe(true);
  });
  it('handles batches independently', () => {
    const r = inspectStrKeys([Keypair.random().publicKey(), 'garbage']);
    expect(r.map((x) => x.valid)).toEqual([true, false]);
  });
});
