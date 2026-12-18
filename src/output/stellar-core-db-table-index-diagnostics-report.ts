/**
 * Human-readable formatter for the Stellar Core Database Table and Index Health
 * Diagnostics report (ISSUE-300).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  DbTableIndexDiagnosticsReport,
  DiagnosticSeverity,
} from '../services/stellar-core-db-table-index-diagnostics';

function severityCell(severity: DiagnosticSeverity): string {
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

function bytes(n: number | undefined): string {
  if (n === undefined) return '—';
  if (n >= 1_073_741_824) return `${(n / 1_073_741_824).toFixed(2)} GB`;
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

export function formatDbTableIndexDiagnosticsReport(
  report: DbTableIndexDiagnosticsReport,
): string {
  let text = `\n${chalk.bold.green('=== Stellar Core Database Table and Index Health Diagnostics ===')}\n\n`;

  // Overview
  text += `${chalk.bold.cyan('--- Overview ---')}\n`;
  text += formatTable([
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Database Backend', report.backendType],
    ['Stellar Core Version', report.coreVersion ?? '(not supplied)'],
    ['Tables Inspected', String(report.summary.tablesInspected)],
    ['Indexes Inspected', String(report.summary.indexesInspected)],
    ['Schema Comparison', report.summary.schemaComparisonPerformed ? chalk.green('YES') : chalk.gray('NO')],
    ['Critical', report.summary.criticalCount > 0 ? chalk.red(String(report.summary.criticalCount)) : chalk.green('0')],
    ['Errors', report.summary.errorCount > 0 ? chalk.red(String(report.summary.errorCount)) : chalk.green('0')],
    ['Warnings', report.summary.warningCount > 0 ? chalk.yellow(String(report.summary.warningCount)) : chalk.green('0')],
  ]);

  // Schema comparison
  if (report.schemaReference) {
    const sc = report.schemaReference;
    text += `\n${chalk.bold.cyan(`--- Schema Comparison (reference: ${sc.referenceVersionLabel}) ---`)}\n`;
    const rows: string[][] = [['Category', 'Count', 'Objects']];
    rows.push([
      'Missing Tables',
      sc.missingTables.length > 0 ? chalk.yellow(String(sc.missingTables.length)) : chalk.green('0'),
      sc.missingTables.length > 0 ? sc.missingTables.join(', ') : '—',
    ]);
    rows.push([
      'Unexpected Tables',
      sc.unexpectedTables.length > 0 ? chalk.yellow(String(sc.unexpectedTables.length)) : chalk.green('0'),
      sc.unexpectedTables.length > 0 ? sc.unexpectedTables.join(', ') : '—',
    ]);
    rows.push([
      'Missing Indexes',
      sc.missingIndexes.length > 0 ? chalk.yellow(String(sc.missingIndexes.length)) : chalk.green('0'),
      sc.missingIndexes.length > 0 ? sc.missingIndexes.join(', ') : '—',
    ]);
    rows.push([
      'Unexpected Indexes',
      sc.unexpectedIndexes.length > 0 ? chalk.yellow(String(sc.unexpectedIndexes.length)) : chalk.green('0'),
      sc.unexpectedIndexes.length > 0 ? sc.unexpectedIndexes.join(', ') : '—',
    ]);
    text += formatTable(rows);
  }

  // Tables
  if (report.tables.length > 0) {
    text += `\n${chalk.bold.cyan('--- Tables ---')}\n`;
    const rows: string[][] = [['Table', 'Accessible', 'Est. Rows', 'Size', 'Issues']];
    for (const t of report.tables) {
      rows.push([
        t.name,
        t.accessible ? chalk.green('YES') : chalk.red('NO'),
        t.estimatedRowCount !== undefined ? t.estimatedRowCount.toLocaleString() : '—',
        bytes(t.sizeBytes),
        t.findings.length > 0 ? chalk.yellow(String(t.findings.length)) : chalk.green('0'),
      ]);
    }
    text += formatTable(rows);
  }

  // Indexes
  if (report.indexes.length > 0) {
    text += `\n${chalk.bold.cyan('--- Indexes ---')}\n`;
    const rows: string[][] = [['Index', 'Table', 'Accessible', 'Scans', 'Size', 'Issues']];
    for (const i of report.indexes) {
      rows.push([
        i.name,
        i.tableName,
        i.accessible ? chalk.green('YES') : chalk.red('NO'),
        i.scanCount !== undefined ? i.scanCount.toLocaleString() : '—',
        bytes(i.sizeBytes),
        i.findings.length > 0 ? chalk.yellow(String(i.findings.length)) : chalk.green('0'),
      ]);
    }
    text += formatTable(rows);
  }

  // Findings
  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += chalk.green('  No issues detected.\n');
  } else {
    const rows: string[][] = [['Severity', 'Category', 'Object', 'Title']];
    for (const f of report.findings) {
      rows.push([
        severityCell(f.severity),
        f.category,
        f.objectName ?? `(${f.objectType})`,
        f.title,
      ]);
    }
    text += formatTable(rows);
  }

  text += `\n${chalk.gray(report.scope.description)}\n`;
  return text;
}
