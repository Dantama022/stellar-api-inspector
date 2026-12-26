import { Keypair } from '@stellar/stellar-sdk';
import {
  ASSET_COMPATIBILITY_SCHEMA_VERSION,
  inspectAssetCompatibilityMatrix,
} from '../src/services/asset-compatibility-matrix';

const issuer = Keypair.random().publicKey();
const accountId = Keypair.random().publicKey();

function fetchResponses(responses: Record<string, unknown>): typeof fetch {
  return (async (input: string | URL) => {
    const url = String(input);
    const value = url.includes('/assets?')
      ? responses.asset
      : url.endsWith(`/accounts/${issuer}`)
        ? responses.issuer
        : responses.account;
    return {
      ok: true,
      json: async () => value,
    } as Response;
  }) as typeof fetch;
}

const profile = {
  schemaVersion: ASSET_COMPATIBILITY_SCHEMA_VERSION,
  name: 'Wallet',
  supportedAssetCodes: ['USD'],
  authorization: { allowClawback: false },
};

describe('asset compatibility matrix', () => {
  it('separates application compatibility from account readiness', async () => {
    const report = await inspectAssetCompatibilityMatrix({
      horizonUrl: 'https://horizon.example.test',
      assets: [{ code: 'USD', issuer }],
      profile,
      accountId,
      fetchFn: fetchResponses({
        asset: { _embedded: { records: [{ asset_code: 'USD', asset_issuer: issuer }] } },
        issuer: { flags: { auth_required: false, auth_clawback_enabled: false } },
        account: { balances: [] },
      }),
    });

    expect(report.results[0].applicationStatus).toBe('compatible');
    expect(report.results[0].accountStatus).toBe('warning');
    expect(
      report.results[0].checks.find((check) => check.id === 'account-trustline')?.message,
    ).toContain('no trustline');
  });

  it('flags unsupported issuer features and invalid identifiers', async () => {
    const report = await inspectAssetCompatibilityMatrix({
      horizonUrl: 'https://horizon.example.test',
      assets: [
        { code: 'USD', issuer },
        { code: 'bad code', issuer },
      ],
      profile,
      fetchFn: fetchResponses({
        asset: { _embedded: { records: [{ asset_code: 'USD', asset_issuer: issuer }] } },
        issuer: { flags: { auth_clawback_enabled: true } },
      }),
    });

    expect(report.results[0].status).toBe('warning');
    expect(
      report.results[0].checks.find((check) => check.id === 'authorization')?.message,
    ).toContain('auth_clawback_enabled');
    expect(report.results[1].status).toBe('incompatible');
  });
});
