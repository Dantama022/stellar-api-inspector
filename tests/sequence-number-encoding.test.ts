import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  formatSequenceNumberEncoding,
  inspectSequenceNumber,
  parseSequenceNumber,
} from '../src/services/sequence-number-encoding';

const MAX = '9223372036854775807';
const MIN = '-9223372036854775808';

function envelopeWithSequence(sequence: string): { xdr: string; sequence: string } {
  const kp = Keypair.random();
  const tx = new TransactionBuilder(new Account(kp.publicKey(), sequence), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
    .setTimeout(0)
    .build();
  tx.sign(kp);
  return { xdr: tx.toEnvelope().toXDR('base64'), sequence: tx.sequence };
}

describe('parseSequenceNumber', () => {
  it('accepts zero and positive decimal values', () => {
    expect(parseSequenceNumber('0')).toBe(0n);
    expect(parseSequenceNumber('42')).toBe(42n);
  });

  it('accepts values at the signed 64-bit boundaries', () => {
    expect(parseSequenceNumber(MAX)).toBe(2n ** 63n - 1n);
    expect(parseSequenceNumber(MIN)).toBe(-(2n ** 63n));
  });

  it('accepts negative values inside the range', () => {
    expect(parseSequenceNumber('-1')).toBe(-1n);
  });

  it('rejects values outside the signed 64-bit range', () => {
    expect(() => parseSequenceNumber('9223372036854775808')).toThrow(/outside the signed 64-bit range/);
    expect(() => parseSequenceNumber('-9223372036854775809')).toThrow(/outside the signed 64-bit range/);
    expect(() => parseSequenceNumber('18446744073709551616')).toThrow(/outside the signed 64-bit range/);
  });

  it('rejects malformed decimal input', () => {
    for (const bad of ['', '01', '+1', '1.5', '1e3', ' 1', '1 ', '12_3', '-', '--1', 'abc']) {
      expect(() => parseSequenceNumber(bad)).toThrow();
    }
    expect(() => parseSequenceNumber('1.5')).toThrow(/Malformed decimal/);
  });

  it('reads 0x-prefixed hex as the 64-bit two’s-complement pattern', () => {
    expect(parseSequenceNumber('0x0')).toBe(0n);
    expect(parseSequenceNumber('0x7fffffffffffffff')).toBe(2n ** 63n - 1n);
    expect(parseSequenceNumber('0x8000000000000000')).toBe(-(2n ** 63n));
    expect(parseSequenceNumber('0xffffffffffffffff')).toBe(-1n);
  });

  it('rejects malformed or oversized hex input', () => {
    expect(() => parseSequenceNumber('0x')).toThrow(/Malformed hexadecimal/);
    expect(() => parseSequenceNumber('0xzz')).toThrow(/Malformed hexadecimal/);
    expect(() => parseSequenceNumber('0x10000000000000000')).toThrow(/at most 16/);
  });
});

describe('inspectSequenceNumber: value input and byte-level XDR encoding', () => {
  it('encodes zero as eight zero bytes', () => {
    const r = inspectSequenceNumber({ value: '0' });
    expect(r.sdk.value).toBe('0');
    expect(r.hex).toBe('0x0000000000000000');
    expect(r.xdr.bytesHex).toBe('0000000000000000');
    expect(r.xdr.roundTrip).toBe(true);
  });

  it('encodes one as big-endian int64', () => {
    const r = inspectSequenceNumber({ value: '1' });
    expect(r.xdr.bytesHex).toBe('0000000000000001');
    expect(r.xdr.bytesBase64).toBe('AAAAAAAAAAE=');
  });

  it('encodes the signed upper boundary as 7fffffffffffffff', () => {
    const r = inspectSequenceNumber({ value: MAX });
    expect(r.sdk.value).toBe(MAX);
    expect(r.hex).toBe('0x7fffffffffffffff');
    expect(r.xdr.bytesHex).toBe('7fffffffffffffff');
    expect(r.negative).toBe(false);
  });

  it('encodes -1 as all ones and the lower boundary as 8000000000000000', () => {
    const minusOne = inspectSequenceNumber({ value: '-1' });
    expect(minusOne.sdk.value).toBe('-1');
    expect(minusOne.hex).toBe('0xffffffffffffffff');
    expect(minusOne.xdr.bytesHex).toBe('ffffffffffffffff');
    expect(minusOne.negative).toBe(true);
    expect(minusOne.warnings.some((w) => w.startsWith('Negative value'))).toBe(true);

    const min = inspectSequenceNumber({ value: MIN });
    expect(min.sdk.value).toBe(MIN);
    expect(min.hex).toBe('0x8000000000000000');
    expect(min.xdr.bytesHex).toBe('8000000000000000');
  });

  it('keeps values beyond 2^53 exact', () => {
    const r = inspectSequenceNumber({ value: '9007199254740993' });
    expect(r.sdk.value).toBe('9007199254740993');
    expect(r.xdr.bytesHex).toBe('0020000000000001');
    expect(r.withinJsSafeInteger).toBe(false);
    expect(r.warnings.some((w) => w.includes('safe integer'))).toBe(true);
  });

  it('gives the same value for equivalent decimal and hex literals', () => {
    const fromDec = inspectSequenceNumber({ value: '-2' });
    const fromHex = inspectSequenceNumber({ value: '0xfffffffffffffffe' });
    expect(fromHex.sdk.value).toBe(fromDec.sdk.value);
    expect(fromHex.xdr.bytesHex).toBe(fromDec.xdr.bytesHex);
    expect(fromHex.hex).toBe(fromDec.hex);
  });

  it('rejects input with no source or more than one source', () => {
    expect(() => inspectSequenceNumber({})).toThrow(/exactly one of/);
    expect(() => inspectSequenceNumber({ value: '1', accountJson: '{}' })).toThrow(/exactly one of/);
  });
});

describe('inspectSequenceNumber: account response extraction', () => {
  it('reads the decimal string sequence field exactly', () => {
    const json = JSON.stringify({ id: 'GABC', sequence: MAX });
    const r = inspectSequenceNumber({ accountJson: json });
    expect(r.source).toBe('account-response');
    expect(r.sourceDetail).toBe('sequence');
    expect(r.sdk.value).toBe(MAX);
    expect(r.xdr.bytesHex).toBe('7fffffffffffffff');
  });

  it('rejects a missing sequence field, non-object JSON and malformed JSON', () => {
    expect(() => inspectSequenceNumber({ accountJson: '{"id":"x"}' })).toThrow(/no "sequence" field/);
    expect(() => inspectSequenceNumber({ accountJson: '[1]' })).toThrow(/must be a JSON object/);
    expect(() => inspectSequenceNumber({ accountJson: '{oops' })).toThrow(/not valid JSON/);
  });

  it('rejects a JSON number that cannot hold the value exactly', () => {
    expect(() => inspectSequenceNumber({ accountJson: '{"sequence": 9007199254740993}' })).toThrow(
      /must be a decimal string/,
    );
  });

  it('accepts a safe-integer JSON number with a warning', () => {
    const r = inspectSequenceNumber({ accountJson: '{"sequence": 12}' });
    expect(r.sdk.value).toBe('12');
    expect(r.warnings.some((w) => w.includes('JSON number'))).toBe(true);
  });

  it('reports an out-of-range sequence string from the account', () => {
    expect(() =>
      inspectSequenceNumber({ accountJson: JSON.stringify({ sequence: '9223372036854775808' }) }),
    ).toThrow(/outside the signed 64-bit range/);
  });
});

describe('inspectSequenceNumber: transaction envelope extraction', () => {
  it('extracts the sequence number from a transaction envelope without precision loss', () => {
    const env = envelopeWithSequence('9007199254740992');
    const r = inspectSequenceNumber({ envelopeXdr: env.xdr });
    expect(r.source).toBe('transaction-envelope');
    expect(r.sourceDetail).toBe('transaction sequence');
    expect(r.sdk.value).toBe(env.sequence);
    expect(r.sdk.value).toBe('9007199254740993');
    expect(r.xdr.bytesHex).toBe('0020000000000001');
  });

  it('reports the inner sequence for a fee bump envelope', () => {
    const inner = envelopeWithSequence('100');
    const kp = Keypair.random();
    const innerTx = TransactionBuilder.fromXDR(inner.xdr, Networks.TESTNET) as Transaction;
    const bump = TransactionBuilder.buildFeeBumpTransaction(kp, '500', innerTx, Networks.TESTNET);
    bump.sign(kp);
    const r = inspectSequenceNumber({ envelopeXdr: bump.toEnvelope().toXDR('base64') });
    expect(r.sourceDetail).toBe('fee-bump inner transaction sequence');
    expect(r.sdk.value).toBe(inner.sequence);
  });

  it('reports malformed envelope XDR', () => {
    expect(() => inspectSequenceNumber({ envelopeXdr: 'not-xdr' })).toThrow(/Failed to decode XDR/);
  });
});

describe('formatSequenceNumberEncoding and JSON-safe output', () => {
  it('labels the SDK decimal and the raw XDR bytes separately', () => {
    const text = formatSequenceNumberEncoding(inspectSequenceNumber({ value: '1' }));
    expect(text).toContain('SDK integer:        1');
    expect(text).toContain('00 00 00 00 00 00 00 01');
    expect(text).toContain('raw XDR');
  });

  it('serializes all sequence values as strings in JSON', () => {
    const r = inspectSequenceNumber({ value: MAX });
    const parsed = JSON.parse(JSON.stringify(r));
    expect(typeof parsed.sdk.value).toBe('string');
    expect(parsed.sdk.value).toBe(MAX);
    expect(typeof parsed.hex).toBe('string');
    expect(typeof parsed.xdr.bytesHex).toBe('string');
  });
});
