/**
 * Human-readable formatter for the Stellar Core Ledger Transaction Set and
 * Execution Load Distribution Analysis report (ISSUE-437).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  LedgerLoadDistributionReport,
  NumericDistribution,
  LoadFindingSeverity,
} from '../services/stellar-core-ledger-load-distribution';

function severityCell(severity: LoadFindingSeverity): string {
  switch (severity) {
    case 'error':
      return chalk.red('ERROR');
    case 'warning':
      return chalk.yellow('WARNING');
    case 'info':
      return chalk.blue('INFO');
  }
}

function fmtNum(v: number | undefined, decimals = 1): string {
  if (v === undefined) return '—';
  return v % 1 === 0 ? v.toLocaleString() : v.toFixed(decimals);
}

function formatDistributionTable(label: string, dist: NumericDistribution | null): string {
  if (!dist) return `  ${label}: no data\n`;
  const rows: string[][] = [
    ['Metric', 'Value'],
    ['Min', fmtNum(dist.min)],
    ['Mean', fmtNum(dist.mean)],
    ['Max', fmtNum(dist.max)],
  ];
  for (const [key, val] of Object.entries(dist.percentiles)) {
    rows.push([key.toUpperCase(), fmtNum(val)]);
  }
  rows.push(['Samples', String(dist.sampleCount)]);
  let text = `\n${chalk.bold(`  ${label}`)}\n`;
  text += formatTable(rows)
    .split('\n')
    .map((l) => `  ${l}`)
    .join('\n');
  return text;
}

export function formatLedgerLoadDistributionReport(
  report: LedgerLoadDistributionReport,
): string {
  let text = `\n${chalk.bold.green('=== Stellar Core Ledger Transaction Set and Execution Load Distribution ===')}\n\n`;

  // Overview
  text += `${chalk.bold.cyan('--- Overview ---')}\n`;
  const overviewRows: string[][] = [
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Ledgers Analyzed', String(report.ledgersAnalyzed)],
  ];
  if (report.ledgerRange) {
    overviewRows.push(['Ledger Range', `${report.ledgerRange.first} – ${report.ledgerRange.last}`]);
  }
  overviewRows.push(['Total Transactions', report.summary.totalTransactions.toLocaleString()]);
  overviewRows.push(['Total Operations', report.summary.totalOperations.toLocaleString()]);
  overviewRows.push(['Avg Tx / Ledger', fmtNum(report.summary.avgTxPerLedger)]);
  overviewRows.push(['Avg Ops / Ledger', fmtNum(report.summary.avgOpsPerLedger)]);
  overviewRows.push([
    'Ledgers with Resource Data',
    report.summary.ledgersWithResourceData > 0
      ? String(report.summary.ledgersWithResourceData)
      : chalk.gray('0 (no resource data supplied)'),
  ]);
  overviewRows.push([
    'Warnings',
    report.summary.warningCount > 0
      ? chalk.yellow(String(report.summary.warningCount))
      : chalk.green('0'),
  ]);
  text += formatTable(overviewRows);

  // Per-ledger table
  if (report.perLedger.length > 0) {
    text += `\n${chalk.bold.cyan('--- Per-Ledger Summary ---')}\n`;
    const hasResource = report.perLedger.some((l) => l.totalCpuInstructions !== undefined);
    const cols = ['Ledger', 'Tx Count', 'Op Count', 'Total Size (B)'];
    if (hasResource) cols.push('CPU Instr', 'Read B', 'Write B');
    const rows: string[][] = [cols];
    for (const l of report.perLedger) {
      const row = [
        String(l.ledgerSeq),
        String(l.txCount),
        String(l.operationCount),
        l.totalTxSizeBytes !== undefined ? l.totalTxSizeBytes.toLocaleString() : '—',
      ];
      if (hasResource) {
        row.push(
          l.totalCpuInstructions !== undefined ? l.totalCpuInstructions.toLocaleString() : '—',
          l.totalReadBytes !== undefined ? l.totalReadBytes.toLocaleString() : '—',
          l.totalWriteBytes !== undefined ? l.totalWriteBytes.toLocaleString() : '—',
        );
      }
      rows.push(row);
    }
    text += formatTable(rows);
  }

  // Distributions
  text += `\n${chalk.bold.cyan('--- Distributions ---')}\n`;
  text += formatDistributionTable('Transaction Count per Ledger', report.distributions.txCount);
  text += formatDistributionTable('Operation Count per Ledger', report.distributions.operationCount);
  text += formatDistributionTable('Total Tx Size per Ledger (bytes)', report.distributions.txSizeBytes);
  text += formatDistributionTable(
    'Total CPU Instructions per Ledger (resource txs only)',
    report.distributions.cpuInstructions,
  );
  text += formatDistributionTable('Fee Charged per Transaction (stroops)', report.distributions.feeCharged);

  // Findings
  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += chalk.green('  No load distribution anomalies detected.\n');
  } else {
    const rows: string[][] = [['Severity', 'Category', 'Title']];
    for (const f of report.findings) {
      rows.push([severityCell(f.severity), f.category, f.title]);
    }
    text += formatTable(rows);
    for (const f of report.findings) {
      text += `\n${chalk.gray(`[${f.id}]`)} ${f.description}\n`;
    }
  }

  text += `\n${chalk.gray(report.scope.description)}\n`;
  return text;
}
