/**
 * Human-readable formatter for the Stellar Core Ledger State Archive Export
 * and Offline Verification Bundle report (ISSUE-439).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  LedgerArchiveExportReport,
  ArtifactStatus,
  VerificationStatus,
  ArchiveFindingSeverity,
} from '../services/stellar-core-ledger-archive-export';

function severityCell(severity: ArchiveFindingSeverity): string {
  switch (severity) {
    case 'error':
      return chalk.red('ERROR');
    case 'warning':
      return chalk.yellow('WARNING');
    case 'info':
      return chalk.blue('INFO');
  }
}

function artifactCell(status: ArtifactStatus): string {
  switch (status) {
    case 'present':
      return chalk.green('present');
    case 'partial':
      return chalk.yellow('partial');
    case 'missing':
      return chalk.red('missing');
  }
}

function verificationCell(status: VerificationStatus): string {
  switch (status) {
    case 'pass':
      return chalk.green('PASS');
    case 'fail':
      return chalk.red('FAIL');
    case 'skipped':
      return chalk.gray('skipped');
  }
}

export function formatLedgerArchiveExportReport(report: LedgerArchiveExportReport): string {
  let text = `\n${chalk.bold.green('=== Stellar Core Ledger State Archive Export and Offline Verification Bundle ===')}\n\n`;

  // Overview
  text += `${chalk.bold.cyan('--- Overview ---')}\n`;
  const { manifest, summary } = report;
  const overviewRows: string[][] = [
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Bundle Format Version', manifest.formatVersion],
    ['Ledger Range', `${manifest.ledgerRange.first} – ${manifest.ledgerRange.last}`],
    ['Ledgers Requested', String(summary.ledgersRequested)],
    [
      'Ledgers with Any Artifact',
      summary.ledgersWithAnyArtifact < summary.ledgersRequested
        ? chalk.yellow(String(summary.ledgersWithAnyArtifact))
        : chalk.green(String(summary.ledgersWithAnyArtifact)),
    ],
    [
      'Ledgers Fully Covered',
      summary.ledgersFullyCovered < summary.ledgersRequested
        ? chalk.yellow(String(summary.ledgersFullyCovered))
        : chalk.green(String(summary.ledgersFullyCovered)),
    ],
    [
      'Missing Ledgers',
      summary.missingCount > 0
        ? chalk.red(String(summary.missingCount))
        : chalk.green('0'),
    ],
    [
      'Hash Verification Passed',
      summary.hashVerificationPassed > 0
        ? chalk.green(String(summary.hashVerificationPassed))
        : '0',
    ],
    [
      'Hash Verification Failed',
      summary.hashVerificationFailed > 0
        ? chalk.red(String(summary.hashVerificationFailed))
        : chalk.green('0'),
    ],
    ['Hash Verification Skipped', String(summary.hashVerificationSkipped)],
    [
      'Warnings',
      summary.warningCount > 0 ? chalk.yellow(String(summary.warningCount)) : chalk.green('0'),
    ],
    [
      'Errors',
      summary.errorCount > 0 ? chalk.red(String(summary.errorCount)) : chalk.green('0'),
    ],
  ];
  text += formatTable(overviewRows);

  // Source identity
  const src = manifest.source;
  if (src.networkPassphrase || src.coreVersion || src.nodeLabel || src.exportedAt) {
    text += `\n${chalk.bold.cyan('--- Source Identity ---')}\n`;
    const srcRows: string[][] = [['Property', 'Value']];
    if (src.networkPassphrase) srcRows.push(['Network Passphrase', src.networkPassphrase]);
    if (src.coreVersion) srcRows.push(['Stellar Core Version', src.coreVersion]);
    if (src.nodeLabel) srcRows.push(['Node Label', src.nodeLabel]);
    if (src.exportedAt) srcRows.push(['Exported At', src.exportedAt]);
    text += formatTable(srcRows);
  }

  // Manifest entries table
  if (manifest.entries.length > 0) {
    text += `\n${chalk.bold.cyan('--- Manifest Entries ---')}\n`;
    const rows: string[][] = [
      ['Ledger', 'Header', 'TxSet', 'TxResults', 'CloseMeta', 'Hash Verify', 'Ledger Hash'],
    ];
    for (const e of manifest.entries) {
      rows.push([
        String(e.ledgerSeq),
        artifactCell(e.headerStatus),
        artifactCell(e.txSetStatus),
        artifactCell(e.txResultStatus),
        artifactCell(e.closeMetaStatus),
        verificationCell(e.hashVerification),
        e.ledgerHash ? e.ledgerHash.slice(0, 16) + '…' : '—',
      ]);
    }
    text += formatTable(rows);
  }

  // Missing sequences
  if (manifest.missingLedgerSeqs.length > 0) {
    text += `\n${chalk.bold.yellow('--- Missing Ledger Sequences ---')}\n`;
    const display =
      manifest.missingLedgerSeqs.length <= 20
        ? manifest.missingLedgerSeqs.join(', ')
        : manifest.missingLedgerSeqs.slice(0, 20).join(', ') +
          ` … (${manifest.missingLedgerSeqs.length - 20} more)`;
    text += `  ${display}\n`;
  }

  // Completeness note
  text += `\n${chalk.bold.cyan('--- Completeness ---')}\n`;
  text += `  ${chalk.gray(manifest.completenessNote)}\n`;

  // Artifact counts
  text += `\n${chalk.bold.cyan('--- Artifact Counts ---')}\n`;
  const artifactRows: string[][] = [
    ['Type', 'Count'],
    ['Ledger Headers', String(report.artifacts.headers.length)],
    ['Transaction Sets', String(report.artifacts.txSets.length)],
    ['Transaction Result Sets', String(report.artifacts.txResultSets.length)],
    ['Ledger Close Metadata', String(report.artifacts.closeMeta.length)],
  ];
  text += formatTable(artifactRows);

  // Findings
  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += chalk.green('  No issues detected.\n');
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
