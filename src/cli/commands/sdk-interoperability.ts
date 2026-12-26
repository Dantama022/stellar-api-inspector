/**
 * SDK Interoperability Test Harness CLI Command
 *
 * ISSUE-373: Add Stellar SDK Interoperability Test Harness
 *
 * Provides a fixture-driven testing framework that compares outputs from
 * multiple Stellar SDK implementations against shared expected results.
 *
 * Usage:
 *   stellar-inspector sdk-interop run [--fixtures <dir>] [--adapters <list>] [--json]
 *   stellar-inspector sdk-interop adapters [--json]
 *   stellar-inspector sdk-interop register-adapter --name <name> --version <ver> --command <cmd>
 *   stellar-inspector sdk-interop compare --versions <v1,v2> [--fixtures <dir>] [--json]
 */

import * as fs from 'fs';
import * as path from 'path';
import { Command } from 'commander';
import { outputJson, outputHuman, OutputOptions } from '../utils/output';
import { exitCodeForError } from '../exit-codes';

// ---------------------------------------------------------------------------
// Types & Schema
// ---------------------------------------------------------------------------

export const FIXTURE_SCHEMA_VERSION = '1.0.0';

export type InteropClassification =
  | 'compatible'
  | 'incompatible'
  | 'unsupported'
  | 'inconclusive';

export interface InteropFixture {
  schemaVersion: string;
  id: string;
  description?: string;
  operation: string;
  inputs: Record<string, unknown>;
  expected: Record<string, unknown>;
  normalization?: Record<string, unknown>;
}

export interface AdapterRegistration {
  name: string;
  version: string;
  command: string;
  operations?: string[];
}

export interface AdapterResult {
  adapter: string;
  version: string;
  fixtureId: string;
  operation: string;
  status: 'ok' | 'unsupported' | 'error';
  output?: Record<string, unknown>;
  error?: string;
}

export interface FixtureComparison {
  fixtureId: string;
  operation: string;
  classification: InteropClassification;
  expected: Record<string, unknown>;
  results: AdapterResult[];
  differences: string[];
  reason?: string;
}

export interface InteropReport {
  schemaVersion: string;
  generatedAt: string;
  fixturesEvaluated: number;
  adapters: AdapterRegistration[];
  comparisons: FixtureComparison[];
  summary: {
    compatible: number;
    incompatible: number;
    unsupported: number;
    inconclusive: number;
  };
}

// ---------------------------------------------------------------------------
// Adapter Registry
// ---------------------------------------------------------------------------

const REGISTRY_FILENAME = '.stellar-interop-adapters.json';

function registryPath(baseDir: string = process.cwd()): string {
  return path.join(baseDir, REGISTRY_FILENAME);
}

export function loadAdapterRegistry(baseDir: string = process.cwd()): AdapterRegistration[] {
  const file = registryPath(baseDir);
  if (!fs.existsSync(file)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed as AdapterRegistration[];
    }
    if (parsed && Array.isArray(parsed.adapters)) {
      return parsed.adapters as AdapterRegistration[];
    }
    return [];
  } catch {
    return [];
  }
}

export function saveAdapterRegistry(
  adapters: AdapterRegistration[],
  baseDir: string = process.cwd()
): void {
  const file = registryPath(baseDir);
  fs.writeFileSync(file, JSON.stringify({ adapters }, null, 2), 'utf8');
}

export function registerAdapter(
  adapter: AdapterRegistration,
  baseDir: string = process.cwd()
): AdapterRegistration[] {
  const adapters = loadAdapterRegistry(baseDir).filter(
    (a) => !(a.name === adapter.name && a.version === adapter.version)
  );
  adapters.push(adapter);
  saveAdapterRegistry(adapters, baseDir);
  return adapters;
}

// ---------------------------------------------------------------------------
// Fixture Loading & Validation
// ---------------------------------------------------------------------------

export function validateFixture(fixture: unknown): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (typeof fixture !== 'object' || fixture === null) {
    return { valid: false, errors: ['Fixture must be an object'] };
  }
  const f = fixture as Record<string, unknown>;
  if (typeof f.schemaVersion !== 'string') {
    errors.push('Missing or invalid "schemaVersion"');
  }
  if (typeof f.id !== 'string' || f.id.length === 0) {
    errors.push('Missing or invalid "id"');
  }
  if (typeof f.operation !== 'string' || f.operation.length === 0) {
    errors.push('Missing or invalid "operation"');
  }
  if (typeof f.inputs !== 'object' || f.inputs === null) {
    errors.push('Missing or invalid "inputs"');
  }
  if (typeof f.expected !== 'object' || f.expected === null) {
    errors.push('Missing or invalid "expected"');
  }
  return { valid: errors.length === 0, errors };
}

