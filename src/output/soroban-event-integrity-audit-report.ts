/**
 * Human-readable formatter for the Soroban RPC Event Response Integrity and
 * Cursor Continuity Audit report (ISSUE-430).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  SorobanEventIntegrityReport,
  EventAuditFindingSeverity,
} from '../services/soroban-event-integrity-audit';

function findingSeverityCell(severity: EventAuditFindingSeverity): string {
  switch (severity) {
    case 'error':
      return chalk.red('ERROR');
    case 'warning':
      return chalk.yellow('WARNING');
    case 'info':
      return chalk.blue('INFO');
  }
}

function yn(value: boolean): string {
  return value ? chalk.green('yes') : chalk.red('no');
}

function count(n: number, warnIfNonZero = false): string {
  if (warnIfNonZero && n > 0) return chalk.yellow(String(n));
  return String(n);
}

function errCount(n: number): string {
  return n > 0 ? chalk.red(String(n)) : chalk.green(String(n));
}

export function formatSorobanEventIntegrityReport(
  report: SorobanEventIntegrityReport,
): string {
  let text = `\n${chalk.bold.green(
    '=== Soroban RPC Event Response Integrity and Cursor Continuity Audit ===',
  )}\n\n`;

  // Overview
  text += `${chalk.bold.cyan('--- Overview ---')}\n`;
  const overviewRows: string[][] = [
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Pages Inspected', String(report.pagesInspected)],
    ['Total Events Inspected', String(report.totalEventsInspected)],
    ['Duplicate Events', errCount(report.summary.duplicateEvents)],
    ['Cursor Issues', errCount(report.summary.cursorIssues)],
    ['Out-of-Order Events', errCount(report.summary.outOfOrderEvents)],
    ['Ledger Sequence Gaps', count(report.summary.ledgerGaps, true)],
    ['Errors / Warnings', `${errCount(report.summary.errorCount)} / ${count(report.summary.warningCount, true)}`],
  ];
  text += formatTable(overviewRows);

  // Cursor analysis
  text += `\n${chalk.bold.cyan('--- Cursor Analysis ---')}\n`;
  const cursorRows: string[][] = [
    ['Property', 'Value'],
    ['Total Cursor IDs', String(report.cursorAnalysis.totalCursors)],
    ['Duplicate Cursor IDs', errCount(report.cursorAnalysis.duplicateCursors)],
    ['Monotonically Increasing', yn(report.cursorAnalysis.monotonicallyIncreasing)],
    ['Non-Monotonic Pairs', errCount(report.cursorAnalysis.nonMonotonicPairs.length)],
  ];
  text += formatTable(cursorRows);

  if (report.cursorAnalysis.nonMonotonicPairs.length > 0) {
    text += `\n  ${chalk.red('Non-monotonic cursor transitions (first 5):')}\n`;
    const rows: string[][] = [['Prev ID', 'Next ID']];
    for (const pair of report.cursorAnalysis.nonMonotonicPairs.slice(0, 5)) {
      rows.push([pair.prevId, pair.nextId]);
    }
    text += formatTable(rows);
  }

  // Page boundary analysis
  if (report.pageBoundaryAnalysis.pageCount > 1) {
    text += `\n${chalk.bold.cyan('--- Page Boundary Analysis ---')}\n`;
    const boundaryRows: string[][] = [
      ['Property', 'Value'],
      ['Pages Compared', String(report.pageBoundaryAnalysis.pageCount)],
      ['Cursor Regressions', errCount(report.pageBoundaryAnalysis.cursorRegressions.length)],
      ['latestLedger Regressions', count(report.pageBoundaryAnalysis.latestLedgerRegressions.length, true)],
    ];
    text += formatTable(boundaryRows);

    if (report.pageBoundaryAnalysis.cursorRegressions.length > 0) {
      text += `\n  ${chalk.red('Cursor regressions across page boundaries:')}\n`;
      const rows: string[][] = [['Page', 'Next Page', 'Page Cursor', 'Next Page First ID']];
      for (const r of report.pageBoundaryAnalysis.cursorRegressions) {
        rows.push([r.pageLabel, r.nextPageLabel, r.pageCursor, r.nextPageFirstEventId]);
      }
      text += formatTable(rows);
    }

    if (report.pageBoundaryAnalysis.latestLedgerRegressions.length > 0) {
      text += `\n  ${chalk.yellow('latestLedger regressions:')}\n`;
      const rows: string[][] = [['Page', 'latestLedger', 'Next Page', 'latestLedger']];
      for (const r of report.pageBoundaryAnalysis.latestLedgerRegressions) {
        rows.push([
          r.pageLabel,
          String(r.thisLatestLedger),
          r.nextPageLabel,
          String(r.nextLatestLedger),
        ]);
      }
      text += formatTable(rows);
    }
  }

  // Ledger sequence analysis
  text += `\n${chalk.bold.cyan('--- Ledger Sequence Analysis ---')}\n`;
  const lsa = report.ledgerSequenceAnalysis;
  const ledgerRows: string[][] = [
    ['Property', 'Value'],
    ['Min Ledger Observed', lsa.minLedger !== undefined ? String(lsa.minLedger) : '—'],
    ['Max Ledger Observed', lsa.maxLedger !== undefined ? String(lsa.maxLedger) : '—'],
    ['Distinct Ledgers', String(lsa.observedLedgers.length)],
    [
      'Ledger Sequence Gaps',
      lsa.ledgerGaps.length > 0
        ? chalk.yellow(`${lsa.ledgerGaps.length} gap(s) — may be legitimate (no matching events)`)
        : chalk.green('none within observed range'),
    ],
    ['Out-of-Range Events', lsa.outOfRangeEvents.length > 0 ? chalk.yellow(String(lsa.outOfRangeEvents.length)) : chalk.green('none')],
  ];
  text += formatTable(ledgerRows);

  // Findings
  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += chalk.green('  No integrity issues detected.\n');
  } else {
    const rows: string[][] = [['Severity', 'Category', 'Title']];
    for (const f of report.findings) {
      rows.push([findingSeverityCell(f.severity), f.category, f.title]);
    }
    text += formatTable(rows);

    // Print descriptions for errors and warnings
    for (const f of report.findings.filter((f) => f.severity === 'error' || f.severity === 'warning')) {
      text += `\n  ${f.severity === 'error' ? chalk.red('[ERROR]') : chalk.yellow('[WARNING]')} ${f.title}\n`;
      text += `  ${chalk.gray(f.description)}\n`;
    }
  }

  text += `\n${chalk.gray(report.scope.description)}\n`;
  return text;
}
