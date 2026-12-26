import {
  analyzeLedgerActivityAnomalies,
  LedgerActivityObservation,
} from '../src/services/ledger-activity-anomaly';

const observation = (
  sequence: number,
  transactionCount: number,
  operationCounts: Record<string, number> = { payment: 10 },
): LedgerActivityObservation => ({
  sequence,
  transactionCount,
  successfulTransactions: transactionCount,
  failedTransactions: 0,
  operationCounts,
});

describe('ledger activity anomaly analysis', () => {
  it('detects an unusual transaction volume and operation share', () => {
    const report = analyzeLedgerActivityAnomalies({
      observations: [
        observation(10, 100),
        observation(11, 100),
        observation(12, 100),
        observation(13, 100),
        observation(14, 100),
        observation(15, 500, { payment: 1, create_account: 9 }),
      ],
      sensitivityThreshold: 2,
    });

    expect(report.status).toBe('anomaly');
    expect(report.measurements.find((item) => item.metric === 'transaction_count')?.anomalous).toBe(
      true,
    );
    expect(
      report.measurements.find((item) => item.metric === 'operation_share:create_account')
        ?.anomalous,
    ).toBe(true);
  });

  it('reports insufficient baselines and missing ledger sequences', () => {
    const report = analyzeLedgerActivityAnomalies({
      observations: [observation(1, 10), observation(3, 10)],
      minimumBaselineSize: 2,
    });
    expect(report.status).toBe('inconclusive');
    expect(report.missingLedgers).toEqual([2]);
  });

  it('rejects invalid counts', () => {
    expect(() =>
      analyzeLedgerActivityAnomalies({
        observations: [{ ...observation(1, 10), failedTransactions: 11 }],
      }),
    ).toThrow('cannot exceed transactionCount');
  });
});
