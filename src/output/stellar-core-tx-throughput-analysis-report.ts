/**
 * Human-readable formatter for the Stellar Core Transaction Processing Throughput
 * and Capacity Trend Analysis report (ISSUE-302).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  TxThroughputAnalysisReport,
  TrendDirection,
  ThroughputFindingSeverity,
} from '../services/stellar-core-tx-throughput-analysis';

function trendIcon(direction: TrendDirection): string {
  switch (direction) {
    case 'increasing':
      return chalk.green('↑ increasing');
    case 'decreasing':
      return chalk.yellow('↓ decreasing');
    case 'stable':
      return chalk.blue('→ stable');
    case 'insufficient-data':
      return chalk.gray('? insufficient data');
  }
}

function findingSeverityCell(severity: ThroughputFindingSeverity): string {
  switch (severity) {
    case 'error':
      return chalk.red('ERROR');
    case 'warning':
      return chalk.yellow('WARNING');
    case 'info':
      return chalk.blue('INFO');
  }
}

function tps(value: number | undefined): string {
  if (value === undefined) return '—';
  return `${value.toFixed(3)} tx/s`;
}

export function formatTxThroughputAnalysisReport(report: TxThroughputAnalysisReport): string {
  let text = `\n${chalk.bold.green('=== Stellar Core Transaction Throughput and Capacity Trend Analysis ===')}\n\n`;

  // Overview
  text += `${chalk.bold.cyan('--- Overview ---')}\n`;
  const overviewRows: string[][] = [
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Observations Supplied', String(report.observationsSupplied)],
  ];
  if (report.observationTimeRange) {
    overviewRows.push(['Earliest Observation', report.observationTimeRange.earliest]);
    overviewRows.push(['Latest Observation', report.observationTimeRange.latest]);
    overviewRows.push(['Total Duration', `${report.observationTimeRange.durationSeconds.toFixed(1)}s`]);
  }
  overviewRows.push(['Overall Processed TPS', tps(report.summary.overallProcessedTps)]);
  overviewRows.push(['Overall Submitted TPS', tps(report.summary.overallSubmittedTps)]);
  if (report.summary.totalProcessedDelta !== undefined) {
    overviewRows.push(['Total Processed Delta', report.summary.totalProcessedDelta.toLocaleString()]);
  }
  if (report.summary.totalFailedDelta !== undefined) {
    overviewRows.push([
      'Total Failed Delta',
      report.summary.totalFailedDelta > 0
        ? chalk.yellow(report.summary.totalFailedDelta.toLocaleString())
        : chalk.green(report.summary.totalFailedDelta.toLocaleString()),
    ]);
  }
  overviewRows.push([
    'Warnings',
    report.summary.warningCount > 0
      ? chalk.yellow(String(report.summary.warningCount))
      : chalk.green('0'),
  ]);
  text += formatTable(overviewRows);

  // Throughput windows
  if (report.windows.length > 0) {
    text += `\n${chalk.bold.cyan('--- Throughput Windows ---')}\n`;
    const rows: string[][] = [
      ['Window', 'Duration', 'Processed TPS', 'Submitted TPS', 'Δ Processed', 'Observations'],
    ];
    for (const w of report.windows) {
      rows.push([
        w.label,
        `${w.durationSeconds.toFixed(0)}s`,
        tps(w.processedTps),
        tps(w.submittedTps),
        w.deltaProcessed !== undefined ? w.deltaProcessed.toLocaleString() : '—',
        String(w.observationCount),
      ]);
    }
    text += formatTable(rows);
  }

  // Trends
  if (report.trends.length > 0) {
    text += `\n${chalk.bold.cyan('--- Trends ---')}\n`;
    const rows: string[][] = [['Metric', 'Direction', 'Change', 'Description']];
    for (const t of report.trends) {
      rows.push([
        t.metric,
        trendIcon(t.direction),
        t.changePercent !== undefined ? `${t.changePercent.toFixed(1)}%` : '—',
        t.description,
      ]);
    }
    text += formatTable(rows);
  }

  // Findings
  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += chalk.green('  No throughput issues detected.\n');
  } else {
    const rows: string[][] = [['Severity', 'Category', 'Title']];
    for (const f of report.findings) {
      rows.push([findingSeverityCell(f.severity), f.category, f.title]);
    }
    text += formatTable(rows);
  }

  text += `\n${chalk.gray(report.scope.description)}\n`;
  return text;
}
