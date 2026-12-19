/**
 * Transaction Workflow Scenario Testing Service
 * =============================================
 *
 * ISSUE-376: Scenario-based testing framework for complete Stellar transaction
 * workflows. Developers describe multi-step transaction workflows, define
 * initial test conditions, specify expected outcomes, and evaluate results
 * using supported Stellar test environments or offline fixtures.
 *
 * ---------------------------------------------------------------------------
 * ENVIRONMENT CONFIGURATION
 * ---------------------------------------------------------------------------
 * A scenario may declare an `environment` block:
 *
 *   {
 *     "mode": "offline" | "simulation" | "test-network",
 *     "network": "testnet" | "futurenet" | "custom",
 *     "networkPassphrase": "Test SDF Network ; September 2015",
 *     "horizonUrl": "https://horizon-testnet.stellar.org",
 *     "sorobanRpcUrl": "https://soroban-testnet.stellar.org",
 *     "fixtures": { ... }            // deterministic offline fixtures
 *   }
 *
 * - `offline`      : No network access. Steps are evaluated against fixtures
 *                    and local inspection/simulation utilities only.
 * - `simulation`   : Uses the Soroban simulation utilities (read-only). No
 *                    transaction is ever submitted.
 * - `test-network` : May submit transactions, but ONLY to an explicitly
 *                    configured non-public test network and ONLY after an
 *                    explicit confirmation gate is satisfied.
 *
 * ---------------------------------------------------------------------------
 * EXECUTION SAFETY
 * ---------------------------------------------------------------------------
 * 1. Public networks (mainnet / pubnet / "Public Global Stellar Network")
 *    are rejected outright. There is no implicit default that resolves to a
 *    public network: an environment must be declared explicitly.
 * 2. Any network submission requires `confirmation: { confirmed: true,
 *    confirmedBy: <non-empty string> }` supplied by the caller. Without it,
 *    network-mode steps are reported as `skipped` with a diagnostic
 *    explaining that explicit confirmation was not provided.
 * 3. Simulation results are always tagged `executionKind: "simulation"` and
 *    are never reported as confirmed ledger execution
 *    (`executionKind: "ledger"`).
 *
 * ---------------------------------------------------------------------------
 * LIMITATIONS
 * ---------------------------------------------------------------------------
 * - Offline execution is only as accurate as the supplied fixtures; it does
 *   not model real ledger state, fees, or sequence-number races.
 * - Test-network execution depends on external services being reachable and
 *   is therefore non-deterministic.
 * - Outcome comparison performs structural/deep equality on the declared
 *   expectation paths; it does not attempt semantic equivalence of XDR.
 * - This service never signs transactions on behalf of the user; signing
 *   material must be supplied through fixtures or an injected signer.
 */

import { createHash } from 'crypto';

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

export const SCENARIO_SPEC_VERSION = '1.0.0' as const;

export type ScenarioSpecVersion = typeof SCENARIO_SPEC_VERSION;

export type ScenarioEnvironmentMode = 'offline' | 'simulation' | 'test-network';

export type ScenarioNetworkKind = 'testnet' | 'futurenet' | 'custom';

export type StepStatus = 'successful' | 'failed' | 'skipped' | 'inconclusive';

export type ExecutionKind = 'offline' | 'simulation' | 'ledger';

export interface ScenarioConfirmation {
  confirmed: boolean;
  confirmedBy?: string;
  reason?: string;
}

export interface ScenarioEnvironment {
  mode: ScenarioEnvironmentMode;
  network?: ScenarioNetworkKind;
  networkPassphrase?: string;
  horizonUrl?: string;
  sorobanRpcUrl?: string;
  fixtures?: Record<string, unknown>;
}

