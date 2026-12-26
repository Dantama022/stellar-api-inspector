/**
 * ISSUE-384: Soroban Contract Invocation Cost Regression Testing
 *
 * Records Soroban simulateTransaction resource metrics as reusable baselines
 * and compares current measurements against them to detect cost regressions.
 *
 * Key invariants:
 *  - No transactions are submitted; all measurements come from simulation.
 *  - Missing measurements are never treated as zero.
 *  - Incomplete or errored simulations are excluded from comparisons.
 *  - Baseline files are never modified during comparison.
 */

import fs from 'fs';
import path from 'path';

// ---------------------------------------------------------------------------
// Schema version
// ---------------------------------------------------------------------------

export const BENCHMARK_SCHEMA_VERSION = '1';

// ---------------------------------------------------------------------------
// Scenario definition
// ---------------------------------------------------------------------------

/** A single named invocation scenario. */
export interface BenchmarkScenario {
  /** Unique name used to match baselines across runs. */
  name: string;
  /** Contract ID (C… strkey). */
  contractId: string;
  /** Transaction envelope XDR to simulate. */
  envelopeXdr: string;
  /** Free-form note about what this scenario tests. */
  description?: string;
}

// ---------------------------------------------------------------------------
// Resource snapshot
// ---------------------------------------------------------------------------

/**
 * Resource measurements from one simulateTransaction call.
 * All fields are optional — the RPC may not expose every metric.
 */
export interface ResourceSnapshot {
  /** CPU instructions consumed. */
  cpuInstructions?: number;
  /** Memory bytes consumed. */
  memoryBytes?: number;
  /** Number of ledger entries read. */
  ledgerReads?: number;
  /** Number of ledger entries written. */
  ledgerWrites?: number;
  /** Total ledger read bytes. */
  readBytes?: number;
  /** Total ledger write bytes. */
  writeBytes?: number;
  /** Minimum resource fee in stroops. */
  minResourceFee?: number;
  /** Raw SorobanTransactionData XDR for reference. */
  transactionDataXdr?: string;
}

// ---------------------------------------------------------------------------
// Benchmark result — one scenario execution
// ---------------------------------------------------------------------------

export type BenchmarkStatus = 'success' | 'simulation_error' | 'rpc_error' | 'invalid_scenario';

export interface BenchmarkResult {
  scenarioName: string;
  contractId: string;
  status: BenchmarkStatus;
  /** Error detail when status is not "success". */
  error?: string;
  resources?: ResourceSnapshot;
  /** Latest ledger at time of simulation. */
  latestLedger?: number;
  /** RPC latency in ms. */
  latencyMs?: number;
  simulatedAt: string;
}

// ---------------------------------------------------------------------------
// Baseline file
// ---------------------------------------------------------------------------

export interface InvocationBenchmarkBaseline {
  version: '1';
  createdAt: string;
  /** Developer-supplied build ID or revision hash. */
  buildId?: string;
  /** Soroban RPC URL used to produce this baseline. */
  rpcUrl: string;
  /** Network passphrase at capture time. */
  networkPassphrase?: string;
  /** Protocol version at capture time. */
  protocolVersion?: number;
  /** Latest ledger at capture time. */
  latestLedger?: number;
  results: BenchmarkResult[];
}

// ---------------------------------------------------------------------------
// Comparison types
// ---------------------------------------------------------------------------

export type MetricClassification = 'regression' | 'improvement' | 'unchanged' | 'missing';

export interface MetricComparison {
  metric: string;
  baseline?: number;
  current?: number;
  /** Percentage change relative to baseline (positive = increase). */
  changePct?: number;
  classification: MetricClassification;
  /** Threshold that was applied (percent). */
  threshold?: number;
}

export type ScenarioComparisonStatus =
  | 'compared'
  | 'baseline_missing'
  | 'current_failed'
  | 'baseline_failed'
  | 'both_failed';

export interface ScenarioComparison {
  scenarioName: string;
  status: ScenarioComparisonStatus;
  metrics: MetricComparison[];
  hasRegression: boolean;
  hasImprovement: boolean;
  contextMismatch: boolean;
  contextWarnings: string[];
}

