/**
 * Tests for the legacy inflation destination inspector (ISSUE-339).
 * Offline fixtures are used throughout; the Horizon path is mocked.
 */

import { Keypair, StrKey, Horizon } from '@stellar/stellar-sdk';
import {
  inspectInflationDestination,
  inspectInflationDestinationOffline,
} from '../src/inspectors/inflation-destination';

jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk');
  return {
    ...actual,
    Horizon: { ...actual.Horizon, Server: jest.fn() },
  };
});

const MockHorizonServer = Horizon.Server as unknown as jest.Mock;

const ACCOUNT_ID = Keypair.random().publicKey();
const DESTINATION = Keypair.random().publicKey();

function historicalAccount(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ACCOUNT_ID,
    account_id: ACCOUNT_ID,
    sequence: '123456789',
    subentry_count: 0,
    inflation_destination: DESTINATION,
    ...overrides,
  };
}

function modernAccount(): Record<string, unknown> {
  return { id: ACCOUNT_ID, account_id: ACCOUNT_ID, sequence: '1', subentry_count: 0 };
}

function inspectRecord(record: unknown) {
  const result = inspectInflationDestinationOffline(record);
  expect(result.error).toBeUndefined();
  return result.inspection!;
}

describe('inspectInflationDestinationOffline', () => {
  it('detects a valid inflation_destination field and recognises the G-address', () => {
    const inspection = inspectRecord(historicalAccount());
    expect(inspection.fieldPresent).toBe(true);
    expect(inspection.fieldName).toBe('inflation_destination');
    expect(inspection.originalValue).toBe(DESTINATION);
    expect(inspection.validation.status).toBe('valid');
    expect(inspection.validation.valid).toBe(true);
    expect(inspection.accountIdValid).toBe(true);
    expect(inspection.source).toBe('offline');
  });

  it('reports a missing field as absent without treating it as an error', () => {
    const result = inspectInflationDestinationOffline(modernAccount());
    expect(result.error).toBeUndefined();
    expect(result.inspection!.fieldPresent).toBe(false);
    expect(result.inspection!.fieldName).toBeNull();
    expect(result.inspection!.originalValue).toBeNull();
    expect(result.inspection!.validation.status).toBe('absent');
    expect(result.inspection!.validation.valid).toBe(false);
    expect(result.inspection!.validation.diagnostic).toMatch(/not an error/);
  });

  it('treats a null field value as absent', () => {
    const inspection = inspectRecord(historicalAccount({ inflation_destination: null }));
    expect(inspection.validation.status).toBe('absent');
  });

  it('recognises the historical field name variants', () => {
    const variants: Array<[string, string]> = [
      ['inflation_dest', 'inflation_dest'],
      ['inflationDestination', 'inflationDestination'],
      ['inflationDest', 'inflationDest'],
    ];
    for (const [fieldName, key] of variants) {
      const inspection = inspectRecord({ id: ACCOUNT_ID, [key]: DESTINATION });
      expect(inspection.fieldName).toBe(fieldName);
      expect(inspection.validation.status).toBe('valid');
    }
  });

  it('reads a Horizon collection page with exactly one record', () => {
    const inspection = inspectRecord({ _embedded: { records: [historicalAccount()] } });
    expect(inspection.validation.status).toBe('valid');
  });

  it('reads a one-element array of account records', () => {
    const inspection = inspectRecord([historicalAccount()]);
    expect(inspection.originalValue).toBe(DESTINATION);
  });

  it('rejects arrays and collections that do not contain exactly one account', () => {
    expect(inspectInflationDestinationOffline([]).error).toMatch(/exactly one/);
    expect(
      inspectInflationDestinationOffline({ _embedded: { records: [modernAccount(), modernAccount()] } })
        .error,
    ).toMatch(/exactly one/);
    expect(inspectInflationDestinationOffline('not-an-object').error).toMatch(/JSON object/);
  });

  it('flags a malformed G-address with length diagnostics', () => {
    const inspection = inspectRecord(historicalAccount({ inflation_destination: DESTINATION.slice(0, 20) }));
    expect(inspection.validation.status).toBe('malformed');
    expect(inspection.validation.valid).toBe(false);
    expect(inspection.validation.diagnostic).toMatch(/length is 20, expected 56/);
    expect(inspection.originalValue).toBe(DESTINATION.slice(0, 20));
  });

  it('flags a bad checksum with actionable guidance', () => {
    const last = DESTINATION.slice(-1) === 'A' ? 'B' : 'A';
    const corrupted = DESTINATION.slice(0, -1) + last;
    const inspection = inspectRecord(historicalAccount({ inflation_destination: corrupted }));
    expect(inspection.validation.status).toBe('malformed');
    expect(inspection.validation.diagnostic).toMatch(/checksum or base32/);
  });

  it('flags an address with the wrong prefix', () => {
    const inspection = inspectRecord(
      historicalAccount({ inflation_destination: 'X'.repeat(56) }),
    );
    expect(inspection.validation.status).toBe('malformed');
    expect(inspection.validation.diagnostic).toMatch(/prefix is "X"/);
  });

  it('flags an empty string and non-string values as malformed', () => {
    expect(inspectRecord(historicalAccount({ inflation_destination: '' })).validation.status).toBe(
      'malformed',
    );
    const numeric = inspectRecord(historicalAccount({ inflation_destination: 42 }));
    expect(numeric.validation.status).toBe('malformed');
    expect(numeric.validation.diagnostic).toMatch(/received number/);
    expect(numeric.originalValue).toBe('42');
  });

  it('marks muxed and contract addresses as unsupported destinations', () => {
    const muxed = StrKey.encodeMed25519PublicKey(
      Buffer.concat([Buffer.alloc(32, 7), Buffer.from([0, 0, 0, 0, 0, 0, 0, 1])]),
    );
    const muxedInspection = inspectRecord(historicalAccount({ inflation_destination: muxed }));
    expect(muxedInspection.validation.status).toBe('unsupported');
    expect(muxedInspection.validation.diagnostic).toMatch(/Muxed account/);

    const contract = StrKey.encodeContract(Buffer.alloc(32, 3));
    const contractInspection = inspectRecord(historicalAccount({ inflation_destination: contract }));
    expect(contractInspection.validation.status).toBe('unsupported');
    expect(contractInspection.validation.diagnostic).toMatch(/Contract address/);
  });

  it('redacts a secret seed and marks it unsupported', () => {
    const seed = Keypair.random().secret();
    const inspection = inspectRecord(historicalAccount({ inflation_destination: seed }));
    expect(inspection.validation.status).toBe('unsupported');
    expect(inspection.originalValue).toBe('S[REDACTED]');
    expect(JSON.stringify(inspection)).not.toContain(seed);
  });

  it('labels every result as legacy and inactive', () => {
    const cases = [
      historicalAccount(),
      modernAccount(),
      historicalAccount({ inflation_destination: 'bogus' }),
    ];
    for (const record of cases) {
      const inspection = inspectRecord(record);
      expect(inspection.legacyStatus.mechanism).toBe('inflation');
      expect(inspection.legacyStatus.active).toBe(false);
      expect(inspection.legacyStatus.explanation).toMatch(/protocol version 12/);
      expect(inspection.legacyStatus.explanation).toMatch(/does not enable inflation rewards/);
      expect(inspection.boundaries.join(' ')).toMatch(/cannot receive inflation rewards/);
    }
  });

  it('reports accountIdValid as null when the fixture has no account identifier', () => {
    const inspection = inspectRecord({ inflation_destination: DESTINATION });
    expect(inspection.accountId).toBeNull();
    expect(inspection.accountIdValid).toBeNull();
  });

  it('reports an invalid account identifier in the fixture', () => {
    const inspection = inspectRecord({ id: 'GBAD', inflation_destination: DESTINATION });
    expect(inspection.accountId).toBe('GBAD');
    expect(inspection.accountIdValid).toBe(false);
  });
});

