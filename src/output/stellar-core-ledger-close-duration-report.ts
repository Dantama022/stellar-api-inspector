/**
 * Human-readable formatter for the Stellar Core Ledger Close Processing
 * Duration Analysis report (ISSUE-429).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  LedgerCloseDurationReport,
  DurationFindingSeverity,
  TrendDirection,
} from '../services/stellar-core-ledger-close-duration';

function ms(value: number | undefined): string {
  if (value === undefined) return '—';
  return `${value.toFixed(1)} ms`;
}

function trendIcon(direction: TrendDirection): string {
  switch (direction) {
    case 'increasing':
      return chalk.yellow('↑ increasing');
    case 'decreasing':
      return chalk.green('↓ decreasing');
    case 'stable':
      return chalk.blue('→ stable');
    case 'insufficient-data':
      return chalk.gray('? insufficient data');
  }
}

function findingSeverityCell(severity: DurationFindingSeverity): string {
  switch (severity) {
    case 'error':
      return chalk.red('ERROR');
    case 'warning':
      return chalk.yellow('WARNING');
    case 'info':
      return chalk.blue('INFO');
  }
}

function bar(count: number, max: number, width = 20): string {
  if (max === 0) return '';
  const filled = Math.round((count / max) * width);
  return chalk.cyan('█'.repeat(filled)) + chalk.gray('░'.repeat(width - filled));
}

export function formatLedgerCloseDurationReport(
  report: LedgerCloseDurationReport,
): string {
  let text = `\n${chalk.bold.green(
    '=== Stellar Core Ledger Close Processing Duration Analysis ===',
  )}\n\n`;

  // Overview
  text += `${chalk.bold.cyan('--- Overview ---')}\n`;
  const overviewRows: string[][] = [
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Observations Supplied', String(report.observationsSupplied)],
    ['Observations With Duration', String(report.observationsWithDuration)],
  ];
  if (report.observationTimeRange) {
    overviewRows.push(['Earliest Close', report.observationTimeRange.earliest]);
    overviewRows.push(['Latest Close', report.observationTimeRange.latest]);
  }
  overviewRows.push([
    'Slow Closes',
    report.summary.slowCloseCount > 0
      ? chalk.yellow(String(report.summary.slowCloseCount))
      : chalk.green('0'),
  ]);
  overviewRows.push([
    'Spikes Detected',
    report.summary.spikeCount > 0
      ? chalk.yellow(String(report.summary.spikeCount))
      : chalk.green('0'),
  ]);
  overviewRows.push([
    'Errors / Warnings',
    `${report.summary.errorCount > 0 ? chalk.red(String(report.summary.errorCount)) : '0'} / ${
      report.summary.warningCount > 0
        ? chalk.yellow(String(report.summary.warningCount))
        : '0'
    }`,
  ]);
  text += formatTable(overviewRows);

  // Distribution
  if (report.distribution) {
    text += `\n${chalk.bold.cyan('--- Duration Distribution ---')}\n`;
    const d = report.distribution;
    const distRows: string[][] = [
      ['Metric', 'Value'],
      ['Count', String(d.count)],
      ['Min', ms(d.minMs)],
      ['Max', ms(d.maxMs)],
      ['Mean', ms(d.meanMs)],
      ['Median (p50)', ms(d.medianMs)],
      ['p90', ms(d.p90Ms)],
      ['p95', ms(d.p95Ms)],
      ['p99', ms(d.p99Ms)],
      ['Std Dev (σ)', ms(d.stdDevMs)],
    ];
    text += formatTable(distRows);
  }

  // Trend
  text += `\n${chalk.bold.cyan('--- Trend ---')}\n`;
  const trendRows: string[][] = [
    ['Property', 'Value'],
    ['Direction', trendIcon(report.trend.direction)],
  ];
  if (report.trend.changePercent !== undefined) {
    trendRows.push(['Change', `${report.trend.changePercent.toFixed(1)}%`]);
  }
  trendRows.push(['Description', report.trend.description]);
  text += formatTable(trendRows);

  // Histogram
  if (report.histogram.length > 0 && report.observationsWithDuration > 0) {
    text += `\n${chalk.bold.cyan('--- Duration Histogram ---')}\n`;
    const maxCount = Math.max(...report.histogram.map((b) => b.count));
    const histRows: string[][] = [['Bucket', 'Count', 'Distribution']];
    for (const bucket of report.histogram) {
      histRows.push([
        bucket.label,
        String(bucket.count),
        bar(bucket.count, maxCount),
      ]);
    }
    text += formatTable(histRows);
  }

  // Slow closes
  if (report.slowCloses.length > 0) {
    text += `\n${chalk.bold.cyan('--- Slow Closes (Top 10) ---')}\n`;
    const rows: string[][] = [['Sequence', 'Duration', 'Source']];
    for (const sc of report.slowCloses.slice(0, 10)) {
      rows.push([
        String(sc.sequence),
        chalk.yellow(ms(sc.durationMs)),
        sc.source ?? '—',
      ]);
    }
    text += formatTable(rows);
  }

  // Spikes
  if (report.spikes.length > 0) {
    text += `\n${chalk.bold.cyan('--- Performance Spikes ---')}\n`;
    const rows: string[][] = [['Sequence', 'Duration', 'Deviations Above Mean']];
    for (const sp of report.spikes.slice(0, 10)) {
      rows.push([
        String(sp.sequence),
        chalk.yellow(ms(sp.durationMs)),
        `${sp.deviationsAboveMean.toFixed(1)}σ`,
      ]);
    }
    text += formatTable(rows);
  }

  // Findings
  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += chalk.green('  No duration issues detected.\n');
  } else {
    const rows: string[][] = [['Severity', 'Category', 'Title']];
    for (const f of report.findings) {
      rows.push([findingSeverityCell(f.severity), f.category, f.title]);
    }
    text += formatTable(rows);

    for (const f of report.findings.filter(
      (f) => f.severity === 'error' || f.severity === 'warning',
    )) {
      text += `\n  ${f.severity === 'error' ? chalk.red('[ERROR]') : chalk.yellow('[WARNING]')} ${f.title}\n`;
      text += `  ${chalk.gray(f.description)}\n`;
    }
  }

  text += `\n${chalk.gray(report.scope.description)}\n`;
  return text;
}