export interface ScenarioTransactionInput {
  /** Source account public key (G...). */
  sourceAccount?: string;
  /** Optional sequence number override. */
  sequence?: string;
  /** Base fee in stroops. */
  fee?: string;
  /** Time bounds. */
  timeBounds?: { minTime?: number; maxTime?: number };
  /** Memo. */
  memo?: { type: string; value: string };
  /** Operations to include in the transaction. */
  operations?: Array<Record<string, unknown>>;
  /** Raw base64 XDR envelope, when the transaction is pre-built. */
  envelopeXdr?: string;
  /** Signatures (base64) applied to the envelope. */
  signatures?: string[];
  /** Arbitrary additional inputs consumed by fixtures. */
  [key: string]: unknown;
}

export interface ScenarioExpectation {
  /** Dotted path into the observed result, e.g. "result.feeCharged". */
  path: string;
  /** Expected value (deep-equal comparison). */
  equals?: unknown;
  /** Expected value must not equal this. */
  notEquals?: unknown;
  /** Expected value must exist (not undefined/null). */
  exists?: boolean;
  /** Expected value must match this regular expression. */
  matches?: string;
  /** Human readable description of the expectation. */
  description?: string;
}

export interface ScenarioStep {
  /** Unique step identifier within the scenario. */
  id: string;
  /** Human readable name. */
  name?: string;
  /** Optional description. */
  description?: string;
  /** IDs of steps that must complete successfully before this step runs. */
  dependsOn?: string[];
  /** Transaction inputs for this step. */
  input: ScenarioTransactionInput;
  /** Expected outcomes for this step. */
  expect?: ScenarioExpectation[];
  /** Whether this step is expected to fail (negative testing). */
  expectFailure?: boolean;
  /** Whether this step is simulation-only (never submitted). */
  simulationOnly?: boolean;
  /** Whether this step is optional; failures do not block dependents. */
  optional?: boolean;
  /** Arbitrary metadata. */
  metadata?: Record<string, unknown>;
}

export interface ScenarioDefinition {
  /** Specification version. */
  version: string;
  /** Unique scenario name. */
  name: string;
  /** Human readable description. */
  description?: string;
  /** Environment configuration. */
  environment: ScenarioEnvironment;
  /** Ordered list of transaction steps. */
  steps: ScenarioStep[];
  /** Reusable fixture library references. */
  fixtureLibrary?: string[];
  /** Arbitrary metadata. */
  metadata?: Record<string, unknown>;
}

export interface ScenarioValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  stepId?: string;
  path?: string;
}

export interface ScenarioValidationResult {
  valid: boolean;
  issues: ScenarioValidationIssue[];
}

export interface StepObservation {
  /** Observed transaction result payload. */
  result?: Record<string, unknown>;
  /** Observed state changes / account observations. */
  state?: Record<string, unknown>;
  /** Raw diagnostics from inspection/simulation utilities. */
  diagnostics?: string[];
}

export interface ExpectationComparison {
  path: string;
  description?: string;
  expected: unknown;
  observed: unknown;
  matched: boolean;
  reason?: string;
}

export interface ScenarioStepResult {
  stepId: string;
  name?: string;
  status: StepStatus;
  executionKind: ExecutionKind;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  observation: StepObservation;
  comparisons: ExpectationComparison[];
  diagnostics: string[];
  /** IDs of steps skipped because this step failed. */
  blockedSteps: string[];
  error?: string;
}

export interface ScenarioExecutionReport {
  scenarioName: string;
  specVersion: string;
  environment: ScenarioEnvironment;
  executionKind: ExecutionKind;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  validation: ScenarioValidationResult;
  stepResults: ScenarioStepResult[];
  summary: {
    total: number;
    successful: number;
    failed: number;
    skipped: number;
    inconclusive: number;
  };
  /** Deterministic digest of the scenario + fixtures for reproducibility. */
  fingerprint: string;
  confirmed: boolean;
  notes: string[];
}

export interface ScenarioRunOptions {
  /** Explicit confirmation gate for network submission. */
  confirmation?: ScenarioConfirmation;
  /** Override environment (must still be explicit and non-public). */
  environmentOverride?: ScenarioEnvironment;
  /** Additional fixtures merged over the scenario's fixtures. */
  fixtures?: Record<string, unknown>;
  /** Injected transaction inspector (read-only analysis). */
  inspector?: TransactionInspector;
  /** Injected Soroban simulator (read-only simulation). */
  simulator?: SorobanSimulator;
  /** Injected network submitter (only used in test-network mode). */
  submitter?: NetworkSubmitter;
  /** Clock injection for deterministic timestamps. */
  now?: () => Date;
}

