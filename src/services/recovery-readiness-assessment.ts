import { Horizon } from '@stellar/stellar-sdk';
import { Logger } from '../utils/logger';

/**
 * Recovery Readiness Assessment (ISSUE-377)
 *
 * A strictly read-only diagnostic that evaluates whether a Stellar account's
 * signer configuration (and, optionally, developer-supplied recovery-service
 * configuration) satisfies a developer-defined recovery policy.
 *
 * IMPORTANT LIMITATIONS:
 *  - This service never modifies account state and never initiates recovery.
 *  - A "ready" result does NOT guarantee that an actual recovery operation
 *    will succeed. It only reports whether the observed configuration
 *    satisfies the supplied policy.
 *  - Evidence is tagged as `ledger-confirmed`, `external`, or `unavailable`.
 *    Missing evidence produces `inconclusive` findings, never passes.
 */

export type EvidenceSource = 'ledger-confirmed' | 'external' | 'unavailable';

export type FindingSeverity = 'info' | 'warning' | 'error';

export type FindingStatus = 'satisfied' | 'violated' | 'inconclusive' | 'unsupported';

export interface RecoveryReadinessFinding {
  /** Stable identifier for the finding type. */
  code: string;
  /** Human-readable description of the finding. */
  message: string;
  /** Severity of the finding. */
  severity: FindingSeverity;
  /** Outcome of the evaluated requirement. */
  status: FindingStatus;
  /** Where the evidence for this finding came from. */
  evidence: EvidenceSource;
  /** Optional actionable recommendation. */
  recommendation?: string;
  /** Optional structured details. */
  details?: Record<string, unknown>;
}

export interface RecoveryServiceConfig {
  /** Identifier or URL of the recovery service (e.g. SEP-30 server). */
  serviceId?: string;
  /** Base URL of the recovery service endpoint. */
  serviceUrl?: string;
  /** Signer keys the recovery service is expected to control. */
  recoverySignerKeys?: string[];
  /** Whether the recovery service has been verified as reachable/configured. */
  verified?: boolean;
  /** Arbitrary developer-supplied metadata. */
  metadata?: Record<string, unknown>;
}

export interface RecoveryReadinessPolicy {
  /** Required weight for low threshold. */
  requiredLowThreshold?: number;
  /** Required weight for medium threshold. */
  requiredMediumThreshold?: number;
  /** Required weight for high threshold. */
  requiredHighThreshold?: number;
  /** Minimum total signer weight across all signers. */
  minimumTotalSignerWeight?: number;
  /** Minimum number of distinct signer participants. */
  minimumDistinctParticipants?: number;
  /** Optional list of signer keys that must be present. */
  requiredSignerKeys?: string[];
  /** Optional externally supplied recovery-service configuration. */
  recoveryService?: RecoveryServiceConfig;
}

export interface SignerSummary {
  key: string;
  weight: number;
  type: 'ed25519_public_key' | 'sha256_hash' | 'preauth_tx' | 'signed_payload' | 'unknown';
}

export interface ThresholdSummary {
  low: number;
  medium: number;
  high: number;
}

export interface RecoveryReadinessAssessment {
  accountId: string;
  assessedAt: string;
  policy: RecoveryReadinessPolicy;
  thresholds: ThresholdSummary | null;
  signers: SignerSummary[];
  totalSignerWeight: number;
  distinctParticipantCount: number;
  findings: RecoveryReadinessFinding[];
  /** Overall outcome: ready, not-ready, or inconclusive. */
  outcome: 'ready' | 'not-ready' | 'inconclusive';
  /** Whether the assessment was able to retrieve ledger data. */
  ledgerDataAvailable: boolean;
  /** Whether external recovery-service data was supplied. */
  externalRecoveryDataSupplied: boolean;
  /** Human-readable summary. */
  summary: string;
  /** Explicit disclaimer that success is not guaranteed. */
  disclaimer: string;
}

export interface RecoveryReadinessAssessmentOptions {
  /** Optional Horizon server URL override. */
  horizonUrl?: string;
  /** Optional network passphrase. */
  networkPassphrase?: string;
  /** Optional logger. */
  logger?: Logger;
}

const DEFAULT_DISCLAIMER =
  'This assessment is read-only and diagnostic. A "ready" outcome does not guarantee that an actual recovery operation will succeed.';

/**
 * Read-only recovery readiness assessment service.
 */
export class RecoveryReadinessAssessmentService {
  private readonly server: Horizon.Server;
  private readonly logger: Logger;

