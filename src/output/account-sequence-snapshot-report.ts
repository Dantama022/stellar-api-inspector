/**
 * ISSUE-331: Human-readable formatter for the account sequence ledger reference
 * inspector.
 *
 * Pure function — no I/O, no side effects.
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import {
  type SequenceDiagnostic,
  type SequenceSnapshotReport,
  type SnapshotView,
  type ReportStatus,
} from '../services/account-sequence-snapshot';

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

function severityIcon(severity: SequenceDiagnostic['severity']): string {
  switch (severity) {
    case 'error':
      return chalk.red('✗');
    case 'warning':
      return chalk.yellow('⚠');
    case 'info':
      return chalk.cyan('ℹ');
  }
}

/** Shows confirmed values; renders absent values explicitly rather than inventing them. */
function valueOrUnavailable(value: string | number | null): string {
  return value === null ? chalk.gray('unavailable (not in response)') : String(value);
}

function snapshotRows(view: SnapshotView): string[][] {
  return [
    ['Account ID', valueOrUnavailable(view.accountId)],
    ['Source', view.source === 'horizon' ? 'Horizon (live)' : 'Saved account response'],
    ['Sequence', valueOrUnavailable(view.sequence)],
    ['Ledger reference (sequence_ledger)', valueOrUnavailable(view.ledgerReference.sequenceLedger)],
    ['Ledger time (sequence_time)', valueOrUnavailable(view.ledgerReference.sequenceTime)],
  ];
}

export function formatSequenceSnapshotReport(report: SequenceSnapshotReport): string {
  let text = `\n${chalk.bold.green('=== Account Sequence Ledger Reference ===')}\n\n`;

  // ── Overview ────────────────────────────────────────────────────────────
  text += formatTable([
    ['Field', 'Value'],
    ['Account', report.accountId],
    ['Source', report.source === 'horizon' ? `Horizon (${report.horizonUrl ?? 'unknown'})` : 'Saved account response'],
    ['Generated At', report.generatedAt],
    ['Status', statusColor(report.status)],
    ['Comparison', report.comparison ? report.comparison.status : 'not requested'],
  ]);

  // ── Current snapshot ────────────────────────────────────────────────────
  text += `\n${chalk.bold.cyan('--- Current Snapshot ---')}\n`;
  text += formatTable([['Field', 'Value'], ...snapshotRows(report.current)]);

  // ── Previous snapshot and comparison ────────────────────────────────────
  if (report.previous && report.comparison) {
    const c = report.comparison;
    text += `\n${chalk.bold.cyan('--- Previous Snapshot ---')}\n`;
    text += formatTable([['Field', 'Value'], ...snapshotRows(report.previous)]);

    text += `\n${chalk.bold.cyan('--- Snapshot Comparison ---')}\n`;
    text += `  Status: ${c.status}\n`;
    text += `  Observed difference (current − previous, not a transaction count): ${
      c.observedDifference ?? chalk.gray('not computed')
    }\n`;
    text += `  Ledger reference check: ${
      c.ledgerReferenceCheck === 'checked'
        ? 'checked'
        : c.ledgerReferenceCheck === 'unavailable'
          ? chalk.yellow('unavailable (sequence_ledger missing in one snapshot)')
          : chalk.gray('not performed')
    }\n`;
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
    'This report is read-only. It does not analyse pending transactions, sequence gaps, or transaction readiness.\n',
  );

  return text;
}
