/**
 * ISSUE-332: Human-readable formatter for the asset authorization flag
 * transition inspector.
 *
 * Pure function — no I/O, no side effects.
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import {
  AUTH_FLAG_DEFINITIONS,
  AUTH_FLAG_KEYS,
  type AuthFlagDiagnostic,
  type IssuerAuthFlagReport,
  type ReportStatus,
} from '../services/issuer-auth-flag-transitions';

function statusColor(status: ReportStatus): string {
  switch (status) {
    case 'ok':
      return chalk.green(status.toUpperCase());
    case 'warning':
      return chalk.yellow(status.toUpperCase());
    case 'error':
      return chalk.red(status.toUpperCase());
    case 'inconclusive':
      return chalk.gray(status.toUpperCase());
  }
}

function severityIcon(severity: AuthFlagDiagnostic['severity']): string {
  switch (severity) {
    case 'error':
      return chalk.red('✗');
    case 'warning':
      return chalk.yellow('⚠');
    case 'info':
      return chalk.cyan('ℹ');
  }
}

export function formatIssuerAuthFlagTransitionReport(report: IssuerAuthFlagReport): string {
  let text = `\n${chalk.bold.green('=== Asset Issuer Authorization Flag Transitions ===')}\n\n`;

  // ── Overview ────────────────────────────────────────────────────────────
  text += formatTable([
    ['Field', 'Value'],
    ['Issuer', report.issuer],
    ['Source', report.source === 'horizon' ? `Horizon (${report.horizonUrl ?? 'unknown'})` : 'Saved account response'],
    ['Generated At', report.generatedAt],
    ['Status', statusColor(report.status)],
    ['Comparison', report.comparison ? report.comparison.status : 'not requested'],
  ]);

  // ── Observed configuration ──────────────────────────────────────────────
  text += `\n${chalk.bold.cyan('--- Observed Authorization Flags (current) ---')}\n`;
  if (report.current.flags) {
    const rows: string[][] = [['Flag', 'Observed', 'Definition']];
    for (const key of AUTH_FLAG_KEYS) {
      const enabled = report.current.flags[key];
      rows.push([
        `${key} (${AUTH_FLAG_DEFINITIONS[key].label})`,
        enabled ? chalk.yellow('SET') : chalk.green('NOT SET'),
        AUTH_FLAG_DEFINITIONS[key].definition,
      ]);
    }
    text += formatTable(rows);
  } else {
    text += chalk.gray('  Authorization flags unavailable — see metadata issues below.\n');
  }

  // ── Comparison ──────────────────────────────────────────────────────────
  if (report.comparison) {
    const c = report.comparison;
    text += `\n${chalk.bold.cyan('--- Snapshot Comparison ---')}\n`;
    text += `  Status: ${c.status}\n`;
    text += `  Added flags:     ${c.addedFlags.length > 0 ? c.addedFlags.join(', ') : 'none'}\n`;
    text += `  Removed flags:   ${c.removedFlags.length > 0 ? c.removedFlags.join(', ') : 'none'}\n`;
    text += `  Unchanged flags: ${c.unchangedFlags.length > 0 ? c.unchangedFlags.join(', ') : 'none'}\n`;
    if (c.transitions.length > 0) {
      text += '\n';
      const rows: string[][] = [['Flag', 'Change', 'Observed', 'Inferred consequence']];
      for (const t of c.transitions) {
        rows.push([
          t.flag,
          t.change === 'added' ? chalk.yellow('added') : chalk.cyan('removed'),
          t.observed,
          t.inferred,
        ]);
      }
      text += formatTable(rows);
    }
  }

  // ── Diagnostics ─────────────────────────────────────────────────────────
  text += `\n${chalk.bold.cyan('--- Diagnostics ---')}\n`;
  if (report.diagnostics.length === 0) {
    text += chalk.green('  No diagnostics.\n');
  } else {
    for (const d of report.diagnostics) {
      text += `  ${severityIcon(d.severity)} [${d.scope}] ${chalk.bold(d.code)}\n`;
      text += `     ${d.message}\n\n`;
    }
  }

  // ── Metadata issues ─────────────────────────────────────────────────────
  if (report.metadataIssues.length > 0) {
    text += `\n${chalk.bold.yellow('--- Missing or Malformed Account Metadata ---')}\n`;
    for (const m of report.metadataIssues) {
      text += `${chalk.yellow('⚠')} ${m}\n`;
    }
    text += '\n';
  }

  text += chalk.gray(`\n${report.scopeNote}\n`);
  text += chalk.gray(
    'This report is read-only. Inferred consequences are not evidence of intent and do not\n' +
      'describe the authorization state of any individual trustline.\n',
  );

  return text;
}