  constructor(options: RecoveryReadinessAssessmentOptions = {}) {
    const horizonUrl = options.horizonUrl ?? process.env.HORIZON_URL ?? 'https://horizon-testnet.stellar.org';
    this.server = new Horizon.Server(horizonUrl);
    this.logger = options.logger ?? new Logger('RecoveryReadinessAssessmentService');
  }

  /**
   * Assess an account against a recovery policy.
   * Strictly read-only: only performs GET requests against Horizon.
   */
  async assess(
    accountId: string,
    policy: RecoveryReadinessPolicy,
  ): Promise<RecoveryReadinessAssessment> {
    const assessedAt = new Date().toISOString();
    const findings: RecoveryReadinessFinding[] = [];

    let thresholds: ThresholdSummary | null = null;
    let signers: SignerSummary[] = [];
    let ledgerDataAvailable = false;

    try {
      const account = await this.server.loadAccount(accountId);
      ledgerDataAvailable = true;

      thresholds = {
        low: account.thresholds.low_threshold,
        medium: account.thresholds.med_threshold,
        high: account.thresholds.high_threshold,
      };

      signers = (account.signers ?? []).map((s) => ({
        key: s.key,
        weight: s.weight,
        type: this.mapSignerType(s.type),
      }));
    } catch (error) {
      this.logger.warn(`Failed to load account ${accountId} from Horizon: ${(error as Error).message}`);
      findings.push({
        code: 'LEDGER_DATA_UNAVAILABLE',
        message: `Unable to retrieve account data from Horizon for ${accountId}.`,
        severity: 'error',
        status: 'inconclusive',
        evidence: 'unavailable',
        recommendation: 'Verify the account ID and Horizon connectivity, then re-run the assessment.',
        details: { error: (error as Error).message },
      });
    }

    const totalSignerWeight = signers.reduce((sum, s) => sum + s.weight, 0);
    const distinctParticipantCount = signers.filter((s) => s.weight > 0).length;

    if (ledgerDataAvailable) {
      this.evaluateThresholds(thresholds!, policy, findings);
      this.evaluateTotalWeight(totalSignerWeight, policy, findings);
      this.evaluateDistinctParticipants(distinctParticipantCount, policy, findings);
      this.evaluateRequiredSignerKeys(signers, policy, findings);
      this.evaluateSingleParticipantDependency(signers, thresholds!, policy, findings);
      this.evaluateSignerArrangement(signers, findings);
    }

    const externalRecoveryDataSupplied = Boolean(policy.recoveryService);
    if (externalRecoveryDataSupplied) {
      this.evaluateRecoveryService(policy.recoveryService!, signers, findings);
    }

    const outcome = this.determineOutcome(findings, ledgerDataAvailable);
    const summary = this.buildSummary(accountId, outcome, findings);

    return {
      accountId,
      assessedAt,
      policy,
      thresholds,
      signers,
      totalSignerWeight,
      distinctParticipantCount,
      findings,
      outcome,
      ledgerDataAvailable,
      externalRecoveryDataSupplied,
      summary,
      disclaimer: DEFAULT_DISCLAIMER,
    };
  }

  private mapSignerType(type: string): SignerSummary['type'] {
    switch (type) {
      case 'ed25519_public_key':
        return 'ed25519_public_key';
      case 'sha256_hash':
        return 'sha256_hash';
      case 'preauth_tx':
        return 'preauth_tx';
      case 'signed_payload':
        return 'signed_payload';
      default:
        return 'unknown';
    }
  }

  private evaluateThresholds(
    thresholds: ThresholdSummary,
    policy: RecoveryReadinessPolicy,
    findings: RecoveryReadinessFinding[],
  ): void {
    const checks: Array<{ name: string; actual: number; required?: number }> = [
      { name: 'low', actual: thresholds.low, required: policy.requiredLowThreshold },
      { name: 'medium', actual: thresholds.medium, required: policy.requiredMediumThreshold },
      { name: 'high', actual: thresholds.high, required: policy.requiredHighThreshold },
    ];

    for (const check of checks) {
      if (check.required === undefined) {
        continue;
      }
      if (check.actual >= check.required) {
        findings.push({
          code: `THRESHOLD_${check.name.toUpperCase()}_SATISFIED`,
          message: `${check.name} threshold (${check.actual}) meets required value (${check.required}).`,
          severity: 'info',
          status: 'satisfied',
          evidence: 'ledger-confirmed',
          details: { actual: check.actual, required: check.required },
        });
      } else {
        findings.push({
          code: `THRESHOLD_${check.name.toUpperCase()}_INSUFFICIENT`,
          message: `${check.name} threshold (${check.actual}) is below required value (${check.required}).`,
          severity: 'error',
          status: 'violated',
          evidence: 'ledger-confirmed',
          recommendation: `Increase the ${check.name} threshold to at least ${check.required}.`,
          details: { actual: check.actual, required: check.required },
        });
      }
    }
  }

