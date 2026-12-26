import {
  backtestLiquidityStrategy,
  LIQUIDITY_STRATEGY_SCHEMA_VERSION,
  LiquidityPoolObservation,
} from '../src/services/liquidity-pool-backtest';

const observations: LiquidityPoolObservation[] = [
  {
    timestamp: '2025-01-01T00:00:00Z',
    reserveA: '100',
    reserveB: '100',
    totalShares: '100',
    cumulativeFeePerShareA: '0',
    cumulativeFeePerShareB: '0',
  },
  {
    timestamp: '2025-01-02T00:00:00Z',
    reserveA: '400',
    reserveB: '25',
    totalShares: '100',
    cumulativeFeePerShareA: '0.1',
    cumulativeFeePerShareB: '0.2',
  },
];

const strategy = {
  schemaVersion: LIQUIDITY_STRATEGY_SCHEMA_VERSION,
  name: 'balanced',
  initialDeposit: { amountA: '1', amountB: '1' },
};

describe('liquidity pool backtesting', () => {
  it('calculates ownership, hold benchmark, impermanent loss, and supplied fees', () => {
    const report = backtestLiquidityStrategy({ observations, strategy });
    expect(report.simulation).toBe('hypothetical');
    expect(report.feeStatus).toBe('included');
    expect(report.totalFeesInAssetA).toBeCloseTo(0.1);
    expect(report.totalFeesInAssetB).toBeCloseTo(0.2);
    expect(report.finalImpermanentLossPercent).toBeCloseTo(-33.529412, 4);
  });

  it('simulates partial withdrawals and marks missing fee evidence unavailable', () => {
    const report = backtestLiquidityStrategy({
      observations: observations.map((item) => ({
        ...item,
        cumulativeFeePerShareA: undefined,
        cumulativeFeePerShareB: undefined,
      })),
      strategy: {
        ...strategy,
        actions: [
          {
            type: 'withdraw',
            timestamp: '2025-01-02T00:00:00Z',
            shares: '0.5',
          },
        ],
      },
    });
    expect(report.feeStatus).toBe('unavailable');
    expect(report.totalFeesInAssetA).toBeNull();
    expect(report.timeSeries[1].sharesOwned).toBeCloseTo(0.5);
  });

  it('rejects invalid reserve observations and withdrawals beyond ownership', () => {
    expect(() =>
      backtestLiquidityStrategy({
        observations: [{ ...observations[0], reserveA: '0' }, observations[1]],
        strategy,
      }),
    ).toThrow('reserveA');
    expect(() =>
      backtestLiquidityStrategy({
        observations,
        strategy: {
          ...strategy,
          actions: [
            {
              type: 'withdraw',
              timestamp: '2025-01-02T00:00:00Z',
              shares: '2',
            },
          ],
        },
      }),
    ).toThrow('Cannot withdraw');
  });
});
