export const LIQUIDITY_STRATEGY_SCHEMA_VERSION = '1.0.0' as const;

export interface LiquidityPoolObservation {
  timestamp: string;
  reserveA: string;
  reserveB: string;
  totalShares: string;
  /** Optional cumulative fee earnings per pool share, in each reserve asset. */
  cumulativeFeePerShareA?: string;
  cumulativeFeePerShareB?: string;
  complete?: boolean;
}

export type LiquidityStrategyAction =
  | { type: 'deposit'; timestamp: string; amountA: string; amountB: string }
  | { type: 'withdraw'; timestamp: string; shares: string };

export interface LiquidityStrategy {
  schemaVersion: typeof LIQUIDITY_STRATEGY_SCHEMA_VERSION;
  name: string;
  initialDeposit: { amountA: string; amountB: string };
  actions?: LiquidityStrategyAction[];
}

export interface LiquidityBacktestPoint {
  timestamp: string;
  sharesOwned: number;
  positionValueInAssetB: number;
  holdBenchmarkValueInAssetB: number;
  impermanentLossPercent: number | null;
}

export interface LiquidityBacktestResult {
  simulation: 'hypothetical';
  poolModel: 'constant_product';
  strategyName: string;
  schemaVersion: typeof LIQUIDITY_STRATEGY_SCHEMA_VERSION;
  observationsUsed: number;
  incompleteObservations: string[];
  feeStatus: 'included' | 'unavailable';
  totalFeesInAssetA: number | null;
  totalFeesInAssetB: number | null;
  finalPositionValueInAssetB: number | null;
  finalHoldBenchmarkValueInAssetB: number | null;
  finalImpermanentLossPercent: number | null;
  timeSeries: LiquidityBacktestPoint[];
  assumptions: string[];
}

interface NumericObservation {
  source: LiquidityPoolObservation;
  timestamp: number;
  reserveA: number;
  reserveB: number;
  totalShares: number;
  feeA?: number;
  feeB?: number;
}

const ASSUMPTIONS = [
  'Historical observations are external to the simulation; the hypothetical position does not change pool reserves or share supply.',
  'Constant-product reserve snapshots do not identify individual historical fee earnings. Fees are counted only when cumulative per-share fee observations are supplied for every snapshot.',
  'Asset A is valued in asset B using the observed reserve ratio. Values use JavaScript number precision.',
  'This is not actual account activity, a prediction, or investment advice.',
];

function amount(value: string, label: string, allowZero = false): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || (!allowZero && parsed === 0)) {
    throw new Error(`${label} must be a ${allowZero ? 'non-negative' : 'positive'} finite amount.`);
  }
  return parsed;
}

function normalizeObservations(input: LiquidityPoolObservation[]): NumericObservation[] {
  if (input.length < 2) throw new Error('At least two historical observations are required.');
  const observations = input.map((item) => {
    const timestamp = Date.parse(item.timestamp);
    if (!Number.isFinite(timestamp))
      throw new Error(`Invalid observation timestamp: ${item.timestamp}`);
    const normalized: NumericObservation = {
      source: item,
      timestamp,
      reserveA: amount(item.reserveA, 'reserveA'),
      reserveB: amount(item.reserveB, 'reserveB'),
      totalShares: amount(item.totalShares, 'totalShares'),
    };
    if (item.cumulativeFeePerShareA !== undefined) {
      normalized.feeA = amount(item.cumulativeFeePerShareA, 'cumulativeFeePerShareA', true);
    }
    if (item.cumulativeFeePerShareB !== undefined) {
      normalized.feeB = amount(item.cumulativeFeePerShareB, 'cumulativeFeePerShareB', true);
    }
    return normalized;
  });
  observations.sort((a, b) => a.timestamp - b.timestamp);
  for (let i = 1; i < observations.length; i++) {
    if (observations[i].timestamp <= observations[i - 1].timestamp) {
      throw new Error('Observation timestamps must be unique and strictly increasing.');
    }
    const currentFeeA = observations[i].feeA;
    const priorFeeA = observations[i - 1].feeA;
    if (currentFeeA !== undefined && priorFeeA !== undefined && currentFeeA < priorFeeA) {
      throw new Error('Cumulative fee-per-share observations cannot decrease.');
    }
    const currentFeeB = observations[i].feeB;
    const priorFeeB = observations[i - 1].feeB;
    if (currentFeeB !== undefined && priorFeeB !== undefined && currentFeeB < priorFeeB) {
      throw new Error('Cumulative fee-per-share observations cannot decrease.');
    }
  }
  return observations;
}

function validateStrategy(strategy: LiquidityStrategy): void {
  if (strategy.schemaVersion !== LIQUIDITY_STRATEGY_SCHEMA_VERSION) {
    throw new Error(`Unsupported strategy schema version: ${strategy.schemaVersion}`);
  }
  if (!strategy.name.trim()) throw new Error('Strategy name is required.');
  amount(strategy.initialDeposit.amountA, 'initialDeposit.amountA');
  amount(strategy.initialDeposit.amountB, 'initialDeposit.amountB');
  for (const action of strategy.actions ?? []) {
    if (!Number.isFinite(Date.parse(action.timestamp))) {
      throw new Error(`Invalid strategy action timestamp: ${action.timestamp}`);
    }
    if (action.type === 'deposit') {
      amount(action.amountA, 'action.amountA');
      amount(action.amountB, 'action.amountB');
    } else {
      amount(action.shares, 'action.shares');
    }
  }
}

