/**
 * Human-readable formatter for the Stellar Core Ledger Close Metadata
 * Consistency and Hash Reference Audit report (ISSUE-301).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  LedgerMetaAuditReport,
  CheckStatus,
  FindingSeverity,
} from '../services/stellar-core-ledger-meta-audit';

function statusCell(status: CheckStatus): string {
  switch (status) {
    case 'pass':
      return chalk.green('PASS');
    case 'fail':
      return chalk.red('FAIL');
    case 'skipped':
      return chalk.gray('SKIPPED');
  }
}

function severityCell(severity: FindingSeverity): string {
  switch (severity) {
    case 'critical':
      return chalk.red('CRITICAL');
    case 'error':
      return chalk.red('ERROR');
    case 'warning':
      return chalk.yellow('WARNING');
    case 'info':
      return chalk.blue('INFO');
  }
}

export function formatLedgerMetaAuditReport(report: LedgerMetaAuditReport): string {
  let text = `\n${chalk.bold.green('=== Stellar Core Ledger Close Metadata Consistency Audit ===')}\n\n`;

  // Overview
  text += `${chalk.bold.cyan('--- Overview ---')}\n`;
  text += formatTable([
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Headers Supplied', String(report.headersSupplied)],
    ['Close-Meta Records', String(report.closeMetaSupplied)],
    ['Checks Total', String(report.summary.checksTotal)],
    ['Passed', chalk.green(String(report.summary.checksPassed))],
    ['Failed', report.summary.checksFailed > 0 ? chalk.red(String(report.summary.checksFailed)) : chalk.green('0')],
    ['Skipped', chalk.gray(String(report.summary.checksSkipped))],
    ['Errors', report.summary.errorCount > 0 ? chalk.red(String(report.summary.errorCount)) : chalk.green('0')],
    ['Warnings', report.summary.warningCount > 0 ? chalk.yellow(String(report.summary.warningCount)) : chalk.green('0')],
  ]);

  // Checks
  if (report.checks.length > 0) {
    text += `\n${chalk.bold.cyan('--- Checks ---')}\n`;
    const rows: string[][] = [['Check', 'Status', 'Detail']];
    for (const c of report.checks) {
      rows.push([c.description, statusCell(c.status), c.detail ?? '—']);
    }
    text += formatTable(rows);
  }

  // Findings
  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += chalk.green('  No inconsistencies detected.\n');
  } else {
    const rows: string[][] = [['Severity', 'Ledger', 'Category', 'Title']];
    for (const f of report.findings) {
      rows.push([
        severityCell(f.severity),
        f.ledgerSeq !== undefined ? String(f.ledgerSeq) : '—',
        f.category,
        f.title,
      ]);
    }
    text += formatTable(rows);
  }

  text += `\n${chalk.gray(report.scope.description)}\n`;
  return text;
}
