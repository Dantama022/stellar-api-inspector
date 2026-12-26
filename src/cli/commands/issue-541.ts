import { Command } from 'commander';
import fs from 'fs';
import {
  backtestLiquidityStrategy,
  formatLiquidityBacktestReport,
  LIQUIDITY_STRATEGY_SCHEMA_VERSION,
  LiquidityPoolObservation,
  LiquidityStrategy,
  LiquidityStrategyAction,
} from '../../services/liquidity-pool-backtest';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredString(object: Record<string, unknown>, key: string): string {
  const value = object[key];
  if (typeof value !== 'string') throw new Error(`${key} must be a string.`);
  return value;
}

function parseInput(value: unknown): {
  observations: LiquidityPoolObservation[];
  strategy: LiquidityStrategy;
} {
  if (!isObject(value) || !Array.isArray(value.observations) || !isObject(value.strategy)) {
    throw new Error('Input must include observations and a strategy object.');
  }
  const observations = value.observations.map((item) => {
    if (!isObject(item)) throw new Error('Each observation must be an object.');
    const complete = item.complete;
    if (complete !== undefined && typeof complete !== 'boolean') {
      throw new Error('Observation complete must be a boolean.');
    }
    return {
      timestamp: requiredString(item, 'timestamp'),
      reserveA: requiredString(item, 'reserveA'),
      reserveB: requiredString(item, 'reserveB'),
      totalShares: requiredString(item, 'totalShares'),
      cumulativeFeePerShareA:
        item.cumulativeFeePerShareA === undefined
          ? undefined
          : requiredString(item, 'cumulativeFeePerShareA'),
      cumulativeFeePerShareB:
        item.cumulativeFeePerShareB === undefined
          ? undefined
          : requiredString(item, 'cumulativeFeePerShareB'),
      complete,
    };
  });

  const rawStrategy = value.strategy;
  if (rawStrategy.schemaVersion !== LIQUIDITY_STRATEGY_SCHEMA_VERSION) {
    throw new Error(`Strategy schemaVersion must be "${LIQUIDITY_STRATEGY_SCHEMA_VERSION}".`);
  }
  if (!isObject(rawStrategy.initialDeposit)) {
    throw new Error('Strategy initialDeposit must include amountA and amountB.');
  }
  const actions: LiquidityStrategyAction[] = [];
  if (rawStrategy.actions !== undefined) {
    if (!Array.isArray(rawStrategy.actions)) throw new Error('Strategy actions must be an array.');
    for (const action of rawStrategy.actions) {
      if (!isObject(action)) throw new Error('Each strategy action must be an object.');
      const timestamp = requiredString(action, 'timestamp');
      if (action.type === 'deposit') {
        actions.push({
          type: 'deposit',
          timestamp,
          amountA: requiredString(action, 'amountA'),
          amountB: requiredString(action, 'amountB'),
        });
      } else if (action.type === 'withdraw') {
        actions.push({
          type: 'withdraw',
          timestamp,
          shares: requiredString(action, 'shares'),
        });
      } else {
        throw new Error('Strategy action type must be deposit or withdraw.');
      }
    }
  }
  const name = requiredString(rawStrategy, 'name');
  const strategy: LiquidityStrategy = {
    schemaVersion: LIQUIDITY_STRATEGY_SCHEMA_VERSION,
    name,
    initialDeposit: {
      amountA: requiredString(rawStrategy.initialDeposit, 'amountA'),
      amountB: requiredString(rawStrategy.initialDeposit, 'amountB'),
    },
    actions,
  };
  return { observations, strategy };
}

export function registerIssue541Commands(program: Command): void {
  program
    .command('liquidity-backtest <input.json>')
    .description('Backtest a hypothetical liquidity strategy against pool observations')
    .option('--json', 'Output JSON')
    .action((inputPath: string, options: { json?: boolean }) => {
      try {
        const parsed = JSON.parse(fs.readFileSync(inputPath, 'utf8')) as unknown;
        const report = backtestLiquidityStrategy(parseInput(parsed));
        process.stdout.write(
          options.json
            ? `${JSON.stringify(report, null, 2)}\n`
            : `${formatLiquidityBacktestReport(report)}\n`,
        );
      } catch (error) {
        process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
      }
    });
}