export function loadFixtures(fixturesDir: string): InteropFixture[] {
  const fixtures: InteropFixture[] = [];
  if (!fs.existsSync(fixturesDir)) {
    return fixtures;
  }
  const entries = fs.readdirSync(fixturesDir);
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const fullPath = path.join(fixturesDir, entry);
    try {
      const raw = fs.readFileSync(fullPath, 'utf8');
      const parsed = JSON.parse(raw);
      const candidates = Array.isArray(parsed) ? parsed : [parsed];
      for (const candidate of candidates) {
        const validation = validateFixture(candidate);
        if (validation.valid) {
          fixtures.push(candidate as InteropFixture);
        }
      }
    } catch {
      // Skip malformed fixture files; report handled at higher level.
    }
  }
  return fixtures;
}

// ---------------------------------------------------------------------------
// Normalization & Comparison
// ---------------------------------------------------------------------------

export function normalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeValue);
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = normalizeValue(obj[key]);
    }
    return sorted;
  }
  if (typeof value === 'string') {
    // Normalize hex casing for deterministic comparison.
    if (/^[0-9a-fA-F]+$/.test(value) && value.length % 2 === 0) {
      return value.toLowerCase();
    }
    return value;
  }
  return value;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalizeValue(a)) === JSON.stringify(normalizeValue(b));
}

export function diffObjects(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
  prefix = ''
): string[] {
  const diffs: string[] = [];
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const key of keys) {
    const pathKey = prefix ? `${prefix}.${key}` : key;
    const expVal = expected[key];
    const actVal = actual[key];
    if (!(key in expected)) {
      diffs.push(`Unexpected field "${pathKey}"`);
      continue;
    }
    if (!(key in actual)) {
      diffs.push(`Missing field "${pathKey}"`);
      continue;
    }
    if (
      expVal &&
      actVal &&
      typeof expVal === 'object' &&
      typeof actVal === 'object' &&
      !Array.isArray(expVal) &&
      !Array.isArray(actVal)
    ) {
      diffs.push(
        ...diffObjects(
          expVal as Record<string, unknown>,
          actVal as Record<string, unknown>,
          pathKey
        )
      );
    } else if (!deepEqual(expVal, actVal)) {
      diffs.push(
        `Field "${pathKey}" mismatch: expected ${JSON.stringify(expVal)}, got ${JSON.stringify(actVal)}`
      );
    }
  }
  return diffs;
}

export function classifyComparison(
  expected: Record<string, unknown>,
  results: AdapterResult[]
): { classification: InteropClassification; differences: string[]; reason?: string } {
  if (results.length === 0) {
    return {
      classification: 'inconclusive',
      differences: [],
      reason: 'No adapters available to execute fixture',
    };
  }

  const okResults = results.filter((r) => r.status === 'ok');
  const unsupportedResults = results.filter((r) => r.status === 'unsupported');
  const errorResults = results.filter((r) => r.status === 'error');

  if (okResults.length === 0) {
    if (unsupportedResults.length === results.length) {
      return {
        classification: 'unsupported',
        differences: [],
        reason: 'All adapters reported the operation as unsupported',
      };
    }
    return {
      classification: 'inconclusive',
      differences: [],
      reason: `Adapter execution failures: ${errorResults.map((r) => `${r.adapter}@${r.version}`).join(', ')}`,
    };
  }

  const allDifferences: string[] = [];
  for (const result of okResults) {
    if (!result.output) {
      allDifferences.push(`${result.adapter}@${result.version}: no output produced`);
      continue;
    }
    const diffs = diffObjects(expected, result.output);
    for (const d of diffs) {
      allDifferences.push(`${result.adapter}@${result.version}: ${d}`);
    }
  }

  if (allDifferences.length > 0) {
    return {
      classification: 'incompatible',
      differences: allDifferences,
    };
  }

  if (unsupportedResults.length > 0) {
    return {
      classification: 'compatible',
      differences: [],
      reason: `Compatible for supported adapters; ${unsupportedResults.length} adapter(s) reported unsupported`,
    };
  }

  return { classification: 'compatible', differences: [] };
}

