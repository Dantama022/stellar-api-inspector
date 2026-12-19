/**
 * Stellar Core Application Configuration Provenance Report
 *
 * ISSUE-312: Add Stellar Core Application Configuration Provenance Report
 *
 * Reports where each recognized setting in the explicitly supplied configuration
 * inputs came from: configuration files, an explicitly supplied env-file, and
 * `--conf` arguments. Parsing reuses the Stellar Core parser from the
 * configuration compatibility audit (ISSUE-210).
 *
 * Precedence: a setting is attributed to an effective source only when a rule in
 * VERIFIED_PRECEDENCE_RULES applies. Every other multi-source relationship is
 * reported as unresolved. Environment variables are never assumed to override
 * file settings, and the process environment is never read.
 *
 * Safety: secret values are never included in the report, in errors, or in
 * JSON output. Non-sensitive values are included only when `showValues` is set.
 * Never writes to any file and never contacts a node.
 */

import * as fs from 'fs';
import { parseStellarCoreConfig } from './stellar-core-config-compat-audit';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ProvenanceSourceKind = 'config-file' | 'env-file' | 'cli-argument';

export interface ProvenanceSource {
  kind: ProvenanceSourceKind;
  /** Path the source was read from. */
  path: string;
  /** Position in the resolved input list; used for deterministic ordering. */
  order: number;
}

export interface SourceSummary extends ProvenanceSource {
  parsedEntryCount: number;
  /** Malformed lines with values already removed (see parseStellarCoreConfig). */
  malformedLines: string[];
}

export interface SettingDefinition {
  source: ProvenanceSource;
  /** 1-based line number within the source. */
  line: number;
  redacted: boolean;
  /** Present only for non-sensitive values when showValues is enabled. */
  value?: string;
}

/**
 * - single-source: defined exactly once across all supplied inputs.
 * - verified-override: defined in several places and a verified precedence rule
 *   names the effective source.
 * - unresolved: defined in several places with no verified precedence rule, so
 *   the effective source cannot be determined.
 */
export type ProvenanceStatus = 'single-source' | 'verified-override' | 'unresolved';

export interface SettingProvenance {
  /** Setting name, prefixed with its TOML table when it has one (e.g. "QUORUM_SET.THRESHOLD_PERCENT"). */
  name: string;
  key: string;
  section: string | null;
  status: ProvenanceStatus;
  /** Source of the effective value; null when it cannot be determined. */
  effectiveSource: ProvenanceSource | null;
  /** Sources whose definitions are overridden. Populated only for verified-override. */
  overriddenSources: ProvenanceSource[];
  definitions: SettingDefinition[];
}

/**
 * A precedence rule asserting that a `winner` source kind overrides a `loser`
 * source kind. Each rule must name the Stellar Core behaviour it was verified
 * against.
 */
export interface PrecedenceRule {
  winner: ProvenanceSourceKind;
  loser: ProvenanceSourceKind;
  verifiedAgainst: string;
}

export interface ConfigProvenanceReport {
  configPaths: string[];
  envFilePath: string | null;
  /** Configuration files named by `--conf` arguments. */
  cliConfigPaths: string[];
  sources: SourceSummary[];
  /** Include directives are not recognized, so no included files are followed. */
  includedFiles: string[];
  filter: {
    section: string | null;
    key: string | null;
    showValues: boolean;
  };
  settings: SettingProvenance[];
  summary: {
    sourcesRead: number;
    totalSettings: number;
    singleSourceSettings: number;
    verifiedOverrideSettings: number;
    unresolvedSettings: number;
    redactedDefinitions: number;
  };
  notes: string[];
  scope: {
    description: string;
  };
}

export interface ConfigProvenanceOptions {
  /** Explicitly supplied Stellar Core configuration files, in the order given. */
  configPaths?: string[];
  /** Optional dotenv-style file with KEY=VALUE environment input. The process environment is never read. */
  envFilePath?: string;
  /** Optional Stellar Core command-line arguments. Only `--conf` file arguments are inspected. */
  cliArgs?: string[];
  /** Display non-sensitive values. Sensitive values are always redacted. */
  showValues?: boolean;
  /** Only report settings in this TOML table (case-insensitive). */
  section?: string;
  /** Only report settings with this name or key (case-insensitive). */
  key?: string;
}

