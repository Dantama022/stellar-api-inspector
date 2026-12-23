/**
 * ISSUE-362: Diagnostic Baseline and Regression Comparison
 *
 * CLI commands:
 *   baseline create <report> <output>   — save a normalized baseline from a report
 *   baseline compare <baseline> <report> — compare a report against a saved baseline
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import { formatTable } from '../../utils/formatters';
import {
  createBaseline,
  compareToBaseline,
  loadBaselineFile,
  loadReportFile,
  saveBaselineFile,
  ComparedFinding,
  RegressionThreshold,
} from '../../services/diagnostic-baseline';

// ---------------------------------------------------------------------------
// Helpers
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
// Formatters
// ---------------------------------------------------------------------------

const CLASS_COLOR: Record<ComparedFinding['classification'], chalk.Chalk> = {
  new: chalk.red,
  resolved: chalk.green,
  unchanged: chalk.gray,
  modified: chalk.yellow,
};

const CLASS_ICON: Record<ComparedFinding['classification'], string> = {
  new: '+',
  resolved: '✓',
  unchanged: '·',
  modified: '~',
};

const SEV_COLOR: Record<string, chalk.Chalk> = {
  error: chalk.red,
  warning: chalk.yellow,
  info: chalk.cyan,
};

function colorSev(s: string): string {
  return (SEV_COLOR[s] ?? chalk.white)(s);
}

function formatCompareReport(report: ReturnType<typeof compareToBaseline>): string {
  let text = `\n${chalk.bold.green('=== Diagnostic Baseline Comparison ===')}\n\n`;

  text += formatTable([
    ['Property', 'Value'],
    ['Baseline label', report.baselineLabel],
    ['Baseline created', report.baselineCreatedAt],
    ['Baseline scope', report.baselineScope ?? '(not set)'],
    ['Current scope', report.currentScope ?? '(not set)'],
    ['Scope mismatch', report.scopeMismatch ? chalk.yellow('YES') : 'No'],
    ['Baseline findings', String(report.totalBaseline)],
    ['Current findings', String(report.totalCurrent)],
    ['New', report.newCount > 0 ? chalk.red(String(report.newCount)) : '0'],
    ['Resolved', report.resolvedCount > 0 ? chalk.green(String(report.resolvedCount)) : '0'],
    ['Modified', report.modifiedCount > 0 ? chalk.yellow(String(report.modifiedCount)) : '0'],
    ['Unchanged', String(report.unchangedCount)],
    ['Regression', report.hasRegression ? chalk.bold.red('YES') : chalk.green('No')],
  ]);

  if (report.warnings.length > 0) {
    text += `\n${chalk.bold.yellow('--- Warnings ---')}\n`;
    for (const w of report.warnings) text += `  ${chalk.yellow('⚠')} ${w}\n`;
  }

  const toShow = report.findings.filter((f) => f.classification !== 'unchanged');
  if (toShow.length > 0) {
    text += `\n${chalk.bold.cyan('--- Changed Findings ---')}\n`;
    for (const f of toShow) {
      const color = CLASS_COLOR[f.classification];
      const icon = CLASS_ICON[f.classification];
      const sevDisplay =
        f.classification === 'modified'
          ? `${colorSev(f.baselineSeverity ?? '?')} → ${colorSev(f.severity)}`
          : colorSev(f.severity);
      text += `${color(`[${icon}]`)} ${chalk.bold(f.classification.toUpperCase())} `;
      text += `[${sevDisplay}] ${f.kind}`;
      if (f.scope) text += ` (${f.scope})`;
      text += `\n    ${f.message}\n`;
      if (f.classification === 'modified' && f.baselineMessage && f.baselineMessage !== f.message) {
        text += `    ${chalk.gray('was:')} ${f.baselineMessage}\n`;
      }
    }
  }

  if (toShow.length === 0 && report.compatible) {
    text += chalk.green('\nAll findings are unchanged.\n');
  }

  text += `\n${chalk.bold.cyan('--- Limitations ---')}\n`;
  for (const l of report.limitations) text += `  ${chalk.gray('·')} ${l}\n`;

  return text;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

const VALID_THRESHOLDS: RegressionThreshold[] = ['error', 'warning', 'info', 'none'];

export function registerIssue362Commands(program: Command): void {
  const baseline = program
    .command('baseline')
    .description(
      'Save a diagnostic baseline from a report and compare later reports against it (ISSUE-362)',
    );

  // ── baseline create ──────────────────────────────────────────────────────

  baseline
    .command('create <report> <output>')
    .description('Create a versioned baseline file from a JSON diagnostic report')
    .option('--label <label>', 'Override the auto-detected baseline label')
    .option('--scope <scope>', 'Override the auto-detected inspection scope')
    .option('-j, --json', 'Output summary as JSON')
    .option('-o, --output-summary <path>', 'Save summary to file')
    .action(
      (
        reportPath: string,
        outputPath: string,
        options: { label?: string; scope?: string; json?: boolean; outputSummary?: string },
      ) => {
        if (options.json) logger.setJsonMode(true);

        const { report, error: reportErr } = loadReportFile(reportPath);
        if (reportErr) fail(reportErr, options.json);

        const bl = createBaseline(report, {
          label: options.label,
          scope: options.scope,
        });

        // Never overwrite an existing baseline silently — refuse if file exists
        if (fs.existsSync(outputPath)) {
          fail(
            `Baseline file "${outputPath}" already exists. Delete or rename it before creating a new baseline.`,
            options.json,
          );
        }

        saveBaselineFile(outputPath, bl);

        const summary = {
          baselineFile: outputPath,
          label: bl.label,
          scope: bl.scope,
          createdAt: bl.createdAt,
          findingCount: bl.findingCount,
        };

        const text =
          `\n${chalk.bold.green('=== Baseline Created ===')}\n\n` +
          formatTable([
            ['Property', 'Value'],
            ['Output file', outputPath],
            ['Label', bl.label],
            ['Scope', bl.scope ?? '(not set)'],
            ['Created at', bl.createdAt],
            ['Findings captured', String(bl.findingCount)],
          ]) +
          chalk.green('\n✓ Baseline saved. Use "baseline compare" to track regressions.\n');

        const summaryOptions = { json: options.json, output: options.outputSummary };
        emit(summary, summaryOptions, text);
      },
    );

  // ── baseline compare ─────────────────────────────────────────────────────

  baseline
    .command('compare <baseline> <report>')
    .description('Compare a diagnostic report against a saved baseline')
    .option(
      '--fail-on <threshold>',
      `Exit non-zero when new/modified findings meet this severity: ${VALID_THRESHOLDS.join(', ')} (default: error)`,
      'error',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (
        baselinePath: string,
        reportPath: string,
        options: { failOn: string; json?: boolean; output?: string },
      ) => {
        if (options.json) logger.setJsonMode(true);

        if (!VALID_THRESHOLDS.includes(options.failOn as RegressionThreshold)) {
          fail(
            `Invalid --fail-on value "${options.failOn}". Valid values: ${VALID_THRESHOLDS.join(', ')}`,
            options.json,
          );
        }

        const { baseline: bl, error: blErr } = loadBaselineFile(baselinePath);
        if (blErr) fail(blErr, options.json);

        const { report, error: reportErr } = loadReportFile(reportPath);
        if (reportErr) fail(reportErr, options.json);

        const result = compareToBaseline(bl!, report, {
          regressionThreshold: options.failOn as RegressionThreshold,
        });

        if (!result.compatible) {
          const msg = result.warnings[0] ?? 'Baseline and report are incompatible.';
          if (options.json) outputJsonError(msg);
          process.stderr.write(chalk.red(`Error: ${msg}\n`));
          process.exit(2);
        }

        emit(result, options, formatCompareReport(result));

        if (result.hasRegression) process.exitCode = 1;
      },
    );
}
