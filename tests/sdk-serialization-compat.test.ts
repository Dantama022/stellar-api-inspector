import fixtureSet from './fixtures/sdk-serialization/transactions.json';
import * as stellarBase from '@stellar/stellar-base';
import {
  FEATURE_SUPPORT,
  SDK_SUPPORT_MATRIX,
  checkFixture,
  loadSdk,
  runSerializationCompat,
  validateFixtureSet,
} from '../src/services/sdk-serialization-compat';
import { formatSdkSerializationCompatReport } from '../src/output/sdk-serialization-compat-report';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

describe('SDK serialization compatibility (ISSUE-402)', () => {
  describe('support matrix', () => {
    const report = runSerializationCompat(fixtureSet);

    it('loads every SDK version in the support matrix', () => {
      expect(report.sdks).toHaveLength(SDK_SUPPORT_MATRIX.length);
      for (const sdk of report.sdks) {
        expect(sdk.available).toBe(true);
        expect(sdk.version).toMatch(/^\d+\.\d+\.\d+/);
      }
    });

    it('validates fixture metadata before execution', () => {
      expect(report.fixtureErrors).toEqual([]);
      expect(report.summary.fixtures).toBe(fixtureSet.fixtures.length);
    });

    // One test per fixture × SDK so a CI failure names both.
    const cases = report.results.map((r) => [r.fixtureId, r.sdk, r] as const);
    it.each(cases)('%s round-trips on %s', (_id, _sdk, result) => {
      expect({ status: result.status, details: result.details }).toEqual(
        result.status === 'unsupported'
          ? { status: 'unsupported', details: expect.any(Array) }
          : { status: 'pass', details: [] },
      );
    });

    it('covers standard, legacy, fee-bump and Soroban envelopes and many operation types', () => {
      const envelopeTypes = new Set(fixtureSet.fixtures.map((f) => f.envelopeType));
      expect(envelopeTypes).toEqual(
        new Set(['envelopeTypeTx', 'envelopeTypeTxV0', 'envelopeTypeTxFeeBump']),
      );
      const ops = new Set(fixtureSet.fixtures.flatMap((f) => f.expected.operationTypes));
      expect(ops.size).toBeGreaterThanOrEqual(10);
    });

    it('classifies features newer than an SDK as unsupported, not as failures', () => {
      const unsupported = report.results
        .filter((r) => r.status === 'unsupported')
        .map((r) => `${r.fixtureId}@${r.sdkVersion.split('.')[0]}`)
        .sort();
      expect(unsupported).toEqual([
        'soroban-archived-entries@12',
        'soroban-archived-entries@13',
        'soroban-create-contract-v2@12',
      ]);
      expect(report.summary.mismatch).toBe(0);
      expect(report.summary['decode-error']).toBe(0);
      expect(report.ok).toBe(true);
    });
  });

  describe('regression detection', () => {
    const fixture = clone(fixtureSet.fixtures[0]) as any;
    const version = (stellarBase as any).version ?? '13.1.0';

    it('reports a controlled serialization mismatch with the differing fields', () => {
      // An SDK whose encoder drops the memo: decoding succeeds, re-encoding differs.
      const brokenSdk = {
        xdr: {
          TransactionEnvelope: {
            fromXDR: (b64: string, fmt: 'base64') => {
              const env = stellarBase.xdr.TransactionEnvelope.fromXDR(b64, fmt);
              env.v1().tx().memo(stellarBase.xdr.Memo.memoNone());
              return env;
            },
          },
        },
        TransactionBuilder: {
          fromXDR: (b64: string, passphrase: string) => {
            const env = brokenSdk.xdr.TransactionEnvelope.fromXDR(b64, 'base64');
            return stellarBase.TransactionBuilder.fromXDR(env, passphrase);
          },
        },
      };
      const result = checkFixture(fixture, brokenSdk, version);
      expect(result.status).toBe('mismatch');
      expect(result.details).toEqual(
        expect.arrayContaining([
          'raw XDR round trip changed the encoded envelope',
          'memoType: expected "text", got "none"',
          expect.stringMatching(/^hash: expected/),
        ]),
      );
    });

    it('reports a decode failure on a supported fixture as a decode error', () => {
      const corrupted = { ...fixture, xdr: fixture.xdr.slice(0, 40) };
      const result = checkFixture(corrupted, stellarBase, version);
      expect(result.status).toBe('decode-error');
      expect(result.details[0]).toMatch(/XDR|Read|range|buffer/i);
    });

    it('fails the run when any result is a mismatch', () => {
      const set = clone(fixtureSet) as any;
      set.fixtures = [set.fixtures[0]];
      set.fixtures[0].expected.fee = '999';
      const report = runSerializationCompat(set);
      expect(report.ok).toBe(false);
      expect(report.summary.mismatch).toBe(SDK_SUPPORT_MATRIX.length);
      expect(report.results[0].details).toEqual(['fee: expected "999", got "100"']);
    });
  });

  describe('fixture validation', () => {
    it('rejects malformed fixtures and executes only the valid ones', () => {
      const set = clone(fixtureSet) as any;
      set.fixtures = [
        set.fixtures[0],
        { ...set.fixtures[1], id: set.fixtures[0].id },
        { ...set.fixtures[2], features: ['time-travel'] },
        { ...set.fixtures[3], envelopeType: 'envelopeTypeTxV2' },
        { id: 'empty' },
      ];
      const { fixtures, errors } = validateFixtureSet(set);
      expect(fixtures.map((f) => f.id)).toEqual([set.fixtures[0].id]);
      expect(errors).toHaveLength(4);
      expect(errors.join('\n')).toMatch(/duplicate id/);
      expect(errors.join('\n')).toMatch(/unknown feature "time-travel"/);
      expect(errors.join('\n')).toMatch(/envelopeType must be one of/);
      expect(errors.join('\n')).toMatch(/Fixture empty: .*missing xdr/);

      const report = runSerializationCompat(set);
      expect(report.ok).toBe(false);
      expect(report.summary.fixtures).toBe(1);
    });

    it('rejects unknown schema versions and non-object input', () => {
      expect(validateFixtureSet({ schemaVersion: '9.9.9', fixtures: [] }).errors[0]).toMatch(
        /Unsupported schemaVersion/,
      );
      expect(validateFixtureSet(null).errors[0]).toMatch(/"fixtures" array/);
    });

    it('declares every fixture feature in the feature table', () => {
      for (const f of fixtureSet.fixtures) {
        for (const feature of f.features ?? []) expect(FEATURE_SUPPORT[feature]).toBeDefined();
      }
    });
  });

  describe('output', () => {
    it('reports unavailable SDKs without failing', () => {
      const missing = loadSdk({ id: 'missing', module: 'stellar-base-does-not-exist' });
      expect(missing.status.available).toBe(false);
      const report = runSerializationCompat(fixtureSet, [
        { id: 'missing', module: 'stellar-base-does-not-exist' },
        { id: 'installed', module: '@stellar/stellar-base' },
      ]);
      expect(report.sdks[0].available).toBe(false);
      expect(report.results.every((r) => r.sdk === 'installed')).toBe(true);
    });

    it('produces JSON for CI and a matching terminal summary', () => {
      const report = runSerializationCompat(fixtureSet);
      const json = JSON.parse(JSON.stringify({ ok: true, data: report }));
      expect(json.data.summary).toEqual(report.summary);
      expect(Object.keys(json.data.results[0]).sort()).toEqual([
        'details',
        'fixtureId',
        'sdk',
        'sdkVersion',
        'status',
      ]);
      const text = formatSdkSerializationCompatReport(report);
      expect(text).toContain(`${report.summary.pass} pass`);
      expect(text).toContain('UNSUPPORTED soroban-archived-entries');
    });
  });
});