// ---------------------------------------------------------------------------
// Verified precedence rules
// ---------------------------------------------------------------------------

/**
 * Verified source-to-source precedence rules. Empty: no precedence between
 * configuration files, env-files, or `--conf` arguments has been verified against
 * Stellar Core, so every multi-source setting is reported as unresolved.
 */
export const VERIFIED_PRECEDENCE_RULES: readonly PrecedenceRule[] = [];

/**
 * Determine the effective source for a setting from its definitions.
 *
 * A verified override requires a rule whose winner and loser kinds both appear,
 * exactly one winning source and no definition from any other kind. Duplicate
 * definitions within a single source are never resolved.
 */
export function resolvePrecedence(
  definitions: SettingDefinition[],
  rules: readonly PrecedenceRule[] = VERIFIED_PRECEDENCE_RULES,
): { status: ProvenanceStatus; effectiveSource: ProvenanceSource | null; overriddenSources: ProvenanceSource[] } {
  const unresolved = { status: 'unresolved' as const, effectiveSource: null, overriddenSources: [] };
  if (definitions.length === 1) {
    return { status: 'single-source', effectiveSource: definitions[0].source, overriddenSources: [] };
  }

  const sources = uniqueSources(definitions.map((d) => d.source));
  if (sources.length < 2) return unresolved;

  const kinds = new Set(sources.map((s) => s.kind));
  for (const rule of rules) {
    if (!kinds.has(rule.winner) || !kinds.has(rule.loser)) continue;
    if (sources.some((s) => s.kind !== rule.winner && s.kind !== rule.loser)) continue;

    const winners = sources.filter((s) => s.kind === rule.winner);
    if (winners.length !== 1) continue;
    const winnerDefinitions = definitions.filter((d) => d.source.order === winners[0].order);
    if (winnerDefinitions.length !== 1) continue;

    return {
      status: 'verified-override',
      effectiveSource: winners[0],
      overriddenSources: sources.filter((s) => s.order !== winners[0].order),
    };
  }

  return unresolved;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Value patterns that indicate credential material regardless of the key name. */
const SECRET_VALUE_PATTERNS: RegExp[] = [
  /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s@]+@/i,
  /password\s*=\s*\S+/i,
  /S[A-Z2-7]{55}/,
];

function looksLikeSecretValue(value: string): boolean {
  return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

function uniqueSources(sources: ProvenanceSource[]): ProvenanceSource[] {
  const byOrder = new Map<number, ProvenanceSource>();
  for (const s of sources) byOrder.set(s.order, s);
  return [...byOrder.values()].sort((a, b) => a.order - b.order);
}

/**
 * Extract configuration file paths from Stellar Core command-line arguments.
 * Only `--conf <file>` and `--conf=<file>` are recognized; other arguments are
 * not treated as configuration input.
 */
export function extractConfigArgPaths(args: readonly string[]): string[] {
  const paths: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--conf') {
      const value = args[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) {
        throw new Error('--conf requires a configuration file path.');
      }
      paths.push(value);
      i++;
    } else if (arg.startsWith('--conf=')) {
      const value = arg.slice('--conf='.length);
      if (value === '') throw new Error('--conf requires a configuration file path.');
      paths.push(value);
    }
  }
  return paths;
}

