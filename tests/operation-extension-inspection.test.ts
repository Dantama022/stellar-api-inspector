import { Asset, Operation, SorobanDataBuilder } from '@stellar/stellar-sdk';
import {
  formatOperationExtensions,
  inspectOperationExtensions,
} from '../src/services/operation-extension-inspection';
import {
  OTHER,
  SPONSOR,
  envelopeOf,
  int32,
  patch,
  toV0Envelope,
} from './operation-ledger-entry-fixtures';

const EXTEND_TO = 12345;
const payment = () =>
  Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' });
const extend = () => Operation.extendFootprintTtl({ extendTo: EXTEND_TO });
/** Changes the type and extension discriminants of the encoded extendFootprintTtl operation. */
const patchExtend = (envelope: string, type: number, ext: number) =>
  patch(envelope, int32(25, 0, EXTEND_TO), int32(type, ext, EXTEND_TO));

describe('operation extension inspection', () => {
  it('distinguishes absent and empty extensions', () => {
    const r = inspectOperationExtensions(
      envelopeOf([payment(), extend(), Operation.restoreFootprint({})]),
    );
    expect(r.decoded).toBe('full');
    expect(r.operations.map((op) => [op.index, op.type, op.extension])).toEqual([
      [0, 'payment', { status: 'absent', field: null, discriminant: null }],
      [
        1,
        'extendFootprintTtl',
        { status: 'empty', field: 'extendFootprintTtlOp.ext', discriminant: 0 },
      ],
      [
        2,
        'restoreFootprint',
        { status: 'empty', field: 'restoreFootprintOp.ext', discriminant: 0 },
      ],
    ]);
    expect(r.transactionExtension).toEqual({ status: 'empty', discriminant: 0, sorobanData: null });
  });

  it('reports sponsorship operation metadata', () => {
    const r = inspectOperationExtensions(
      envelopeOf([
        Operation.beginSponsoringFutureReserves({ sponsoredId: OTHER }),
        Operation.endSponsoringFutureReserves({ source: OTHER }),
        Operation.revokeDataSponsorship({ account: OTHER, name: 'config' }),
        Operation.revokeSignerSponsorship({
          account: OTHER,
          signer: { ed25519PublicKey: SPONSOR },
        }),
        payment(),
      ]),
    );
    const [begin, end, revokeEntry, revokeSigner, other] = r.operations.map((op) => op.sponsorship);
    expect(begin).toEqual({ kind: 'begin', sponsoredId: OTHER });
    expect(end).toEqual({ kind: 'end' });
    expect(revokeEntry).toMatchObject({
      kind: 'revoke-ledger-entry',
      ledgerKey: { entryType: 'data', fields: { accountId: OTHER, dataName: 'config' } },
    });
    expect(revokeSigner).toEqual({ kind: 'revoke-signer', accountId: OTHER, signerKey: SPONSOR });
    expect(other).toBeNull();
    expect(r.notes[0]).toContain('not inferred');
  });

  it('recognizes Soroban transaction data', () => {
    const sorobanData = new SorobanDataBuilder().setResourceFee('77').build();
    const r = inspectOperationExtensions(envelopeOf([extend()], { sorobanData }));
    expect(r.transactionExtension).toEqual({
      status: 'recognized',
      discriminant: 1,
      sorobanData: {
        extensionDiscriminant: 0,
        resourceFee: '77',
        readOnlyKeys: 0,
        readWriteKeys: 0,
      },
    });
  });

  it('keeps earlier operations when an extension variant is unsupported', () => {
    const r = inspectOperationExtensions(
      patchExtend(envelopeOf([payment(), extend(), payment()]), 25, 7),
    );
    expect(r.decoded).toBe('partial');
    expect(r.operationCount).toBe(3);
    expect(r.operations.map((op) => op.status)).toEqual([
      'decoded',
      'unsupported',
      'not-inspected',
    ]);
    expect(r.operations[1].extension).toEqual({
      status: 'unsupported',
      field: 'extendFootprintTtlOp.ext',
      discriminant: 7,
    });
    expect(r.transactionExtension.status).toBe('not-inspected');
  });

  it('reports unsupported operation types, including in V0 envelopes', () => {
    const envelope = patchExtend(envelopeOf([payment(), extend()]), 99, 0);
    for (const input of [envelope, toV0Envelope(envelope)]) {
      const r = inspectOperationExtensions(input);
      expect(r.operations[0]).toMatchObject({ status: 'decoded', type: 'payment' });
      expect(r.operations[1]).toMatchObject({
        status: 'unsupported',
        type: null,
        typeDiscriminant: 99,
        extension: null,
      });
    }
  });

  it('decodes all operations when only the Soroban data variant is unsupported', () => {
    const sorobanData = new SorobanDataBuilder().setResourceFee('77').build();
    const encoded = sorobanData.toXDR();
    const newer = Buffer.concat([int32(1), encoded.subarray(4)]);
    const r = inspectOperationExtensions(
      patch(envelopeOf([extend()], { sorobanData }), encoded, newer),
    );
    expect(r.decoded).toBe('partial');
    expect(r.operations[0].status).toBe('decoded');
    expect(r.transactionExtension).toMatchObject({
      status: 'unsupported',
      discriminant: 1,
      sorobanData: { extensionDiscriminant: 1, resourceFee: null },
    });
  });

  it('rejects malformed and truncated XDR', () => {
    const truncated = Buffer.from(envelopeOf([payment()]), 'base64').subarray(0, 80);
    expect(() => inspectOperationExtensions('')).toThrow(/empty/);
    expect(() => inspectOperationExtensions('***')).toThrow(/not valid base64/);
    expect(() => inspectOperationExtensions(truncated.toString('base64'))).toThrow(
      /malformed or truncated/,
    );
  });

  it('formats a readable report', () => {
    const envelope = patchExtend(envelopeOf([payment(), extend()]), 25, 7);
    const text = formatOperationExtensions(inspectOperationExtensions(envelope));
    expect(text).toContain('#0 payment [decoded]');
    expect(text).toContain('Extension: unsupported (extendFootprintTtlOp.ext, discriminant 7)');
    expect(text).toContain('was not validated');
  });
});