export interface CostRegressionReport {
  compatible: boolean;
  baselineBuildId?: string;
  baselineCreatedAt: string;
  baselineRpcUrl: string;
  currentRpcUrl: string;
  networkPassphrase?: string;
  protocolVersion?: number;
  contextMismatch: boolean;
  scenarioCount: number;
  comparedCount: number;
  regressionCount: number;
  improvementCount: number;
  skippedCount: number;
  scenarios: ScenarioComparison[];
  warnings: string[];
  limitations: string[];
  hasRegression: boolean;
}

// ---------------------------------------------------------------------------
// Metric names we track
// ---------------------------------------------------------------------------

const TRACKED_METRICS: Array<keyof ResourceSnapshot> = [
  'cpuInstructions',
  'memoryBytes',
  'ledgerReads',
  'ledgerWrites',
  'readBytes',
  'writeBytes',
  'minResourceFee',
];

// ---------------------------------------------------------------------------
// Simulation → ResourceSnapshot extractor
// ---------------------------------------------------------------------------

/**
 * Parses the SorobanTransactionData XDR from a simulation response.
 * We use a best-effort heuristic approach since we don't want to depend
 * on the full XDR library just for metric extraction.
 *
 * The actual resource numbers come from the `resources` field on the
 * SimulateTransactionResult when available. When only the raw XDR is
 * present we leave those fields undefined.
 */
export function extractResourceSnapshot(
  simulationResult: {
    status: string;
    resources?: {
      minResourceFee?: number;
      transactionDataXdr?: string;
    };
    latestLedger?: number;
    error?: string;
  },
  rawSimResult?: Record<string, unknown>,
): ResourceSnapshot | undefined {
  if (simulationResult.status !== 'success') return undefined;

  const snap: ResourceSnapshot = {};

  if (simulationResult.resources?.minResourceFee !== undefined) {
    snap.minResourceFee = simulationResult.resources.minResourceFee;
  }
  if (simulationResult.resources?.transactionDataXdr) {
    snap.transactionDataXdr = simulationResult.resources.transactionDataXdr;
  }

  // Pull detailed metrics from the raw RPC result when present
  if (rawSimResult) {
    const res = rawSimResult['resources'] as Record<string, unknown> | undefined;
    if (res) {
      if (typeof res['instructions'] === 'number') snap.cpuInstructions = res['instructions'];
      if (typeof res['mem'] === 'number') snap.memoryBytes = res['mem'];
      if (typeof res['readBytes'] === 'number') snap.readBytes = res['readBytes'];
      if (typeof res['writeBytes'] === 'number') snap.writeBytes = res['writeBytes'];
    }
    // Some RPC versions expose a top-level "cost" object
    const cost = rawSimResult['cost'] as Record<string, unknown> | undefined;
    if (cost) {
      if (typeof cost['cpuInsns'] === 'string')
        snap.cpuInstructions = parseInt(cost['cpuInsns'], 10);
      if (typeof cost['memBytes'] === 'string')
        snap.memoryBytes = parseInt(cost['memBytes'], 10);
    }
    // Footprint read/write entry counts
    const fp = rawSimResult['footprint'] as Record<string, unknown> | undefined;
    if (fp) {
      if (Array.isArray(fp['readOnly']))
        snap.ledgerReads = (fp['readOnly'] as unknown[]).length;
      if (Array.isArray(fp['readWrite']))
        snap.ledgerWrites = (fp['readWrite'] as unknown[]).length;
    }
  }

  return Object.keys(snap).length > 0 ? snap : undefined;
}

// ---------------------------------------------------------------------------
// JSON-RPC transport (minimal, re-implemented to stay self-contained)
// ---------------------------------------------------------------------------

interface JsonRpcResponse<T> {
  jsonrpc: string;
  id: number | string;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
}

async function sendJsonRpc<T>(
  url: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ result: T; raw: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Stellar-API-Inspector/1.0',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
  const json = (await response.json()) as JsonRpcResponse<T>;
  if (json.error) throw new Error(`JSON-RPC error ${json.error.code}: ${json.error.message}`);
  if (json.result === undefined) throw new Error(`No result for "${method}"`);
  return { result: json.result, raw: json.result as Record<string, unknown> };
}

// ---------------------------------------------------------------------------
// Run a single benchmark scenario
// ---------------------------------------------------------------------------

