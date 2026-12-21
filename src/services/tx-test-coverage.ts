/**
 * Transaction Workflow Test Coverage Analyzer (ISSUE-404).
 *
 * Measures how thoroughly automated tests exercise a maintained inventory of
 * transaction capabilities, at the capability and scenario level rather than
 * by lines or statements.
 *
 * Tests are associated with capabilities by an annotation comment placed
 * directly above an `it(...)` / `test(...)` call:
 *
 *   // @tx-capability operation.payment positive
 *   // @tx-capability validation.malformed-xdr negative boundary
 *   it('rejects ...', () => { ... });
 *
 * The analyzer only reads files. It does not run tests, execute transactions
 * or contact a network, and its output is deterministic for the same inputs.
 */

import fs from 'fs';
import path from 'path';

export const INVENTORY_SCHEMA_VERSION = '1.0.0';
export const SCENARIO_TYPES = ['positive', 'negative', 'boundary'] as const;
export const CAPABILITY_CATEGORIES = ['envelope', 'operation', 'validation'] as const;

export type ScenarioType = (typeof SCENARIO_TYPES)[number];
export type CapabilityCategory = (typeof CAPABILITY_CATEGORIES)[number];
export type CoverageStatus = 'covered' | 'partial' | 'uncovered';

export interface Capability {
  id: string;
  category: CapabilityCategory;
  description: string;
  operationType?: string;
  /** Scenario types that must have at least one test. Default: positive, negative. */
  requiredScenarios?: ScenarioType[];
}

export interface CapabilityInventory {
  schemaVersion: string;
  capabilities: Capability[];
}

export interface TestReference {
  file: string;
  line: number;
  test: string;
}

export interface TestAnnotation extends TestReference {
  capabilityId: string;
  scenarios: string[];
}

export interface CapabilityCoverage {
  id: string;
  category: CapabilityCategory;
  operationType?: string;
  description: string;
  status: CoverageStatus;
  requiredScenarios: ScenarioType[];
  missingScenarios: ScenarioType[];
  tests: Record<ScenarioType, TestReference[]>;
}

export interface CoverageFinding {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  file?: string;
  line?: number;
  capabilityId?: string;
}

export interface CoverageFilters {
  category?: string;
  operationType?: string;
  scenario?: string;
}

export interface CoverageReport {
  capabilities: CapabilityCoverage[];
  findings: CoverageFinding[];
  summary: {
    capabilities: number;
    covered: number;
    partial: number;
    uncovered: number;
    /** Percentage of capabilities whose required scenarios are all covered. */
    coveragePercent: number;
    scenarios: Record<ScenarioType, { required: number; covered: number }>;
    annotatedTests: number;
  };
}

const ANNOTATION = /^\s*\/\/\s*@tx-capability\s+(\S+)((?:\s+[\w-]+)*)\s*$/;
const TEST_CALL = /^\s*(?:it|test)(?:\.(?:only|skip|each\([^)]*\)))?\(\s*(['"`])(.*?)\1/;
/** Lines allowed between an annotation and its test (other annotations, comments). */
const MAX_GAP = 5;

/** Validate the inventory; returns errors, empty when usable. */
export function validateInventory(input: unknown): string[] {
  const errors: string[] = [];
  const inv = input as Partial<CapabilityInventory> | null;
  if (!inv || typeof inv !== 'object' || !Array.isArray(inv.capabilities)) {
    return ['Inventory must be an object with a "capabilities" array.'];
  }
  if (inv.schemaVersion !== INVENTORY_SCHEMA_VERSION) {
    errors.push(`Inventory schemaVersion must be ${INVENTORY_SCHEMA_VERSION}.`);
  }
  const ids = new Set<string>();
  inv.capabilities.forEach((c: any, i) => {
    const at = `capabilities[${i}]`;
    if (typeof c?.id !== 'string' || !/^[a-z0-9][a-z0-9.-]*$/.test(c.id)) {
      errors.push(`${at}.id must be a lowercase dotted identifier.`);
    } else if (ids.has(c.id)) {
      errors.push(`${at}.id "${c.id}" is duplicated.`);
    } else {
      ids.add(c.id);
    }
    if (!CAPABILITY_CATEGORIES.includes(c?.category)) {
      errors.push(`${at}.category must be one of ${CAPABILITY_CATEGORIES.join(', ')}.`);
    }
    if (typeof c?.description !== 'string' || !c.description) {
      errors.push(`${at}.description is required.`);
    }
    if (c?.category === 'operation' && typeof c?.operationType !== 'string') {
      errors.push(`${at}.operationType is required for operation capabilities.`);
    }
    for (const s of c?.requiredScenarios ?? []) {
      if (!SCENARIO_TYPES.includes(s))
        errors.push(`${at}.requiredScenarios has unknown type "${s}".`);
    }
  });
  return errors;
}

/** Recursively list test files (`*.test.ts`, `*.spec.ts`) in sorted order. */
export function findTestFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const entry of fs
      .readdirSync(d, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(test|spec)\.[jt]sx?$/.test(entry.name)) out.push(full);
    }
  };
  walk(dir);
  return out;
}

