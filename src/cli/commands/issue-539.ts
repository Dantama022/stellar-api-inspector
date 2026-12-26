import { Command } from 'commander';
import fs from 'fs';
import {
  analyzeLedgerActivityAnomalies,
  formatLedgerActivityAnomalyReport,
  LedgerActivityObservation,
} from '../../services/ledger-activity-anomaly';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseObservations(value: unknown): LedgerActivityObservation[] {
  if (!Array.isArray(value)) throw new Error('Input must include an observations array.');
  return value.map((item) => {
    if (
      !isObject(item) ||
      typeof item.sequence !== 'number' ||
      typeof item.transactionCount !== 'number' ||
      typeof item.successfulTransactions !== 'number' ||
      typeof item.failedTransactions !== 'number' ||
      !isObject(item.operationCounts)
    ) {
      throw new Error('Each observation must include numeric counts and operationCounts.');
    }
    const operationCounts: Record<string, number> = {};
    for (const [type, count] of Object.entries(item.operationCounts)) {
      if (typeof count !== 'number') {
        throw new Error('Operation counts must be numbers.');
      }
      operationCounts[type] = count;
    }
    return {
      sequence: item.sequence,
      transactionCount: item.transactionCount,
      successfulTransactions: item.successfulTransactions,
      failedTransactions: item.failedTransactions,
      operationCounts,
    };
  });
}

export function registerIssue539Commands(program: Command): void {
  program
    .command('ledger-activity-anomalies <input.json>')
    .description('Compare ledger activity measurements with a historical baseline')
    .option('--json', 'Output JSON')
    .option('--baseline-size <n>', 'Number of earlier ledgers in the baseline', '20')
    .option('--minimum-baseline-size <n>', 'Minimum number of baseline ledgers', '5')
    .option('--sensitivity <n>', 'Absolute z-score threshold for anomalies', '2')
    .action(
      (
        inputPath: string,
        options: {
          json?: boolean;
          baselineSize: string;
          minimumBaselineSize: string;
          sensitivity: string;
        },
      ) => {
        try {
          const parsed = JSON.parse(fs.readFileSync(inputPath, 'utf8')) as unknown;
          if (!isObject(parsed)) throw new Error('Input must be a JSON object.');
          const report = analyzeLedgerActivityAnomalies({
            observations: parseObservations(parsed.observations),
            baselineSize: Number(options.baselineSize),
            minimumBaselineSize: Number(options.minimumBaselineSize),
            sensitivityThreshold: Number(options.sensitivity),
          });
          process.stdout.write(
            options.json
              ? `${JSON.stringify(report, null, 2)}\n`
              : `${formatLedgerActivityAnomalyReport(report)}\n`,
          );
        } catch (error) {
          process.stderr.write(
            `Error: ${error instanceof Error ? error.message : String(error)}\n`,
          );
          process.exitCode = 1;
        }
      },
    );
}