/* -------------------------------------------------------------------------- */
/* Integration interfaces (existing utilities)                                */
/* -------------------------------------------------------------------------- */

export interface TransactionInspectionResult {
  valid: boolean;
  fee?: string;
  feeCharged?: string;
  sequence?: string;
  sourceAccount?: string;
  operationCount?: number;
  signatures?: string[];
  diagnostics?: string[];
  [key: string]: unknown;
}

export interface TransactionInspector {
  inspect(input: ScenarioTransactionInput): Promise<TransactionInspectionResult>;
}

export interface SorobanSimulationResult {
  success: boolean;
  result?: Record<string, unknown>;
  stateChanges?: Record<string, unknown>;
  diagnostics?: string[];
  [key: string]: unknown;
}

export interface SorobanSimulator {
  simulate(input: ScenarioTransactionInput): Promise<SorobanSimulationResult>;
}

export interface NetworkSubmissionResult {
  submitted: boolean;
  hash?: string;
  ledger?: number;
  result?: Record<string, unknown>;
  diagnostics?: string[];
}

export interface NetworkSubmitter {
  submit(
    input: ScenarioTransactionInput,
    environment: ScenarioEnvironment
  ): Promise<NetworkSubmissionResult>;
}

/* -------------------------------------------------------------------------- */
/* Constants                                                                  */
/* -------------------------------------------------------------------------- */

const PUBLIC_NETWORK_PASSPHRASES = [
  'Public Global Stellar Network ; September 2015',
  'Public Global Stellar Network ; October 2015',
];

const PUBLIC_NETWORK_HOSTS = [
  'horizon.stellar.org',
  'soroban.stellar.org',
  'mainnet.stellar.org',
];

const SUPPORTED_VERSIONS = new Set<string>([SCENARIO_SPEC_VERSION, '1.0', '1']);

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