/** Extract annotations from one test file's source. */
export function parseAnnotations(
  source: string,
  file: string,
): { annotations: TestAnnotation[]; findings: CoverageFinding[] } {
  const lines = source.split(/\r?\n/);
  const annotations: TestAnnotation[] = [];
  const findings: CoverageFinding[] = [];

  lines.forEach((text, index) => {
    const match = ANNOTATION.exec(text);
    if (!match) return;
    const line = index + 1;
    let test: string | undefined;
    for (let j = index + 1; j < Math.min(lines.length, index + 1 + MAX_GAP); j++) {
      const call = TEST_CALL.exec(lines[j]);
      if (call) {
        test = call[2];
        break;
      }
      if (!/^\s*(\/\/.*)?$/.test(lines[j])) break;
    }
    if (test === undefined) {
      findings.push({
        severity: 'warning',
        code: 'ANNOTATION_WITHOUT_TEST',
        message: `@tx-capability ${match[1]} is not directly above an it()/test() call and was ignored.`,
        file,
        line,
      });
      return;
    }
    const scenarios = match[2].trim() ? match[2].trim().split(/\s+/) : [];
    if (scenarios.length === 0) {
      findings.push({
        severity: 'warning',
        code: 'ANNOTATION_WITHOUT_SCENARIO',
        message: `@tx-capability ${match[1]} names no scenario type (${SCENARIO_TYPES.join(', ')}).`,
        file,
        line,
      });
    }
    annotations.push({ capabilityId: match[1], scenarios, file, line, test });
  });
  return { annotations, findings };
}

/**
 * Compute coverage for an inventory from annotations. Pure and deterministic:
 * capabilities keep inventory order and test references are sorted.
 */
