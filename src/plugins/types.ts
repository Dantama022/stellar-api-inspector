/**
 * Public plugin interface (Plugin API v1).
 *
 * Versioning strategy
 * -------------------
 * `PLUGIN_API_VERSION` is a semantic version. A plugin declares the *major*
 * version it was written against in `compatibility.pluginApi`.
 *  - MAJOR bump: breaking change to anything in this file. Plugins built for
 *    an older major are rejected at load time.
 *  - MINOR bump: purely additive (new optional fields / services). Existing
 *    plugins keep working unchanged.
 *  - PATCH bump: documentation or behavioural fixes only.
 */

import type { Horizon, rpc } from '@stellar/stellar-sdk';

export const PLUGIN_API_VERSION = '1.0.0';
export const PLUGIN_API_MAJOR = 1;
export const INSPECTOR_VERSION = '1.0.0';

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

/** Contents of a plugin's `stellar-plugin.json`. */
export interface PluginManifest {
  /** Unique identifier: lowercase letters, digits and dashes. */
  id: string;
  /** Human readable name. */
  name: string;
  /** Plugin version (x.y.z). */
  version: string;
  description: string;
  /** Path to the CommonJS entry point, relative to the manifest directory. */
  entry: string;
  /** Names of every CLI command the plugin registers (declared up-front). */
  commands: string[];
  compatibility: {
    /** Major version of the Plugin API the plugin targets. */
    pluginApi: number;
    /** Supported stellar-api-inspector versions, e.g. ">=1.0.0 <2.0.0". */
    inspector: string;
  };
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type PluginStatus = 'pass' | 'warn' | 'fail';

export interface PluginFinding {
  level: 'info' | 'warn' | 'error';
  message: string;
  details?: Record<string, unknown>;
}

/** Standardized diagnostic result every plugin command must return. */
export interface PluginResult {
  status: PluginStatus;
  summary: string;
  findings?: PluginFinding[];
  /** Arbitrary JSON-serialisable payload, surfaced under `--json`. */
  data?: unknown;
}

// ---------------------------------------------------------------------------
// Contexts
// ---------------------------------------------------------------------------

export interface PluginConfig {
  readonly horizonUrl: string;
  readonly rpcUrl: string;
  readonly json: boolean;
}

export interface PluginLogger {
  debug(msg: string): void;
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

/**
 * Shared, read-only clients. Instances are created lazily and pooled by the
 * host, so plugins never manage their own connections.
 */
export interface PluginServices {
  horizon(): Horizon.Server;
  sorobanRpc(): rpc.Server;
}

export interface PluginInitContext {
  readonly plugin: { id: string; version: string };
  readonly config: PluginConfig;
  readonly logger: PluginLogger;
  readonly signal: AbortSignal;
}

export interface PluginCommandContext extends PluginInitContext {
  readonly args: Readonly<Record<string, string | undefined>>;
  readonly options: Readonly<Record<string, unknown>>;
  readonly services: PluginServices;
}

// ---------------------------------------------------------------------------
// Plugin module
// ---------------------------------------------------------------------------

export interface PluginArgumentDef {
  name: string;
  description?: string;
  required?: boolean;
}

export interface PluginOptionDef {
  /** Commander-style flags, e.g. "-m, --max-lag <ledgers>". */
  flags: string;
  description: string;
  defaultValue?: string | boolean;
}

export interface PluginCommand {
  name: string;
  description: string;
  arguments?: PluginArgumentDef[];
  options?: PluginOptionDef[];
  run(ctx: PluginCommandContext): PluginResult | Promise<PluginResult>;
}

/** What a plugin entry point must export (as `module.exports`, `.default` or `.plugin`). */
export interface InspectorPlugin {
  commands: PluginCommand[];
  /** Optional one-time setup. Rejection/throw prevents the plugin from loading. */
  init?(ctx: PluginInitContext): void | Promise<void>;
  /** Optional cleanup, invoked once when the process finishes. */
  dispose?(): void | Promise<void>;
}

// ---------------------------------------------------------------------------
// Host state
// ---------------------------------------------------------------------------

export type PluginLoadStage =
  | 'registry'
  | 'manifest'
  | 'compatibility'
  | 'entry'
  | 'conflict'
  | 'init';

export interface PluginLoadFailure {
  id?: string;
  manifestPath: string;
  stage: PluginLoadStage;
  message: string;
}

export interface LoadedPlugin {
  manifest: PluginManifest;
  manifestPath: string;
  plugin: InspectorPlugin;
}

export interface PluginHostState {
  loaded: LoadedPlugin[];
  failures: PluginLoadFailure[];
}
