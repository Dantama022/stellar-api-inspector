import { withTimeout } from './loader';
import { createPluginLogger, createServices, type ClientFactories } from './services';
import type {
  LoadedPlugin,
  PluginCommand,
  PluginConfig,
  PluginFinding,
  PluginResult,
  PluginStatus,
} from './types';

export const COMMAND_TIMEOUT_MS = 30_000;

export class PluginExecutionError extends Error {
  constructor(
    public readonly pluginId: string,
    public readonly command: string,
    message: string,
  ) {
    super(`Plugin "${pluginId}" command "${command}" failed: ${message}`);
    this.name = 'PluginExecutionError';
  }
}

const STATUSES: PluginStatus[] = ['pass', 'warn', 'fail'];
const LEVELS = ['info', 'warn', 'error'];

/** Strictly validate a plugin's return value so malformed output is never mistaken for success. */
export function normalizeResult(value: unknown): PluginResult {
  if (!value || typeof value !== 'object') {
    throw new Error('command returned no result object');
  }
  const r = value as Partial<PluginResult>;
  if (!r.status || !STATUSES.includes(r.status)) {
    throw new Error(`result.status must be one of ${STATUSES.join(', ')}`);
  }
  if (typeof r.summary !== 'string' || r.summary === '') {
    throw new Error('result.summary must be a non-empty string');
  }
  const findings: PluginFinding[] = [];
  if (r.findings !== undefined) {
    if (!Array.isArray(r.findings)) throw new Error('result.findings must be an array');
    for (const f of r.findings) {
      if (!f || !LEVELS.includes(f.level) || typeof f.message !== 'string') {
        throw new Error('each finding needs a level (info|warn|error) and a message');
      }
      findings.push(f);
    }
  }
  return { status: r.status, summary: r.summary, findings, data: r.data };
}

export interface RunInput {
  plugin: LoadedPlugin;
  command: PluginCommand;
  args: Record<string, string | undefined>;
  options: Record<string, unknown>;
  config: PluginConfig;
  signal?: AbortSignal;
  timeoutMs?: number;
  factories?: ClientFactories;
}

/**
 * Execute a plugin command behind an isolation boundary: thrown errors,
 * rejected promises, timeouts, cancellation and malformed results all surface
 * as PluginExecutionError and can never be mistaken for a passing diagnostic.
 */
export async function runPluginCommand(input: RunInput): Promise<PluginResult> {
  const { plugin, command } = input;
  const id = plugin.manifest.id;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  input.signal?.addEventListener('abort', onParentAbort);
  if (input.signal?.aborted) controller.abort();

  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Error('cancelled')));
  });

  const frozen = <T extends object>(o: T): Readonly<T> => Object.freeze({ ...o });
  try {
    const run = Promise.resolve().then(() =>
      command.run({
        plugin: { id, version: plugin.manifest.version },
        config: frozen(input.config),
        logger: createPluginLogger(id),
        signal: controller.signal,
        args: frozen(input.args),
        options: frozen(input.options),
        services: createServices(input.config, input.factories),
      }),
    );
    const value = await withTimeout(
      Promise.race([run, aborted]),
      input.timeoutMs ?? COMMAND_TIMEOUT_MS,
      'execution',
    );
    return normalizeResult(value);
  } catch (err) {
    controller.abort();
    throw new PluginExecutionError(
      id,
      command.name,
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    input.signal?.removeEventListener('abort', onParentAbort);
  }
}
