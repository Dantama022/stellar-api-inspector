import fs from 'fs';
import path from 'path';
import {
  INSPECTOR_VERSION,
  PLUGIN_API_MAJOR,
  PLUGIN_API_VERSION,
  type PluginManifest,
} from './types';
import { isValidRange, parseVersion, satisfies } from './semver';

export const MANIFEST_FILE_NAME = 'stellar-plugin.json';
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface ManifestValidation {
  ok: boolean;
  manifest?: PluginManifest;
  errors: string[];
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Schema validation only — no filesystem access, no code execution. */
export function validateManifest(raw: unknown): ManifestValidation {
  const errors: string[] = [];
  if (!isObject(raw)) {
    return { ok: false, errors: ['Manifest must be a JSON object.'] };
  }

  const str = (key: string): string | undefined => {
    const v = raw[key];
    if (typeof v !== 'string' || v.trim() === '') {
      errors.push(`"${key}" is required and must be a non-empty string.`);
      return undefined;
    }
    return v;
  };

  const id = str('id');
  if (id !== undefined && !NAME_RE.test(id)) {
    errors.push(`"id" "${id}" is invalid: use lowercase letters, digits and dashes (max 64).`);
  }
  str('name');
  const version = str('version');
  if (version !== undefined && !parseVersion(version)) {
    errors.push(`"version" "${version}" must be a semantic version like 1.0.0.`);
  }
  str('description');

  const entry = str('entry');
  if (entry !== undefined) {
    if (path.isAbsolute(entry) || path.win32.isAbsolute(entry)) {
      errors.push('"entry" must be a path relative to the manifest directory.');
    } else if (!/\.(c?js)$/.test(entry)) {
      errors.push('"entry" must point to a CommonJS JavaScript file (.js or .cjs).');
    }
  }

  const commands = raw.commands;
  if (!Array.isArray(commands) || commands.length === 0) {
    errors.push('"commands" must be a non-empty array of command names.');
  } else {
    const seen = new Set<string>();
    for (const c of commands) {
      if (typeof c !== 'string' || !NAME_RE.test(c)) {
        errors.push(
          `Command name ${JSON.stringify(c)} is invalid: use lowercase letters, digits and dashes.`,
        );
      } else if (seen.has(c)) {
        errors.push(`Command "${c}" is declared more than once.`);
      }
      if (typeof c === 'string') seen.add(c);
    }
  }

  const compat = raw.compatibility;
  if (!isObject(compat)) {
    errors.push('"compatibility" is required: { "pluginApi": <major>, "inspector": "<range>" }.');
  } else {
    if (!Number.isInteger(compat.pluginApi) || (compat.pluginApi as number) < 1) {
      errors.push(
        '"compatibility.pluginApi" must be a positive integer (Plugin API major version).',
      );
    }
    if (typeof compat.inspector !== 'string' || !isValidRange(compat.inspector)) {
      errors.push(
        '"compatibility.inspector" must be a valid version range such as ">=1.0.0 <2.0.0".',
      );
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, manifest: raw as unknown as PluginManifest, errors };
}

/** Returns actionable incompatibility messages (empty = compatible). */
export function checkCompatibility(
  manifest: PluginManifest,
  inspectorVersion: string = INSPECTOR_VERSION,
): string[] {
  const errors: string[] = [];
  const { pluginApi, inspector } = manifest.compatibility;
  if (pluginApi !== PLUGIN_API_MAJOR) {
    errors.push(
      `Plugin targets Plugin API v${pluginApi} but this stellar-api-inspector provides v${PLUGIN_API_VERSION}. ` +
        (pluginApi > PLUGIN_API_MAJOR
          ? 'Upgrade stellar-api-inspector or install an older release of the plugin.'
          : 'Update the plugin to the current Plugin API.'),
    );
  }
  if (!satisfies(inspectorVersion, inspector)) {
    errors.push(
      `Plugin requires stellar-api-inspector ${inspector} but ${inspectorVersion} is installed. ` +
        'Install a compatible stellar-api-inspector version or a newer release of the plugin.',
    );
  }
  return errors;
}

/**
 * Resolve the entry point and ensure it exists and stays inside the manifest
 * directory (including after symlink resolution).
 */
export function resolveEntry(
  manifest: PluginManifest,
  manifestPath: string,
): { path?: string; error?: string } {
  const baseDir = path.dirname(path.resolve(manifestPath));
  const candidate = path.resolve(baseDir, manifest.entry);
  const rel = path.relative(baseDir, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { error: `Entry point "${manifest.entry}" escapes the plugin directory.` };
  }
  let real: string;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return { error: `Entry point "${manifest.entry}" was not found at ${candidate}.` };
  }
  const realBase = fs.realpathSync(baseDir);
  const realRel = path.relative(realBase, real);
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
    return { error: `Entry point "${manifest.entry}" resolves outside the plugin directory.` };
  }
  if (!fs.statSync(real).isFile()) {
    return { error: `Entry point "${manifest.entry}" is not a file.` };
  }
  return { path: real };
}

/** Read + parse + validate a manifest file from disk. */
export function readManifest(manifestPath: string): ManifestValidation {
  let text: string;
  try {
    text = fs.readFileSync(manifestPath, 'utf8');
  } catch (err) {
    return {
      ok: false,
      errors: [`Cannot read manifest ${manifestPath}: ${(err as Error).message}`],
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, errors: [`Manifest is not valid JSON: ${(err as Error).message}`] };
  }
  return validateManifest(raw);
}