export async function runBenchmarkScenario(
  scenario: BenchmarkScenario,
  rpcUrl: string,
): Promise<BenchmarkResult> {
  const simulatedAt = new Date().toISOString();

  if (!scenario.envelopeXdr?.trim()) {
    return {
      scenarioName: scenario.name,
      contractId: scenario.contractId,
      status: 'invalid_scenario',
      error: 'envelopeXdr is required',
      simulatedAt,
    };
  }

  const start = Date.now();
  let raw: Record<string, unknown>;
  try {
    const res = await sendJsonRpc<Record<string, unknown>>(rpcUrl, 'simulateTransaction', {
      transaction: scenario.envelopeXdr.trim(),
    });
    raw = res.raw;
  } catch (err) {
    return {
      scenarioName: scenario.name,
      contractId: scenario.contractId,
      status: 'rpc_error',
      error: err instanceof Error ? err.message : String(err),
      latencyMs: Date.now() - start,
      simulatedAt,
    };
  }
  const latencyMs = Date.now() - start;

  if (raw['error']) {
    return {
      scenarioName: scenario.name,
      contractId: scenario.contractId,
      status: 'simulation_error',
      error: String(raw['error']),
      latestLedger: typeof raw['latestLedger'] === 'number' ? raw['latestLedger'] : undefined,
      latencyMs,
      simulatedAt,
    };
  }

  // Build a minimal SimulateTransactionResult-compatible object for extraction
  const minFee = raw['minResourceFee'] !== undefined ? Number(raw['minResourceFee']) : undefined;
  const simResult = {
    status: 'success' as const,
    resources: minFee !== undefined ? { minResourceFee: minFee, transactionDataXdr: String(raw['transactionData'] ?? '') } : undefined,
    latestLedger: typeof raw['latestLedger'] === 'number' ? raw['latestLedger'] : undefined,
  };

  const resources = extractResourceSnapshot(simResult, raw);

  return {
    scenarioName: scenario.name,
    contractId: scenario.contractId,
    status: 'success',
    resources,
    latestLedger: simResult.latestLedger,
    latencyMs,
    simulatedAt,
  };
}

// ---------------------------------------------------------------------------
// Run all scenarios and produce a baseline
// ---------------------------------------------------------------------------

export interface RunBenchmarkOptions {
  rpcUrl: string;
  buildId?: string;
  networkPassphrase?: string;
  protocolVersion?: number;
  latestLedger?: number;
}

