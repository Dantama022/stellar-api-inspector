export interface LedgerActivityObservation {
  sequence: number;
  transactionCount: number;
  successfulTransactions: number;
  failedTransactions: number;
  operationCounts: Record<string, number>;
}

export interface LedgerActivityAnomalyOptions {
  observations: LedgerActivityObservation[];
  baselineSize?: number;
  minimumBaselineSize?: number;
  sensitivityThreshold?: number;
}

export interface LedgerAnomalyMeasurement {
  metric: string;
  observed: number;
  baselineMean: number;
  baselineStandardDeviation: number;
  zScore: number | null;
  anomalous: boolean;
  direction: 'increase' | 'decrease' | 'none';
}

export interface LedgerActivityAnomalyReport {
  status: 'normal' | 'anomaly' | 'inconclusive';
  evaluatedLedger: number | null;
  baselineLedgers: number[];
  sensitivityThreshold: number;
  measurements: LedgerAnomalyMeasurement[];
  missingLedgers: number[];
  explanation: string;
  disclaimer: string;
}

function validateObservation(observation: LedgerActivityObservation): void {
  if (!Number.isInteger(observation.sequence) || observation.sequence < 1) {
    throw new Error('Ledger sequences must be positive integers.');
  }
  for (const [name, value] of [
    ['transactionCount', observation.transactionCount],
    ['successfulTransactions', observation.successfulTransactions],
    ['failedTransactions', observation.failedTransactions],
  ] as const) {
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`${name} must be a non-negative integer.`);
    }
  }
  if (
    observation.successfulTransactions + observation.failedTransactions >
    observation.transactionCount
  ) {
    throw new Error('Successful and failed transaction counts cannot exceed transactionCount.');
  }
  if (
    !observation.operationCounts ||
    Object.values(observation.operationCounts).some(
      (count) => !Number.isInteger(count) || count < 0,
    )
  ) {
    throw new Error('Operation counts must be non-negative integers.');
  }
}

function measurement(
  metric: string,
  observed: number,
  baseline: number[],
  threshold: number,
): LedgerAnomalyMeasurement {
  const baselineMean = baseline.reduce((sum, value) => sum + value, 0) / baseline.length;
  const variance =
    baseline.reduce((sum, value) => sum + Math.pow(value - baselineMean, 2), 0) / baseline.length;
  const standardDeviation = Math.sqrt(variance);
  const zScore = standardDeviation === 0 ? null : (observed - baselineMean) / standardDeviation;
  const anomalous = zScore === null ? observed !== baselineMean : Math.abs(zScore) >= threshold;
  return {
    metric,
    observed,
    baselineMean,
    baselineStandardDeviation: standardDeviation,
    zScore,
    anomalous,
    direction: anomalous ? (observed > baselineMean ? 'increase' : 'decrease') : 'none',
  };
}

export function analyzeLedgerActivityAnomalies(
  options: LedgerActivityAnomalyOptions,
): LedgerActivityAnomalyReport {
  const baselineSize = options.baselineSize ?? 20;
  const minimumBaselineSize = options.minimumBaselineSize ?? 5;
  const sensitivityThreshold = options.sensitivityThreshold ?? 2;
  if (!Number.isInteger(baselineSize) || baselineSize < 1) {
    throw new Error('baselineSize must be a positive integer.');
  }
  if (!Number.isInteger(minimumBaselineSize) || minimumBaselineSize < 2) {
    throw new Error('minimumBaselineSize must be an integer of at least 2.');
  }
  if (!Number.isFinite(sensitivityThreshold) || sensitivityThreshold <= 0) {
    throw new Error('sensitivityThreshold must be a positive finite number.');
  }

  const observations = [...options.observations].sort((a, b) => a.sequence - b.sequence);
  observations.forEach(validateObservation);
  if (
    observations.some(
      (item, index) => index > 0 && item.sequence === observations[index - 1].sequence,
    )
  ) {
    throw new Error('Ledger sequences must be unique.');
  }

  const target = observations[observations.length - 1];
  const baseline = observations.slice(Math.max(0, observations.length - baselineSize - 1), -1);
  const baselineLedgers = baseline.map((item) => item.sequence);
  const missingLedgers: number[] = [];
  for (let i = 1; i < observations.length; i++) {
    for (
      let sequence = observations[i - 1].sequence + 1;
      sequence < observations[i].sequence;
      sequence++
    ) {
      missingLedgers.push(sequence);
    }
  }

  if (!target || baseline.length < minimumBaselineSize) {
    return {
      status: 'inconclusive',
      evaluatedLedger: target?.sequence ?? null,
      baselineLedgers,
      sensitivityThreshold,
      measurements: [],
      missingLedgers,
      explanation: `At least ${minimumBaselineSize} baseline ledgers are required; found ${baseline.length}.`,
      disclaimer: 'Statistical anomalies are not confirmed network incidents.',
    };
  }

  const measurements: LedgerAnomalyMeasurement[] = [
    measurement(
      'transaction_count',
      target.transactionCount,
      baseline.map((item) => item.transactionCount),
      sensitivityThreshold,
    ),
  ];

  const operationTypes = new Set([
    ...baseline.flatMap((item) => Object.keys(item.operationCounts)),
    ...Object.keys(target.operationCounts),
  ]);
  for (const operationType of [...operationTypes].sort()) {
    const operationShare = (item: LedgerActivityObservation) => {
      const total = Object.values(item.operationCounts).reduce((sum, count) => sum + count, 0);
      return total === 0 ? 0 : (item.operationCounts[operationType] ?? 0) / total;
    };
    measurements.push(
      measurement(
        `operation_share:${operationType}`,
        operationShare(target),
        baseline.map(operationShare),
        sensitivityThreshold,
      ),
    );
  }

  const failureRate = (item: LedgerActivityObservation) => {
    const measured = item.successfulTransactions + item.failedTransactions;
    return measured === 0 ? 0 : item.failedTransactions / measured;
  };
  measurements.push(
    measurement(
      'failure_rate',
      failureRate(target),
      baseline.map(failureRate),
      sensitivityThreshold,
    ),
  );

  const anomalyCount = measurements.filter((item) => item.anomalous).length;
  return {
    status: anomalyCount > 0 ? 'anomaly' : 'normal',
    evaluatedLedger: target.sequence,
    baselineLedgers,
    sensitivityThreshold,
    measurements,
    missingLedgers,
    explanation:
      anomalyCount > 0
        ? `${anomalyCount} measurement(s) exceeded the configured statistical threshold.`
        : 'No measurements exceeded the configured statistical threshold.',
    disclaimer: 'Statistical anomalies are not confirmed network incidents.',
  };
}

export function formatLedgerActivityAnomalyReport(report: LedgerActivityAnomalyReport): string {
  const lines = [
    `Ledger activity analysis: ${report.status}`,
    `Evaluated ledger: ${report.evaluatedLedger ?? 'unavailable'}`,
    `Baseline ledgers: ${report.baselineLedgers.join(', ') || 'unavailable'}`,
    ...report.measurements.map((item) => {
      const score =
        item.zScore === null ? 'not defined (zero baseline variance)' : item.zScore.toFixed(2);
      return `${item.metric}: observed=${item.observed}, baseline=${item.baselineMean.toFixed(4)}, z=${score}, anomalous=${item.anomalous}`;
    }),
    ...(report.missingLedgers.length
      ? [`Missing ledger data: ${report.missingLedgers.join(', ')}`]
      : []),
    report.explanation,
    report.disclaimer,
  ];
  return lines.join('\n');
}
