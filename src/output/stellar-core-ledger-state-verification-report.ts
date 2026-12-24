/**
 * Human-readable formatter for the Stellar Core Ledger State Verification
 * Against Trusted Network Checkpoints report (ISSUE-431).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  LedgerStateVerificationReport,
  VerificationStatus,
  VerificationFindingSeverity,
} from '../services/stellar-core-ledger-state-verification';

function statusCell(status: VerificationStatus): string {
  switch (status) {
    case 'match':
      return chalk.green('MATCH');
    case 'mismatch':
      return chalk.red('MISMATCH');
    case 'unavailable-reference':
      return chalk.gray('NO REFERENCE');
    case 'incompatible-network':
      return chalk.yellow('INCOMPATIBLE NETWORK');
    case 'incomplete-observation':
      return chalk.yellow('INCOMPLETE');
    case 'skipped':
      return chalk.gray('SKIPPED');
  }
}

function fieldStatusCell(status: string): string {
  switch (status) {
    case 'match':
      return chalk.green('✓ match');
    case 'mismatch':
      return chalk.red('✗ mismatch');
    case 'observed-only':
      return chalk.yellow('observed only');
    case 'reference-only':
      return chalk.yellow('reference only');
    case 'both-absent':
      return chalk.gray('—');
    default:
      return status;
  }
}

function findingSeverityCell(severity: VerificationFindingSeverity): string {
  switch (severity) {
    case 'error':
      return chalk.red('ERROR');
    case 'warning':
      return chalk.yellow('WARNING');
    case 'info':
      return chalk.blue('INFO');
  }
}

function truncate(value: string | number | undefined, maxLen = 20): string {
  if (value === undefined) return '—';
  const s = String(value);
  return s.length > maxLen ? s.slice(0, maxLen - 1) + '…' : s;
}

export function formatLedgerStateVerificationReport(
  report: LedgerStateVerificationReport,
): string {
  let text = `\n${chalk.bold.green(
    '=== Stellar Core Ledger State Verification Against Trusted Network Checkpoints ===',
  )}\n\n`;

  // Overview
  text += `${chalk.bold.cyan('--- Overview ---')}\n`;
  const overviewRows: string[][] = [
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Reference Source', report.referenceSource],
  ];
  if (report.referenceLabel) {
    overviewRows.push(['Reference Label', report.referenceLabel]);
  }
  overviewRows.push(['Observations', String(report.summary.observationsSupplied)]);
  overviewRows.push([
    'Matched',
    report.summary.matched > 0
      ? chalk.green(String(report.summary.matched))
      : String(report.summary.matched),
  ]);
  overviewRows.push([
    'Mismatched',
    report.summary.mismatched > 0
      ? chalk.red(String(report.summary.mismatched))
      : chalk.green(String(report.summary.mismatched)),
  ]);
  overviewRows.push([
    'No Reference',
    report.summary.unavailableReference > 0
      ? chalk.yellow(String(report.summary.unavailableReference))
      : String(report.summary.unavailableReference),
  ]);
  overviewRows.push([
    'Incomplete Observations',
    report.summary.incompleteObservation > 0
      ? chalk.yellow(String(report.summary.incompleteObservation))
      : String(report.summary.incompleteObservation),
  ]);
  overviewRows.push([
    'Errors / Warnings',
    `${report.summary.errorCount} / ${report.summary.warningCount}`,
  ]);
  text += formatTable(overviewRows);

  // Per-sequence results summary
  if (report.results.length > 0) {
    text += `\n${chalk.bold.cyan('--- Verification Results ---')}\n`;
    const rows: string[][] = [
      ['Sequence', 'Status', 'Reference Source', 'Reference Label', 'Mismatched Fields'],
    ];
    for (const r of report.results) {
      const mismatchedFields = r.fieldComparisons
        .filter((c) => c.status === 'mismatch')
        .map((c) => c.field)
        .join(', ');
      rows.push([
        String(r.sequence),
        statusCell(r.overallStatus),
        r.referenceSource,
        r.referenceLabel ?? '—',
        mismatchedFields || '—',
      ]);
    }
    text += formatTable(rows);
  }

  // Detailed field comparisons for mismatched or incomplete results
  const interesting = report.results.filter(
    (r) => r.overallStatus === 'mismatch' || r.overallStatus === 'incomplete-observation',
  );
  if (interesting.length > 0) {
    text += `\n${chalk.bold.cyan('--- Field-Level Detail (Mismatches / Incomplete) ---')}\n`;
    for (const r of interesting) {
      text += `\n  Ledger ${chalk.bold(String(r.sequence))} — ${statusCell(r.overallStatus)}\n`;
      const rows: string[][] = [['Field', 'Observed', 'Reference', 'Status']];
      for (const c of r.fieldComparisons) {
        if (c.status === 'both-absent') continue;
        rows.push([
          c.field,
          truncate(c.observed, 24),
          truncate(c.reference, 24),
          fieldStatusCell(c.status),
        ]);
      }
      if (rows.length > 1) text += formatTable(rows);
      for (const note of r.notes) {
        text += `  ${chalk.gray('Note:')} ${note}\n`;
      }
    }
  }

  // Findings
  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += chalk.green('  No verification issues detected.\n');
  } else {
    const rows: string[][] = [['Severity', 'Category', 'Title', 'Sequence']];
    for (const f of report.findings) {
      rows.push([
        findingSeverityCell(f.severity),
        f.category,
        f.title,
        f.affectedSequence !== undefined ? String(f.affectedSequence) : '—',
      ]);
    }
    text += formatTable(rows);

    // Print descriptions for errors
    for (const f of report.findings.filter((f) => f.severity === 'error')) {
      text += `\n  ${chalk.red('[ERROR]')} ${f.title}\n`;
      text += `  ${chalk.gray(f.description)}\n`;
    }
  }

  text += `\n${chalk.gray(report.scope.description)}\n`;
  return text;
}
