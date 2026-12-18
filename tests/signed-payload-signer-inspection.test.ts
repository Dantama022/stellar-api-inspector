import { Keypair, StrKey, xdr } from '@stellar/stellar-sdk';
import {
  SIGNED_PAYLOAD_MAX_BYTES,
  inspectSignedPayloadSigners,
  inspectSignedPayloadStrkey,
} from '../src/services/signed-payload-signer-inspection';

const KEY = Buffer.from(Keypair.random().rawPublicKey());

function signerStrkey(payload: Buffer, key: Buffer = KEY): string {
  const raw = new xdr.SignerKeyEd25519SignedPayload({ ed25519: key, payload } as any).toXDR('raw');
  return StrKey.encodeSignedPayload(Buffer.from(raw as unknown as Uint8Array));
}

function rawStrkey(raw: Buffer): string {
  return StrKey.encodeSignedPayload(raw);
}

const codes = (r: { validation: { findings: { code: string }[] } }) => r.validation.findings.map((f) => f.code);

describe('signed-payload signer inspection', () => {
  it('decodes a valid printable payload and preserves original bytes', () => {
    const payload = Buffer.from('hello world', 'utf8');
    const strkey = signerStrkey(payload);
    const r = inspectSignedPayloadStrkey(strkey);
    expect(r.validation.status).toBe('valid');
    expect(r.validation.valid).toBe(true);
    expect(r.decoded.signerType).toBe('ed25519_signed_payload');
    expect(r.decoded.ed25519PublicKey).toBe(StrKey.encodeEd25519PublicKey(KEY));
    expect(r.decoded.ed25519PublicKeyHex).toBe(KEY.toString('hex'));
    expect(r.decoded.payloadLength).toBe(payload.length);
    expect(r.decoded.payloadText).toBe('hello world');
    expect(r.decoded.payloadIsPrintable).toBe(true);
    expect(Buffer.from(r.decoded.payloadHex!, 'hex').equals(payload)).toBe(true);
    expect(Buffer.from(r.decoded.payloadBase64!, 'base64').equals(payload)).toBe(true);
    expect(StrKey.encodeSignedPayload(Buffer.from(r.encoded.rawHex!, 'hex'))).toBe(strkey);
  });

  it('keeps binary payloads as hex and omits text', () => {
    const payload = Buffer.from([0x00, 0xff, 0x10, 0x80, 0x01]);
    const r = inspectSignedPayloadStrkey(signerStrkey(payload));
    expect(r.validation.status).toBe('valid');
    expect(r.decoded.payloadText).toBeNull();
    expect(r.decoded.payloadIsPrintable).toBe(false);
    expect(r.decoded.payloadHex).toBe('00ff108001');
    expect(codes(r)).toContain('BINARY_PAYLOAD');
  });

  it('enforces payload length boundaries (1 and 64 valid, 0 and 65 invalid)', () => {
    expect(inspectSignedPayloadStrkey(signerStrkey(Buffer.alloc(1, 0x61))).validation.status).toBe('valid');
    expect(inspectSignedPayloadStrkey(signerStrkey(Buffer.alloc(SIGNED_PAYLOAD_MAX_BYTES, 0x61))).validation.status).toBe(
      'valid',
    );

    const empty = inspectSignedPayloadStrkey(signerStrkey(Buffer.alloc(0)));
    expect(empty.validation.status).toBe('invalid');
    expect(codes(empty)).toContain('EMPTY_PAYLOAD');

    const tooLong = Buffer.concat([KEY, Buffer.from([0, 0, 0, 65]), Buffer.alloc(68, 0x61)]);
    const r = inspectSignedPayloadStrkey(rawStrkey(tooLong));
    expect(r.validation.status).toBe('invalid');
    expect(codes(r)).toContain('PAYLOAD_TOO_LONG');
  });

  it('reports structural and padding problems', () => {
    const badPadding = Buffer.concat([KEY, Buffer.from([0, 0, 0, 1]), Buffer.from([0x61, 0x01, 0x00, 0x00])]);
    expect(codes(inspectSignedPayloadStrkey(rawStrkey(badPadding)))).toContain('NONZERO_PADDING');

    const short = Buffer.concat([KEY, Buffer.from([0, 0, 0, 5]), Buffer.from('abcd')]);
    expect(codes(inspectSignedPayloadStrkey(rawStrkey(short)))).toContain('LENGTH_MISMATCH');

    const truncated = Buffer.alloc(20, 1);
    expect(codes(inspectSignedPayloadStrkey(rawStrkey(truncated)))).toContain('MALFORMED_PAYLOAD_ENCODING');
  });

  it('reports malformed strkeys and unsupported representations', () => {
    const valid = signerStrkey(Buffer.from('abc'));
    const corrupted = valid.slice(0, -1) + (valid.endsWith('A') ? 'B' : 'A');
    expect(codes(inspectSignedPayloadStrkey(corrupted))).toContain('INVALID_STRKEY');
    expect(codes(inspectSignedPayloadStrkey(Keypair.random().publicKey()))).toContain('UNSUPPORTED_REPRESENTATION');
    expect(codes(inspectSignedPayloadStrkey(''))).toContain('EMPTY_INPUT');
  });

  it('extracts signed-payload signers from an account response', () => {
    const strkey = signerStrkey(Buffer.from('memo-1'));
    const account = {
      account_id: Keypair.random().publicKey(),
      signers: [
        { key: Keypair.random().publicKey(), type: 'ed25519_public_key', weight: 1 },
        { key: strkey, type: 'ed25519_signed_payload', weight: 2 },
      ],
    };
    const reports = inspectSignedPayloadSigners(JSON.stringify(account));
    expect(reports).toHaveLength(1);
    expect(reports[0].source).toEqual({ type: 'account_response', accountId: account.account_id, signerIndex: 1 });
    expect(reports[0].encoded.strkey).toBe(strkey);
    expect(reports[0].decoded.payloadText).toBe('memo-1');
  });

  it('reports missing signed-payload signers and invalid JSON', () => {
    const none = inspectSignedPayloadSigners(JSON.stringify({ signers: [{ key: Keypair.random().publicKey(), type: 'ed25519_public_key' }] }));
    expect(none).toHaveLength(1);
    expect(codes(none[0])).toContain('NO_SIGNED_PAYLOAD_SIGNER');

    const bad = inspectSignedPayloadSigners('{not json');
    expect(codes(bad[0])).toContain('INVALID_JSON');
  });

  it('produces JSON-serializable reports', () => {
    const r = inspectSignedPayloadSigners(signerStrkey(Buffer.from('ok')));
    const roundTrip = JSON.parse(JSON.stringify({ ok: true, data: { reports: r } }));
    expect(roundTrip.data.reports[0].validation.status).toBe('valid');
    expect(roundTrip.data.reports[0].encoded.rawBase64).toBe(r[0].encoded.rawBase64);
  });
});
