/** Regressions found by running the inspectors against a real local network (ISSUE-397). */

import { Asset, Horizon, Keypair, Networks, xdr } from '@stellar/stellar-sdk';
import { auditAccount } from '../src/inspectors/account';
import { parseContractInstanceFromLedgerEntry } from '../src/utils/xdr';

describe('inspector regressions', () => {
  afterEach(() => jest.restoreAllMocks());

  it('reads account data entries from the field the SDK populates', async () => {
    const id = Keypair.random().publicKey();
    const response = {
      id,
      sequence: '1',
      subentry_count: 1,
      thresholds: {},
      flags: {},
      signers: [],
      balances: [],
      data_attr: { greeting: Buffer.from('hello').toString('base64') },
      sequenceNumber: () => '1',
    };
    jest.spyOn(Horizon.Server.prototype, 'loadAccount').mockResolvedValue(response as any);
    const audit = await auditAccount('http://127.0.0.1:8000', id);
    expect(audit?.dataEntries).toEqual([
      { name: 'greeting', value: 'aGVsbG8=', decodedValue: 'hello' },
    ]);
  });

  it('decodes the LedgerEntryData returned by getLedgerEntries', () => {
    const contract = Asset.native().contractId(Networks.STANDALONE);
    const entry = xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.fromXDR('AAAAAA==', 'base64'),
        contract: xdr.ScAddress.scAddressTypeContract(Buffer.from(contract.slice(0, 32))),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
            storage: [],
          }),
        ),
      }),
    );
    expect(parseContractInstanceFromLedgerEntry(entry.toXDR('base64'))).toEqual({
      wasmHash: undefined,
      owner: undefined,
      storageEntryCount: 0,
    });
  });
});