  private evaluateTotalWeight(
    totalSignerWeight: number,
    policy: RecoveryReadinessPolicy,
    findings: RecoveryReadinessFinding[],
  ): void {
    if (policy.minimumTotalSignerWeight === undefined) {
      return;
    }
    if (totalSignerWeight >= policy.minimumTotalSignerWeight) {
      findings.push({
        code: 'TOTAL_SIGNER_WEIGHT_SATISFIED',
        message: `Total signer weight (${totalSignerWeight}) meets minimum (${policy.minimumTotalSignerWeight}).`,
        severity: 'info',
        status: 'satisfied',
        evidence: 'ledger-confirmed',
        details: { actual: totalSignerWeight, required: policy.minimumTotalSignerWeight },
      });
    } else {
      findings.push({
        code: 'TOTAL_SIGNER_WEIGHT_INSUFFICIENT',
        message: `Total signer weight (${totalSignerWeight}) is below minimum (${policy.minimumTotalSignerWeight}).`,
        severity: 'error',
        status: 'violated',
        evidence: 'ledger-confirmed',
        recommendation: 'Add signers or increase signer weights to meet the minimum total weight.',
        details: { actual: totalSignerWeight, required: policy.minimumTotalSignerWeight },
      });
    }
  }

  private evaluateDistinctParticipants(
    distinctParticipantCount: number,
    policy: RecoveryReadinessPolicy,
    findings: RecoveryReadinessFinding[],
  ): void {
    if (policy.minimumDistinctParticipants === undefined) {
      return;
    }
    if (distinctParticipantCount >= policy.minimumDistinctParticipants) {
      findings.push({
        code: 'DISTINCT_PARTICIPANTS_SATISFIED',
        message: `Distinct participant count (${distinctParticipantCount}) meets minimum (${policy.minimumDistinctParticipants}).`,
        severity: 'info',
        status: 'satisfied',
        evidence: 'ledger-confirmed',
        details: { actual: distinctParticipantCount, required: policy.minimumDistinctParticipants },
      });
    } else {
      findings.push({
        code: 'DISTINCT_PARTICIPANTS_INSUFFICIENT',
        message: `Distinct participant count (${distinctParticipantCount}) is below minimum (${policy.minimumDistinctParticipants}).`,
        severity: 'error',
        status: 'violated',
        evidence: 'ledger-confirmed',
        recommendation: 'Add additional distinct signers to satisfy the recovery policy.',
        details: { actual: distinctParticipantCount, required: policy.minimumDistinctParticipants },
      });
    }
  }

  private evaluateRequiredSignerKeys(
    signers: SignerSummary[],
    policy: RecoveryReadinessPolicy,
    findings: RecoveryReadinessFinding[],
  ): void {
    if (!policy.requiredSignerKeys || policy.requiredSignerKeys.length === 0) {
      return;
    }
    const presentKeys = new Set(signers.map((s) => s.key));
    for (const requiredKey of policy.requiredSignerKeys) {
      if (presentKeys.has(requiredKey)) {
        findings.push({
          code: 'REQUIRED_SIGNER_PRESENT',
          message: `Required signer ${requiredKey} is present.`,
          severity: 'info',
          status: 'satisfied',
          evidence: 'ledger-confirmed',
          details: { signerKey: requiredKey },
        });
      } else {
        findings.push({
          code: 'REQUIRED_SIGNER_MISSING',
          message: `Required signer ${requiredKey} is not configured on the account.`,
          severity: 'error',
          status: 'violated',
          evidence: 'ledger-confirmed',
          recommendation: `Add the required signer ${requiredKey} to the account.`,
          details: { signerKey: requiredKey },
        });
      }
    }
  }