function getByPath(obj: unknown, path: string): unknown {
  if (!path) return obj;
  const segments = path.split('.');
  let current: unknown = obj;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const idx = Number(segment);
      if (!Number.isInteger(idx)) return undefined;
      current = current[idx];
    } else if (isPlainObject(current)) {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function isPublicNetwork(env: ScenarioEnvironment): boolean {
  if (env.networkPassphrase) {
    const normalized = env.networkPassphrase.trim();
    if (PUBLIC_NETWORK_PASSPHRASES.some((p) => p === normalized)) return true;
    if (/public global stellar network/i.test(normalized)) return true;
  }
  for (const url of [env.horizonUrl, env.sorobanRpcUrl]) {
    if (!url) continue;
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (PUBLIC_NETWORK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
        return true;
      }
    } catch {
      // ignore malformed URL; validation reports it separately
    }
  }
  if (env.network && /^(mainnet|pubnet|public)$/i.test(env.network)) return true;
  return false;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

function computeFingerprint(
  scenario: ScenarioDefinition,
  fixtures: Record<string, unknown>
): string {
  const payload = stableStringify({
    version: scenario.version,
    name: scenario.name,
    environment: scenario.environment,
    steps: scenario.steps,
    fixtures,
  });
  return createHash('sha256').update(payload).digest('hex');
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

export function validateScenario(
  scenario: ScenarioDefinition
): ScenarioValidationResult {
  const issues: ScenarioValidationIssue[] = [];
  const push = (issue: ScenarioValidationIssue) => issues.push(issue);

  if (!isPlainObject(scenario)) {
    push({
      severity: 'error',
      code: 'INVALID_SCENARIO',
      message: 'Scenario definition must be an object.',
    });
    return { valid: false, issues };
  }

  if (!scenario.version || !SUPPORTED_VERSIONS.has(String(scenario.version))) {
    push({
      severity: 'error',
      code: 'UNSUPPORTED_VERSION',
      message: `Unsupported scenario specification version: ${String(
        scenario.version
      )}. Supported: ${SCENARIO_SPEC_VERSION}.`,
      path: 'version',
    });
  }

  if (!scenario.name || typeof scenario.name !== 'string') {
    push({
      severity: 'error',
      code: 'MISSING_NAME',
      message: 'Scenario must have a non-empty name.',
      path: 'name',
    });
  }

  if (!isPlainObject(scenario.environment)) {
    push({
      severity: 'error',
      code: 'MISSING_ENVIRONMENT',
      message: 'Scenario must declare an explicit environment.',
      path: 'environment',
    });
  } else {
    const env = scenario.environment;
    const validModes: ScenarioEnvironmentMode[] = [
      'offline',
      'simulation',
      'test-network',
    ];
    if (!validModes.includes(env.mode)) {
      push({
        severity: 'error',
        code: 'INVALID_ENVIRONMENT_MODE',
        message: `Environment mode must be one of: ${validModes.join(', ')}.`,
        path: 'environment.mode',
      });
    }
    if (isPublicNetwork(env)) {
      push({
        severity: 'error',
        code: 'PUBLIC_NETWORK_FORBIDDEN',
        message:
          'Public networks are not permitted. Scenario execution is restricted to offline, simulation, or explicitly configured test networks.',
        path: 'environment',
      });
    }
    if (env.mode === 'test-network') {
      if (!env.network) {
        push({
          severity: 'error',
          code: 'MISSING_TEST_NETWORK',
          message:
            'test-network mode requires an explicit network (testnet, futurenet, or custom).',
          path: 'environment.network',
        });
      }
      if (!env.networkPassphrase) {
        push({
          severity: 'warning',
          code: 'MISSING_NETWORK_PASSPHRASE',
          message:
            'test-network mode should declare a networkPassphrase for correct signing.',
          path: 'environment.networkPassphrase',
        });
      }
    }
  }

  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) {
    push({
      severity: 'error',
      code: 'NO_STEPS',
      message: 'Scenario must contain at least one transaction step.',
      path: 'steps',
    });
    return { valid: false, issues };
  }

  const seenIds = new Set<string>();
  for (let i = 0; i < scenario.steps.length; i++) {
    const step = scenario.steps[i];
    const basePath = `steps[${i}]`;
    if (!isPlainObject(step)) {
      push({
        severity: 'error',
        code: 'INVALID_STEP',
        message: 'Step must be an object.',
        path: basePath,
      });
      continue;
    }
    if (!step.id || typeof step.id !== 'string') {
      push({
        severity: 'error',
        code: 'MISSING_STEP_ID',
        message: 'Step must have a non-empty id.',
        path: `${basePath}.id`,
      });
    } else if (seenIds.has(step.id)) {
      push({
        severity: 'error',
        code: 'DUPLICATE_STEP_ID',
        message: `Duplicate step id: ${step.id}.`,
        stepId: step.id,
        path: `${basePath}.id`,
      });
    } else {
      seenIds.add(step.id);
    }

    if (!isPlainObject(step.input)) {
      push({
        severity: 'error',
        code: 'MISSING_STEP_INPUT',
        message: 'Step must declare transaction input.',
        stepId: step.id,
        path: `${basePath}.input`,
      });
    } else {
      const input = step.input;
      const hasEnvelope = typeof input.envelopeXdr === 'string' && input.envelopeXdr.length > 0;
      const hasOps = Array.isArray(input.operations) && input.operations.length > 0;
      if (!hasEnvelope && !hasOps) {
        push({
          severity: 'error',
          code: 'INCOMPLETE_TRANSACTION_INPUT',
          message:
            'Step input must provide either envelopeXdr or at least one operation.',
          stepId: step.id,
          path: `${basePath}.input`,
        });
      }
      if (!hasEnvelope && !input.sourceAccount) {
        push({
          severity: 'error',
          code: 'MISSING_SOURCE_ACCOUNT',
          message:
            'Step input must provide sourceAccount when envelopeXdr is not supplied.',
          stepId: step.id,
          path: `${basePath}.input.sourceAccount`,
        });
      }
      if (input.fee !== undefined) {
        const feeNum = Number(input.fee);
        if (!Number.isFinite(feeNum) || feeNum < 0) {
          push({
            severity: 'error',
            code: 'INVALID_FEE',
            message: 'Fee must be a non-negative integer string.',
            stepId: step.id,
            path: `${basePath}.input.fee`,
          });
        }
      }
    }

    if (step.expect !== undefined) {
      if (!Array.isArray(step.expect)) {
        push({
          severity: 'error',
          code: 'INVALID_EXPECTATIONS',
          message: 'expect must be an array of expectation objects.',
          stepId: step.id,
          path: `${basePath}.expect`,
        });
      } else {
        step.expect.forEach((exp, j) => {
          if (!isPlainObject(exp) || typeof exp.path !== 'string' || !exp.path) {
            push({
              severity: 'error',
              code: 'INVALID_EXPECTATION',
              message: 'Expectation must have a non-empty path.',
              stepId: step.id,
              path: `${basePath}.expect[${j}]`,
            });
          }
        });
      }
    }
  }

  // Dependency validation
  for (let i = 0; i < scenario.steps.length; i++) {
    const step = scenario.steps[i];
    if (!isPlainObject(step) || !Array.isArray(step.dependsOn)) continue;
    for (const dep of step.dependsOn) {
      if (dep === step.id) {
        push({
          severity: 'error',
          code: 'SELF_DEPENDENCY',
          message: `Step ${step.id} cannot depend on itself.`,
          stepId: step.id,
          path: `steps[${i}].dependsOn`,
        });
      } else if (!seenIds.has(dep)) {
        push({
          severity: 'error',
          code: 'UNKNOWN_DEPENDENCY',
          message: `Step ${step.id} depends on unknown step ${dep}.`,
          stepId: step.id,
          path: `steps[${i}].dependsOn`,
        });
      }
    }
  }

  // Cycle detection
  const cycle = detectCycle(scenario.steps);
  if (cycle) {
    push({
      severity: 'error',
      code: 'DEPENDENCY_CYCLE',
      message: `Dependency cycle detected: ${cycle.join(' -> ')}.`,
      path: 'steps',
    });
  }

  return { valid: issues.every((i) => i.severity !== 'error'), issues };
}

function detectCycle(steps: ScenarioStep[]): string[] | null {
  const byId = new Map<string, ScenarioStep>();
  for (const s of steps) {
    if (isPlainObject(s) && typeof s.id === 'string') byId.set(s.id, s);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const dfs = (id: string): string[] | null => {
    if (visited.has(id)) return null;
    if (visiting.has(id)) {
      const idx = stack.indexOf(id);
      return [...stack.slice(idx), id];
    }
    visiting.add(id);
    stack.push(id);
    const step = byId.get(id);
    if (step && Array.isArray(step.dependsOn)) {
      for (const dep of step.dependsOn) {
        if (!byId.has(dep)) continue;
        const found = dfs(dep);
        if (found) return found;
      }
    }
    stack.pop();
    visiting.delete(id);
    visited.add(id);
    return null;
  };

  for (const id of byId.keys()) {
    const found = dfs(id);
    if (found) return found;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Topological ordering                                                       */
/* -------------------------------------------------------------------------- */

export function orderSteps(steps: ScenarioStep[]): ScenarioStep[] {
  const byId = new Map<string, ScenarioStep>();
  const orderIndex = new Map<string, number>();
  steps.forEach((s, i) => {
    byId.set(s.id, s);
    orderIndex.set(s.id, i);
  });

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const s of steps) {
    inDegree.set(s.id, 0);
    dependents.set(s.id, []);
  }
  for (const s of steps) {
    const deps = Array.isArray(s.dependsOn) ? s.dependsOn : [];
    for (const dep of deps) {
      if (!byId.has(dep)) continue;
      inDegree.set(s.id, (inDegree.get(s.id) ?? 0) + 1);
      dependents.get(dep)!.push(s.id);
    }
  }

  // Deterministic selection: prefer original declaration order among ready nodes.
  const ready: string[] = [];
  for (const s of steps) {
    if ((inDegree.get(s.id) ?? 0) === 0) ready.push(s.id);
  }
  ready.sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));

  const ordered: ScenarioStep[] = [];
  while (ready.length > 0) {
    const id = ready.shift()!;
    ordered.push(byId.get(id)!);
    const nexts = dependents.get(id) ?? [];
    for (const next of nexts) {
      const deg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, deg);
      if (deg === 0) {
        ready.push(next);
        ready.sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
      }
    }
  }

  // If a cycle exists, append remaining steps in declaration order so the
  // caller can still report on them (validation should have caught this).
  if (ordered.length < steps.length) {
    const included = new Set(ordered.map((s) => s.id));
    for (const s of steps) {
      if (!included.has(s.id)) ordered.push(s);
    }
  }

  return ordered;
}