export function analyzeCoverage(
  inventory: CapabilityInventory,
  annotations: TestAnnotation[],
  filters: CoverageFilters = {},
  parseFindings: CoverageFinding[] = [],
): CoverageReport {
  const findings: CoverageFinding[] = [...parseFindings];
  const byId = new Map(inventory.capabilities.map((c) => [c.id, c]));
  const tests = new Map<string, Record<ScenarioType, TestReference[]>>();
  for (const c of inventory.capabilities)
    tests.set(c.id, { positive: [], negative: [], boundary: [] });

  const sorted = [...annotations].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  for (const a of sorted) {
    if (!byId.has(a.capabilityId)) {
      findings.push({
        severity: 'warning',
        code: 'UNKNOWN_CAPABILITY',
        message: `Test "${a.test}" references "${a.capabilityId}", which is not in the inventory.`,
        file: a.file,
        line: a.line,
      });
      continue;
    }
    for (const s of a.scenarios) {
      if (!SCENARIO_TYPES.includes(s as ScenarioType)) {
        findings.push({
          severity: 'warning',
          code: 'UNKNOWN_SCENARIO_TYPE',
          message: `Unknown scenario type "${s}" for ${a.capabilityId}; expected ${SCENARIO_TYPES.join(', ')}.`,
          file: a.file,
          line: a.line,
          capabilityId: a.capabilityId,
        });
        continue;
      }
      tests
        .get(a.capabilityId)!
        [s as ScenarioType].push({ file: a.file, line: a.line, test: a.test });
    }
  }

  const requiredOf = (c: Capability) =>
    (c.requiredScenarios ?? ['positive', 'negative']).filter(
      (s) => !filters.scenario || s === filters.scenario,
    );
  const selected = inventory.capabilities.filter(
    (c) =>
      (!filters.category || c.category === filters.category) &&
      (!filters.operationType || c.operationType === filters.operationType) &&
      (!filters.scenario || requiredOf(c).length > 0),
  );

  const capabilities: CapabilityCoverage[] = selected.map((c) => {
    const required = requiredOf(c);
    const refs = tests.get(c.id)!;
    const missing = required.filter((s) => refs[s].length === 0);
    const considered = filters.scenario ? [filters.scenario as ScenarioType] : [...SCENARIO_TYPES];
    const anyTests = considered.some((s) => refs[s]?.length > 0);
    let status: CoverageStatus;
    if (required.length === 0) status = anyTests ? 'covered' : 'uncovered';
    else if (missing.length === 0) status = 'covered';
    else status = missing.length < required.length || anyTests ? 'partial' : 'uncovered';
    if (status === 'uncovered') {
      findings.push({
        severity: 'warning',
        code: 'CAPABILITY_UNTESTED',
        message: `${c.id} has no associated tests. This is a gap in test evidence, not proof that it is broken.`,
        capabilityId: c.id,
      });
    } else if (status === 'partial') {
      findings.push({
        severity: 'warning',
        code: 'CAPABILITY_PARTIALLY_TESTED',
        message: `${c.id} is missing ${missing.join(', ')} test scenario(s).`,
        capabilityId: c.id,
      });
    }
    return {
      id: c.id,
      category: c.category,
      ...(c.operationType ? { operationType: c.operationType } : {}),
      description: c.description,
      status,
      requiredScenarios: required,
      missingScenarios: missing,
      tests: refs,
    };
  });

  const scenarios = Object.fromEntries(
    SCENARIO_TYPES.map((s) => [
      s,
      {
        required: capabilities.filter((c) => c.requiredScenarios.includes(s)).length,
        covered: capabilities.filter(
          (c) => c.requiredScenarios.includes(s) && c.tests[s].length > 0,
        ).length,
      },
    ]),
  ) as CoverageReport['summary']['scenarios'];
  const covered = capabilities.filter((c) => c.status === 'covered').length;

  return {
    capabilities,
    findings,
    summary: {
      capabilities: capabilities.length,
      covered,
      partial: capabilities.filter((c) => c.status === 'partial').length,
      uncovered: capabilities.filter((c) => c.status === 'uncovered').length,
      coveragePercent:
        capabilities.length === 0 ? 100 : Math.round((covered / capabilities.length) * 1000) / 10,
      scenarios,
      annotatedTests: new Set(sorted.map((a) => `${a.file}\u0000${a.test}`)).size,
    },
  };
}

/** Read the inventory and test files from disk and analyze coverage. */
export function analyzeCoverageFromDisk(options: {
  inventoryPath: string;
  testsDir: string;
  filters?: CoverageFilters;
  /** Paths in the report are made relative to this directory. */
  rootDir?: string;
}): CoverageReport {
  const inventory = JSON.parse(fs.readFileSync(options.inventoryPath, 'utf8'));
  const errors = validateInventory(inventory);
  if (errors.length > 0) throw new Error(`Invalid capability inventory:\n- ${errors.join('\n- ')}`);

  const root = options.rootDir ?? process.cwd();
  const annotations: TestAnnotation[] = [];
  const findings: CoverageFinding[] = [];
  for (const file of findTestFiles(options.testsDir)) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    const parsed = parseAnnotations(fs.readFileSync(file, 'utf8'), rel);
    annotations.push(...parsed.annotations);
    findings.push(...parsed.findings);
  }
  return analyzeCoverage(inventory, annotations, options.filters, findings);
}

/** CI gate: returns the reasons the report fails the configured requirements. */
export function evaluateThresholds(
  report: CoverageReport,
  options: { minCoverage?: number; failOnUncovered?: boolean },
): string[] {
  const failures: string[] = [];
  if (options.minCoverage !== undefined && report.summary.coveragePercent < options.minCoverage) {
    failures.push(
      `Capability coverage ${report.summary.coveragePercent}% is below the required ${options.minCoverage}%.`,
    );
  }
  if (options.failOnUncovered && report.summary.uncovered > 0) {
    failures.push(`${report.summary.uncovered} capability(ies) have no associated tests.`);
  }
  return failures;
}
