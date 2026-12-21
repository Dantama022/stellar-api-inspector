import { Command } from 'commander';
import ora from 'ora';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import {
  validateLedgerInclusionHash,
  verifyLedgerInclusion,
} from '../../services/tx-ledger-inclusion';
import { formatLedgerInclusionReport } from '../../output/tx-ledger-inclusion-report';
import {
  auditSequenceQueue,
  validateSequenceQueueAccount,
} from '../../services/sequence-queue-audit';
import { formatSequenceQueueReport } from '../../output/sequence-queue-report';
import { auditLiquidityPool, validatePoolId } from '../../services/liquidity-pool-consistency-audit';
import { formatPoolAuditReport } from '../../output/liquidity-pool-audit-report';
import { reconcileAssetFlow } from '../../services/asset-flow-reconciliation';
import { formatAssetFlowReport } from '../../output/asset-flow-report';
import { ExitCode, exitCodeForError } from '../exit-codes';

interface CommonOptions {
  horizon: string;
  json?: boolean;
  output?: string;
}

const DEFAULT_HORIZON = 'https://horizon-testnet.stellar.org';

function startSpinner(text: string, json: boolean) {
  return json ? { succeed: () => undefined, fail: () => undefined } : ora(text).start();
}

function emit(data: unknown, options: CommonOptions, text: string): void {
  const body = options.json
    ? JSON.stringify({ ok: true, data }, null, 2)
    : // eslint-disable-next-line no-control-regex
      text.replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '');
  if (options.output) {
    fs.writeFileSync(options.output, body, 'utf8');
    process.stderr.write(chalk.green(`[SUCCESS] Output saved to ${options.output}\n`));
  } else {
    process.stdout.write((options.json ? body : text) + '\n');
  }
}

function fail(message: string, options: CommonOptions, spinner?: { fail: (m?: string) => void }, exitCode: number = ExitCode.INVALID_INPUT) {
  spinner?.fail(message);
  if (options.json) outputJsonError(message, exitCode);
  logger.error(message);
  process.exit(exitCode);
}

export function registerFreezyyyArchCommands(program: Command): void {
  program
    .command('tx-ledger-inclusion <hash>')
    .description('Read-only verification that a transaction is included in a closed ledger')
    .option('-h, --horizon <url>', 'Horizon server endpoint', DEFAULT_HORIZON)
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(async (hash: string, options: CommonOptions) => {
      if (options.json) logger.setJsonMode(true);
      const validation = validateLedgerInclusionHash(hash);
      if (!validation.valid) fail(validation.error as string, options);
      const spinner = startSpinner('Verifying ledger inclusion...', !!options.json);
      try {
        const report = await verifyLedgerInclusion(options.horizon, hash);
        spinner.succeed('Ledger inclusion verification complete.');
        emit(report, options, formatLedgerInclusionReport(report));
      } catch (err: unknown) {
        fail(err instanceof Error ? err.message : String(err), options, spinner, exitCodeForError(err));
      }
    });

  program
    .command('sequence-queue <accountId> [envelopes...]')
    .description('Read-only audit of account sequence gaps and conflicts across supplied envelopes')
    .option('-f, --file <path>', 'File with one base64 envelope XDR per line')
    .option('-n, --network-passphrase <passphrase>', 'Network passphrase used to decode envelopes')
    .option('-h, --horizon <url>', 'Horizon server endpoint', DEFAULT_HORIZON)
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      async (
        accountId: string,
        envelopes: string[],
        options: CommonOptions & { file?: string; networkPassphrase?: string },
      ) => {
        if (options.json) logger.setJsonMode(true);
        const validation = validateSequenceQueueAccount(accountId);
        if (!validation.valid) fail(validation.error as string, options);
        const inputs = [...envelopes];
        if (options.file) {
          try {
            inputs.push(
              ...fs
                .readFileSync(options.file, 'utf8')
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter(Boolean),
            );
          } catch (err) {
            fail(`Could not read ${options.file}: ${err instanceof Error ? err.message : err}`, options, undefined, exitCodeForError(err));
          }
        }
        const spinner = startSpinner('Auditing sequence queue...', !!options.json);
        try {
          const report = await auditSequenceQueue(options.horizon, accountId, inputs, {
            networkPassphrase: options.networkPassphrase,
          });
          spinner.succeed('Sequence queue audit complete.');
          emit(report, options, formatSequenceQueueReport(report));
        } catch (err: unknown) {
          fail(err instanceof Error ? err.message : String(err), options, spinner, exitCodeForError(err));
        }
      },
    );

  program
    .command('pool-audit <poolId>')
    .description('Read-only consistency audit of a liquidity pool (assets, reserves, fee, share supply)')
    .option('--max-pages <count>', 'Maximum trustline pages for share-supply reconciliation', '10')
    .option('-h, --horizon <url>', 'Horizon server endpoint', DEFAULT_HORIZON)
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(async (poolId: string, options: CommonOptions & { maxPages: string }) => {
      if (options.json) logger.setJsonMode(true);
      const validation = validatePoolId(poolId);
      const maxPages = Number.parseInt(options.maxPages, 10);
      if (!validation.valid) fail(validation.error as string, options);
      if (!Number.isInteger(maxPages) || maxPages < 1) fail('--max-pages must be a positive integer', options);
      const spinner = startSpinner('Auditing liquidity pool...', !!options.json);
      try {
        const report = await auditLiquidityPool(options.horizon, poolId, { maxPages });
        spinner.succeed('Liquidity pool audit complete.');
        emit(report, options, formatPoolAuditReport(report));
      } catch (err: unknown) {
        fail(err instanceof Error ? err.message : String(err), options, spinner, exitCodeForError(err));
      }
    });

  program
    .command('asset-flow <hash>')
    .description('Read-only reconciliation of transfer operation amounts by account and asset')
    .option('--max-pages <count>', 'Maximum operation/effect pages to retrieve', '10')
    .option('--no-effects', 'Skip comparison against reported effects')
    .option('-h, --horizon <url>', 'Horizon server endpoint', DEFAULT_HORIZON)
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(async (hash: string, options: CommonOptions & { maxPages: string; effects: boolean }) => {
      if (options.json) logger.setJsonMode(true);
      const validation = validateLedgerInclusionHash(hash);
      const maxPages = Number.parseInt(options.maxPages, 10);
      if (!validation.valid) fail(validation.error as string, options);
      if (!Number.isInteger(maxPages) || maxPages < 1) fail('--max-pages must be a positive integer', options);
      const spinner = startSpinner('Reconciling asset flow...', !!options.json);
      try {
        const report = await reconcileAssetFlow(options.horizon, hash, {
          maxPages,
          compareEffects: options.effects,
        });
        spinner.succeed('Asset flow reconciliation complete.');
        emit(report, options, formatAssetFlowReport(report));
      } catch (err: unknown) {
        fail(err instanceof Error ? err.message : String(err), options, spinner, exitCodeForError(err));
      }
    });
}