/* -------------------------------------------------------------------------- */
/* Outcome comparison                                                         */
/* -------------------------------------------------------------------------- */

export function compareExpectations(
  expectations: ScenarioExpectation[] | undefined,
  observation: StepObservation
): ExpectationComparison[] {
  if (!expectations || expectations.length === 0) return [];
  const root: Record<string, unknown> = {
    result: observation.result ?? {},
    state: observation.state ?? {},
    diagnostics: observation.diagnostics ?? [],
  };

  return expectations.map((exp) => {
    const observed = getByPath(root, exp.path);
    let matched = true;
    let reason: string | undefined;

    if (exp.exists !== undefined) {
      const exists = observed !== undefined && observed !== null;
      if (exists !== exp.exists) {
        matched = false;
        reason = exp.exists
          ? `Expected value at "${exp.path}" to exist.`
          : `Expected value at "${exp.path}" to be absent.`;
      }
    }
    if (matched && exp.equals !== undefined) {
      if (!deepEqual(observed, exp.equals)) {
        matched = false;
        reason = `Expected ${JSON.stringify(exp.equals)} but observed ${JSON.stringify(
          observed
        )}.`;
      }
    }
    if (matched && exp.notEquals !== undefined) {
      if (deepEqual(observed, exp.notEquals)) {
        matched = false;
        reason = `Expected value at "${exp.path}" not to equal ${JSON.stringify(
          exp.notEquals
        )}.`;
      }
    }
    if (matched && exp.matches !== undefined) {
      const re = new RegExp(exp.matches);
      if (typeof observed !== 'string' || !re.test(observed)) {
        matched = false;
        reason = `Expected value at "${exp.path}" to match /${exp.matches}/.`;
      }
    }

    return {
      path: exp.path,
      description: exp.description,
      expected:
        exp.equals !== undefined
          ? exp.equals
          : exp.notEquals !== undefined
          ? { notEquals: exp.notEquals }
          : exp.matches !== undefined
          ? { matches: exp.matches }
          : { exists: exp.exists },
      observed,
      matched,
      reason,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Fixture resolution                                                         */
/* -------------------------------------------------------------------------- */

function resolveFixtures(
  scenario: ScenarioDefinition,
  options: ScenarioRunOptions
): Record<string, unknown> {
  const merged: Record<string, unknown> = {
    ...(scenario.environment.fixtures ?? {}),
    ...(options.fixtures ?? {}),
  };
  return merged;
}

function fixtureForStep(
  fixtures: Record<string, unknown>,
  stepId: string
): Record<string, unknown> | undefined {
  const steps = fixtures.steps;
  if (isPlainObject(steps) && isPlainObject(steps[stepId])) {
    return steps[stepId] as Record<string, unknown>;
  }
  return undefined;
}

/* -------------------------------------------------------------------------- */
/* Step execution                                                             */
/* -------------------------------------------------------------------------- */

interface StepExecutionOutcome {
  status: StepStatus;
  executionKind: ExecutionKind;
  observation: StepObservation;
  comparisons: ExpectationComparison[];
  diagnostics: string[];
  error?: string;
}

async function executeOfflineStep(
  step: ScenarioStep,
  fixtures: Record<string, unknown>,
  inspector?: TransactionInspector
): Promise<StepExecutionOutcome> {
  const diagnostics: string[] = [];
  const observation: StepObservation = { diagnostics };

  const fixture = fixtureForStep(fixtures, step.id);
  if (fixture) {
    if (isPlainObject(fixture.result)) {
      observation.result = fixture.result as Record<string, unknown>;
    }
    if (isPlainObject(fixture.state)) {
      observation.state = fixture.state as Record<string, unknown>;
    }
    if (Array.isArray(fixture.diagnostics)) {
      diagnostics.push(...(fixture.diagnostics as string[]));
    }
  }

  // Integrate with the existing transaction inspector when available.
  if (inspector) {
    try {
      const inspection = await inspector.inspect(step.input);
      observation.result = {
        ...(observation.result ?? {}),
        inspection,
      };
      if (Array.isArray(inspection.diagnostics)) {
        diagnostics.push(...inspection.diagnostics);
      }
    } catch (err) {
      diagnostics.push(
        `Inspector error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  if (!fixture && !inspector) {
    diagnostics.push(
      `No fixture or inspector available for step "${step.id}"; result is inconclusive.`
    );
    return {
      status: 'inconclusive',
      executionKind: 'offline',
      observation,
      comparisons: [],
      diagnostics,
    };
  }

  const comparisons = compareExpectations(step.expect, observation);
  const allMatched = comparisons.every((c) => c.matched);

  if (step.expectFailure) {
    const failedAsExpected = !allMatched || comparisons.length === 0;
    return {
      status: failedAsExpected ? 'successful' : 'failed',
      executionKind: 'offline',
      observation,
      comparisons,
      diagnostics,
      error: failedAsExpected
        ? undefined
        : 'Step was expected to fail but expectations matched.',
    };
  }

  return {
    status: allMatched ? 'successful' : 'failed',
    executionKind: 'offline',
    observation,
    comparisons,
    diagnostics,
    error: allMatched
      ? undefined
      : comparisons
          .filter((c) => !c.matched)
          .map((c) => c.reason ?? `Mismatch at ${c.path}`)
          .join('; '),
  };
}

async function executeSimulationStep(
  step: ScenarioStep,
  fixtures: Record<string, unknown>,
  simulator?: SorobanSimulator,
  inspector?: TransactionInspector
): Promise<StepExecutionOutcome> {
  const diagnostics: string[] = [];
  const observation: StepObservation = { diagnostics };

  const fixture = fixtureForStep(fixtures, step.id);
  if (fixture) {
    if (isPlainObject(fixture.result)) {
      observation.result = fixture.result as Record<string, unknown>;
    }
    if (isPlainObject(fixture.state)) {
      observation.state = fixture.state as Record<string, unknown>;
    }
    if (Array.isArray(fixture.diagnostics)) {
      diagnostics.push(...(fixture.diagnostics as string[]));
    }
  }

  if (inspector) {
    try {
      const inspection = await inspector.inspect(step.input);
      observation.result = {
        ...(observation.result ?? {}),
        inspection,
      };
      if (Array.isArray(inspection.diagnostics)) {
        diagnostics.push(...inspection.diagnostics);
      }
    } catch (err) {
      diagnostics.push(
        `Inspector error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  if (simulator) {
    try {
      const sim = await simulator.simulate(step.input);
      observation.result = {
        ...(observation.result ?? {}),
        simulation: sim,
      };
      if (isPlainObject(sim.stateChanges)) {
        observation.state = {
          ...(observation.state ?? {}),
          ...sim.stateChanges,
        };
      }
      if (Array.isArray(sim.diagnostics)) {
        diagnostics.push(...sim.diagnostics);
      }
    } catch (err) {
      diagnostics.push(
        `Simulator error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  if (!fixture && !simulator && !inspector) {
    diagnostics.push(
      `No simulator, inspector, or fixture available for step "${step.id}"; result is inconclusive.`
    );
    return {
      status: 'inconclusive',
      executionKind: 'simulation',
      observation,
      comparisons: [],
      diagnostics,
    };
  }

  const comparisons = compareExpectations(step.expect, observation);
  const allMatched = comparisons.every((c) => c.matched);

  if (step.expectFailure) {
    const failedAsExpected = !allMatched || comparisons.length === 0;
    return {
      status: failedAsExpected ? 'successful' : 'failed',
      executionKind: 'simulation',
      observation,
      comparisons,
      diagnostics,
      error: failedAsExpected
        ? undefined
        : 'Step was expected to fail but expectations matched.',
    };
  }

  return {
    status: allMatched ? 'successful' : 'failed',
    executionKind: 'simulation',
    observation,
    comparisons,
    diagnostics,
    error: allMatched
      ? undefined
      : comparisons
          .filter((c) => !c.matched)
          .map((c) => c.reason ?? `Mismatch at ${c.path}`)
          .join('; '),
  };
}

async function executeNetworkStep(
  step: ScenarioStep,
  environment: ScenarioEnvironment,
  fixtures: Record<string, unknown>,
  options: ScenarioRunOptions
): Promise<StepExecutionOutcome> {
  const diagnostics: string[] = [];
  const observation: StepObservation = { diagnostics };

  // Safety: public networks are never permitted.
  if (isPublicNetwork(environment)) {
    diagnostics.push(
      'Refused to execute: public network submission is forbidden.'
    );
    return {
      status: 'failed',
      executionKind: 'ledger',
      observation,
      comparisons: [],
      diagnostics,
      error: 'Public network submission is forbidden.',
    };
  }

  // Safety: explicit confirmation gate.
  const confirmation = options.confirmation;
  if (!confirmation || confirmation.confirmed !== true || !confirmation.confirmedBy) {
    diagnostics.push(
      'Network submission skipped: explicit confirmation (confirmed: true with confirmedBy) was not provided.'
    );
    return {
      status: 'skipped',
      executionKind: 'ledger',
      observation,
      comparisons: [],
      diagnostics,
      error: 'Explicit confirmation required before network submission.',
    };
  }

  if (step.simulationOnly) {
    return executeSimulationStep(
      step,
      fixtures,
      options.simulator,
      options.inspector
    );
  }

  if (!options.submitter) {
    diagnostics.push(
      'No network submitter configured; cannot submit transaction to test network.'
    );
    return {
      status: 'inconclusive',
      executionKind: 'ledger',
      observation,
      comparisons: [],
      diagnostics,
    };
  }

  try {
    const submission = await options.submitter.submit(step.input, environment);
    observation.result = {
      ...(submission.result ?? {}),
      submitted: submission.submitted,
      hash: submission.hash,
      ledger: submission.ledger,
    };
    if (Array.isArray(submission.diagnostics)) {
      diagnostics.push(...submission.diagnostics);
    }
    if (!submission.submitted) {
      diagnostics.push('Submitter reported transaction was not submitted.');
    }
  } catch (err) {
    diagnostics.push(
      `Submission error: ${err instanceof Error ? err.message : String(err)}`
    );
    return {
      status: 'failed',
      executionKind: 'ledger',
      observation,
      comparisons: [],
      diagnostics,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const comparisons = compareExpectations(step.expect, observation);
  const allMatched = comparisons.every((c) => c.matched);

  if (step.expectFailure) {
    const failedAsExpected = !allMatched || comparisons.length === 0;
    return {
      status: failedAsExpected ? 'successful' : 'failed',
      executionKind: 'ledger',
      observation,
      comparisons,
      diagnostics,
      error: failedAsExpected
        ? undefined
        : 'Step was expected to fail but expectations matched.',
    };
  }

  return {
    status: allMatched ? 'successful' : 'failed',
    executionKind: 'ledger',
    observation,
    comparisons