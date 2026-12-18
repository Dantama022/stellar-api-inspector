import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import {
  RecoveryReadinessAssessmentService,
  RecoveryPolicy,
  RecoveryReadinessReport,
  RecoveryReadinessStatus,
  RecoveryFindingSeverity,
  RecoveryEvidenceSource,
  RecoveryServiceConfig,
  RecoveryReadinessOptions,
  formatRecoveryReadinessReport,
  formatRecoveryReadinessReportJson,
} from './recovery-readiness-assessment';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const ACCOUNT_ID = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

interface MockSigner {
  key: string;
  weight: number;
  type: string;
}

interface MockAccountResponse {
  id: string;
  account_id: string;
  thresholds: {
    low_threshold: number;
    med_threshold: number;
    high_threshold: number;
  };
  signers: MockSigner[];
  flags?: Record<string, boolean>;
}

function buildAccount(overrides: Partial<MockAccountResponse> = {}): MockAccountResponse {
  return {
    id: ACCOUNT_ID,
    account_id: ACCOUNT_ID,
    thresholds: {
      low_threshold: 1,
      med_threshold: 2,
      high_threshold: 2,
    },
    signers: [
      { key: ACCOUNT_ID, weight: 1, type: 'ed25519_public_key' },
      { key: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', weight: 1, type: 'ed25519_public_key' },
    ],
    flags: {},
    ...overrides,
  };
}

function createMockHorizon(account: MockAccountResponse | Error | null) {
  return {
    loadAccount: jest.fn(async () => {
      if (account instanceof Error) {
        throw account;
      }
      if (account === null) {
        throw new Error('Account not found');
      }
      return account;
    }),
  } as any;
}

function createMockSep30(overrides: Record<string, any> = {}) {
  return {
    getRecoveryInfo: jest.fn(async () => overrides.recoveryInfo ?? null),
    getAccountInfo: jest.fn(async () => overrides.accountInfo ?? null),
    ...overrides,
  } as any;
}

const basePolicy: RecoveryPolicy = {
  name: 'standard-recovery',
  requiredThreshold: 'high',
  minimumTotalWeight: 2,
  minimumDistinctParticipants: 2,
  requireRecoveryService: false,
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('RecoveryReadinessAssessmentService', () => {
  let service: RecoveryReadinessAssessmentService;

  beforeEach(() => {
    service = new RecoveryReadinessAssessmentService();
  });

  describe('sufficient signer weights', () => {
    it('reports ready when signer weights satisfy the recovery policy', async () => {
      const horizon = createMockHorizon(buildAccount());
      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      expect(report).toBeDefined();
      expect(report.accountId).toBe(ACCOUNT_ID);
      expect(report.status).toBe(RecoveryReadinessStatus.READY);
      expect(report.policy.name).toBe('standard-recovery');
      expect(report.findings.filter((f) => f.severity === RecoveryFindingSeverity.ERROR)).toHaveLength(0);
    });

    it('evaluates the correct threshold level from the policy', async () => {
      const account = buildAccount({
        thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 3 },
        signers: [
          { key: ACCOUNT_ID, weight: 1, type: 'ed25519_public_key' },
          { key: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', weight: 1, type: 'ed25519_public_key' },
          { key: 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', weight: 1, type: 'ed25519_public_key' },
        ],
      });
      const horizon = createMockHorizon(account);

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: { ...basePolicy, requiredThreshold: 'high', minimumTotalWeight: 3 },
        horizon,
      });

      expect(report.thresholds.high).toBe(3);
      expect(report.status).toBe(RecoveryReadinessStatus.READY);
    });

    it('marks requirements as satisfied in the report', async () => {
      const horizon = createMockHorizon(buildAccount());
      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      const satisfied = report.requirements.filter((r) => r.satisfied);
      expect(satisfied.length).toBeGreaterThan(0);
      expect(satisfied.some((r) => r.id === 'minimum-total-weight')).toBe(true);
    });
  });

  describe('insufficient signer weights', () => {
    it('reports not ready when total signer weight is below policy minimum', async () => {
      const account = buildAccount({
        thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 },
        signers: [{ key: ACCOUNT_ID, weight: 1, type: 'ed25519_public_key' }],
      });
      const horizon = createMockHorizon(account);

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      expect(report.status).toBe(RecoveryReadinessStatus.NOT_READY);
      const weightFinding = report.findings.find((f) => f.code === 'INSUFFICIENT_SIGNER_WEIGHT');
      expect(weightFinding).toBeDefined();
      expect(weightFinding!.severity).toBe(RecoveryFindingSeverity.ERROR);
    });

    it('reports not ready when threshold cannot be met by available signers', async () => {
      const account = buildAccount({
        thresholds: { low_threshold: 1, med_threshold: 5, high_threshold: 5 },
        signers: [
          { key: ACCOUNT_ID, weight: 1, type: 'ed25519_public_key' },
          { key: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', weight: 1, type: 'ed25519_public_key' },
        ],
      });
      const horizon = createMockHorizon(account);

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: { ...basePolicy, requiredThreshold: 'high', minimumTotalWeight: 5 },
        horizon,
      });

      expect(report.status).toBe(RecoveryReadinessStatus.NOT_READY);
      expect(report.findings.some((f) => f.code === 'INSUFFICIENT_SIGNER_WEIGHT')).toBe(true);
    });

    it('reports violated requirements explicitly', async () => {
      const account = buildAccount({
        signers: [{ key: ACCOUNT_ID, weight: 1, type: 'ed25519_public_key' }],
      });
      const horizon = createMockHorizon(account);

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      const violated = report.requirements.filter((r) => !r.satisfied);
      expect(violated.length).toBeGreaterThan(0);
      expect(violated.some((r) => r.id === 'minimum-total-weight')).toBe(true);
    });
  });

  describe('single-participant dependencies', () => {
    it('highlights when recovery depends on a single signer', async () => {
      const account = buildAccount({
        thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 },
        signers: [{ key: ACCOUNT_ID, weight: 1, type: 'ed25519_public_key' }],
      });
      const horizon = createMockHorizon(account);

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: { ...basePolicy, minimumDistinctParticipants: 2 },
        horizon,
      });

      const single = report.findings.find((f) => f.code === 'SINGLE_PARTICIPANT_DEPENDENCY');
      expect(single).toBeDefined();
      expect(single!.severity).toBe(RecoveryFindingSeverity.WARNING);
      expect(report.status).not.toBe(RecoveryReadinessStatus.READY);
    });

    it('does not flag single-participant dependency when multiple signers exist', async () => {
      const horizon = createMockHorizon(buildAccount());
      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      expect(report.findings.some((f) => f.code === 'SINGLE_PARTICIPANT_DEPENDENCY')).toBe(false);
    });

    it('flags when a single signer alone meets the threshold', async () => {
      const account = buildAccount({
        thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 },
        signers: [
          { key: ACCOUNT_ID, weight: 2, type: 'ed25519_public_key' },
          { key: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', weight: 1, type: 'ed25519_public_key' },
        ],
      });
      const horizon = createMockHorizon(account);

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      expect(report.findings.some((f) => f.code === 'SINGLE_PARTICIPANT_DEPENDENCY')).toBe(true);
    });
  });

  describe('missing policy requirements', () => {
    it('reports missing recovery policy as an error', async () => {
      const horizon = createMockHorizon(buildAccount());

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: undefined as unknown as RecoveryPolicy,
        horizon,
      });

      expect(report.status).toBe(RecoveryReadinessStatus.INCONCLUSIVE);
      expect(report.findings.some((f) => f.code === 'MISSING_RECOVERY_POLICY')).toBe(true);
    });

    it('reports missing required threshold configuration', async () => {
      const horizon = createMockHorizon(buildAccount());
      const incompletePolicy = {
        name: 'incomplete',
        minimumTotalWeight: 2,
      } as unknown as RecoveryPolicy;

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: incompletePolicy,
        horizon,
      });

      expect(report.findings.some((f) => f.code === 'INCOMPLETE_RECOVERY_POLICY')).toBe(true);
      expect(report.status).not.toBe(RecoveryReadinessStatus.READY);
    });

    it('reports missing distinct participant requirement', async () => {
      const horizon = createMockHorizon(buildAccount());
      const policy = {
        name: 'no-participants',
        requiredThreshold: 'high',
        minimumTotalWeight: 2,
      } as unknown as RecoveryPolicy;

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy,
        horizon,
      });

      expect(report.findings.some((f) => f.code === 'INCOMPLETE_RECOVERY_POLICY')).toBe(true);
    });
  });

  describe('optional external recovery-service information', () => {
    it('distinguishes externally supplied recovery information from ledger data', async () => {
      const horizon = createMockHorizon(buildAccount());
      const sep30 = createMockSep30({
        recoveryInfo: {
          account: ACCOUNT_ID,
          identities: [{ role: 'recovery', authMethods: ['sep30'] }],
        },
      });
      const recoveryService: RecoveryServiceConfig = {
        endpoint: 'https://recovery.example.com',
        serviceName: 'Example Recovery Service',
        sep30Client: sep30,
      };

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: { ...basePolicy, requireRecoveryService: true },
        horizon,
        recoveryService,
      });

      const externalEvidence = report.evidence.filter(
        (e) => e.source === RecoveryEvidenceSource.EXTERNAL_RECOVERY_SERVICE
      );
      const ledgerEvidence = report.evidence.filter(
        (e) => e.source === RecoveryEvidenceSource.LEDGER
      );

      expect(externalEvidence.length).toBeGreaterThan(0);
      expect(ledgerEvidence.length).toBeGreaterThan(0);
      expect(report.recoveryService).toBeDefined();
      expect(report.recoveryService!.configured).toBe(true);
    });

    it('reports missing recovery service when policy requires it', async () => {
      const horizon = createMockHorizon(buildAccount());

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: { ...basePolicy, requireRecoveryService: true },
        horizon,
      });

      expect(report.findings.some((f) => f.code === 'MISSING_RECOVERY_SERVICE')).toBe(true);
      expect(report.status).not.toBe(RecoveryReadinessStatus.READY);
    });

    it('does not require recovery service when policy does not require it', async () => {
      const horizon = createMockHorizon(buildAccount());

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: { ...basePolicy, requireRecoveryService: false },
        horizon,
      });

      expect(report.findings.some((f) => f.code === 'MISSING_RECOVERY_SERVICE')).toBe(false);
    });

    it('reuses SEP-30 inspection capabilities when available', async () => {
      const horizon = createMockHorizon(buildAccount());
      const sep30 = createMockSep30({
        recoveryInfo: {
          account: ACCOUNT_ID,
          identities: [{ role: 'recovery', authMethods: ['sep30'] }],
        },
      });

      await service.assess({
        accountId: ACCOUNT_ID,
        policy: { ...basePolicy, requireRecoveryService: true },
        horizon,
        recoveryService: {
          endpoint: 'https://recovery.example.com',
          serviceName: 'Example Recovery Service',
          sep30Client: sep30,
        },
      });

      expect(sep30.getRecoveryInfo).toHaveBeenCalled();
    });
  });

  describe('unavailable Horizon and recovery-service data', () => {
    it('produces an inconclusive finding when Horizon is unavailable', async () => {
      const horizon = createMockHorizon(new Error('Horizon unavailable'));

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      expect(report.status).toBe(RecoveryReadinessStatus.INCONCLUSIVE);
      expect(report.findings.some((f) => f.code === 'HORIZON_UNAVAILABLE')).toBe(true);
      expect(report.findings.some((f) => f.severity === RecoveryFindingSeverity.ERROR)).toBe(true);
    });

    it('does not report a pass when account data is unavailable', async () => {
      const horizon = createMockHorizon(null);

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      expect(report.status).toBe(RecoveryReadinessStatus.INCONCLUSIVE);
      expect(report.status).not.toBe(RecoveryReadinessStatus.READY);
    });

    it('produces an inconclusive finding when recovery service data is unavailable', async () => {
      const horizon = createMockHorizon(buildAccount());
      const sep30 = createMockSep30({
        getRecoveryInfo: jest.fn(async () => {
          throw new Error('Recovery service unreachable');
        }),
      });

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: { ...basePolicy, requireRecoveryService: true },
        horizon,
        recoveryService: {
          endpoint: 'https://recovery.example.com',
          serviceName: 'Example Recovery Service',
          sep30Client: sep30,
        },
      });

      expect(report.findings.some((f) => f.code === 'RECOVERY_SERVICE_UNAVAILABLE')).toBe(true);
      expect(report.status).not.toBe(RecoveryReadinessStatus.READY);
    });

    it('records unavailable evidence explicitly', async () => {
      const horizon = createMockHorizon(new Error('timeout'));

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      const unavailable = report.evidence.filter((e) => e.available === false);
      expect(unavailable.length).toBeGreaterThan(0);
    });
  });

  describe('multiple recovery policy configurations', () => {
    it('evaluates a low-threshold policy', async () => {
      const horizon = createMockHorizon(buildAccount());
      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: {
          name: 'low-threshold',
          requiredThreshold: 'low',
          minimumTotalWeight: 1,
          minimumDistinctParticipants: 1,
          requireRecoveryService: false,
        },
        horizon,
      });

      expect(report.policy.requiredThreshold).toBe('low');
      expect(report.status).toBe(RecoveryReadinessStatus.READY);
    });

    it('evaluates a medium-threshold policy', async () => {
      const horizon = createMockHorizon(buildAccount());
      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: {
          name: 'medium-threshold',
          requiredThreshold: 'med',
          minimumTotalWeight: 2,
          minimumDistinctParticipants: 2,
          requireRecoveryService: false,
        },
        horizon,
      });

      expect(report.policy.requiredThreshold).toBe('med');
      expect(report.status).toBe(RecoveryReadinessStatus.READY);
    });

    it('evaluates a high-threshold policy with recovery service', async () => {
      const horizon = createMockHorizon(buildAccount());
      const sep30 = createMockSep30({
        recoveryInfo: {
          account: ACCOUNT_ID,
          identities: [{ role: 'recovery', authMethods: ['sep30'] }],
        },
      });

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: {
          name: 'high-threshold-with-service',
          requiredThreshold: 'high',
          minimumTotalWeight: 2,
          minimumDistinctParticipants: 2,
          requireRecoveryService: true,
        },
        horizon,
        recoveryService: {
          endpoint: 'https://recovery.example.com',
          serviceName: 'Example Recovery Service',
          sep30Client: sep30,
        },
      });

      expect(report.policy.name).toBe('high-threshold-with-service');
      expect(report.status).toBe(RecoveryReadinessStatus.READY);
    });

    it('produces different outcomes for different policies on the same account', async () => {
      const account = buildAccount({
        thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 4 },
        signers: [
          { key: ACCOUNT_ID, weight: 1, type: 'ed25519_public_key' },
          { key: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', weight: 1, type: 'ed25519_public_key' },
        ],
      });
      const horizon = createMockHorizon(account);

      const lenient = await service.assess({
        accountId: ACCOUNT_ID,
        policy: {
          name: 'lenient',
          requiredThreshold: 'med',
          minimumTotalWeight: 2,
          minimumDistinctParticipants: 2,
          requireRecoveryService: false,
        },
        horizon,
      });

      const strict = await service.assess({
        accountId: ACCOUNT_ID,
        policy: {
          name: 'strict',
          requiredThreshold: 'high',
          minimumTotalWeight: 4,
          minimumDistinctParticipants: 2,
          requireRecoveryService: false,
        },
        horizon,
      });

      expect(lenient.status).toBe(RecoveryReadinessStatus.READY);
      expect(strict.status).toBe(RecoveryReadinessStatus.NOT_READY);
    });
  });

  describe('unsupported recovery mechanisms', () => {
    it('reports unsupported recovery mechanism when policy specifies one', async () => {
      const horizon = createMockHorizon(buildAccount());
      const policy = {
        ...basePolicy,
        recoveryMechanism: 'unsupported-mechanism',
      } as unknown as RecoveryPolicy;

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy,
        horizon,
      });

      expect(report.findings.some((f) => f.code === 'UNSUPPORTED_RECOVERY_MECHANISM')).toBe(true);
      expect(report.status).not.toBe(RecoveryReadinessStatus.READY);
    });

    it('marks unsupported mechanisms as inconclusive rather than ready', async () => {
      const horizon = createMockHorizon(buildAccount());
      const policy = {
        ...basePolicy,
        recoveryMechanism: 'hardware-wallet-only',
      } as unknown as RecoveryPolicy;

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy,
        horizon,
      });

      expect(report.status).toBe(RecoveryReadinessStatus.INCONCLUSIVE);
    });

    it('supports known recovery mechanisms without unsupported findings', async () => {
      const horizon = createMockHorizon(buildAccount());
      const policy = {
        ...basePolicy,
        recoveryMechanism: 'multisig',
      } as unknown as RecoveryPolicy;

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy,
        horizon,
      });

      expect(report.findings.some((f) => f.code === 'UNSUPPORTED_RECOVERY_MECHANISM')).toBe(false);
    });
  });

  describe('JSON and human-readable report generation', () => {
    it('generates a valid JSON report', async () => {
      const horizon = createMockHorizon(buildAccount());
      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      const json = formatRecoveryReadinessReportJson(report);
      const parsed = JSON.parse(json) as RecoveryReadinessReport;

      expect(parsed.accountId).toBe(ACCOUNT_ID);
      expect(parsed.status).toBe(report.status);
      expect(parsed.policy.name).toBe(basePolicy.name);
      expect(Array.isArray(parsed.findings)).toBe(true);
      expect(Array.isArray(parsed.requirements)).toBe(true);
      expect(Array.isArray(parsed.evidence)).toBe(true);
    });

    it('generates a human-readable report with key sections', async () => {
      const horizon = createMockHorizon(buildAccount());
      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      const text = formatRecoveryReadinessReport(report);

      expect(typeof text).toBe('string');
      expect(text).toContain(ACCOUNT_ID);
      expect(text).toContain(basePolicy.name);
      expect(text.toLowerCase()).toContain('recovery readiness');
    });

    it('includes findings in the human-readable report', async () => {
      const account = buildAccount({
        signers: [{ key: ACCOUNT_ID, weight: 1, type: 'ed25519_public_key' }],
      });
      const horizon = createMockHorizon(account);
      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      const text = formatRecoveryReadinessReport(report);

      expect(text).toContain('INSUFFICIENT_SIGNER_WEIGHT');
    });

    it('includes a disclaimer that recovery success is not guaranteed', async () => {
      const horizon = createMockHorizon(buildAccount());
      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      const text = formatRecoveryReadinessReport(report);
      expect(text.toLowerCase()).toMatch(/not guarantee|does not guarantee|no guarantee/);
    });

    it('includes a disclaimer in the JSON report', async () => {
      const horizon = createMockHorizon(buildAccount());
      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      const parsed = JSON.parse(formatRecoveryReadinessReportJson(report)) as RecoveryReadinessReport;
      expect(parsed.disclaimer).toBeDefined();
      expect(parsed.disclaimer.toLowerCase()).toMatch(/not guarantee|does not guarantee|no guarantee/);
    });
  });

  describe('read-only guarantees', () => {
    it('only performs read operations against Horizon', async () => {
      const horizon = createMockHorizon(buildAccount());
      await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      expect(horizon.loadAccount).toHaveBeenCalledTimes(1);
      const methodNames = Object.keys(horizon).filter(
        (k) => typeof horizon[k] === 'function'
      );
      expect(methodNames).toEqual(['loadAccount']);
    });

    it('does not invoke any signer-modifying operations', async () => {
      const horizon = createMockHorizon(buildAccount());
      const sep30 = createMockSep30({
        recoveryInfo: {
          account: ACCOUNT_ID,
          identities: [{ role: 'recovery', authMethods: ['sep30'] }],
        },
      });

      await service.assess({
        accountId: ACCOUNT_ID,
        policy: { ...basePolicy, requireRecoveryService: true },
        horizon,
        recoveryService: {
          endpoint: 'https://recovery.example.com',
          serviceName: 'Example Recovery Service',
          sep30Client: sep30,
        },
      });

      const forbidden = [
        'setOptions',
        'addSigner',
        'removeSigner',
        'submitTransaction',
        'initiateRecovery',
        'startRecovery',
        'submitRecovery',
      ];
      for (const name of forbidden) {
        expect((horizon as any)[name]).toBeUndefined();
        expect((sep30 as any)[name]).toBeUndefined();
      }
    });

    it('does not mutate the supplied policy object', async () => {
      const horizon = createMockHorizon(buildAccount());
      const policy: RecoveryPolicy = { ...basePolicy };
      const snapshot = JSON.stringify(policy);

      await service.assess({
        accountId: ACCOUNT_ID,
        policy,
        horizon,
      });

      expect(JSON.stringify(policy)).toBe(snapshot);
    });

    it('does not mutate the supplied recovery service configuration', async () => {
      const horizon = createMockHorizon(buildAccount());
      const sep30 = createMockSep30({
        recoveryInfo: {
          account: ACCOUNT_ID,
          identities: [{ role: 'recovery', authMethods: ['sep30'] }],
        },
      });
      const recoveryService: RecoveryServiceConfig = {
        endpoint: 'https://recovery.example.com',
        serviceName: 'Example Recovery Service',
        sep30Client: sep30,
      };
      const snapshot = JSON.stringify({
        endpoint: recoveryService.endpoint,
        serviceName: recoveryService.serviceName,
      });

      await service.assess({
        accountId: ACCOUNT_ID,
        policy: { ...basePolicy, requireRecoveryService: true },
        horizon,
        recoveryService,
      });

      expect(
        JSON.stringify({
          endpoint: recoveryService.endpoint,
          serviceName: recoveryService.serviceName,
        })
      ).toBe(snapshot);
    });

    it('does not mutate the account response returned by Horizon', async () => {
      const account = buildAccount();
      const snapshot = JSON.stringify(account);
      const horizon = createMockHorizon(account);

      await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      expect(JSON.stringify(account)).toBe(snapshot);
    });
  });

  describe('assessment options and defaults', () => {
    it('accepts assessment options without throwing', async () => {
      const horizon = createMockHorizon(buildAccount());
      const options: RecoveryReadinessOptions = {
        includeEvidence: true,
        includeRecommendations: true,
      };

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
        options,
      });

      expect(report).toBeDefined();
      expect(report.accountId).toBe(ACCOUNT_ID);
    });

    it('produces a readiness summary with actionable findings', async () => {
      const account = buildAccount({
        signers: [{ key: ACCOUNT_ID, weight: 1, type: 'ed25519_public_key' }],
      });
      const horizon = createMockHorizon(account);

      const report = await service.assess({
        accountId: ACCOUNT_ID,
        policy: basePolicy,
        horizon,
      });

      expect(report.summary).toBeDefined();
      expect(typeof report.summary).toBe('string');
      expect(report.summary.length).toBeGreaterThan(0);
      expect(report.findings.length).toBeGreaterThan(0);
      expect(report.findings.every((f) => typeof f.recommendation === 'string' || f.recommendation === undefined)).toBe(true);
    });
  });
});