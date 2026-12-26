import fs from 'fs';
import os from 'os';
import path from 'path';
import { checkCompatibility, readManifest, resolveEntry } from './manifest';

/**
 * The registry is the ONLY source of plugins. Nothing is ever discovered by
 * scanning directories: a plugin runs only after the user explicitly adds it
 * with `plugin install <manifest>`.
 */
export interface RegistryEntry {
  id: string;
  /** Absolute path to the plugin's stellar-plugin.json. */
  manifestPath: string;
  installedAt: string;
}

interface RegistryFile {
  version: 1;
  plugins: RegistryEntry[];
}

export function getRegistryPath(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.STELLAR_INSPECTOR_PLUGIN_REGISTRY ||
    path.join(os.homedir(), '.stellar-api-inspector', 'plugins.json')
  );
}

export function readRegistry(registryPath: string): RegistryEntry[] {
  if (!fs.existsSync(registryPath)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `Plugin registry ${registryPath} is unreadable (${(err as Error).message}). ` +
        'Fix or delete the file to continue.',
    );
  }
  const plugins = (parsed as Partial<RegistryFile> | null)?.plugins;
  if (!Array.isArray(plugins)) {
    throw new Error(`Plugin registry ${registryPath} is malformed: missing "plugins" array.`);
  }
  return plugins.filter(
    (p): p is RegistryEntry =>
      !!p && typeof p.id === 'string' && typeof p.manifestPath === 'string',
  );
}

function writeRegistry(registryPath: string, plugins: RegistryEntry[]): void {
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  const tmp = `${registryPath}.${process.pid}.tmp`;
  const body: RegistryFile = { version: 1, plugins };
  fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, registryPath);
}

/**
 * Validate and register a plugin. Reads only the manifest — the plugin's code
 * is NOT executed during installation.
 */
export function installPlugin(
  registryPath: string,
  manifestInput: string,
  reservedCommands: string[],
): RegistryEntry {
  const manifestPath = path.resolve(manifestInput);
  const read = readManifest(manifestPath);
  if (!read.ok || !read.manifest) {
    throw new Error(`Invalid plugin manifest:\n  - ${read.errors.join('\n  - ')}`);
  }
  const manifest = read.manifest;

  const incompatible = checkCompatibility(manifest);
  if (incompatible.length > 0) {
    throw new Error(`Incompatible plugin "${manifest.id}":\n  - ${incompatible.join('\n  - ')}`);
  }
  const entry = resolveEntry(manifest, manifestPath);
  if (entry.error) throw new Error(entry.error);

  const existing = readRegistry(registryPath);
  if (existing.some((e) => e.id === manifest.id)) {
    throw new Error(
      `A plugin with id "${manifest.id}" is already installed. ` +
        `Run "plugin remove ${manifest.id}" first.`,
    );
  }

  const taken = new Map<string, string>(reservedCommands.map((c) => [c, 'a core command']));
  for (const e of existing) {
    const m = readManifest(e.manifestPath);
    if (m.ok && m.manifest) {
      for (const c of m.manifest.commands) taken.set(c, `plugin "${e.id}"`);
    }
  }
  const conflicts = manifest.commands
    .filter((c) => taken.has(c))
    .map((c) => `"${c}" is already provided by ${taken.get(c)}`);
  if (conflicts.length > 0) {
    throw new Error(`Command conflict:\n  - ${conflicts.join('\n  - ')}`);
  }

  const record: RegistryEntry = {
    id: manifest.id,
    manifestPath,
    installedAt: new Date().toISOString(),
  };
  writeRegistry(registryPath, [...existing, record]);
  return record;
}

/** Unregister a plugin. Plugin files on disk are left untouched. */
export function removePlugin(registryPath: string, id: string): RegistryEntry {
  const existing = readRegistry(registryPath);
  const target = existing.find((e) => e.id === id);
  if (!target) {
    throw new Error(
      `No installed plugin with id "${id}". Run "plugin list" to see installed plugins.`,
    );
  }
  writeRegistry(
    registryPath,
    existing.filter((e) => e.id !== id),
  );
  return target;
}
