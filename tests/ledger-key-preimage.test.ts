import { createHash } from 'crypto';
import { Address, Asset, Keypair, xdr } from '@stellar/stellar-sdk';
import {
  formatLedgerKeyPreimage,
  inspectLedgerKeyPreimage,
} from '../src/services/ledger-key-preimage';
import { OTHER, SOURCE, int32 } from './operation-ledger-entry-fixtures';

const accountId = Keypair.fromPublicKey(SOURCE).xdrAccountId();
const HASH = Buffer.alloc(32, 5);
const HASH_HEX = HASH.toString('hex');
const CONTRACT = Address.contract(Buffer.alloc(32, 6));
const balanceId = xdr.ClaimableBalanceId.claimableBalanceIdTypeV0(HASH);
const symbol = xdr.ScVal.scvSymbol('COUNTER');

const cases: [string, number, xdr.LedgerKey, Record<string, unknown>][] = [
  [
    'account',
    0,
    xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })),
    { accountId: SOURCE },
  ],
  [
    'trustline',
    1,
    xdr.LedgerKey.trustline(
      new xdr.LedgerKeyTrustLine({
        accountId,
        asset: new Asset('USDC', OTHER).toTrustLineXDRObject(),
      }),
    ),
    {
      accountId: SOURCE,
      asset: {
        type: 'assetTypeCreditAlphanum4',
        code: 'USDC',
        codeHex: '55534443',
        issuer: OTHER,
      },
    },
  ],
  [
    'trustline',
    1,
    xdr.LedgerKey.trustline(
      new xdr.LedgerKeyTrustLine({
        accountId,
        asset: xdr.TrustLineAsset.assetTypePoolShare(HASH),
      }),
    ),
    { accountId: SOURCE, asset: { type: 'assetTypePoolShare', liquidityPoolId: HASH_HEX } },
  ],
  [
    'offer',
    2,
    xdr.LedgerKey.offer(
      new xdr.LedgerKeyOffer({
        sellerId: accountId,
        offerId: xdr.Int64.fromString('9007199254740993'),
      }),
    ),
    { sellerId: SOURCE, offerId: '9007199254740993' },
  ],
  [
    'data',
    3,
    xdr.LedgerKey.data(new xdr.LedgerKeyData({ accountId, dataName: 'config' })),
    { accountId: SOURCE, dataName: 'config', dataNameHex: '636f6e666967' },
  ],
  [
    'claimableBalance',
    4,
    xdr.LedgerKey.claimableBalance(new xdr.LedgerKeyClaimableBalance({ balanceId })),
    { balanceIdType: 'claimableBalanceIdTypeV0', balanceId: `00000000${HASH_HEX}` },
  ],
  [
    'liquidityPool',
    5,
    xdr.LedgerKey.liquidityPool(new xdr.LedgerKeyLiquidityPool({ liquidityPoolId: HASH })),
    { liquidityPoolId: HASH_HEX },
  ],
  [
    'contractData',
    6,
    xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: CONTRACT.toScAddress(),
        key: symbol,
        durability: xdr.ContractDataDurability.persistent(),
      }),
    ),
    {
      contract: CONTRACT.toString(),
      durability: 'persistent',
      keyType: 'scvSymbol',
      keyXdr: symbol.toXDR('base64'),
    },
  ],
  [
    'contractCode',
    7,
    xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: HASH })),
    { wasmHash: HASH_HEX },
  ],
  [
    'configSetting',
    8,
    xdr.LedgerKey.configSetting(
      new xdr.LedgerKeyConfigSetting({
        configSettingId: xdr.ConfigSettingId.configSettingContractMaxSizeBytes(),
      }),
    ),
    { configSettingId: 'configSettingContractMaxSizeBytes', configSettingValue: 0 },
  ],
  ['ttl', 9, xdr.LedgerKey.ttl(new xdr.LedgerKeyTtl({ keyHash: HASH })), { keyHash: HASH_HEX }],
];

describe('ledger key preimage inspector', () => {
  it.each(cases)('decodes %s keys (type %i)', (entryType, discriminant, key, fields) => {
    const r = inspectLedgerKeyPreimage(key.toXDR('base64'));
    expect(r).toMatchObject({ status: 'decoded', entryType, discriminant });
    expect(r.fields).toEqual(fields);
    expect(r.canonical).toEqual({ base64: key.toXDR('base64'), hex: key.toXDR('hex') });
    expect(r.fingerprint).toBe(createHash('sha256').update(key.toXDR()).digest('hex'));
  });

  it('gives the same result for base64 and hexadecimal input', () => {
    const key = cases[0][2];
    expect(inspectLedgerKeyPreimage(key.toXDR('hex'))).toEqual(
      inspectLedgerKeyPreimage(key.toXDR('base64')),
    );
  });

  it('keeps data names that are not valid UTF-8 as hexadecimal only', () => {
    const key = xdr.LedgerKey.data(
      new xdr.LedgerKeyData({ accountId, dataName: Buffer.from([0xff, 0xfe]) }),
    );
    expect(inspectLedgerKeyPreimage(key.toXDR('base64')).fields).toMatchObject({
      dataName: null,
      dataNameHex: 'fffe',
    });
  });

  it('reports unsupported key types and preserves the input', () => {
    const input = Buffer.concat([int32(42), HASH]).toString('base64');
    const r = inspectLedgerKeyPreimage(input);
    expect(r).toMatchObject({
      status: 'unsupported',
      discriminant: 42,
      entryType: null,
      fields: null,
      fingerprint: null,
      inputXdr: input,
    });
    expect(r.diagnostics[0]).toContain('type 42 is not supported');
  });

  it('reports unsupported components of a known key type', () => {
    const r = inspectLedgerKeyPreimage(Buffer.concat([int32(6, 9), HASH]).toString('base64'));
    expect(r).toMatchObject({ status: 'unsupported', entryType: 'contractData' });
    expect(r.diagnostics[0]).toContain('component');
  });

  it('rejects malformed and truncated XDR', () => {
    const truncated = cases[0][2].toXDR().subarray(0, 20).toString('base64');
    expect(() => inspectLedgerKeyPreimage('')).toThrow(/empty/);
    expect(() => inspectLedgerKeyPreimage('***')).toThrow(/not valid base64/);
    expect(() => inspectLedgerKeyPreimage(truncated)).toThrow(/malformed or truncated/);
    expect(() => inspectLedgerKeyPreimage('7fffffff')).toThrow(/malformed or truncated/);
  });

  it('formats a readable report', () => {
    const text = formatLedgerKeyPreimage(inspectLedgerKeyPreimage(cases[1][2].toXDR('base64')));
    expect(text).toContain('Entry type: trustline (discriminant 1)');
    expect(text).toContain('"code":"USDC"');
    expect(text).toContain('does not show that the entry exists');
  });
});
