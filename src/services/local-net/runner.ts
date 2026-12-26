/** Integration test runner for a local Stellar network (ISSUE-397). */

import { randomBytes } from 'crypto';
import { LocalNetConfig, LocalService, LOCAL_SERVICES } from './config';
import { installNetworkGuard } from './guard';
import { describeError } from './http';
import { checkServices, ServiceStatus } from './probe';
import { deriveAccount, Scenario, SCENARIOS } from './scenarios';

export type ScenarioStatus =
  | 'passed'
  | 'failed'
  /** Not started: a service it needs is unavailable. */
  | 'blocked'
  /** Not finished: the run was interrupted. */
  | 'incomplete';

export type RunOutcome =
  | 'passed'
  | 'failed'
  | 'wrong-network'
  | 'missing-dependencies'
  | 'incomplete';

export const EXIT_CODES: Record<RunOutcome, number> = {
  passed: 0,
  failed: 1,
  'wrong-network': 2,
  'missing-dependencies': 3,
  incomplete: 4,
};

export interface ScenarioResult {
  id: string;
  title: string;
  requires: LocalService[];
  status: ScenarioStatus;
  durationMs: number;
  steps: Array<{ service: LocalService; name: string; status: 'passed' | 'failed' }>;
  failure?: { service: LocalService; step: string; message: string };
  blockedBy?: LocalService[];
}

export interface RunReport {
  /** Marks these results as local, never public network diagnostics. */
  target: 'local-network';
  outcome: RunOutcome;
  seed: string;
  networkPassphrase: string;
  startedAt: string;
  durationMs: number;
  services: ServiceStatus[];
  summary: Record<ScenarioStatus | 'total', number>;
  scenarios: ScenarioResult[];
  /** Connections to anything but the configured endpoints that were refused. */
  blockedConnections: string[];
  /** Containers removed after the run; null when the network is not managed. */
  cleanup: { removed: string[]; error?: string } | null;
}

export interface RunOptions {
  seed?: string;
  signal?: AbortSignal;
  scenarios?: readonly Scenario[];
  onScenario?: (result: ScenarioResult) => void;
}

/** Resolve scenario ids, rejecting unknown ones. */
export function selectScenarios(ids?: string[]): readonly Scenario[] {
  if (!ids?.length) return SCENARIOS;
  const unknown = ids.filter((id) => !SCENARIOS.some((s) => s.id === id));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown scenario: ${unknown.join(', ')}. Available: ${SCENARIOS.map((s) => s.id).join(', ')}`,
    );
  }
  return SCENARIOS.filter((s) => ids.includes(s.id));
}

async function runScenario(
  scenario: Scenario,
  config: LocalNetConfig,
  seed: string,
  runSignal: AbortSignal,
): Promise<ScenarioResult> {
  const started = Date.now();
  const steps: ScenarioResult['steps'] = [];
  let current = { service: scenario.requires[0], step: 'start' };
  const finish = (rest: Pick<ScenarioResult, 'status' | 'failure'>): ScenarioResult => ({
    id: scenario.id,
    title: scenario.title,
    requires: scenario.requires,
    durationMs: Date.now() - started,
    steps: [...steps],
    ...rest,
  });

  // Aborted by an interrupt or a timeout; stops the scenario at its next step.
  const controller = new AbortController();
  const { signal } = controller;
  const onInterrupt = () => controller.abort(new Error('interrupted'));
  runSignal.addEventListener('abort', onInterrupt);
  if (runSignal.aborted) onInterrupt();
  const limit = config.timeouts.scenarioMs;
  const timer = setTimeout(() => controller.abort(new Error(`timed out after ${limit} ms`)), limit);
  const aborted = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason));
  });
  aborted.catch(() => undefined);

  try {
    const work = signal.aborted
      ? aborted
      : scenario.run({
          config,
          signal,
          account: (role) => deriveAccount(seed, scenario.id, role),
          step: async (service, name, fn) => {
            signal.throwIfAborted();
            current = { service, step: name };
            const value = await fn();
            signal.throwIfAborted();
            steps.push({ service, name, status: 'passed' });
            return value;
          },
        });
    await Promise.race([work, aborted]);
    return finish({ status: 'passed' });
  } catch (err) {
    if (runSignal.aborted) return finish({ status: 'incomplete' });
    steps.push({ service: current.service, name: current.step, status: 'failed' });
    return finish({ status: 'failed', failure: { ...current, message: describeError(err) } });
  } finally {
    clearTimeout(timer);
    runSignal.removeEventListener('abort', onInterrupt);
  }
}

/** Failures outrank missing services, but nothing outranks a partial or unsafe run. */
function decideOutcome(
  services: ServiceStatus[],
  summary: RunReport['summary'],
  blockedConnections: string[],
): RunOutcome {
  if (services.some((s) => s.state === 'wrong-network')) return 'wrong-network';
  if (summary.incomplete > 0) return 'incomplete';
  if (summary.failed > 0 || blockedConnections.length > 0) return 'failed';
  return summary.blocked > 0 ? 'missing-dependencies' : 'passed';
}

export async function runIntegrationTests(
  config: LocalNetConfig,
  options: RunOptions = {},
): Promise<RunReport> {
  const {
    seed = randomBytes(8).toString('hex'),
    signal = new AbortController().signal,
    scenarios = SCENARIOS,
    onScenario = () => undefined,
  } = options;
  const started = Date.now();
  const guard = installNetworkGuard(
    LOCAL_SERVICES.map((s) => config.endpoints[s]).filter((url): url is string => url !== null),
  );

  try {
    const services = await checkServices(config);
    // One endpoint on the wrong network makes the whole setup suspect: run nothing.
    const wrongNetwork = services.filter((s) => s.state === 'wrong-network');
    const usable = (id: LocalService) =>
      services.some((s) => s.service === id && s.state === 'available');

    const results: ScenarioResult[] = [];
    for (const scenario of scenarios) {
      const { id, title, requires } = scenario;
      const missing = wrongNetwork.length
        ? wrongNetwork.map((s) => s.service)
        : requires.filter((service) => !usable(service));
      const result: ScenarioResult =
        missing.length > 0 && !signal.aborted
          ? { id, title, requires, status: 'blocked', durationMs: 0, steps: [], blockedBy: missing }
          : await runScenario(scenario, config, seed, signal);
      results.push(result);
      onScenario(result);
    }

    const count = (status: ScenarioStatus) => results.filter((r) => r.status === status).length;
    const summary = {
      total: results.length,
      passed: count('passed'),
      failed: count('failed'),
      blocked: count('blocked'),
      incomplete: count('incomplete'),
    };
    return {
      target: 'local-network',
      outcome: decideOutcome(services, summary, guard.blocked),
      seed,
      networkPassphrase: config.networkPassphrase,
      startedAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      services,
      summary,
      scenarios: results,
      blockedConnections: [...guard.blocked],
      cleanup: null,
    };
  } finally {
    guard.uninstall();
  }
}
