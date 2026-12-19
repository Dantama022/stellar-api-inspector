import { Command } from 'commander';
import {
  compareEstimates,
  estimateTransactionFee,
  fetchFeeStatsObservation,
  formatFeeEstimateText,
} from '../../services/freezyyy-fee-estimator';

/** Estimation only; never submits transactions. */
export function registerFreezyyyFeeEstimateCommands(program: Command): void {
  program
    .command('freezyyy-fee-estimate <envelopes...>')
    .description('Estimate minimum fees for one or more transaction envelope XDRs (classic or Soroban)')
    .option('-n, --network <network>', 'Network alias or passphrase', 'testnet')
    .option('--base-fee <stroops>', 'Base fee per operation in stroops', Number)
    .option('--soroban-resource-fee <stroops>', 'Resource fee from a Soroban simulation', Number)
    .option('--horizon <url>', 'Optional Horizon URL for observed fee statistics')
    .option('-j, --json', 'Output JSON')
    .action(async (envelopes: string[], options: { network?: string; baseFee?: number; sorobanResourceFee?: number; horizon?: string; json?: boolean }) => {
      const observed = options.horizon ? (await fetchFeeStatsObservation(options.horizon)) ?? undefined : undefined;
      const estimates = envelopes.map((xdr, i) =>
        estimateTransactionFee(`tx${i + 1}`, xdr, { network: options.network, baseFee: options.baseFee, sorobanResourceFee: options.sorobanResourceFee, observed }),
      );
      const comparison = compareEstimates(estimates);
      if (options.json) {
        process.stdout.write(`${JSON.stringify({ estimates, comparison }, null, 2)}\n`);
      } else {
        process.stdout.write(`${estimates.map(formatFeeEstimateText).join('\n')}\n${estimates.length > 1 ? `Comparison (lowest first):\n${comparison.join('\n')}\n` : ''}`);
      }
    });
}
