import { Command } from 'commander';
import fs from 'fs';
import { Networks } from '@stellar/stellar-sdk';
import {
  compareTransactionFeeEstimates,
  estimateTransactionFee,
  formatFeeComparisonReport,
  formatTransactionFeeEstimate,
  HorizonFeeStatsInput,
  SorobanSimulationInput,
} from '../../services/tx-fee-estimator';

interface EstimateTxFeeCliOptions {
  baseFee?: string;
  horizonUrl?: string;
  feeStatsFile?: string;
  simulation?: string;
  passphrase?: string;
  network?: string;
  assumeBaseFee?: string;
  assumeSorobanInclusionFee?: string;
  json?: boolean;
}

function readJsonFile<T>(filePath: string, label: string): T {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to read ${label} file "${filePath}": ${message}`);
  }

  try {
    return JSON.parse(raw) as T;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in ${label} file "${filePath}": ${message}`);
  }
}

function resolveNetworkPassphrase(options: EstimateTxFeeCliOptions): string {
  if (options.passphrase) return options.passphrase;
  const network = (options.network ?? 'testnet').toLowerCase();
  if (network === 'public' || network === 'mainnet') return Networks.PUBLIC;
  if (network === 'futurenet') return Networks.FUTURENET;
  return Networks.TESTNET;
}

function resolveEnvelopeInput(arg: string): string {
  if (arg.startsWith('@')) {
    const filePath = arg.slice(1);
    return fs.readFileSync(filePath, 'utf8').trim();
  }
  return arg.trim();
}

export function registerTxFeeEstimatorCommands(program: Command): void {
  program
    .command('estimate-tx-fee <envelopes...>')
    .description(
      'Estimate minimum and observed Stellar fee requirements for classic or Soroban transaction envelopes (read-only)',
    )
    .option('--base-fee <stroops>', 'Explicit base fee per operation in stroops')
    .option('--horizon-url <url>', 'Optional Horizon endpoint URL to query /fee_stats (read-only)')
    .option('--fee-stats-file <path>', 'Path to offline Horizon /fee_stats JSON snapshot')
    .option(
      '--simulation <path>',
      'Path to Soroban RPC simulateTransaction JSON result for Soroban fee estimation',
    )
    .option(
      '--network <network>',
      'Network shorthand for passphrase resolution: testnet | public | futurenet',
      'testnet',
    )
    .option('--passphrase <passphrase>', 'Explicit Stellar network passphrase')
    .option(
      '--assume-base-fee <stroops>',
      'Offline base fee assumption in stroops when Horizon fee stats are unavailable',
    )
    .option(
      '--assume-soroban-inclusion-fee <stroops>',
      'Offline Soroban inclusion fee assumption in stroops',
    )
    .option('-j, --json', 'Output machine-readable JSON')
    .action(async (envelopes: string[], options: EstimateTxFeeCliOptions) => {
      try {
        const networkPassphrase = resolveNetworkPassphrase(options);
        const feeStats = options.feeStatsFile
          ? readJsonFile<HorizonFeeStatsInput>(options.feeStatsFile, 'fee-stats')
          : undefined;
        const sorobanSimulation = options.simulation
          ? readJsonFile<SorobanSimulationInput>(options.simulation, 'simulation')
          : undefined;

        const offlineAssumptions =
          options.assumeBaseFee || options.assumeSorobanInclusionFee
            ? {
                baseFeeStroops: options.assumeBaseFee,
                sorobanInclusionFeeStroops: options.assumeSorobanInclusionFee,
              }
            : undefined;

        const sharedOptions = {
          networkPassphrase,
          baseFeeStroops: options.baseFee,
          horizonUrl: options.horizonUrl,
          feeStats,
          sorobanSimulation,
          offlineAssumptions,
        };

        if (envelopes.length === 1) {
          const estimate = await estimateTransactionFee({
            ...sharedOptions,
            envelopeXdr: resolveEnvelopeInput(envelopes[0]),
            label: envelopes[0].startsWith('@') ? envelopes[0].slice(1) : 'transaction-1',
          });

          if (options.json) {
            process.stdout.write(`${JSON.stringify(estimate, null, 2)}\n`);
          } else {
            process.stdout.write(`${formatTransactionFeeEstimate(estimate)}\n`);
          }

          if (estimate.status === 'invalid') {
            process.exitCode = 1;
          }
          return;
        }

        const report = await compareTransactionFeeEstimates({
          defaults: sharedOptions,
          items: envelopes.map((raw, idx) => ({
            envelopeXdr: resolveEnvelopeInput(raw),
            label: raw.startsWith('@') ? raw.slice(1) : `transaction-${idx + 1}`,
          })),
        });

        if (options.json) {
          process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        } else {
          process.stdout.write(`${formatFeeComparisonReport(report)}\n`);
        }

        if (report.counts.invalid > 0) {
          process.exitCode = 1;
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (options.json) {
          process.stdout.write(`${JSON.stringify({ ok: false, error: { message } }, null, 2)}\n`);
        } else {
          process.stderr.write(`Error: ${message}\n`);
        }
        process.exitCode = 1;
      }
    });
}
