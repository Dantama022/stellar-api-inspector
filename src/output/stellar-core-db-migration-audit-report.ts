/**
 * Human-readable report formatter for Stellar Core Database Migration Compatibility Audit (ISSUE-314).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  AuditFindingSeverity,
  DbMigrationAuditReport,
  FindingCertainty,
  MigrationCompatibilityStatus,
} from '../services/stellar-core-db-migration-audit';

function formatStatusBadge(status: MigrationCompatibilityStatus): string {
  switch (status) {
    case 'compatible':
      return chalk.green('COMPATIBLE');
    case 'pending-migration':
      return chalk.yellow('PENDING MIGRATION');
    case 'incompatible':
      return chalk.red('INCOMPATIBLE');
    case 'inconclusive':
      return chalk.magenta('INCONCLUSIVE');
  }
}

function formatSeverity(severity: AuditFindingSeverity): string {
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

function formatCertainty(certainty: FindingCertainty): string {
  switch (certainty) {
    case 'confirmed':
      return chalk.white('confirmed');
    case 'inconclusive':
      return chalk.magenta('inconclusive');
    case 'unsupported':
      return chalk.gray('unsupported');
  }
}

export function formatDbMigrationAuditReport(report: DbMigrationAuditReport): string {
  let text = `
${chalk.bold.green('=== Stellar Core Database Migration Compatibility Audit ===')}

`;

  const profile = report.targetSoftware.releaseProfile;
  const targetMainRange = profile
    ? `v${profile.minMainSchema}..v${profile.targetMainSchema} (target v${profile.targetMainSchema})`
    : 'N/A';
  const targetMiscRange = profile?.supportsMiscDb
    ? `v${profile.minMiscSchema ?? 0}..v${profile.targetMiscSchema ?? 0} (target v${profile.targetMiscSchema ?? 0})`
    : 'Not used';

  text += `${chalk.bold.cyan('--- Overview ---')}
`;
  text += formatTable([
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Status', formatStatusBadge(report.status)],
    ['Read-Only Mode', chalk.green('YES (no migrations or rollbacks executed)')],
    [
      'Target Stellar Core',
      report.targetSoftware.normalizedVersion ??
        report.targetSoftware.requestedVersion ??
        '(not provided)',
    ],
    ['Version Source', report.targetSoftware.versionSource],
    ['Target Main Schema', targetMainRange],
    ['Target Misc Schema', targetMiscRange],
    ['Database Backend', report.database.backend],
    ['Engine Version', report.database.engineVersion ?? 'unknown'],
    [
      'Detected Main Schema',
      report.database.detectedMainSchemaVersion !== null
        ? `v${report.database.detectedMainSchemaVersion}`
        : 'unknown',
    ],
    [
      'Detected Misc Schema',
      report.database.detectedMiscSchemaVersion !== null
        ? `v${report.database.detectedMiscSchemaVersion}`
        : report.database.miscDatabaseExpected
          ? report.database.miscDatabaseExists === false
            ? 'missing'
            : 'unknown'
          : 'N/A',
    ],
    ['Metadata Source', report.database.metadataSource],
  ]);

  if (report.database.target) {
    const t = report.database.target;
    text += `
${chalk.bold.cyan('--- Sanitized Database Target ---')}
`;
    text += formatTable([
      ['Property', 'Value'],
      ['Backend', t.backend],
      ['Host', t.host ?? '—'],
      ['Port', t.port !== undefined ? String(t.port) : '—'],
      ['Database', t.database ?? '—'],
      ['Username', t.username ?? '—'],
      ['Password Configured', t.hasPassword ? chalk.yellow('YES (redacted)') : chalk.gray('NO')],
      ['SQLite Main File', t.filePath ?? '—'],
      ['SQLite Misc File', t.miscFilePath ?? '—'],
    ]);
  }

  text += `\n${chalk.bold.cyan('--- Pending Migrations ---')}\n`;
  if (report.pendingMigrations.length === 0) {
    text += `${chalk.gray('  None.')}\n`;
  } else {
    const rows: string[][] = [
      ['Order', 'Migration ID', 'Track', 'Transition', 'Applies', 'Irreversible', 'Summary'],
    ];
    for (const step of report.pendingMigrations) {
      rows.push([
        String(step.executionOrder),
        step.id,
        step.track,
        `v${step.fromVersion} -> v${step.toVersion}`,
        step.appliesToBackend ? 'yes' : 'no-op',
        step.irreversible ? chalk.yellow('YES') : 'no',
        step.summary,
      ]);
    }
    text += formatTable(rows);
  }

  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += `${chalk.green('  No findings recorded.')}\n`;
  } else {
    const rows: string[][] = [['Severity', 'Certainty', 'Code', 'Ref', 'Title', 'Description']];
    for (const f of report.findings) {
      const ref =
        f.migrationIds && f.migrationIds.length > 0
          ? f.migrationIds.join(', ')
          : (f.versionReference ?? '—');
      rows.push([
        formatSeverity(f.severity),
        formatCertainty(f.certainty),
        f.code,
        ref,
        f.title,
        f.description,
      ]);
    }
    text += formatTable(rows);
  }

  text += `
${chalk.bold.cyan('--- Summary ---')}
`;
  text += formatTable([
    ['Metric', 'Count'],
    ['Pending Migrations', String(report.summary.pendingMigrationCount)],
    ['Confirmed Findings', String(report.summary.confirmedFindingCount)],
    ['Inconclusive Findings', String(report.summary.inconclusiveFindingCount)],
    ['Unsupported Findings', String(report.summary.unsupportedFindingCount)],
    ['Errors / Critical', String(report.summary.errorCount)],
    ['Warnings', String(report.summary.warningCount)],
  ]);

  text += `
${chalk.gray(report.scope.description)}
`;

  return text;
}