  private evaluateSingleParticipantDependency(
    signers: SignerSummary[],
    thresholds: ThresholdSummary,
    policy: RecoveryReadinessPolicy,
    findings: RecoveryReadinessFinding[],
  ): void {
    const weightedSigners = signers.filter((s) => s.weight > 0);

    if (weightedSigners.length === 1) {
      findings.push({
        code: 'SINGLE_PARTICIPANT_DEPENDENCY',
        message: `Account depends on a single signer (${weightedSigners[0].key}) for all operations.`,
        severity: 'warning',
        status: 'violated',
        evidence: 'ledger-confirmed',
        recommendation: 'Configure at least two independent signers to avoid a single point of failure.',
        details: { signerKey: weightedSigners[0].key, weight: weightedSigners[0].weight },
      });
      return;
    }

    // Check whether any single signer alone can meet the highest required threshold.
    const requiredThresholds = [
      policy.requiredLowThreshold,
      policy.requiredMediumThreshold,
      policy.requiredHighThreshold,
    ].filter((t): t is number => t !== undefined);

    const effectiveThresholds = requiredThresholds.length > 0
      ? requiredThresholds
      : [thresholds.low, thresholds.medium, thresholds.high];

    const maxThreshold = Math.max(...effectiveThresholds, 0);

    if (maxThreshold > 0) {
      const dominantSigners = weightedSigners.filter((s) => s.weight >= maxThreshold);
      if (dominantSigners.length === 1) {
        findings.push({
          code: 'SINGLE_PARTICIPANT_DOMINANCE',
          message: `Signer ${dominantSigners[0].key} alone carries enough weight (${dominantSigners[0].weight}) to meet the highest required threshold (${maxThreshold}).`,
          severity: 'warning',
          status: 'violated',
          evidence: 'ledger-confirmed',
          recommendation: 'Distribute signer weight across multiple participants so no single signer can unilaterally satisfy thresholds.',
          details: {
            signerKey: dominantSigners[0].key,
            weight: dominantSigners[0].weight,
            threshold: maxThreshold,
          },
        });
      }
    }
  }

  private evaluateSignerArrangement(
    signers: SignerSummary[],
    findings: RecoveryReadinessFinding[],
  ): void {
    if (signers.length === 0) {
      findings.push({
        code: 'NO_SIGNERS_CONFIGURED',
        message: 'No signers are configured on the account.',
        severity: 'error',
        status: 'violated',
        evidence: 'ledger-confirmed',
        recommendation: 'Configure at least one signer for the account.',
      });
      return;
    }

    const zeroWeightSigners = signers.filter((s) => s.weight === 0);
    if (zeroWeightSigners.length > 0) {
      findings.push({
        code: 'ZERO_WEIGHT_SIGNERS',
        message: `${zeroWeightSigners.length} signer(s) have zero weight and cannot contribute to thresholds.`,
        severity: 'warning',
        status: 'violated',
        evidence: 'ledger-confirmed',
        recommendation: 'Remove zero-weight signers or assign them weight if they are intended participants.',
        details: { signerKeys: zeroWeightSigners.map((s) => s.key) },
      });
    }

    const unknownTypeSigners = signers.filter((s) => s.type === 'unknown');
    if (unknownTypeSigners.length > 0) {
      findings.push({
        code: 'UNSUPPORTED_SIGNER_TYPE',
        message: `${unknownTypeSigners.length} signer(s) have an unsupported or unrecognized signer type.`,
        severity: 'warning',
        status: 'unsupported',
        evidence: 'ledger-confirmed',
        recommendation: 'Review signer types; recovery mechanisms for unsupported signer types cannot be assessed.',
        details: { signerKeys: unknownTypeSigners.map((s) => s.key) },
      });
    }
  }

