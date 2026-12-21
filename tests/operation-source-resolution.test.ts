import {
  Account,
  Asset,
  Keypair,
  MuxedAccount,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  formatOperationSources,
  resolveOperationSources,
} from '../src/services/operation-source-resolution';
import {
  OTHER,
  SOURCE,
  buildTransaction,
  envelopeOf,
  toV0Envelope,
} from './operation-ledger-entry-fixtures';

const payment = (source?: string) =>
  Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1', source });
const bump = (source?: string) => Operation.bumpSequence({ bumpTo: '5', source });

describe('operation source resolution', () => {
  it('inherits the transaction source when operations declare none', () => {
    const r = resolveOperationSources(envelopeOf([payment(), bump()]));
    expect(r.transactionSource).toBe(SOURCE);
    expect(r.summary).toEqual({ explicit: 0, inherited: 2, unresolved: 0 });
    expect(r.operations.every((op) => op.effectiveSource === SOURCE)).toBe(true);
    expect(r.operations.every((op) => op.declaredSource === null)).toBe(true);
  });

  it('distinguishes explicit and inherited sources and keeps operation order', () => {
    const tx = buildTransaction([payment(OTHER), bump(), payment(SOURCE)]);
    const r = resolveOperationSources(tx.toEnvelope().toXDR('base64'));
    expect(r.operations.map((op) => [op.index, op.type, op.resolution])).toEqual([
      [0, 'payment', 'explicit'],
      [1, 'bumpSequence', 'inherited'],
      [2, 'payment', 'explicit'],
    ]);
    expect(r.operations.map((op) => op.effectiveSource)).toEqual(
      tx.operations.map((op) => op.source ?? tx.source),
    );
  });

  it('does not treat the fee payer as an operation source', () => {
    const feePayer = Keypair.random();
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      feePayer,
      '500',
      buildTransaction([payment(), payment(OTHER)]),
      Networks.TESTNET,
    );
    const r = resolveOperationSources(feeBump.toEnvelope().toXDR('base64'));
    expect(r.feeSource).toBe(feePayer.publicKey());
    expect(r.transactionSource).toBe(SOURCE);
    expect(r.operations.map((op) => op.effectiveSource)).toEqual([SOURCE, OTHER]);
  });

  it('preserves muxed accounts and reports the underlying account', () => {
    const muxed = new MuxedAccount(new Account(SOURCE, '1'), '7');
    const r = resolveOperationSources(envelopeOf([payment()], { source: muxed }));
    expect(r.transactionSource).toBe(muxed.accountId());
    expect(r.operations[0].effectiveSource).toBe(muxed.accountId());
    expect(r.operations[0].effectiveAccountId).toBe(SOURCE);
  });

  it('supports V0 envelopes', () => {
    const r = resolveOperationSources(toV0Envelope(envelopeOf([payment(), payment(OTHER)])));
    expect(r.envelopeType).toBe('envelopeTypeTxV0');
    expect(r.operations.map((op) => op.effectiveSource)).toEqual([SOURCE, OTHER]);
  });

  it('rejects malformed and unsupported input', () => {
    const truncated = Buffer.from(envelopeOf([payment()]), 'base64').subarray(0, 60);
    expect(() => resolveOperationSources('')).toThrow(/empty/);
    expect(() => resolveOperationSources('***')).toThrow(/not valid base64/);
    expect(() => resolveOperationSources(truncated.toString('base64'))).toThrow(
      /could not be decoded/,
    );
    expect(() => resolveOperationSources('0000004d')).toThrow(/could not be decoded/);
  });

  it('formats a readable report', () => {
    const text = formatOperationSources(resolveOperationSources(envelopeOf([payment(OTHER)])));
    expect(text).toContain('#0 payment [explicit]');
    expect(text).toContain(`Effective: ${OTHER}`);
    expect(text).toContain('are not checked');
  });
});
