import { Keypair, Networks } from '@stellar/stellar-sdk';
import {
  PaymentScenarioConfig,
  checkScenariosOnNetwork,
  generatePaymentScenarios,
  validatePaymentLocally,
  validateScenarioConfig,
  validateScenarioFixture,
} from '../src/services/payment-scenario-generator';

const key = (n: number) => Keypair.fromRawEd25519Seed(Buffer.alloc(32, n)).publicKey();
const SOURCE = key(1);
const DEST = key(2);
const OTHER_DEST = key(4);
const ISSUER = key(3);

const baseConfig = (overrides: Partial<PaymentScenarioConfig> = {}): PaymentScenarioConfig => ({
  seed: 42,
  count: 4,
  sources: [SOURCE],
  destinations: [DEST, OTHER_DEST],
  assets: ['native'],
  ...overrides,
});

const byRule = (fixture: ReturnType<typeof generatePaymentScenarios>, rule: string) =>
  fixture.scenarios.filter((s) => s.rule === rule);

describe('payment scenario generator (ISSUE-403)', () => {
  describe('native XLM scenarios', () => {
    const fixture = generatePaymentScenarios(baseConfig());

    it('generates the configured number of valid native payments', () => {
      const valid = byRule(fixture, 'payment-native');
      expect(valid).toHaveLength(4);
      for (const s of valid) {
        expect(s.category).toBe('valid');
        expect(s.payment.asset).toEqual({ type: 'native' });
        expect(s.local).toEqual({ valid: true });
        expect(s.expected).toEqual({ outcome: 'success', basis: 'configured-expectation' });
        expect([DEST, OTHER_DEST]).toContain(s.payment.destination);
        expect(Number(s.payment.amount)).toBeGreaterThanOrEqual(1);
        expect(Number(s.payment.amount)).toBeLessThanOrEqual(1000);
      }
    });

    it('produces valid, boundary and invalid categories that are distinguishable', () => {
      expect(fixture.summary.valid).toBeGreaterThan(0);
      expect(fixture.summary.boundary).toBeGreaterThan(0);
      expect(fixture.summary.invalid).toBeGreaterThan(0);
      expect(fixture.summary.total).toBe(fixture.scenarios.length);
    });

    it('covers amount and memo boundaries', () => {
      const amounts = Object.fromEntries(fixture.scenarios.map((s) => [s.rule, s.payment.amount]));
      expect(amounts['native-min-amount']).toBe('0.0000001');
      expect(amounts['native-max-amount']).toBe('922337203685.4775807');
      const memo = (rule: string) => byRule(fixture, rule)[0].payment.memo;
      expect(Buffer.byteLength(memo('memo-text-max-length').value as string)).toBe(28);
      expect(memo('memo-id-max').value).toBe('18446744073709551615');
      expect(memo('memo-hash-32-bytes').value).toHaveLength(64);
      for (const rule of [
        'native-min-amount',
        'memo-text-max-length',
        'memo-id-max',
        'memo-hash-32-bytes',
      ]) {
        expect(byRule(fixture, rule)[0].local.valid).toBe(true);
      }
    });

    it('rejects invalid inputs locally and gives them no network expectation', () => {
      const invalidRules = [
        'zero-amount',
        'negative-amount',
        'excess-precision',
        'amount-overflow',
        'malformed-destination',
        'missing-destination',
        'memo-text-too-long',
        'memo-id-overflow',
        'asset-code-too-long',
      ];
      for (const rule of invalidRules) {
        const [scenario] = byRule(fixture, rule);
        expect(scenario).toBeDefined();
        expect(scenario.category).toBe('invalid');
        expect(scenario.local.valid).toBe(false);
        expect(scenario.local.error).toBeTruthy();
        expect(scenario.expected).toBeNull();
      }
    });

    it('uses the configured memo types', () => {
      const textOnly = generatePaymentScenarios(baseConfig({ memoTypes: ['text'], count: 10 }));
      for (const s of byRule(textOnly, 'payment-native')) expect(s.payment.memo.type).toBe('text');
      expect(byRule(textOnly, 'memo-id-max')).toHaveLength(0);
    });
  });

  describe('issued-asset scenarios', () => {
    const fixture = generatePaymentScenarios(
      baseConfig({
        assets: [
          { code: 'USDC', issuer: ISSUER, limit: '500' },
          { code: 'EURT', issuer: ISSUER, trustline: 'missing' },
          { code: 'GBPT', issuer: ISSUER, trustline: 'unauthorized' },
        ],
      }),
    );

    it('expects success when the destination trustline is present', () => {
      const [s] = byRule(fixture, 'payment-issued-usdc-trustline-present');
      expect(s.category).toBe('valid');
      expect(s.payment.asset).toEqual({ type: 'issued', code: 'USDC', issuer: ISSUER });
      expect(s.expected).toMatchObject({ outcome: 'success' });
      expect(s.assumptions).toContain('destination trustline for USDC is present and authorized');
    });

    it('expects trustline failures for missing and unauthorized trustlines', () => {
      expect(byRule(fixture, 'payment-issued-eurt-trustline-missing')[0]).toMatchObject({
        category: 'invalid',
        local: { valid: true },
        expected: { outcome: 'failure', resultCode: 'op_no_trust' },
      });
      expect(
        byRule(fixture, 'payment-issued-gbpt-trustline-unauthorized')[0].expected,
      ).toMatchObject({
        outcome: 'failure',
        resultCode: 'op_not_authorized',
      });
      // Trustline is checked before the source balance.
      expect(byRule(fixture, 'issued-eurt-max-amount')[0].expected?.resultCode).toBe('op_no_trust');
    });

    it('generates trustline limit boundaries', () => {
      expect(byRule(fixture, 'issued-usdc-at-trustline-limit')[0].payment.amount).toBe(
        '500.0000000',
      );
      const above = byRule(fixture, 'issued-usdc-above-trustline-limit')[0];
      expect(above.payment.amount).toBe('500.0000001');
      expect(above.expected).toMatchObject({ outcome: 'failure', resultCode: 'op_line_full' });
    });
  });

  describe('reproducibility and configuration', () => {
    it('produces identical fixtures for identical configuration and seed', () => {
      const a = generatePaymentScenarios(baseConfig({ seed: 'release-1' }));
      const b = generatePaymentScenarios(baseConfig({ seed: 'release-1' }));
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      const c = generatePaymentScenarios(baseConfig({ seed: 'release-2' }));
      expect(c.configHash).not.toBe(a.configHash);
      expect(JSON.stringify(c.scenarios)).not.toBe(JSON.stringify(a.scenarios));
    });

    it('honours category filters and expectation overrides', () => {
      const fixture = generatePaymentScenarios(
        baseConfig({
          categories: ['boundary'],
          expectations: { 'native-min-amount': { outcome: 'failure', resultCode: 'op_custom' } },
        }),
      );
      expect(fixture.scenarios.every((s) => s.category === 'boundary')).toBe(true);
      expect(byRule(fixture, 'native-min-amount')[0].expected).toEqual({
        outcome: 'failure',
        resultCode: 'op_custom',
        basis: 'configured-expectation',
      });
    });

    it('reports malformed and unsupported configuration', () => {
      const errors = validateScenarioConfig({
        count: 0,
        sources: ['not-a-key'],
        destinations: [],
        assets: [{ code: 'TOOLONGASSETCODE', issuer: 'x', trustline: 'maybe' }],
        memoTypes: ['emoji'],
        categories: ['flaky'],
        amount: { min: '10', max: '1' },
        expectations: { x: { outcome: 'maybe' } },
      });
      const text = errors.join('\n');
      for (const fragment of [
        'seed is required',
        'count must be',
        'sources[0]',
        'destinations must be',
        'code must be',
        'issuer must be',
        'trustline must be',
        'Unsupported memo type "emoji"',
        'Unsupported category "flaky"',
        'amount.min must not exceed',
        'expectations.x.outcome',
      ]) {
        expect(text).toContain(fragment);
      }
      expect(() => generatePaymentScenarios({} as PaymentScenarioConfig)).toThrow(
        /Invalid scenario configuration/,
      );
      expect(validateScenarioConfig(baseConfig())).toEqual([]);
    });
  });

  describe('fixture schema', () => {
    const fixture = generatePaymentScenarios(
      baseConfig({ assets: ['native', { code: 'USDC', issuer: ISSUER, limit: '10' }] }),
    );

    it('validates generated fixtures, including after a JSON round trip', () => {
      expect(validateScenarioFixture(fixture)).toEqual([]);
      expect(validateScenarioFixture(JSON.parse(JSON.stringify(fixture)))).toEqual([]);
    });

    it('rejects fixtures that break the schema', () => {
      const broken = JSON.parse(JSON.stringify(fixture));
      broken.scenarios[1].id = broken.scenarios[0].id;
      broken.scenarios[2].category = 'flaky';
      broken.scenarios[3].expected = null;
      broken.schemaVersion = '0.1';
      const errors = validateScenarioFixture(broken).join('\n');
      expect(errors).toMatch(/schemaVersion/);
      expect(errors).toMatch(/scenarios\[1\]\.id must be a unique string/);
      expect(errors).toMatch(/scenarios\[2\]\.category is invalid/);
      expect(errors).toMatch(/scenarios\[3\]\.expected must be a configured expectation/);
    });

    it('builds every locally valid scenario with the SDK', () => {
      for (const s of fixture.scenarios.filter((x) => x.local.valid)) {
        expect(validatePaymentLocally(s.payment)).toEqual({ valid: true });
      }
    });
  });

  describe('optional network check', () => {
    const fixture = generatePaymentScenarios(
      baseConfig({ count: 1, assets: [{ code: 'USDC', issuer: ISSUER }], categories: ['valid'] }),
    );
    const accounts: Record<string, any> = {
      [DEST]: { balances: [{ asset_code: 'USDC', asset_issuer: ISSUER, is_authorized: true }] },
    };
    const fetchFn = jest.fn(async (url: string) => {
      const account = accounts[url.split('/accounts/')[1]];
      return { ok: !!account, status: account ? 200 : 404, json: async () => account } as Response;
    }) as unknown as jest.Mock & typeof fetch;

    it('records observed ledger state separately from configured expectations', async () => {
      const observations = await checkScenariosOnNetwork(fixture, {
        horizonUrl: 'https://horizon-testnet.stellar.org',
        fetchFn,
      });
      expect(observations).toHaveLength(fixture.scenarios.length);
      for (const o of observations) {
        expect(o.basis).toBe('observed-ledger-state');
        const scenario = fixture.scenarios.find((s) => s.id === o.scenarioId)!;
        const holds = scenario.payment.destination === DEST;
        expect(o).toMatchObject({ destinationExists: holds, assumptionsHold: holds });
      }
      // Only read-only GET requests to the accounts endpoint are made.
      for (const [url, init] of fetchFn.mock.calls) {
        expect(url).toMatch(/^https:\/\/horizon-testnet\.stellar\.org\/accounts\/G[A-Z0-9]{55}$/);
        expect(init).toBeUndefined();
      }
    });

    it('refuses the public network', async () => {
      await expect(
        checkScenariosOnNetwork(fixture, { horizonUrl: 'https://horizon.stellar.org', fetchFn }),
      ).rejects.toThrow(/public network/);
      await expect(
        checkScenariosOnNetwork(fixture, {
          horizonUrl: 'https://my-node.example',
          networkPassphrase: Networks.PUBLIC,
          fetchFn,
        }),
      ).rejects.toThrow(/public network/);
    });

    it('makes no network calls during generation', () => {
      const spy = jest.spyOn(global, 'fetch');
      generatePaymentScenarios(
        baseConfig({ assets: ['native', { code: 'USDC', issuer: ISSUER }] }),
      );
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });
  });
});