export function backtestLiquidityStrategy(options: {
  observations: LiquidityPoolObservation[];
  strategy: LiquidityStrategy;
}): LiquidityBacktestResult {
  validateStrategy(options.strategy);
  const observations = normalizeObservations(options.observations);
  const actionsByTime = new Map<number, LiquidityStrategyAction[]>();
  for (const action of options.strategy.actions ?? []) {
    const time = Date.parse(action.timestamp);
    if (!observations.some((item) => item.timestamp === time)) {
      throw new Error(`Strategy action timestamp has no matching observation: ${action.timestamp}`);
    }
    const actions = actionsByTime.get(time) ?? [];
    actions.push(action);
    actionsByTime.set(time, actions);
  }

  const feeDataComplete = observations.every(
    (item) => item.feeA !== undefined && item.feeB !== undefined,
  );
  const incompleteObservations = observations
    .filter((item) => item.source.complete === false)
    .map((item) => item.source.timestamp);
  const timeSeries: LiquidityBacktestPoint[] = [];
  let sharesOwned = 0;
  let holdA = 0;
  let holdB = 0;
  let withdrawnA = 0;
  let withdrawnB = 0;
  let feesA = 0;
  let feesB = 0;
  let prior: NumericObservation | undefined;

  for (const observation of observations) {
    if (!prior) {
      const { amountA, amountB } = options.strategy.initialDeposit;
      const liquidity = Math.min(
        amount(amountA, 'initialDeposit.amountA') / observation.reserveA,
        amount(amountB, 'initialDeposit.amountB') / observation.reserveB,
      );
      sharesOwned = liquidity * observation.totalShares;
      holdA += liquidity * observation.reserveA;
      holdB += liquidity * observation.reserveB;
    } else if (feeDataComplete) {
      feesA += sharesOwned * (observation.feeA! - prior.feeA!);
      feesB += sharesOwned * (observation.feeB! - prior.feeB!);
    }

    for (const action of actionsByTime.get(observation.timestamp) ?? []) {
      if (action.type === 'deposit') {
        const liquidity = Math.min(
          amount(action.amountA, 'action.amountA') / observation.reserveA,
          amount(action.amountB, 'action.amountB') / observation.reserveB,
        );
        const mintedShares = liquidity * observation.totalShares;
        sharesOwned += mintedShares;
        holdA += liquidity * observation.reserveA;
        holdB += liquidity * observation.reserveB;
      } else {
        const requestedShares = amount(action.shares, 'action.shares');
        if (requestedShares > sharesOwned) {
          throw new Error(
            `Cannot withdraw ${action.shares} shares; only ${sharesOwned} are owned.`,
          );
        }
        withdrawnA += (requestedShares / observation.totalShares) * observation.reserveA;
        withdrawnB += (requestedShares / observation.totalShares) * observation.reserveB;
        sharesOwned -= requestedShares;
      }
    }

    const share = sharesOwned / observation.totalShares;
    const priceAInB = observation.reserveB / observation.reserveA;
    const value =
      (share * observation.reserveA + withdrawnA + (feeDataComplete ? feesA : 0)) * priceAInB +
      share * observation.reserveB +
      withdrawnB +
      (feeDataComplete ? feesB : 0);
    const benchmark = holdA * priceAInB + holdB;
    timeSeries.push({
      timestamp: observation.source.timestamp,
      sharesOwned,
      positionValueInAssetB: value,
      holdBenchmarkValueInAssetB: benchmark,
      impermanentLossPercent: benchmark === 0 ? null : ((value - benchmark) / benchmark) * 100,
    });
    prior = observation;
  }

  const finalPoint = timeSeries[timeSeries.length - 1];
  return {
    simulation: 'hypothetical',
    poolModel: 'constant_product',
    strategyName: options.strategy.name,
    schemaVersion: LIQUIDITY_STRATEGY_SCHEMA_VERSION,
    observationsUsed: observations.length,
    incompleteObservations,
    feeStatus: feeDataComplete ? 'included' : 'unavailable',
    totalFeesInAssetA: feeDataComplete ? feesA : null,
    totalFeesInAssetB: feeDataComplete ? feesB : null,
    finalPositionValueInAssetB: finalPoint?.positionValueInAssetB ?? null,
    finalHoldBenchmarkValueInAssetB: finalPoint?.holdBenchmarkValueInAssetB ?? null,
    finalImpermanentLossPercent: finalPoint?.impermanentLossPercent ?? null,
    timeSeries,
    assumptions: ASSUMPTIONS,
  };
}

export function formatLiquidityBacktestReport(result: LiquidityBacktestResult): string {
  return [
    `Hypothetical liquidity backtest: ${result.strategyName}`,
    `Model: ${result.poolModel}; observations: ${result.observationsUsed}`,
    `Final position value (asset B): ${result.finalPositionValueInAssetB ?? 'unavailable'}`,
    `Hold benchmark (asset B): ${result.finalHoldBenchmarkValueInAssetB ?? 'unavailable'}`,
    `Impermanent loss: ${result.finalImpermanentLossPercent === null ? 'unavailable' : `${result.finalImpermanentLossPercent.toFixed(2)}%`}`,
    `Fee data: ${result.feeStatus}`,
    ...(result.incompleteObservations.length
      ? [`Incomplete observations: ${result.incompleteObservations.join(', ')}`]
      : []),
    ...result.assumptions.map((assumption) => `Assumption: ${assumption}`),
  ].join('\n');
}
