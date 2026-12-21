import { Address, Keypair, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  applyEventProfiles,
  formatEventProfileReport,
  parseEventRecords,
  parseProfileFile,
  validateProfiles,
} from '../src/services/soroban-event-profiles';

const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 7));
const OTHER_CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 8));
const FROM = Keypair.random().publicKey();
const TO = Keypair.random().publicKey();
const b64 = (val: xdr.ScVal) => val.toXDR('base64');
const symbol = (name: string) => xdr.ScVal.scvSymbol(name);
const address = (value: string) => new Address(value).toScVal();
const i128 = (value: string) => nativeToScVal(value, { type: 'i128' });

const TRANSFER_YAML = `
# Token transfers
version: 1
profiles:
  - name: transfer
    contractId: ${CONTRACT}
    eventName: transfer
    topics:
      - name: event
        type: symbol
      - name: from
        type: address
      - name: to
        type: address
    data: i128
`;
const profiles = () => parseProfileFile(TRANSFER_YAML, 'profiles.yaml');
const topics = [symbol('transfer'), address(FROM), address(TO)].map(b64);
const AMOUNT = '170141183460469231731687303715884105727';
const event = (overrides: object = {}) => ({
  id: '1-1',
  contractId: CONTRACT,
  ledger: 5,
  txHash: 'ab',
  topic: topics,
  value: b64(i128(AMOUNT)),
  ...overrides,
});
const apply = (events: object[], list = profiles(), name?: string) =>
  applyEventProfiles(parseEventRecords(JSON.stringify(events)), list, name);
const profile = (overrides: object = {}) => ({
  name: 'p',
  eventName: 'e',
  topics: [{ name: 'event', type: 'symbol' }],
  data: 'any',
  ...overrides,
});
const file = (...list: object[]) => ({ version: 1, profiles: list });
/** Decodes one data value with the given type. */
const decodeData = (type: unknown, value: xdr.ScVal) =>
  apply(
    [event({ topic: [b64(symbol('e'))], value: b64(value) })],
    validateProfiles(file(profile({ data: type }))),
  ).events[0].data;

