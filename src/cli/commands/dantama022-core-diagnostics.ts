/**
 * CLI commands for Dantama022 Stellar Core diagnostic extensions
 * (ISSUE-300, ISSUE-301, ISSUE-302).
 *
 * All commands are strictly read-only and diagnostic.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import { runDbTableIndexDiagnostics } from '../../services/stellar-core-db-table-index-diagnostics';
import { formatDbTableIndexDiagnosticsReport } from '../../output/stellar-core-db-table-index-diagnostics-report';
import { runLedgerMetaAudit } from '../../services/stellar-core-ledger-meta-audit';
import { formatLedgerMetaAuditReport } from '../../output/stellar-core-ledger-meta-audit-report';
import { runTxThroughputAnalysis } from '../../services/stellar-core-tx-throughput-analysis';
import { formatTxThroughputAnalysisReport } from '../../output/stellar-core-tx-throughput-analysis-report';
import { ExitCode, exitCodeForError, reportFindings } from '../exit-codes';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emit(data: unknown, options: { json?: boolean; output?: string }, text: string): void {
  const out = options.json ? JSON.stringify({ ok: true, data }, null, 2) : text;
  if (options.output) {
    // eslint-disable-next-line no-control-regex
    fs.writeFileSync(options.output, out.replace(/\u001b\[[0-9;]*m/g, ''), 'utf8');
    process.stderr.write(chalk.green(`[SUCCESS] Output saved to ${options.output}\n`));
  } else {
    process.stdout.write(out + '\n');
  }
}

function fail(message: string, json?: boolean, exitCode: number = ExitCode.INVALID_INPUT): never {
  if (json) outputJsonError(message, exitCode);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(exitCode);
}

function readJsonFile(filePath: string, json?: boolean): unknown {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return fail(
      `Unable to read file '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
  try {
    return JSON.parse(content);
  } catch (err) {
    return fail(
      `Invalid JSON in '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

export function registerDantama022CoreDiagnosticsCommands(program: Command): void {
  // -------------------------------------------------------------------------
  // ISSUE-300: Database Table and Index Health Diagnostics
  // -------------------------------------------------------------------------
  program
    .command('core-db-table-index-diagnose')
    .description(
      'Diagnose Stellar Core database table and index health from a metadata snapshot (ISSUE-300)',
    )
    .option(
      '--tables <path>',
      'JSON file containing an array of table metadata snapshots',
    )
    .option(
      '--indexes <path>',
      'JSON file containing an array of index metadata snapshots',
    )
    .option('--backend-type <type>', 'Database backend type: postgresql, sqlite, or unknown', 'unknown')
    .option('--core-version <version>', 'Stellar Core version to use for schema reference (e.g. 19.11.0)')
    .option(
      '--schema-reference <path>',
      'JSON file containing a custom schema reference object',
    )
    .option(
      '--large-row-threshold <n>',
      'Row count above which a table is flagged as unusually large',
      '10000000',
    )
    .option(
      '--large-size-gb <n>',
      'Size in GB above which a table is flagged as unusually large',
      '10',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        tables?: string;
        indexes?: string;
        backendType?: string;
        coreVersion?: string;
        schemaReference?: string;
        largeRowThreshold?: string;
        largeSizeGb?: string;
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        try {
          const tables = options.tables
            ? (readJsonFile(options.tables, options.json) as any[])
            : undefined;
          const indexes = options.indexes
            ? (readJsonFile(options.indexes, options.json) as any[])
            : undefined;
          const customSchemaReference = options.schemaReference
            ? (readJsonFile(options.schemaReference, options.json) as any)
            : undefined;

          const report = runDbTableIndexDiagnostics({
            backendType: (options.backendType as any) ?? 'unknown',
            coreVersion: options.coreVersion,
            tables,
            indexes,
            customSchemaReference,
            largeTableRowThreshold: options.largeRowThreshold
              ? parseInt(options.largeRowThreshold, 10)
              : undefined,
            largeTableSizeThreshold: options.largeSizeGb
              ? parseFloat(options.largeSizeGb) * 1_073_741_824
              : undefined,
          });
          emit(report, options, formatDbTableIndexDiagnosticsReport(report));
          const hasErrors =
            report.summary.criticalCount > 0 || report.summary.errorCount > 0;
          if (hasErrors) reportFindings('error');
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }
      },
    );

  // -------------------------------------------------------------------------
  // ISSUE-301: Ledger Close Metadata Consistency and Hash Reference Audit
  // -------------------------------------------------------------------------
  program
    .command('core-ledger-meta-audit')
    .description(
      'Audit Stellar Core ledger close metadata consistency and hash references (ISSUE-301)',
    )
    .option(
      '--headers <path>',
      'JSON file containing an array of ledger header records',
    )
    .option(
      '--close-meta <path>',
      'JSON file containing an array of ledger close-metadata records',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        headers?: string;
        closeMeta?: string;
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        if (!options.headers && !options.closeMeta) {
          fail(
            'Provide at least one of --headers or --close-meta to run the audit.',
            options.json,
          );
        }

        try {
          const headers = options.headers
            ? (readJsonFile(options.headers, options.json) as any[])
            : undefined;
          const closeMeta = options.closeMeta
            ? (readJsonFile(options.closeMeta, options.json) as any[])
            : undefined;

          const report = runLedgerMetaAudit({ headers, closeMeta });
          emit(report, options, formatLedgerMetaAuditReport(report));
          if (report.summary.checksFailed > 0 || report.summary.errorCount > 0) {
            reportFindings('error');
          }
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }
      },
    );

  // -------------------------------------------------------------------------
  // ISSUE-302: Transaction Processing Throughput and Capacity Trend Analysis
  // -------------------------------------------------------------------------
  program
    .command('core-tx-throughput')
    .description(
      'Analyze Stellar Core transaction processing throughput trends (ISSUE-302)',
    )
    .option(
      '--observations <path>',
      'JSON file containing an array of transaction metrics observations',
    )
    .option(
      '--windows <seconds...>',
      'Time-window sizes in seconds for throughput calculation (e.g. 60 300 900)',
    )
    .option(
      '--decline-warning-percent <n>',
      'Percentage TPS decline that triggers a warning finding',
      '25',
    )
    .option(
      '--failure-rate-warning <n>',
      'Failure rate (0–1) above which a warning is raised',
      '0.05',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        observations?: string;
        windows?: string[];
        declineWarningPercent?: string;
        failureRateWarning?: string;
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        if (!options.observations) {
          fail('Provide --observations <path> to run throughput analysis.', options.json);
        }

        try {
          const observations = readJsonFile(options.observations!, options.json) as any[];

          const windowSizes = options.windows
            ? options.windows.map((w) => parseInt(w, 10)).filter((n) => !isNaN(n) && n > 0)
            : undefined;

          const report = runTxThroughputAnalysis({
            observations,
            windowSizesSeconds: windowSizes,
            declineWarningPercent: options.declineWarningPercent
              ? parseFloat(options.declineWarningPercent)
              : undefined,
            failureRateWarningThreshold: options.failureRateWarning
              ? parseFloat(options.failureRateWarning)
              : undefined,
          });
          emit(report, options, formatTxThroughputAnalysisReport(report));
          if (report.summary.warningCount > 0 || report.summary.errorCount > 0) {
            reportFindings(report.summary.errorCount > 0 ? 'error' : 'warning');
          }
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }
      },
    );
}
