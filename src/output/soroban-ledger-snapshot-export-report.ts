/**
 * Human-readable formatter for the Soroban RPC Ledger State Snapshot Export
 * and Reproducibility Manifest report (ISSUE-428).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  SorobanLedgerSnapshotReport,
  SnapshotFindingSeverity,
} from '../services/soroban-ledger-snapshot-export';

function findingSeverityCell(severity: SnapshotFindingSeverity): string {
  switch (severity) {
    case 'error':
      return chalk.red('ERROR');
    case 'warning':
      return chalk.yellow('WARNING');
    case 'info':
      return chalk.blue('INFO');
  }
}

function truncateHash(hash: string | undefined, len = 16): string {
  if (!hash) return '—';
  return hash.slice(0, len) + '…';
}

function retrieved(value: boolean): string {
  return value ? chalk.green('✓ yes') : chalk.red('✗ no');
}

export function formatSorobanLedgerSnapshotReport(
  report: SorobanLedgerSnapshotReport,
): string {
  let text = `\n${chalk.bold.green(
    '=== Soroban RPC Ledger State Snapshot Export and Reproducibility Manifest ===',
  )}\n\n`;

  const { snapshot, summary } = report;
  const { metadata, manifest, entries } = snapshot;

  // Overview
  text += `${chalk.bold.cyan('--- Snapshot Overview ---')}\n`;
  const overviewRows: string[][] = [
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Schema Version', snapshot.schemaVersion],
    ['RPC Endpoint', metadata.rpcUrl],
    ['Network Passphrase', metadata.networkPassphrase ?? '—'],
    ['Network ID (sha256)', metadata.networkId ? truncateHash(metadata.networkId, 20) : '—'],
    ['Ledger Sequence', metadata.ledgerSequence > 0 ? String(metadata.ledgerSequence) : '—'],
    ['Ledger Close Time', metadata.ledgerCloseTime ?? '—'],
    ['Observed At', metadata.observedAt],
    ['Keys Requested', String(summary.requestedKeys)],
    [
      'Entries Retrieved',
      summary.retrievedEntries === summary.requestedKeys
        ? chalk.green(String(summary.retrievedEntries))
        : chalk.yellow(String(summary.retrievedEntries)),
    ],
    [
      'Entries Unavailable',
      summary.unavailableEntries > 0
        ? chalk.yellow(String(summary.unavailableEntries))
        : chalk.green('0'),
    ],
    [
      'Errors / Warnings',
      `${summary.errorCount > 0 ? chalk.red(String(summary.errorCount)) : '0'} / ${
        summary.warningCount > 0 ? chalk.yellow(String(summary.warningCount)) : '0'
      }`,
    ],
  ];
  text += formatTable(overviewRows);

  // Manifest
  text += `\n${chalk.bold.cyan('--- Reproducibility Manifest ---')}\n`;
  const manifestRows: string[][] = [
    ['Field', 'Value'],
    ['Snapshot Hash (sha256)', manifest.snapshotHash],
    ['Entries Hash (sha256)', manifest.entriesHash],
    ['Metadata Hash (sha256)', manifest.metadataHash],
    ['Manifest Generated At', manifest.generatedAt],
    ['Retrieved Count', String(manifest.retrievedCount)],
    ['Unavailable Count', String(manifest.unavailableCount)],
  ];
  text += formatTable(manifestRows);
  text += `\n  ${chalk.gray(
    'Verify snapshot integrity: sha256 of the exported JSON (excluding manifestHash) must equal snapshotHash.',
  )}\n`;

  // Entries
  if (entries.length > 0) {
    text += `\n${chalk.bold.cyan('--- Ledger Entries ---')}\n`;
    const rows: string[][] = [
      ['Label / Key (truncated)', 'Retrieved', 'Expiration Ledger', 'Entry Hash (truncated)'],
    ];
    for (const entry of entries) {
      const keyDisplay = entry.label
        ? entry.label
        : entry.keyXdr.length > 24
        ? entry.keyXdr.slice(0, 24) + '…'
        : entry.keyXdr;
      rows.push([
        keyDisplay,
        retrieved(entry.retrieved),
        entry.expirationLedger !== undefined ? String(entry.expirationLedger) : '—',
        entry.entryHash ? truncateHash(entry.entryHash) : '—',
      ]);
    }
    text += formatTable(rows);

    // Show unavailability reasons
    const unavailable = entries.filter((e) => !e.retrieved);
    if (unavailable.length > 0) {
      text += `\n  ${chalk.yellow('Unavailable entries:')}\n`;
      for (const e of unavailable) {
        const display = e.label ?? e.keyXdr.slice(0, 32) + '…';
        text += `  ${chalk.yellow('!')} ${display}: ${chalk.gray(e.unavailableReason ?? 'unknown reason')}\n`;
      }
    }
  }

  // Findings
  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += chalk.green('  No issues detected.\n');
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

  text += `\n${chalk.italic.gray(metadata.disclaimer)}\n`;
  text += `\n${chalk.gray(report.scope.description)}\n`;
  return text;
}
