import { xdr } from '@stellar/stellar-sdk';
import {
  formatTxSetPreviousLedger,
  inspectTxSetPreviousLedger,
} from '../src/services/tx-set-previous-ledger';

const PREV = 'a7'.repeat(32);
const int32 = (value: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(value);
  return b;
};
const encode = (...parts: Buffer[]): string => Buffer.concat(parts).toString('base64');

const LEGACY = new xdr.TransactionSet({
  previousLedgerHash: Buffer.from(PREV, 'hex'),
  txes: [],
}).toXDR('base64');
/** version, previousLedgerHash, then two empty v0 phases. */
const GENERALIZED = encode(
  int32(1),
  Buffer.from(PREV, 'hex'),
  int32(2),
  int32(0),
  int32(0),
  int32(0),
  int32(0),
);

describe('transaction set previous ledger inspector', () => {
  it('extracts the reference from a legacy set', () => {
    const r = inspectTxSetPreviousLedger(LEGACY);
    expect(r).toMatchObject({
      format: 'legacy',
      xdrType: 'TransactionSet',
      version: 0,
      decoded: 'full',
      referenceField: 'previousLedgerHash',
      previousLedgerHash: PREV,
      comparison: 'not-requested',
    });
  });

  it('extracts the reference from a generalized v1 set', () => {
    const r = inspectTxSetPreviousLedger(GENERALIZED);
    const decoded = xdr.GeneralizedTransactionSet.fromXDR(GENERALIZED, 'base64');
    expect(r).toMatchObject({
      format: 'generalized',
      version: 1,
      decoded: 'full',
      referenceField: 'v1TxSet.previousLedgerHash',
    });
    expect(r.previousLedgerHash).toBe(decoded.v1TxSet().previousLedgerHash().toString('hex'));
  });

  it('reads only the reference when a phase variant is not supported by the SDK', () => {
    const r = inspectTxSetPreviousLedger(
      encode(int32(1), Buffer.from(PREV, 'hex'), int32(1), int32(99), int32(0)),
      PREV,
    );
    expect(r.decoded).toBe('reference-only');
    expect(r.previousLedgerHash).toBe(PREV);
    expect(r.comparison).toBe('match');
    expect(r.notes.join(' ')).toContain('not decoded or validated');
  });

  it('reports unsupported versions as unavailable', () => {
    const r = inspectTxSetPreviousLedger(
      encode(int32(2), Buffer.from(PREV, 'hex'), int32(0), int32(0)),
      PREV,
    );
    expect(r).toMatchObject({
      format: 'unsupported',
      version: 2,
      decoded: 'none',
      previousLedgerHash: null,
      comparison: 'unavailable',
    });
  });

  it('compares with an expected hash', () => {
    expect(inspectTxSetPreviousLedger(LEGACY, PREV.toUpperCase()).comparison).toBe('match');
    expect(inspectTxSetPreviousLedger(GENERALIZED, 'ab'.repeat(32)).comparison).toBe('mismatch');
  });

  it('rejects invalid expected hashes', () => {
    expect(() => inspectTxSetPreviousLedger(LEGACY, 'zz'.repeat(32))).toThrow(/hexadecimal/);
    expect(() => inspectTxSetPreviousLedger(LEGACY, 'ab')).toThrow(/received 2/);
  });

  it('rejects malformed and truncated XDR', () => {
    const cut = (value: string, length: number) =>
      Buffer.from(value, 'base64').subarray(0, length).toString('base64');
    expect(() => inspectTxSetPreviousLedger('')).toThrow(/empty/);
    expect(() => inspectTxSetPreviousLedger('***')).toThrow(/not valid base64/);
    expect(() => inspectTxSetPreviousLedger(cut(LEGACY, 20))).toThrow(/could not be decoded/);
    expect(() => inspectTxSetPreviousLedger(cut(GENERALIZED, 44))).toThrow(/could not be decoded/);
  });

  it('formats a readable report without inferring a sequence', () => {
    const text = formatTxSetPreviousLedger(inspectTxSetPreviousLedger(LEGACY, PREV));
    expect(text).toContain('Format: legacy (TransactionSet, version 0)');
    expect(text).toContain('Comparison: match');
    expect(text).toContain('no ledger sequence number is inferred');
  });
});