  private evaluateRecoveryService(
    config: RecoveryServiceConfig,
    signers: SignerSummary[],
    findings: RecoveryReadinessFinding[],
  ): void {
    if (!config.serviceId && !config.serviceUrl) {
      findings.push({
        code: 'RECOVERY_SERVICE_INCOMPLETE',
        message: 'Recovery-service configuration was supplied but lacks a serviceId or serviceUrl.',
        severity: 'warning',
        status: 'inconclusive',
        evidence: 'external',
        recommendation: 'Provide a serviceId or serviceUrl for the recovery service.',
      });
    } else {
      findings.push({
        code: 'RECOVERY_SERVICE_SUPPLIED',
        message: `Recovery-service configuration supplied (${config.serviceId ?? config.serviceUrl}).`,
        severity: 'info',
        status: 'satisfied',
        evidence: 'external',
        details: {
          serviceId: config.serviceId,
          serviceUrl: config.serviceUrl,
          verified: config.verified ?? false,
        },
      });
    }

    if (config.verified === false) {
      findings.push({
        code: 'RECOVERY_SERVICE_UNVERIFIED',
        message: 'Recovery-service configuration is marked as unverified; external evidence cannot be confirmed.',
        severity: 'warning',
        status: 'inconclusive',
        evidence: 'unavailable',
        recommendation: 'Verify the recovery service via SEP-30 inspection before relying on it.',
      });
    }

    if (config.recoverySignerKeys && config.recoverySignerKeys.length > 0) {
      const presentKeys = new Set(signers.map((s) => s.key));
      for (const key of config.recoverySignerKeys) {
        if (presentKeys.has(key)) {
          findings.push({
            code: 'RECOVERY_SIGNER_PRESENT',
            message: `Recovery-service signer ${key} is present on the account.`,
            severity: 'info',
            status: 'satisfied',
            evidence: 'external',
            details: { signerKey: key },
          });
        } else {
          findings.push({
            code: 'RECOVERY_SIGNER_MISSING',
            message: `Recovery-service signer ${key} is not configured on the account.`,
            severity: 'warning',
            status: 'violated',
            evidence: 'external',
            recommendation: `Add the recovery-service signer ${key} to the account if the recovery service is intended to participate.`,
            details: { signerKey: key },
          });
        }
      }
    }
  }

  private determineOutcome(
    findings: RecoveryReadinessFinding[],
    ledgerDataAvailable: boolean,
  ): 'ready' | 'not-ready' | 'inconclusive' {
    if (!ledgerDataAvailable) {
      return 'inconclusive';
    }

    const hasViolation = findings.some((f) => f.status === 'violated' && f.severity === 'error');
    if (hasViolation) {
      return 'not-ready';
    }

    const hasInconclusive = findings.some(
      (f) => f.status === 'inconclusive' || f.status === 'unsupported',
    );
    if (hasInconclusive) {
      return 'inconclusive';
    }

    return 'ready';
  }

  private buildSummary(
    accountId: string,
    outcome: 'ready' | 'not-ready' | 'inconclusive',
    findings: RecoveryReadinessFinding[],
  ): string {
    const satisfied = findings.filter((f) => f.status === 'satisfied').length;
    const violated = findings.filter((f) => f.status === 'violated').length;
    const inconclusive = findings.filter(
      (f) => f.status === 'inconclusive' || f.status === 'unsupported',
    ).length;

    const outcomeLabel =
      outcome === 'ready'
        ? 'READY'
        : outcome === 'not-ready'
          ? 'NOT READY'
          : 'INCONCLUSIVE';

    return `Recovery readiness for ${accountId}: ${outcomeLabel} (${satisfied} satisfied, ${violated} violated, ${inconclusive} inconclusive/unsupported).`;
  }

  /**
   * Format an assessment as a human-readable report.
   */
  static formatHumanReadable(assessment: RecoveryReadinessAssessment): string {
    const lines: string[] = [];
    lines.push('=== Stellar Account Recovery Readiness Assessment ===');
    lines.push(`Account: ${assessment.accountId}`);
    lines.push(`Assessed At: ${assessment.assessedAt}`);
    lines.push(`Outcome: ${assessment.outcome.toUpperCase()}`);
    lines.push(`Summary: ${assessment.summary}`);
    lines.push('');

    if (assessment.thresholds) {
      lines.push('Thresholds (ledger-confirmed):');
      lines.push(`  Low: ${assessment.thresholds.low}`);
      lines.push(`  Medium: ${assessment.thresholds.medium}`);
      lines.push(`  High: ${assessment.thresholds.high}`);
      lines.push('');
    }

    lines.push(`Signers (${assessment.signers.length}, total weight ${assessment.totalSignerWeight}):`);
    for (const signer of assessment.signers) {
      lines.push(`  - ${signer.key} (weight ${signer.weight}, type ${signer.type})`);
    }
    lines.push('');

    lines.push('Findings:');
    for (const finding of assessment.findings) {
      lines.push(`  [${finding.status.toUpperCase()}] (${finding.evidence}) ${finding.code}: ${finding.message}`);
      if (finding.recommendation) {
        lines.push(`    Recommendation: ${finding.recommendation}`);
      }
    }
    lines.push('');
    lines.push(`Disclaimer: ${assessment.disclaimer}`);

    return lines.join('\n');
  }

  /**
   * Format an assessment as JSON.
   */
  static formatJson(assessment: RecoveryReadinessAssessment): string {
    return JSON.stringify(assessment, null, 2);
  }
}

export default RecoveryReadinessAssessmentService;