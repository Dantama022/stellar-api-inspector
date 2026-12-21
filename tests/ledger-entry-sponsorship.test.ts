import { Keypair, xdr } from '@stellar/stellar-sdk';
import {
  formatLedgerEntrySponsorship,
  inspectLedgerEntrySponsorship,
  parseLedgerEntryInputs,
} from '../src/services/ledger-entry-sponsorship';
import { OTHER, SOURCE, SPONSOR, int32 } from './operation-ledger-entry-fixtures';

// Entries are encoded by hand from the protocol XDR definitions, independently of the SDK.
const account = (id: string) => Buffer.concat([int32(0), Keypair.fromPublicKey(id).rawPublicKey()]);
const int64 = (value: number) => int32(0, value);

const NO_EXT = int32(0);
const EMPTY_SPONSOR = int32(1, 0, 0);
const sponsoredBy = (id: string) => Buffer.concat([int32(1, 1), account(id), int32(0)]);

const DATA = Buffer.concat([
  int32(3),
  account(SOURCE),
  int32(4),
  Buffer.from('name'),
  int32(4),
  Buffer.from('data'),
  int32(0),
]);
const TRUSTLINE = Buffer.concat([
  int32(1),
  account(SOURCE),
  int32(1),
  Buffer.from('USDC'),
  account(OTHER),
  int64(10),
  int64(100),
  int32(1, 0),
]);
const OFFER = Buffer.concat([
  int32(2),
  account(SOURCE),
  int64(77),
  int32(0, 0),
  int64(5),
  int32(1, 2, 0, 0),
]);
const TTL = Buffer.concat([int32(9), Buffer.alloc(32, 5), int32(1000)]);
/** Account entry with extension v2: 3 sponsored, 4 sponsoring, and two signer descriptors. */
const ACCOUNT = Buffer.concat([
  int32(0),
  account(SOURCE),
  int64(1000),
  int64(1),
  int32(0, 0, 0, 0, 0, 0),
  int32(1),
  int64(0),
  int64(0),
  int32(2, 3, 4, 2, 1),
  account(SPONSOR),
  int32(0),
  int32(0),
]);

const entry = (data: Buffer, ext: Buffer) =>
  Buffer.concat([int32(500), data, ext]).toString('base64');
const inspect = (...values: string[]) =>
  inspectLedgerEntrySponsorship(values.map((value, i) => ({ reference: `in#${i}`, xdr: value })));

describe('ledger entry sponsorship inspector', () => {
  it.each([
    ['data', DATA, { accountId: SOURCE, dataName: 'name' }],
    ['trustline', TRUSTLINE, { accountId: SOURCE, asset: { code: 'USDC', issuer: OTHER } }],
    ['offer', OFFER, { sellerId: SOURCE, offerId: '77' }],
    ['account', ACCOUNT, { accountId: SOURCE }],
  ])('extracts the sponsor of %s entries', (entryType, data, identifier) => {
    const input = entry(data, sponsoredBy(SPONSOR));
    const [r] = inspect(input).entries;
    expect(r).toMatchObject({
      status: 'sponsored',
      entryType,
      sponsorable: true,
      identifier,
      lastModifiedLedger: 500,
      extensionVersion: 1,
      sponsoringAccount: SPONSOR,
    });
    const decoded = xdr.LedgerEntry.fromXDR(input, 'base64').ext().v1().sponsoringId();
    expect(decoded?.ed25519().equals(Keypair.fromPublicKey(SPONSOR).rawPublicKey())).toBe(true);
  });

  it('distinguishes a missing extension from an empty sponsor', () => {
    const r = inspect(entry(DATA, NO_EXT), entry(DATA, EMPTY_SPONSOR));
    expect(r.entries.map((e) => [e.status, e.extensionVersion])).toEqual([
      ['not-sponsored', 0],
      ['not-sponsored', 1],
    ]);
    expect(r.notes[0]).toContain('does not indicate an invalid');
  });

  it('reports sponsorship fields of account entries', () => {
    expect(inspect(entry(ACCOUNT, NO_EXT)).entries[0].accountMetadata).toEqual({
      numSponsored: 3,
      numSponsoring: 4,
      signerSponsors: [SPONSOR, null],
    });
  });

  it('identifies entry types that cannot be sponsored', () => {
    expect(inspect(entry(TTL, NO_EXT)).entries[0]).toMatchObject({
      entryType: 'ttl',
      sponsorable: false,
      status: 'not-sponsored',
    });
  });

  it('reports entry data without an extension as unavailable', () => {
    const [r] = inspect(DATA.toString('base64')).entries;
    expect(r).toMatchObject({ status: 'unavailable', entryType: 'data', extensionVersion: null });
  });

  it('continues after unsupported and malformed entries', () => {
    const malformedSponsor = Buffer.concat([
      int32(1, 1, 7),
      Keypair.fromPublicKey(SPONSOR).rawPublicKey(),
      int32(0),
    ]);
    const r = inspect(
      entry(int32(42), NO_EXT),
      entry(DATA, int32(9)),
      entry(DATA, malformedSponsor),
      entry(DATA, NO_EXT).slice(0, 20),
      '***',
      entry(DATA, sponsoredBy(SPONSOR)),
    );
    expect(r.entries.map((e) => e.status)).toEqual([
      'unsupported',
      'unsupported',
      'malformed',
      'malformed',
      'malformed',
      'sponsored',
    ]);
    expect(r.entries[0].entryType).toBeNull();
    expect(r.entries[1].entryType).toBe('data');
    expect(r.summary).toMatchObject({ unsupported: 2, malformed: 3, sponsored: 1 });
  });

  it('reads text lines and RPC responses with a separate extension', () => {
    const line = entry(DATA, NO_EXT);
    expect(parseLedgerEntryInputs(`${line}\n${line}\n`, 'f').map((i) => i.reference)).toEqual([
      'f#0',
      'f#1',
    ]);
    const data = DATA.toString('base64');
    const rpc = (ext: Buffer) =>
      inspectLedgerEntrySponsorship(
        parseLedgerEntryInputs(
          JSON.stringify({ result: { entries: [{ xdr: data, extXdr: ext.toString('base64') }] } }),
          'rpc',
        ),
      ).entries[0];
    expect(rpc(sponsoredBy(SPONSOR)).sponsoringAccount).toBe(SPONSOR);
    expect(rpc(int32(9))).toMatchObject({ status: 'unsupported', entryType: 'data' });
    expect(() => parseLedgerEntryInputs('{bad', 'f')).toThrow(/invalid JSON/);
    expect(() => parseLedgerEntryInputs('[{}]', 'f')).toThrow(/xdr field/);
    expect(() => parseLedgerEntryInputs(' ', 'f')).toThrow(/no ledger entries/);
  });

  it('formats a readable report', () => {
    const text = formatLedgerEntrySponsorship(inspect(entry(ACCOUNT, sponsoredBy(SPONSOR))));
    expect(text).toContain('[in#0] account: sponsored');
    expect(text).toContain(`Sponsoring account: ${SPONSOR}`);
    expect(text).toContain('numSponsored=3, numSponsoring=4');
    expect(text).toContain('are not calculated');
  });
});
