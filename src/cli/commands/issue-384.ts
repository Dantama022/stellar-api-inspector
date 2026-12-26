/**
 * ISSUE-384: Soroban Contract Invocation Cost Regression Testing
 *
 * CLI commands:
 *   soroban-bench run      <scenarios> <rpc-url> <output>  — run scenarios and save baseline
 *   soroban-bench compare  <baseline> <current>            — compare two baselines
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import { formatTable } from '../../utils/formatters';
import {
  loadScenariosFile,
  loadBenchmarkFile,
  saveBenchmarkFile,
  runBenchmark,
  compareBenchmarks,
  CostRegressionReport,
  ScenarioComparison,
  MetricComparison,
  ResourceSnapshot,
} from '../../services/soroban-cost-benchmark';
import { validateSorobanUrl } from '../../inspectors/soroban';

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

function fail(message: string, json?: boolean): never {
  if (json) outputJsonError(message);
  process.stderr.write(chalk.red(`Error: ${message}\n`));
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Metric label map
// ---------------------------------------------------------------------------

const METRIC_LABELS: Record<string, string> = {
  cpuInstructions: 'CPU Instructions',
  memoryBytes: 'Memory (bytes)',
  ledgerReads: 'Ledger Reads',
  ledgerWrites: 'Ledger Writes',
  readBytes: 'Read Bytes',
  writeBytes: 'Write Bytes',
  minResourceFee: 'Min Resource Fee (stroops)',
};

function fmtNum(n: number | undefined): string {
  if (n === undefined) return chalk.gray('N/A');
  return n.toLocaleString();
}

function fmtPct(n: number | undefined): string {
  if (n === undefined) return chalk.gray('N/A');
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(1)}%`;
}

function colorClass(c: MetricComparison['classification']): (s: string) => string {
  if (c === 'regression') return chalk.red;
  if (c === 'improvement') return chalk.green;
  if (c === 'missing') return chalk.gray;
  return chalk.white;
}

// ---------------------------------------------------------------------------
// Formatters
// ---------------------------------------------------------------------------

function formatRunReport(baseline: ReturnType<typeof runBenchmark> extends Promise<infer T> ? T : never): string {
  let text = `\n${chalk.bold.green('=== Soroban Invocation Benchmark ===')}\n\n`;

  const successCount = baseline.results.filter((r) => r.status === 'success').length;
  const failCount = baseline.results.length - successCount;

  text += formatTable([
    ['Property', 'Value'],
    ['RPC URL', baseline.rpcUrl],
    ['Build ID', baseline.buildId ?? '(not set)'],
    ['Created at', baseline.createdAt],
    ['Scenarios', String(baseline.results.length)],
    ['Succeeded', String(successCount)],
    ['Failed', failCount > 0 ? chalk.red(String(failCount)) : '0'],
    ['Network', baseline.networkPassphrase ?? 'unknown'],
    ['Protocol', baseline.protocolVersion !== undefined ? String(baseline.protocolVersion) : 'unknown'],
  ]);

  for (const result of baseline.results) {
    text += `\n${chalk.bold.cyan(`--- ${result.scenarioName} ---`)}\n`;
    if (result.status !== 'success') {
      text += chalk.red(`  ✗ ${result.status}: ${result.error ?? 'unknown error'}\n`);
      continue;
    }
    const r = result.resources;
    if (!r) {
      text += chalk.yellow('  ⚠ No resource metrics available from this simulation.\n');
      continue;
    }
    const rows: string[][] = [['Metric', 'Value']];
    for (const [key, label] of Object.entries(METRIC_LABELS)) {
      const val = (r as Record<string, unknown>)[key];
      if (val !== undefined && key !== 'transactionDataXdr') {
        rows.push([label, typeof val === 'number' ? val.toLocaleString() : String(val)]);
      }
    }
    if (rows.length > 1) text += formatTable(rows);
    else text += chalk.gray('  No numeric metrics captured.\n');
  }

  return text;
}

function formatScenario(s: ScenarioComparison): string {
  const icon = s.hasRegression ? chalk.red('✗') : s.hasImprovement ? chalk.green('↑') : chalk.gray('·');
  let text = `\n${icon} ${chalk.bold(s.scenarioName)}`;

  if (s.status !== 'compared') {
    text += chalk.yellow(` [${s.status}]\n`);
    for (const w of s.contextWarnings) text += `    ${chalk.yellow('⚠')} ${w}\n`;
    return text;
  }

  text += '\n';
  if (s.contextWarnings.length > 0) {
    for (const w of s.contextWarnings) text += `    ${chalk.yellow('⚠')} ${w}\n`;
  }

  if (s.metrics.length === 0) {
    text += chalk.gray('    No comparable metrics.\n');
    return text;
  }

  const rows: string[][] = [['Metric', 'Baseline', 'Current', 'Change', 'Status']];
  for (const m of s.metrics) {
    const color = colorClass(m.classification);
    rows.push([
      METRIC_LABELS[m.metric] ?? m.metric,
      fmtNum(m.baseline),
      fmtNum(m.current),
      color(fmtPct(m.changePct)),
      color(m.classification.toUpperCase()),
    ]);
  }
  text += formatTable(rows);
  return text;
}

function formatCompareReport(report: CostRegressionReport): string {
  let text = `\n${chalk.bold.green('=== Soroban Cost Regression Report ===')}\n\n`;

  text += formatTable([
    ['Property', 'Value'],
    ['Baseline build', report.baselineBuildId ?? '(not set)'],
    ['Baseline created', report.baselineCreatedAt],
    ['Baseline RPC', report.baselineRpcUrl],
    ['Current RPC', report.currentRpcUrl],
    ['Context mismatch', report.contextMismatch ? chalk.yellow('YES') : 'No'],
    ['Scenarios', String(report.scenarioCount)],
    ['Compared', String(report.comparedCount)],
    ['Regressions', report.regressionCount > 0 ? chalk.red(String(report.regressionCount)) : '0'],
    ['Improvements', report.improvementCount > 0 ? chalk.green(String(report.improvementCount)) : '0'],
    ['Skipped', String(report.skippedCount)],
    ['Regression detected', report.hasRegression ? chalk.bold.red('YES') : chalk.green('No')],
  ]);

  if (report.warnings.length > 0) {
    text += `\n${chalk.bold.yellow('--- Warnings ---')}\n`;
    for (const w of report.warnings) text += `  ${chalk.yellow('⚠')} ${w}\n`;
  }

  for (const s of report.scenarios) {
    text += formatScenario(s);
  }

  text += `\n${chalk.bold.cyan('--- Limitations ---')}\n`;
  for (const l of report.limitations) text += `  ${chalk.gray('·')} ${l}\n`;

  return text;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerIssue384Commands(program: Command): void {
  const bench = program
    .command('soroban-bench')
    .description(
      'Run Soroban contract invocation cost benchmarks and compare against baselines (ISSUE-384)',
    );

  // ── soroban-bench run ────────────────────────────────────────────────────

  bench
    .command('run <scenarios> <rpc-url> <output>')
    .description('Simulate benchmark scenarios against a Soroban RPC endpoint and save results')
    .option('--build-id <id>', 'Build ID or revision hash to associate with this baseline')
    .option('-j, --json', 'Output summary as JSON')
    .option('-o, --output-summary <path>', 'Save run summary to file (separate from baseline)')
    .action(
      async (
        scenariosPath: string,
        rpcUrl: string,
        outputPath: string,
        options: { buildId?: string; json?: boolean; outputSummary?: string },
      ) => {
        if (options.json) logger.setJsonMode(true);

        const urlCheck = validateSorobanUrl(rpcUrl);
        if (!urlCheck.valid) fail(urlCheck.error ?? 'Invalid RPC URL', options.json);

        const { scenarios, error: scenErr } = loadScenariosFile(scenariosPath);
        if (!scenarios) fail(scenErr ?? 'Failed to load scenarios', options.json);

        if (fs.existsSync(outputPath)) {
          fail(`Output file "${outputPath}" already exists. Delete it before running a new benchmark.`, options.json);
        }

        // Fetch network context
        let networkPassphrase: string | undefined;
        let protocolVersion: number | undefined;
        let latestLedger: number | undefined;
        try {
          const { result: network } = await (async () => {
            const r = await fetch(rpcUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'User-Agent': 'Stellar-API-Inspector/1.0' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getNetwork', params: {} }),
            });
            return r.json() as Promise<{ result?: { networkPassphrase?: string; protocolVersion?: number } }>;
          })();
          networkPassphrase = network?.networkPassphrase;
          protocolVersion = network?.protocolVersion;
        } catch { /* non-fatal */ }
        try {
          const { result: ledger } = await (async () => {
            const r = await fetch(rpcUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'User-Agent': 'Stellar-API-Inspector/1.0' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'getLatestLedger', params: {} }),
            });
            return r.json() as Promise<{ result?: { sequence?: number } }>;
          })();
          latestLedger = ledger?.sequence;
        } catch { /* non-fatal */ }

        const baseline = await runBenchmark(scenarios!, {
          rpcUrl,
          buildId: options.buildId,
          networkPassphrase,
          protocolVersion,
          latestLedger,
        });

        saveBenchmarkFile(outputPath, baseline);

        const summaryOptions = { json: options.json, output: options.outputSummary };
        emit(baseline, summaryOptions, formatRunReport(baseline));
      },
    );

  // ── soroban-bench compare ────────────────────────────────────────────────

  bench
    .command('compare <baseline> <current>')
    .description('Compare a current benchmark run against a saved baseline')
    .option(
      '--threshold <pct>',
      'Default regression threshold as % increase (default: 10)',
      '10',
    )
    .option(
      '--cpu-threshold <pct>',
      'Override threshold for cpuInstructions',
    )
    .option(
      '--fee-threshold <pct>',
      'Override threshold for minResourceFee',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (
        baselinePath: string,
        currentPath: string,
        options: {
          threshold: string;
          cpuThreshold?: string;
          feeThreshold?: string;
          json?: boolean;
          output?: string;
        },
      ) => {
        if (options.json) logger.setJsonMode(true);

        const { baseline: bl, error: blErr } = loadBenchmarkFile(baselinePath);
        if (!bl) fail(blErr ?? 'Failed to load baseline', options.json);

        const { baseline: curr, error: currErr } = loadBenchmarkFile(currentPath);
        if (!curr) fail(currErr ?? 'Failed to load current benchmark', options.json);

        const defaultThreshold = parseFloat(options.threshold);
        if (!isFinite(defaultThreshold)) fail('--threshold must be a number', options.json);

        const thresholds: Partial<Record<keyof ResourceSnapshot, number>> = {};
        if (options.cpuThreshold) thresholds.cpuInstructions = parseFloat(options.cpuThreshold);
        if (options.feeThreshold) thresholds.minResourceFee = parseFloat(options.feeThreshold);

        const report = compareBenchmarks(bl!, curr!, { defaultThreshold, thresholds });

        if (!report.compatible) {
          const msg = report.warnings[0] ?? 'Incompatible benchmark files.';
          if (options.json) outputJsonError(msg);
          process.stderr.write(chalk.red(`Error: ${msg}\n`));
          process.exit(2);
        }

        emit(report, options, formatCompareReport(report));

        if (report.hasRegression) process.exitCode = 1;
      },
    );
}