describe('inspectInflationDestination (Horizon)', () => {
  beforeEach(() => {
    MockHorizonServer.mockReset();
  });

  it('retrieves the account through Horizon and inspects the field', async () => {
    const loadAccount = jest.fn().mockResolvedValue(historicalAccount());
    MockHorizonServer.mockImplementation(() => ({ loadAccount }));

    const inspection = await inspectInflationDestination('https://horizon.example.org/', ACCOUNT_ID);
    expect(MockHorizonServer).toHaveBeenCalledWith('https://horizon.example.org');
    expect(loadAccount).toHaveBeenCalledWith(ACCOUNT_ID);
    expect(inspection!.source).toBe('horizon');
    expect(inspection!.validation.status).toBe('valid');
  });

  it('reports absence for modern Horizon responses without the field', async () => {
    MockHorizonServer.mockImplementation(() => ({
      loadAccount: jest.fn().mockResolvedValue(modernAccount()),
    }));
    const inspection = await inspectInflationDestination('https://horizon.example.org', ACCOUNT_ID);
    expect(inspection!.validation.status).toBe('absent');
  });

  it('returns null for an invalid account ID without calling Horizon', async () => {
    const inspection = await inspectInflationDestination('https://horizon.example.org', 'GBAD');
    expect(inspection).toBeNull();
    expect(MockHorizonServer).not.toHaveBeenCalled();
  });

  it('returns null when Horizon fails', async () => {
    MockHorizonServer.mockImplementation(() => ({
      loadAccount: jest.fn().mockRejectedValue(new Error('network down')),
    }));
    const inspection = await inspectInflationDestination('https://horizon.example.org', ACCOUNT_ID);
    expect(inspection).toBeNull();
  });
});
