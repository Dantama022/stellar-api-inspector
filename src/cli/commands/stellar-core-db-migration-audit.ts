/**
 * CLI command registration for Stellar Core Database Migration Compatibility Audit (ISSUE-314).
 */

import { Command } from 'commander';
import * as fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import {
  auditStellarCoreDbMigrationCompatibility,
  DbBackendType,
  DbSchemaMetadataSnapshot,
} from '../../services/stellar-core-db-migration-audit';
import { formatDbMigrationAuditReport } from '../../output/stellar-core-db-migration-audit-report';

const VALID_BACKENDS: readonly DbBackendType[] = [
  'postgresql',
  'sqlite-file',
  'sqlite-memory',
  'unknown',
];

function emitOutput(
  data: unknown,
  options: { json?: boolean; output?: string },
  text: string,
): void {
  const out = options.json ? JSON.stringify({ ok: true, data }, null, 2) : text;
  if (options.output) {
    fs.writeFileSync(options.output, out.replace(/\u001b\[[0-9;]*m/g, ''), 'utf8');
    process.stderr.write(
      chalk.green(`[SUCCESS] Output saved to ${options.output}
`),
    );
  } else {
    process.stdout.write(`${out}
`);
  }
}

function failCommand(message: string, json?: boolean): never {
  if (json) outputJsonError(message);
  process.stderr.write(`${message}
`);
  process.exit(1);
}

export function registerDbMigrationAuditCommands(program: Command): void {
  program
    .command('core-db-migration-audit')
    .description(
      'Audit Stellar Core database schema compatibility and pending migrations for a target release (ISSUE-314)',
    )
    .option(
      '-t, --target-version <version>',
      'Target Stellar Core software version (e.g. v26.0.0, v30.0.0)',
    )
    .option('--core-info-file <path>', 'Path to Stellar Core /info JSON file for version detection')
    .option('-c, --config-file <path>', 'Path to Stellar Core configuration file (DATABASE=...)')
    .option('--connection-string <dsn>', 'Override DATABASE connection string directly')
    .option(
      '--backend <type>',
      'Explicit database backend (postgresql, sqlite-file, sqlite-memory)',
    )
    .option('-m, --metadata-file <path>', 'Path to JSON database schema metadata snapshot file')
    .option('--metadata <json>', 'Inline JSON database schema metadata snapshot')
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      async (options: {
        targetVersion?: string;
        coreInfoFile?: string;
        configFile?: string;
        connectionString?: string;
        backend?: string;
        metadataFile?: string;
        metadata?: string;
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        if (options.backend && !VALID_BACKENDS.includes(options.backend as DbBackendType)) {
          failCommand(
            `Invalid --backend "${options.backend}". Supported values: postgresql, sqlite-file, sqlite-memory.`,
            options.json,
          );
        }

        let inlineMetadata: DbSchemaMetadataSnapshot | undefined;
        if (options.metadata) {
          try {
            inlineMetadata = JSON.parse(options.metadata) as DbSchemaMetadataSnapshot;
          } catch (err) {
            failCommand(
              `Invalid JSON passed to --metadata: ${err instanceof Error ? err.message : String(err)}`,
              options.json,
            );
          }
        }

        try {
          const report = await auditStellarCoreDbMigrationCompatibility({
            targetVersion: options.targetVersion,
            coreInfoFile: options.coreInfoFile,
            configFile: options.configFile,
            connectionString: options.connectionString,
            backend: options.backend as DbBackendType | undefined,
            metadataFile: options.metadataFile,
            metadata: inlineMetadata,
          });

          emitOutput(report, options, formatDbMigrationAuditReport(report));
          if (report.status === 'incompatible') {
            process.exitCode = 1;
          }
        } catch (err) {
          failCommand(err instanceof Error ? err.message : String(err), options.json);
        }
      },
    );
}
