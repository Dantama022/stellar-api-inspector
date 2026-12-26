/**
 * ISSUE-409: Stellar Application Integration Configuration Validator
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import { formatTable } from '../../utils/formatters';
import {
  loadConfigFile,
  validateAppConfig,
  ValidationProfile,
  AppConfigValidationReport,
  ConfigFinding,
} from '../../services/app-config-validator';

// ---------------------------------------------------------------------------
// Output helper
// ---------------------------------------------------------------------------

function emit(data: unknown, options: { json?: boolean; output?: string }, text: string): void {
  const out = options.json ? JSON.stringify({ ok: true, data }, null, 2) : text;
  if (options.output) {
    // eslint-disable-next-line no-control-regex
    fs.writeFileSync(options.output, out.replace(/\u001b\[[0-9;]*m/g, ''), 'utf8');
    process.stderr.write(chalk.green(`[SUCCESS] Output saved to ${options.output}\n`));
  } else {
    process.stdout.write(out + '\n');
  }
}

function fail(message: string, json?: boolean): never {
  if (json) outputJsonError(message);
  process.stderr.write(chalk.red(`Error: ${message}\n`));
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Formatter
// ---------------------------------------------------------------------------

function levelColor(level: ConfigFinding['level']): (s: string) => string {
  if (level === 'error') return chalk.red;
  if (level === 'warning') return chalk.yellow;
  return chalk.cyan;
}

function levelIcon(level: ConfigFinding['level']): string {
  if (level === 'error') return '✗';
  if (level === 'warning') return '⚠';
  return 'ℹ';
}

function formatReport(report: AppConfigValidationReport): string {
  const statusLine = report.valid
    ? chalk.bold.green('✓ Configuration is valid')
    : chalk.bold.red('✗ Configuration has errors');

  let text = `\n${chalk.bold.green('=== Stellar Application Configuration Validator ===')}\n\n`;

  text += formatTable([
    ['Property', 'Value'],
    ['App name', report.appName ?? '(not set)'],
    ['Profile', report.profile],
    ['Status', statusLine],
    ['Errors', report.errorCount > 0 ? chalk.red(String(report.errorCount)) : '0'],
    ['Warnings', report.warningCount > 0 ? chalk.yellow(String(report.warningCount)) : '0'],
    ['Info', String(report.infoCount)],
  ]);

  if (report.findings.length === 0) {
    text += chalk.green('\nNo issues found.\n');
  } else {
    text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
    for (const f of report.findings) {
      const color = levelColor(f.level);
      const icon = levelIcon(f.level);
      text += `${color(icon)} [${f.field}] ${f.message}\n`;
    }
  }

  text += `\n${chalk.bold.cyan('--- Limitations ---')}\n`;
  for (const l of report.limitations) {
    text += `  ${chalk.gray('·')} ${l}\n`;
  }

  return text;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

const VALID_PROFILES: ValidationProfile[] = ['minimal', 'horizon', 'soroban', 'full'];

export function registerIssue409Commands(program: Command): void {
  program
    .command('validate-config <file>')
    .description(
      'Validate a Stellar application integration configuration file for correctness and consistency (ISSUE-409)',
    )
    .option(
      '--profile <profile>',
      `Validation profile: ${VALID_PROFILES.join(', ')} (default: minimal, or value set in config)`,
    )
    .option(
      '--check-reachability',
      'Perform HTTP reachability checks against configured endpoints (disabled by default)',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      async (
        filePath: string,
        options: {
          profile?: string;
          checkReachability?: boolean;
          json?: boolean;
          output?: string;
        },
      ) => {
        if (options.json) logger.setJsonMode(true);

        // Profile validation
        if (options.profile && !VALID_PROFILES.includes(options.profile as ValidationProfile)) {
          fail(
            `Invalid profile "${options.profile}". Valid profiles: ${VALID_PROFILES.join(', ')}`,
            options.json,
          );
        }

        // Load config file
        const loaded = loadConfigFile(filePath);
        if (!loaded.config) {
          fail(loaded.error ?? 'Failed to load configuration file', options.json);
        }

        const report = await validateAppConfig(loaded.config!, {
          profile: options.profile as ValidationProfile | undefined,
          reachabilityCheck: options.checkReachability,
        });

        emit(report, options, formatReport(report));

        if (!report.valid) process.exitCode = 1;
      },
    );
}
