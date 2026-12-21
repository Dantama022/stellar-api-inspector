/**
 * CLI command for ISSUE-402: SDK Transaction Serialization Compatibility.
 */

import { Command } from 'commander';
import fs from 'fs';
import { runSerializationCompat } from '../../services/sdk-serialization-compat';
import { formatSdkSerializationCompatReport } from '../../output/sdk-serialization-compat-report';

export const DEFAULT_FIXTURES = 'tests/fixtures/sdk-serialization/transactions.json';

function fail(message: string, json?: boolean): never {
  if (json) {
    process.stdout.write(JSON.stringify({ ok: false, error: message, code: 1 }, null, 2) + '\n');
  } else {
    process.stderr.write(`Error: ${message}\n`);
  }
  process.exit(1);
}

export function registerIssue402Commands(program: Command): void {
  program
    .command('sdk-serialization-compat')
    .description(
      'Check transaction XDR serialization round trips across the stellar-base support matrix; offline (ISSUE-402)',
    )
    .option('--fixtures <path>', 'Transaction fixture set (JSON)', DEFAULT_FIXTURES)
    .option('-j, --json', 'Output machine-readable JSON for CI')
    .action((options: { fixtures: string; json?: boolean }) => {
      let fixtureSet: unknown;
      try {
        fixtureSet = JSON.parse(fs.readFileSync(options.fixtures, 'utf8'));
      } catch (err) {
        fail(
          `Unable to load fixtures '${options.fixtures}': ${err instanceof Error ? err.message : String(err)}`,
          options.json,
        );
      }
      const report = runSerializationCompat(fixtureSet);
      process.stdout.write(
        (options.json
          ? JSON.stringify({ ok: true, data: report }, null, 2)
          : formatSdkSerializationCompatReport(report)) + '\n',
      );
      if (!report.ok) process.exitCode = 1;
    });
}
