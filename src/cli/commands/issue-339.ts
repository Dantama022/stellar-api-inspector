/**
 * ISSUE-339: Legacy Inflation Destination Inspector
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { readFileSync } from 'fs';
import { StrKey } from '@stellar/stellar-sdk';
import { logger } from '../../utils/logger';
import { formatTable } from '../../utils/formatters';
import { outputJson, outputJsonError } from '../../output/json';
import {
  inspectInflationDestination,
  inspectInflationDestinationOffline,
  InflationDestinationInspection,
} from '../../inspectors/inflation-destination';
import { ExitCode, exitCodeForError, exitCodeForMissingResult } from '../exit-codes';

function formatInspection(inspection: InflationDestinationInspection): string {
  let text = `\n${chalk.bold.green('=== Legacy Inflation Destination ===')}\n\n`;
  text += formatTable([
    ['Field', 'Value'],
    ['Account ID', inspection.accountId ?? 'not provided'],
    ['Source', inspection.source],
    ['Field present', inspection.fieldPresent ? `yes (${inspection.fieldName})` : 'no'],
    ['Original value', inspection.originalValue ?? '-'],
    ['Validation', inspection.validation.status.toUpperCase()],
    ['Legacy mechanism', 'inflation (INACTIVE)'],
  ]);

  text += `\n${chalk.bold.cyan('--- Validation ---')}\n`;
  text += `${inspection.validation.valid ? chalk.green(inspection.validation.diagnostic) : chalk.yellow(inspection.validation.diagnostic)}\n`;

  text += `\n${chalk.bold.cyan('--- Legacy Status ---')}\n`;
  text += `${chalk.yellow('INACTIVE')}: ${inspection.legacyStatus.explanation}\n`;

  text += `\n${chalk.bold.cyan('--- Boundaries ---')}\n`;
  for (const boundary of inspection.boundaries) text += `  - ${boundary}\n`;
  return text;
}

export function registerIssue339Commands(program: Command): void {
  program
    .command('inflation-destination [accountId]')
    .description(
      'Inspect the legacy, inactive inflation destination field of an account from Horizon or an offline fixture (ISSUE-339)',
    )
    .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
    .option('-f, --file <path>', 'Inspect a historical account response JSON file offline')
    .option('-j, --json', 'Output raw JSON')
    .action(
      async (
        accountId: string | undefined,
        options: { horizon: string; file?: string; json?: boolean },
      ) => {
        if (options.json) logger.setJsonMode(true);

        if (Boolean(accountId) === Boolean(options.file)) {
          const message = 'Provide exactly one of an account ID or --file <path>.';
          if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
          logger.error(message);
          process.exit(ExitCode.INVALID_INPUT);
        }

        let inspection: InflationDestinationInspection | null;

        if (options.file) {
          let raw: unknown;
          try {
            raw = JSON.parse(readFileSync(options.file, 'utf8'));
          } catch (err: unknown) {
            const message = `Unable to read fixture ${options.file}: ${err instanceof Error ? err.message : String(err)}`;
            if (options.json) outputJsonError(message, exitCodeForError(err));
            logger.error(message);
            process.exit(exitCodeForError(err));
          }
          const offline = inspectInflationDestinationOffline(raw);
          if (!offline.inspection) {
            const message = offline.error ?? 'Failed to inspect fixture';
            if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
            logger.error(message);
            process.exit(ExitCode.INVALID_INPUT);
          }
          inspection = offline.inspection;
        } else {
          if (!StrKey.isValidEd25519PublicKey(accountId as string)) {
            const message =
              'Invalid Stellar account ID. Must be a 56-character string starting with G.';
            if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
            logger.error(message);
            process.exit(ExitCode.INVALID_INPUT);
          }
          inspection = await inspectInflationDestination(options.horizon, accountId as string);
          if (!inspection) {
            const message = 'Account not found or Horizon unreachable';
            if (options.json) outputJsonError(message, exitCodeForMissingResult());
            logger.error(message);
            process.exit(exitCodeForMissingResult());
          }
        }

        if (options.json) {
          outputJson(inspection);
          return;
        }
        process.stdout.write(formatInspection(inspection) + '\n');
      },
    );
}
