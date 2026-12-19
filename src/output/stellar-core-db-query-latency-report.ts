/**
 * Human-readable formatter for the Stellar Core Database Query Latency and
 * Slow Query Diagnostics report (ISSUE-438).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  DbQueryLatencyReport,
  QueryProfile,
  QueryFindingSeverity,
} from '../services/stellar-core-db-query-latency';

function severityCell(severity: QueryFindingSeverity): string {
  switch (severity) {
    case 'error':
      return chalk.red('ERROR');
    case 'warning':
      return chalk.yellow('WARNING');
    case 'info':
      return chalk.blue('INFO');
  }
}

function ms(value: number | undefined): string {
  if (value === undefined) return '—';
  return `${value.toFixed(2)}ms`;
}

function fmtCalls(value: number | undefined): string {
  if (value === undefined) return '—';
  return value.toLocaleString();
}

function truncate(s: string | undefined, len: number): string {
  if (!s) return '—';
  return s.length > len ? s.slice(0, len) + '…' : s;
}

function formatQueryTable(profiles: QueryProfile[], title: string): string {
  if (profiles.length === 0) return '';
  let text = `\n${chalk.bold.cyan(`--- ${title} ---`)}\n`;
  const rows: string[][] = [
    ['Key', 'Category', 'Calls', 'Mean (ms)', 'Max (ms)', 'Total (ms)', 'Source', 'Query (truncated)'],
  ];
  for (const p of profiles) {
    rows.push([
      p.key.slice(0, 16),
      p.category ?? '—',
      fmtCalls(p.calls),
      p.isSlow ? chalk.yellow(ms(p.meanTimeMs)) : ms(p.meanTimeMs),
      ms(p.maxTimeMs),
      ms(p.totalTimeMs),
      p.durationSource,
      truncate(p.queryFingerprint, 50),
    ]);
  }
  text += formatTable(rows);
  return text;
}

export function formatDbQueryLatencyReport(report: DbQueryLatencyReport): string {
  let text = `\n${chalk.bold.green('=== Stellar Core Database Query Latency and Slow Query Diagnostics ===')}\n\n`;

  // Overview
  text += `${chalk.bold.cyan('--- Overview ---')}\n`;
  const rows: string[][] = [
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Records Supplied', String(report.recordsSupplied)],
    ['Unique Queries Profiled', String(report.uniqueQueriesProfiled)],
    ['Slow Query Threshold', `${report.slowQueryThresholdMs}ms`],
    ['High-Frequency Threshold', `${report.highFrequencyThreshold.toLocaleString()} calls`],
    ['Total Calls Analyzed', report.summary.totalCallsAnalyzed.toLocaleString()],
    ['Total Time Analyzed', ms(report.summary.totalTimeAnalyzedMs)],
    [
      'Slow Queries',
      report.summary.slowQueryCount > 0
        ? chalk.yellow(String(report.summary.slowQueryCount))
        : chalk.green('0'),
    ],
    [
      'High-Freq + Slow',
      report.summary.highFrequencySlowCount > 0
        ? chalk.red(String(report.summary.highFrequencySlowCount))
        : chalk.green('0'),
    ],
    [
      'Warnings',
      report.summary.warningCount > 0
        ? chalk.yellow(String(report.summary.warningCount))
        : chalk.green('0'),
    ],
  ];
  text += formatTable(rows);

  // Top slowest
  text += formatQueryTable(report.topSlowest, 'Top Slowest Queries (by mean execution time)');

  // Top most frequent
  text += formatQueryTable(report.topMostFrequent, 'Top Most Frequently Executed Queries');

  // Findings
  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += chalk.green('  No query latency issues detected.\n');
  } else {
    const findingRows: string[][] = [['Severity', 'Category', 'Title']];
    for (const f of report.findings) {
      findingRows.push([severityCell(f.severity), f.category, f.title]);
    }
    text += formatTable(findingRows);
    for (const f of report.findings) {
      text += `\n${chalk.gray(`[${f.id}]`)} ${f.description}\n`;
    }
  }

  text += `\n${chalk.gray(report.scope.description)}\n`;
  return text;
}