function readInput(filePath: string, label: string): string {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new Error(`${label} not found: ${filePath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`${label} is not a regular file: ${filePath}`);
  }
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(
      `Unable to read ${label.toLowerCase()} '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function buildConfigProvenanceReport(options: ConfigProvenanceOptions): ConfigProvenanceReport {
  const configPaths = options.configPaths ?? [];
  const cliConfigPaths = extractConfigArgPaths(options.cliArgs ?? []);
  if (configPaths.length + cliConfigPaths.length === 0) {
    throw new Error('Provide at least one Stellar Core configuration file (positional file or --conf argument).');
  }

  const inputs: Array<{ kind: ProvenanceSourceKind; path: string; label: string }> = [
    ...configPaths.map((p) => ({ kind: 'config-file' as const, path: p, label: 'Configuration file' })),
    ...(options.envFilePath
      ? [{ kind: 'env-file' as const, path: options.envFilePath, label: 'Environment file' }]
      : []),
    ...cliConfigPaths.map((p) => ({ kind: 'cli-argument' as const, path: p, label: 'Configuration file' })),
  ];

  const sources: SourceSummary[] = [];
  const grouped = new Map<string, { section: string | null; key: string; definitions: SettingDefinition[] }>();

  inputs.forEach((input, order) => {
    const source: ProvenanceSource = { kind: input.kind, path: input.path, order };
    const parsed = parseStellarCoreConfig(readInput(input.path, input.label), input.path);
    sources.push({ ...source, parsedEntryCount: parsed.entries.length, malformedLines: parsed.malformedLines });

    for (const entry of parsed.entries) {
      const section = entry.section ?? null;
      const name = section ? `${section}.${entry.key}` : entry.key;
      const redacted = entry.redacted || looksLikeSecretValue(entry.value ?? '');
      let bucket = grouped.get(name);
      if (!bucket) {
        bucket = { section, key: entry.key, definitions: [] };
        grouped.set(name, bucket);
      }
      bucket.definitions.push({
        source,
        line: entry.line,
        redacted,
        value: !redacted && options.showValues ? entry.value : undefined,
      });
    }
  });

  const sectionFilter = options.section?.trim().toLowerCase() || null;
  const keyFilter = options.key?.trim().toLowerCase() || null;

  const settings: SettingProvenance[] = [...grouped.entries()]
    .map(([name, bucket]) => {
      const definitions = [...bucket.definitions].sort(
        (a, b) => a.source.order - b.source.order || a.line - b.line,
      );
      return { name, key: bucket.key, section: bucket.section, definitions };
    })
    .filter((s) => {
      if (sectionFilter !== null && (s.section ?? '').toLowerCase() !== sectionFilter) return false;
      if (keyFilter !== null && s.key.toLowerCase() !== keyFilter && s.name.toLowerCase() !== keyFilter) return false;
      return true;
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((s) => {
      const resolution = resolvePrecedence(s.definitions);
      return { ...s, ...resolution } as SettingProvenance;
    });

  const count = (status: ProvenanceStatus) => settings.filter((s) => s.status === status).length;
  const redactedDefinitions = settings.reduce(
    (total, s) => total + s.definitions.filter((d) => d.redacted).length,
    0,
  );

  return {
    configPaths,
    envFilePath: options.envFilePath ?? null,
    cliConfigPaths,
    sources,
    includedFiles: [],
    filter: {
      section: options.section?.trim() || null,
      key: options.key?.trim() || null,
      showValues: !!options.showValues,
    },
    settings,
    summary: {
      sourcesRead: sources.length,
      totalSettings: settings.length,
      singleSourceSettings: count('single-source'),
      verifiedOverrideSettings: count('verified-override'),
      unresolvedSettings: count('unresolved'),
      redactedDefinitions,
    },
    notes: [
      'Included configuration files: no include directive is recognized by this inspector, so no included files were followed.',
      'Settings defined in more than one place are reported as unresolved unless a verified precedence rule applies. No precedence rules are currently verified, so no override is claimed.',
      'Environment-file values come only from the file given with --env-file. The process environment is never read, and environment variables are not assumed to override file settings.',
      'Repeated [[TABLE]] entries share a setting name and are reported as multiple definitions of that setting.',
    ],
    scope: {
      description:
        'This report traces the origin of settings in the explicitly supplied inputs only. It does not validate configuration, check compatibility, or detect drift, and it does not inspect a running node. Secret values are never included.',
    },
  };
}
