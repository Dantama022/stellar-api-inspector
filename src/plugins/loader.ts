import { checkCompatibility, readManifest, resolveEntry } from './manifest';
import type { RegistryEntry } from './registry';
import { createPluginLogger } from './services';
import type {
  InspectorPlugin,
  LoadedPlugin,
  PluginConfig,
  PluginHostState,
  PluginLoadFailure,
  PluginLoadStage,
} from './types';

export const INIT_TIMEOUT_MS = 10_000;

export interface LoadOptions {
  /** Explicitly registered plugins — the only plugins that will ever be loaded. */
  entries: RegistryEntry[];
  /** Command names owned by the core CLI. */
  reservedCommands: string[];
  config: PluginConfig;
  /** Override module loading (tests). Defaults to Node's `require`. */
  requireFn?: (path: string) => unknown;
  initTimeoutMs?: number;
}

export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

function pickExport(mod: unknown): unknown {
  if (mod && typeof mod === 'object') {
    const m = mod as Record<string, unknown>;
    if (m.default && typeof m.default === 'object') return m.default;
    if (m.plugin && typeof m.plugin === 'object') return m.plugin;
  }
  return mod;
}

function validatePluginShape(value: unknown, declared: string[]): string | null {
  if (!value || typeof value !== 'object') return 'Entry point did not export a plugin object.';
  const plugin = value as Partial<InspectorPlugin>;
  if (!Array.isArray(plugin.commands) || plugin.commands.length === 0) {
    return 'Plugin must export a non-empty "commands" array.';
  }
  const names: string[] = [];
  for (const c of plugin.commands) {
    if (!c || typeof c.name !== 'string' || typeof c.description !== 'string') {
      return 'Every command needs string "name" and "description" fields.';
    }
    if (typeof c.run !== 'function') return `Command "${c.name}" is missing a run() function.`;
    names.push(c.name);
  }
  if (new Set(names).size !== names.length) return 'Plugin registers a command name twice.';
  const undeclared = names.filter((n) => !declared.includes(n));
  const missing = declared.filter((n) => !names.includes(n));
  if (undeclared.length || missing.length) {
    return (
      'Registered commands do not match the manifest' +
      (undeclared.length ? `; not declared in manifest: ${undeclared.join(', ')}` : '') +
      (missing.length ? `; declared but not registered: ${missing.join(', ')}` : '') +
      '.'
    );
  }
  for (const hook of ['init', 'dispose'] as const) {
    if (plugin[hook] !== undefined && typeof plugin[hook] !== 'function') {
      return `"${hook}" must be a function when provided.`;
    }
  }
  return null;
}

/**
 * Load every explicitly registered plugin. This function never throws: each
 * plugin is loaded in isolation and any problem becomes a recorded failure,
 * so the core CLI always stays usable.
 */
export async function loadPlugins(opts: LoadOptions): Promise<PluginHostState> {
  const state: PluginHostState = { loaded: [], failures: [] };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const requireFn = opts.requireFn ?? ((p: string) => require(p));
  const claimedIds = new Set<string>();
  const claimedCommands = new Map<string, string>(
    opts.reservedCommands.map((c) => [c, 'a core command']),
  );

  for (const entry of opts.entries) {
    const fail = (stage: PluginLoadStage, message: string, id: string = entry.id) => {
      const failure: PluginLoadFailure = { id, manifestPath: entry.manifestPath, stage, message };
      state.failures.push(failure);
    };

    try {
      const read = readManifest(entry.manifestPath);
      if (!read.ok || !read.manifest) {
        fail('manifest', read.errors.join(' '));
        continue;
      }
      const manifest = read.manifest;

      if (manifest.id !== entry.id) {
        fail(
          'manifest',
          `Manifest id "${manifest.id}" does not match registered id "${entry.id}".`,
        );
        continue;
      }
      if (claimedIds.has(manifest.id)) {
        fail('conflict', `Duplicate plugin id "${manifest.id}"; the first registration wins.`);
        continue;
      }

      const incompatible = checkCompatibility(manifest);
      if (incompatible.length) {
        fail('compatibility', incompatible.join(' '));
        continue;
      }

      const conflicts = manifest.commands
        .filter((c) => claimedCommands.has(c))
        .map((c) => `"${c}" is already provided by ${claimedCommands.get(c)}`);
      if (conflicts.length) {
        fail('conflict', `Command conflict: ${conflicts.join('; ')}.`);
        continue;
      }

      const resolved = resolveEntry(manifest, entry.manifestPath);
      if (resolved.error || !resolved.path) {
        fail('entry', resolved.error ?? 'Entry point could not be resolved.');
        continue;
      }

      let plugin: InspectorPlugin;
      try {
        const exported = pickExport(requireFn(resolved.path));
        const shapeError = validatePluginShape(exported, manifest.commands);
        if (shapeError) {
          fail('entry', shapeError);
          continue;
        }
        plugin = exported as InspectorPlugin;
      } catch (err) {
        fail('entry', `Entry point threw while loading: ${(err as Error)?.message ?? String(err)}`);
        continue;
      }

      if (plugin.init) {
        const controller = new AbortController();
        try {
          await withTimeout(
            Promise.resolve(
              plugin.init({
                plugin: { id: manifest.id, version: manifest.version },
                config: opts.config,
                logger: createPluginLogger(manifest.id),
                signal: controller.signal,
              }),
            ),
            opts.initTimeoutMs ?? INIT_TIMEOUT_MS,
            `Initialization of plugin "${manifest.id}"`,
          );
        } catch (err) {
          controller.abort();
          fail('init', `Initialization failed: ${(err as Error)?.message ?? String(err)}`);
          continue;
        }
      }

      claimedIds.add(manifest.id);
      for (const c of manifest.commands) claimedCommands.set(c, `plugin "${manifest.id}"`);
      const loaded: LoadedPlugin = { manifest, manifestPath: entry.manifestPath, plugin };
      state.loaded.push(loaded);
    } catch (err) {
      fail('entry', `Unexpected error: ${(err as Error)?.message ?? String(err)}`);
    }
  }
  return state;
}

/** Best-effort cleanup; errors are swallowed so they cannot affect exit status. */
export async function disposePlugins(state: PluginHostState): Promise<void> {
  for (const p of state.loaded) {
    try {
      await p.plugin.dispose?.();
    } catch {
      /* isolated */
    }
  }
}
