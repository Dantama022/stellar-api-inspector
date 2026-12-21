/**
 * CLI command for ISSUE-404: Transaction Workflow Test Coverage Analyzer.
 */

import { Command } from 'commander';
import chalk from 'chalk';
import {
  CoverageReport,
  analyzeCoverageFromDisk,
  evaluateThresholds,
} from '../../services/tx-test-coverage';

const STATUS_LABEL = {
  covered: chalk.green('COVERED'),
  partial: chalk.yellow('PARTIAL'),
  uncovered: chalk.red('UNCOVERED'),
};

export function formatCoverageReport(report: CoverageReport, failures: string[]): string {
  const lines = [chalk.bold('Transaction Workflow Test Coverage'), ''];
  for (const c of report.capabilities) {
    const counts = (['positive', 'negative', 'boundary'] as const)
      .map((s) => `${s[0]}:${c.tests[s].length}`)
      .join(' ');
    const missing =
      c.missingScenarios.length > 0 ? ` missing ${c.missingScenarios.join(', ')}` : '';
    lines.push(`  ${STATUS_LABEL[c.status]} ${c.id} [${counts}]${missing}`);
  }
  if (report.findings.length > 0) {
    lines.push('');
    for (const f of report.findings) {
      const where = f.file ? ` (${f.file}:${f.line})` : '';
      lines.push(`  ${chalk.yellow('WARN')} ${f.code}: ${f.message}${where}`);
    }
  }
  const s = report.summary;
  lines.push(
    '',
    `  ${s.capabilities} capabilities: ${s.covered} covered, ${s.partial} partial, ${s.uncovered} uncovered (${s.coveragePercent}% fully covered)`,
    `  Scenarios: ` +
      (['positive', 'negative', 'boundary'] as const)
        .map((k) => `${k} ${s.scenarios[k].covered}/${s.scenarios[k].required}`)
        .join(', '),
    `  Annotated tests: ${s.annotatedTests}`,
  );
  for (const f of failures) lines.push(chalk.red(`  FAIL: ${f}`));
  return lines.join('\n');
}

export function registerIssue404Commands(program: Command): void {
  program
    .command('tx-test-coverage')
    .description(
      'Report which transaction capabilities have positive, negative and boundary test coverage (ISSUE-404)',
    )
    .option(
      '--inventory <path>',
      'Capability inventory (JSON)',
      'tests/transaction-capabilities.json',
    )
    .option('--tests <dir>', 'Directory containing test files', 'tests')
    .option('--category <category>', 'Only envelope, operation or validation capabilities')
    .option('--operation <type>', 'Only the capability for this operation type, e.g. payment')
    .option('--scenario <type>', 'Only positive, negative or boundary scenarios')
    .option('--min-coverage <percent>', 'Fail when fewer capabilities are fully covered')
    .option('--fail-on-uncovered', 'Fail when any capability has no associated tests')
    .option('-j, --json', 'Output raw JSON')
    .action(
      (options: {
        inventory: string;
        tests: string;
        category?: string;
        operation?: string;
        scenario?: string;
        minCoverage?: string;
        failOnUncovered?: boolean;
        json?: boolean;
      }) => {
        const minCoverage =
          options.minCoverage === undefined ? undefined : Number(options.minCoverage);
        let report: CoverageReport;
        try {
          if (minCoverage !== undefined && !(minCoverage >= 0 && minCoverage <= 100)) {
            throw new Error('--min-coverage must be a number between 0 and 100.');
          }
          report = analyzeCoverageFromDisk({
            inventoryPath: options.inventory,
            testsDir: options.tests,
            filters: {
              category: options.category,
              operationType: options.operation,
              scenario: options.scenario,
            },
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (options.json)
            process.stdout.write(
              JSON.stringify({ ok: false, error: message, code: 1 }, null, 2) + '\n',
            );
          else process.stderr.write(`Error: ${message}\n`);
          process.exit(1);
        }
        const failures = evaluateThresholds(report, {
          minCoverage,
          failOnUncovered: options.failOnUncovered,
        });
        process.stdout.write(
          (options.json
            ? JSON.stringify(
                { ok: true, data: { ...report, thresholdFailures: failures } },
                null,
                2,
              )
            : formatCoverageReport(report, failures)) + '\n',
        );
        if (failures.length > 0) process.exitCode = 1;
      },
    );
}