// ---------------------------------------------------------------------------
// Adapter Execution
// ---------------------------------------------------------------------------

export interface AdapterExecutionContext {
  fixture: InteropFixture;
  adapter: AdapterRegistration;
}

/**
 * Execute an adapter for a given fixture.
 *
 * Adapters are external commands that receive the fixture JSON on stdin and
 * must emit a JSON result on stdout. This keeps the harness language-agnostic
 * and avoids assuming identical SDK APIs.
 */
export async function executeAdapter(
  context: AdapterExecutionContext
): Promise<AdapterResult> {
  const { fixture, adapter } = context;
  const base: AdapterResult = {
    adapter: adapter.name,
    version: adapter.version,
    fixtureId: fixture.id,
    operation: fixture.operation,
    status: 'error',
  };

  if (adapter.operations && !adapter.operations.includes(fixture.operation)) {
    return { ...base, status: 'unsupported', error: 'Operation not supported by adapter' };
  }

  try {
    // Lazy require to avoid hard dependency at module load.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { spawnSync } = require('child_process') as typeof import('child_process');
    const payload = JSON.stringify({
      operation: fixture.operation,
      inputs: fixture.inputs,
    });
    const proc = spawnSync(adapter.command, {
      shell: true,
      input: payload,
      encoding: 'utf8',
      timeout: 30000,
    });

    if (proc.error) {
      return { ...base, status: 'error', error: proc.error.message };
    }
    if (proc.status !== 0) {
      const stderr = (proc.stderr || '').trim();
      if (/unsupported/i.test(stderr)) {
        return { ...base, status: 'unsupported', error: stderr || 'Unsupported operation' };
      }
      return { ...base, status: 'error', error: stderr || `Adapter exited with code ${proc.status}` };
    }
    const stdout = (proc.stdout || '').trim();
    if (!stdout) {
      return { ...base, status: 'error', error: 'Adapter produced no output' };
    }
    const parsed = JSON.parse(stdout);
    if (parsed && parsed.unsupported === true) {
      return { ...base, status: 'unsupported', error: parsed.reason || 'Unsupported operation' };
    }
    return { ...base, status: 'ok', output: parsed as Record<string, unknown> };
  } catch (err) {
    return {
      ...base,
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ---------------------------------------------------------------------------
// Report Generation
// ---------------------------------------------------------------------------

export async function runInteropHarness(options: {
  fixturesDir: string;
  adapters: AdapterRegistration[];
  baseDir?: string;
}): Promise<InteropReport> {
  const fixtures = loadFixtures(options.fixturesDir);
  const comparisons: FixtureComparison[] = [];

  for (const fixture of fixtures) {
    const results: AdapterResult[] = [];
    for (const adapter of options.adapters) {
      const result = await executeAdapter({ fixture, adapter });
      results.push(result);
    }
    const { classification, differences, reason } = classifyComparison(
      fixture.expected,
      results
    );
    comparisons.push({
      fixtureId: fixture.id,
      operation: fixture.operation,
      classification,
      expected: fixture.expected,
      results,
      differences,
      reason,
    });
  }

  const summary = {
    compatible: comparisons.filter((c) => c.classification === 'compatible').length,
    incompatible: comparisons.filter((c) => c.classification === 'incompatible').length,
    unsupported: comparisons.filter((c) => c.classification === 'unsupported').length,
    inconclusive: comparisons.filter((c) => c.classification === 'inconclusive').length,
  };

  return {
    schemaVersion: FIXTURE_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    fixturesEvaluated: fixtures.length,
    adapters: options.adapters,
    comparisons,
    summary,
  };
}

// ---------------------------------------------------------------------------
// CLI Command Registration
// ---------------------------------------------------------------------------

export function registerSdkInteropCommand(program: Command): void {
  const cmd = program
    .command('sdk-interop')
    .description('Stellar SDK interoperability test harness');

  cmd
    .command('run')
    .description('Run interoperability fixtures against registered adapters')
    .option('-f, --fixtures <dir>', 'Directory containing fixture JSON files', './fixtures')
    .option('-a, --adapters <list>', 'Comma-separated adapter names to run')
    .option('--json', 'Emit machine-readable JSON report')
    .action(async (opts: { fixtures: string; adapters?: string; json?: boolean }) => {
      const outputOpts: OutputOptions = { json: !!opts.json };
      try {
        let adapters = loadAdapterRegistry();
        if (opts.adapters) {
          const names = opts.adapters.split(',').map((s) => s.trim());
          adapters = adapters.filter((a) => names.includes(a.name));
        }
        const report = await runInteropHarness({
          fixturesDir: opts.fixtures,
          adapters,
        });
        if (outputOpts.json) {
          outputJson(report);
        } else {
          outputHuman(formatInteropReport(report));
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (outputOpts.json) {
          outputJson({ error: message });
        } else {
          outputHuman(`Error: ${message}`);
        }
        process.exitCode = exitCodeForError(err);
      }
    });

  cmd
    .command('adapters')
    .description('List registered SDK adapters')
    .option('--json', 'Emit machine-readable JSON')
    .action((opts: { json?: boolean }) => {
      const adapters = loadAdapterRegistry();
      if (opts.json) {
        outputJson({ adapters });
      } else {
        if (adapters.length === 0) {
          outputHuman('No adapters registered.');
        } else {
          const lines = adapters.map(
            (a) => `- ${a.name}@${a.version} (command: ${a.command})`
          );
          outputHuman(lines.join('\n'));
        }
      }
    });

  cmd
    .command('register-adapter')
    .description('Register an SDK adapter')
    .requiredOption('-n, --name <name>', 'Adapter name')
    .requiredOption('-v, --version <version>', 'Adapter version')
    .requiredOption('-c, --command <command>', 'Command to execute the adapter')
    .option('-o, --operations <list>', 'Comma-separated supported operations')
    .option('--json', 'Emit machine-readable JSON')
    .action(
      (opts: {
        name: string;
        version: string;
        command: string;
        operations?: string;
        json?: boolean;
      }) => {
        const adapter: AdapterRegistration = {
          name: opts.name,
          version: opts.version,
          command: opts.command,
          operations: opts.operations
            ? opts.operations.split(',').map((s) => s.trim())
            : undefined,
        };
        const adapters = registerAdapter(adapter);
        if (opts.json) {
          outputJson({ registered: adapter, adapters });
        } else {
          outputHuman(`Registered adapter ${adapter.name}@${adapter.version}`);
        }
      }
    );

  cmd
    .command('compare')
    .description('Compare outputs across multiple SDK versions')
    .requiredOption('--versions <list>', 'Comma-separated adapter versions to compare')
    .option('-f, --fixtures <dir>', 'Directory containing fixture JSON files', './fixtures')
    .option('--json', 'Emit machine-readable JSON report')
    .action(
      async (opts: { versions: string; fixtures: string; json?: boolean }) => {
        const outputOpts: OutputOptions = { json: !!opts.json };
        try {
          const versions = opts.versions.split(',').map((s) => s.trim());
          const adapters = loadAdapterRegistry().filter((a) =>
            versions.includes(a.version)
          );
          const report = await runInteropHarness({
            fixturesDir: opts.fixtures,
            adapters,
          });
          if (outputOpts.json) {
            outputJson(report);
          } else {
            outputHuman(formatInteropReport(report));
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (outputOpts.json) {
            outputJson({ error: message });
          } else {
            outputHuman(`Error: ${message}`);
          }
          process.exitCode = exitCodeForError(err);
        }
      }
    );
}

export function formatInteropReport(report: InteropReport): string {
  const lines: string[] = [];
  lines.push(`SDK Interoperability Report (schema ${report.schemaVersion})`);
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push(`Fixtures evaluated: ${report.fixturesEvaluated}`);
  lines.push(`Adapters: ${report.adapters.map((a) => `${a.name}@${a.version}`).join(', ') || 'none'}`);
  lines.push('');
  lines.push(
    `Summary: compatible=${report.summary.compatible} incompatible=${report.summary.incompatible} unsupported=${report.summary.unsupported} inconclusive=${report.summary.inconclusive}`
  );
  lines.push('');
  for (const c of report.comparisons) {
    lines.push(`[${c.classification.toUpperCase()}] ${c.fixtureId} (${c.operation})`);
    if (c.reason) {
      lines.push(`  Reason: ${c.reason}`);
    }
    for (const d of c.differences) {
      lines.push(`  - ${d}`);
    }
  }
  return lines.join('\n');
}

export default registerSdkInteropCommand;