describe('event profiles', () => {
  it('decodes topics and data and keeps the original values', () => {
    const [r] = apply([event()]).events;
    expect(r).toMatchObject({ status: 'decoded', profile: 'transfer', transactionHash: 'ab' });
    expect(r.topics.map((t) => [t.name, t.value])).toEqual([
      ['event', 'transfer'],
      ['from', FROM],
      ['to', TO],
    ]);
    expect(r.topics.map((t) => t.original)).toEqual(topics);
    expect(r.data).toMatchObject({ value: AMOUNT, original: b64(i128(AMOUNT)) });
  });

  it('gives identical results for JSON and YAML profiles and repeated runs', () => {
    const json = file({
      name: 'transfer',
      contractId: CONTRACT,
      eventName: 'transfer',
      topics: [
        { name: 'event', type: 'symbol' },
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
      ],
      data: 'i128',
    });
    const fromJson = parseProfileFile(JSON.stringify(json), 'profiles.json');
    expect(fromJson).toEqual(profiles());
    expect(apply([event(), event()], fromJson)).toEqual(apply([event(), event()]));
  });

  it('decodes composite types', () => {
    const u32 = (value: number) => xdr.ScVal.scvU32(value);
    const entry = (key: xdr.ScVal, val: xdr.ScVal) => new xdr.ScMapEntry({ key, val });
    expect(decodeData({ vec: 'u32' }, xdr.ScVal.scvVec([u32(1), u32(2)])).value).toEqual([1, 2]);
    expect(
      decodeData({ tuple: ['u32', 'symbol'] }, xdr.ScVal.scvVec([u32(1), symbol('x')])).value,
    ).toEqual([1, 'x']);
    expect(decodeData({ option: 'u32' }, xdr.ScVal.scvVoid())).toMatchObject({
      status: 'decoded',
      value: null,
    });
    expect(
      decodeData({ map: { key: 'u32', value: 'bytes' } }, xdr.ScVal.scvMap([
        entry(u32(1), xdr.ScVal.scvBytes(Buffer.from('ff', 'hex'))),
      ])).value,
    ).toEqual([{ key: 1, value: 'ff' }]);

    const struct = xdr.ScVal.scvMap([entry(symbol('a'), u32(1)), entry(symbol('b'), u32(2))]);
    expect(decodeData({ struct: { a: 'u32', b: 'u32' } }, struct).value).toEqual({ a: 1, b: 2 });
    expect(decodeData({ struct: { a: 'u32', c: 'u32' } }, struct)).toMatchObject({
      status: 'mismatch',
      value: { a: 1, c: null },
      issues: ['data.c: the field is missing.', 'data.b: the field is not in the profile.'],
    });
  });

  it('reports topic and data failures independently', () => {
    const [badData] = apply([event({ value: b64(symbol('text')) })]).events;
    expect(badData.status).toBe('partial');
    expect(badData.topics.every((t) => t.status === 'decoded')).toBe(true);
    expect(badData.data).toMatchObject({
      status: 'mismatch',
      actualType: 'scvSymbol',
      original: b64(symbol('text')),
      issues: ['data: expected i128, found scvSymbol.'],
    });

    const [badTopic] = apply([event({ topic: [topics[0], 'AAAA', topics[2]] })]).events;
    expect(badTopic.status).toBe('partial');
    expect(badTopic.topics.map((t) => t.status)).toEqual(['decoded', 'malformed', 'decoded']);
    expect(badTopic.topics[1].original).toBe('AAAA');
    expect(badTopic.data.status).toBe('decoded');
  });

  it('reports a different number of topics', () => {
    const [short] = apply([event({ topic: topics.slice(0, 2) })]).events;
    expect(short.topics[2]).toMatchObject({ status: 'missing', name: 'to' });
    const [long] = apply([event({ topic: [...topics, topics[0]] })]).events;
    expect(long.topics[3]).toMatchObject({ status: 'unexpected', original: topics[0] });
    expect(long.issues[0]).toContain('3 topics, the event has 4');
  });

  it('continues past events that no profile matches', () => {
    const r = apply([event({ contractId: OTHER_CONTRACT }), event({ topic: ['***'] }), event()]);
    expect(r.events.map((e) => e.status)).toEqual(['no-match', 'no-match', 'decoded']);
    expect(r.events[0].topics[0].original).toBe(topics[0]);
    expect(r.summary).toMatchObject({ decoded: 1, 'no-match': 2 });
  });

  it('does not guess between profiles, but separates them by topic count', () => {
    const one = profile({ name: 'one' });
    const same = profile({ name: 'same' });
    const two = profile({
      name: 'two',
      topics: [
        { name: 'event', type: 'symbol' },
        { name: 'n', type: 'any' },
      ],
    });
    const input = [event({ topic: [b64(symbol('e'))] })];
    expect(apply(input, validateProfiles(file(one, two))).events[0].profile).toBe('one');
    const both = validateProfiles(file(one, same));
    expect(apply(input, both).events[0]).toMatchObject({ status: 'ambiguous', profile: null });
    expect(apply(input, both, 'same').events[0].profile).toBe('same');
    expect(() => apply(input, both, 'none')).toThrow(/Available: one, same/);
  });

  it.each([
    ['a missing version', { profiles: [profile()] }, /version: must be 1/],
    ['no profiles', file(), /non-empty list/],
    ['a missing name', file(profile({ name: undefined })), /name: must be/],
    ['duplicate names', file(profile(), profile()), /used more than once/],
    ['no selector', file(profile({ eventName: undefined })), /contractId, eventName, or both/],
    ['a bad contract', file(profile({ contractId: 'C123' })), /contract address/],
    ['missing topics', file(profile({ topics: undefined })), /topics: must be a list/],
    ['missing data', file(profile({ data: undefined })), /data/],
    ['an unknown type', file(profile({ data: 'number' })), /unsupported type "number"/],
    ['an ambiguous type', file(profile({ data: { vec: 'u32', option: 'u32' } })), /exactly one/],
    ['an unknown field', file(profile({ extra: 1 })), /extra: unknown field/],
  ])('rejects a profile file with %s', (_name, document, message) => {
    expect(() => validateProfiles(JSON.parse(JSON.stringify(document)))).toThrow(message);
  });

  it('reads RPC responses and rejects unreadable input', () => {
    const rpc = JSON.stringify({
      result: { events: [event({ value: { xdr: b64(i128('1')) } })] },
    });
    expect(applyEventProfiles(parseEventRecords(rpc), profiles()).events[0].data.value).toBe('1');
    expect(() => parseEventRecords('{bad')).toThrow(/not valid JSON/);
    expect(() => parseEventRecords('{}')).toThrow(/Event #0/);
    expect(() => parseProfileFile('a: [1]', 'p.yaml')).toThrow(/not valid YAML/);
    expect(() => parseProfileFile('{bad', 'p.json')).toThrow(/not valid JSON/);
  });

  it('formats decoded and original values', () => {
    const text = formatEventProfileReport(apply([event()]));
    expect(text).toContain('Topic 1 from [decoded] (address, found scvAddress)');
    expect(text).toContain(`Original: ${topics[1]}`);
    expect(text).toContain('not verified contract metadata');
  });
});