export async function runBenchmark(
  scenarios: BenchmarkScenario[],
  options: RunBenchmarkOptions,
): Promise<InvocationBenchmarkBaseline> {
  const results: BenchmarkResult[] = [];
  for (const scenario of scenarios) {
    const result = await runBenchmarkScenario(scenario, options.rpcUrl);
    results.push(result);
  }
  return {
    version: '1',
    createdAt: new Date().toISOString(),
    buildId: options.buildId,
    rpcUrl: options.rpcUrl,
    networkPassphrase: options.networkPassphrase,
    protocolVersion: options.protocolVersion,
    latestLedger: options.latestLedger,
    results,
  };
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

export interface CompareOptions {
  /**
   * Per-metric regression threshold as a percentage increase.
   * Defaults to 10% for all metrics.
   * Use 0 to flag any increase. Use Infinity to disable for a metric.
   */
  thresholds?: Partial<Record<keyof ResourceSnapshot, number>>;
  /** Global default threshold % — used when a metric has no specific entry. */
  defaultThreshold?: number;
}

const DEFAULT_THRESHOLD = 10;

function classifyMetric(
  baseline: number | undefined,
  current: number | undefined,
  threshold: number,
): MetricClassification {
  if (baseline === undefined || current === undefined) return 'missing';
  if (baseline === current) return 'unchanged';
  const changePct = ((current - baseline) / Math.max(baseline, 1)) * 100;
  if (changePct > threshold) return 'regression';
  if (current < baseline) return 'improvement';
  return 'unchanged';
}

function pctChange(baseline: number | undefined, current: number | undefined): number | undefined {
  if (baseline === undefined || current === undefined) return undefined;
  return ((current - baseline) / Math.max(baseline, 1)) * 100;
}

export function compareBenchmarks(
  baseline: InvocationBenchmarkBaseline,
  current: InvocationBenchmarkBaseline,
  options: CompareOptions = {},
): CostRegressionReport {
  const warnings: string[] = [];
  const defaultThreshold = options.defaultThreshold ?? DEFAULT_THRESHOLD;

  if (baseline.version !== BENCHMARK_SCHEMA_VERSION) {
    return {
      compatible: false,
      baselineBuildId: baseline.buildId,
      baselineCreatedAt: baseline.createdAt,
      baselineRpcUrl: baseline.rpcUrl,
      currentRpcUrl: current.rpcUrl,
      contextMismatch: false,
      scenarioCount: 0,
      comparedCount: 0,
      regressionCount: 0,
      improvementCount: 0,
      skippedCount: 0,
      scenarios: [],
      warnings: [`Baseline schema version "${baseline.version}" is not supported.`],
      limitations: LIMITATIONS,
      hasRegression: false,
    };
  }

  // Context mismatch checks
  const contextMismatch =
    (!!baseline.networkPassphrase &&
      !!current.networkPassphrase &&
      baseline.networkPassphrase !== current.networkPassphrase) ||
    (baseline.protocolVersion !== undefined &&
      current.protocolVersion !== undefined &&
      baseline.protocolVersion !== current.protocolVersion);

  if (contextMismatch) {
    warnings.push(
      `Network or protocol context differs between baseline and current run. ` +
        `Baseline: network="${baseline.networkPassphrase ?? 'unknown'}" protocol=${baseline.protocolVersion ?? 'unknown'}, ` +
        `Current: network="${current.networkPassphrase ?? 'unknown'}" protocol=${current.protocolVersion ?? 'unknown'}. ` +
        `Resource measurements may not be directly comparable.`,
    );
  }

  // Index current results by scenario name
  const currentMap = new Map<string, BenchmarkResult>();
  for (const r of current.results) currentMap.set(r.scenarioName, r);

  const scenarios: ScenarioComparison[] = [];

  for (const baseResult of baseline.results) {
    const currResult = currentMap.get(baseResult.scenarioName);
    const scenarioWarnings: string[] = [];

    if (!currResult) {
      scenarios.push({
        scenarioName: baseResult.scenarioName,
        status: 'baseline_missing',
        metrics: [],
        hasRegression: false,
        hasImprovement: false,
        contextMismatch: false,
        contextWarnings: [`Scenario "${baseResult.scenarioName}" is present in baseline but absent from current run.`],
      });
      continue;
    }

    if (baseResult.status !== 'success' && currResult.status !== 'success') {
      scenarios.push({
        scenarioName: baseResult.scenarioName,
        status: 'both_failed',
        metrics: [],
        hasRegression: false,
        hasImprovement: false,
        contextMismatch: false,
        contextWarnings: [`Both baseline and current runs failed for "${baseResult.scenarioName}".`],
      });
      continue;
    }

    if (baseResult.status !== 'success') {
      scenarios.push({
        scenarioName: baseResult.scenarioName,
        status: 'baseline_failed',
        metrics: [],
        hasRegression: false,
        hasImprovement: false,
        contextMismatch: false,
        contextWarnings: [`Baseline run failed for "${baseResult.scenarioName}": ${baseResult.error ?? 'unknown error'}.`],
      });
      continue;
    }

    if (currResult.status !== 'success') {
      scenarios.push({
        scenarioName: baseResult.scenarioName,
        status: 'current_failed',
        metrics: [],
        hasRegression: false,
        hasImprovement: false,
        contextMismatch: false,
        contextWarnings: [`Current run failed for "${baseResult.scenarioName}": ${currResult.error ?? 'unknown error'}.`],
      });
      continue;
    }

    const metrics: MetricComparison[] = [];
    let hasRegression = false;
    let hasImprovement = false;

    for (const metric of TRACKED_METRICS) {
      const bVal = baseResult.resources?.[metric] as number | undefined;
      const cVal = currResult.resources?.[metric] as number | undefined;

      // Skip transactionDataXdr — it is not a numeric metric
      if (metric === 'transactionDataXdr') continue;

      const threshold =
        (options.thresholds?.[metric] as number | undefined) ?? defaultThreshold;
      const classification = classifyMetric(bVal, cVal, threshold);
      const changePct = pctChange(bVal, cVal);

      if (classification === 'regression') hasRegression = true;
      if (classification === 'improvement') hasImprovement = true;

      if (bVal !== undefined || cVal !== undefined) {
        metrics.push({
          metric,
          baseline: bVal,
          current: cVal,
          changePct,
          classification,
          threshold,
        });
      }
    }

    if (metrics.length === 0) {
      scenarioWarnings.push(`No resource metrics were available for "${baseResult.scenarioName}". The RPC may not expose detailed cost data.`);
    }

    scenarios.push({
      scenarioName: baseResult.scenarioName,
      status: 'compared',
      metrics,
      hasRegression,
      hasImprovement,
      contextMismatch,
      contextWarnings: scenarioWarnings,
    });
  }

  // Scenarios in current but not baseline
  for (const currResult of current.results) {
    if (!baseline.results.find((r) => r.scenarioName === currResult.scenarioName)) {
      scenarios.push({
        scenarioName: currResult.scenarioName,
        status: 'baseline_missing',
        metrics: [],
        hasRegression: false,
        hasImprovement: false,
        contextMismatch: false,
        contextWarnings: [`Scenario "${currResult.scenarioName}" is new — no baseline to compare against.`],
      });
    }
  }

  const comparedCount = scenarios.filter((s) => s.status === 'compared').length;
  const regressionCount = scenarios.filter((s) => s.hasRegression).length;
  const improvementCount = scenarios.filter((s) => s.hasImprovement).length;
  const skippedCount = scenarios.filter((s) => s.status !== 'compared').length;

  return {
    compatible: true,
    baselineBuildId: baseline.buildId,
    baselineCreatedAt: baseline.createdAt,
    baselineRpcUrl: baseline.rpcUrl,
    currentRpcUrl: current.rpcUrl,
    networkPassphrase: baseline.networkPassphrase,
    protocolVersion: baseline.protocolVersion,
    contextMismatch,
    scenarioCount: scenarios.length,
    comparedCount,
    regressionCount,
    improvementCount,
    skippedCount,
    scenarios,
    warnings,
    limitations: LIMITATIONS,
    hasRegression: regressionCount > 0,
  };
}

// ---------------------------------------------------------------------------
// File I/O
// ---------------------------------------------------------------------------

const LIMITATIONS = [
  'Soroban simulation resource measurements may vary with network state, ledger size, and RPC implementation version.',
  'CPU instruction counts are deterministic for a given contract binary and inputs, but memory and fee estimates can differ across protocol versions.',
  'Benchmark execution is simulation-only; no transactions are submitted or ledger state modified.',
  'Missing resource metrics are reported but never treated as zero.',
  'Comparisons across different network passphrases or protocol versions produce a context mismatch warning.',
];

export interface LoadBenchmarkResult {
  baseline: InvocationBenchmarkBaseline | null;
  error?: string;
}

export function loadBenchmarkFile(filePath: string): LoadBenchmarkResult {
  let raw: string;
  try {
    raw = fs.readFileSync(path.resolve(filePath), 'utf8');
  } catch (err) {
    return {
      baseline: null,
      error: `Cannot read file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      baseline: null,
      error: `File "${filePath}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj['version'] !== BENCHMARK_SCHEMA_VERSION) {
    return {
      baseline: null,
      error: `Unsupported benchmark schema version "${obj['version']}". Expected "${BENCHMARK_SCHEMA_VERSION}".`,
    };
  }
  return { baseline: parsed as InvocationBenchmarkBaseline };
}

export function saveBenchmarkFile(filePath: string, baseline: InvocationBenchmarkBaseline): void {
  fs.writeFileSync(path.resolve(filePath), JSON.stringify(baseline, null, 2), 'utf8');
}

export function loadScenariosFile(filePath: string): { scenarios: BenchmarkScenario[] | null; error?: string } {
  let raw: string;
  try {
    raw = fs.readFileSync(path.resolve(filePath), 'utf8');
  } catch (err) {
    return {
      scenarios: null,
      error: `Cannot read scenarios file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      scenarios: null,
      error: `Scenarios file "${filePath}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!Array.isArray(parsed)) {
    return { scenarios: null, error: 'Scenarios file must contain a JSON array.' };
  }
  for (let i = 0; i < parsed.length; i++) {
    const s = parsed[i] as Record<string, unknown>;
    if (!s['name'] || !s['contractId'] || !s['envelopeXdr']) {
      return { scenarios: null, error: `Scenario at index ${i} is missing required fields: name, contractId, envelopeXdr.` };
    }
  }
  return { scenarios: parsed as BenchmarkScenario[] };
}
