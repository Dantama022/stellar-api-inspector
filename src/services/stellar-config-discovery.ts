/**
 * ISSUE-351: Stellar network configuration file discovery.
 *
 * Looks only in supplied paths, documented environment variables, and a fixed list of project
 * locations. Output is built from an allowlist of non-secret fields; other values are never shown.
 */

import fs from 'fs';
import path from 'path';
import { Networks } from '@stellar/stellar-sdk';
import { TomlIssue, parseTomlValue, toLogicalLines } from '../utils/toml-lines';
import { auditConfigCompatibility } from './stellar-core-config-compat-audit';

export type ConfigApplication = 'stellar-core' | 'stellar-rpc' | 'stellar-toml' | 'network-config';

export interface CandidateSource {
  kind: 'explicit' | 'environment' | 'project';
  /** The supplied path, environment variable name, or searched project directory. */
  reference: string;
}

export interface ConfigCandidate {
  path: string;
  source: CandidateSource;
  /** Lower-precedence sources that also point to this file. */
  alsoFoundBy: CandidateSource[];
  status: 'recognized' | 'unrecognized' | 'malformed' | 'inaccessible' | 'missing';
  format: 'toml' | 'json' | null;
  application: ConfigApplication | null;
  networks: { name: string; passphrase: string | null }[];
  /** Service endpoints without credentials, paths or query strings. */
  endpoints: { field: string; origin: string }[];
  /** Names of sensitive fields that are present. Their values are never read into the report. */
  redactedFields: string[];
  diagnostics: string[];
}

export interface ConfigDiscoveryReport {
  precedence: CandidateSource['kind'][];
  searchedDirectories: string[];
  candidates: ConfigCandidate[];
  selected: { path: string; reason: string; otherCandidates: number } | null;
  validation: {
    path: string;
    validator: string | null;
    message: string;
    findings: { severity: string; key: string; title: string; line: number | null }[];
  } | null;
  diagnostics: string[];
  notes: string[];
}

export interface ConfigDiscoveryOptions {
  paths?: string[];
  /** Project directories to search. Defaults to the current directory. */
  searchDirs?: string[];
  env?: Record<string, string | undefined>;
  /** Path of the candidate to validate, or true for the selected one. */
  validate?: string | true;
  readFile?: (filePath: string) => string;
}

const PRECEDENCE: CandidateSource['kind'][] = ['explicit', 'environment', 'project'];
const MAX_FILE_BYTES = 1024 * 1024;

/** Variables that official Stellar tools use to locate configuration. */
export const CONFIG_ENV_VARS: { name: string; kind: 'file' | 'config-home'; subdir?: string }[] = [
  { name: 'SOROBAN_RPC_CONFIG_PATH', kind: 'file' },
  { name: 'CAPTIVE_CORE_CONFIG_PATH', kind: 'file' },
  { name: 'STELLAR_CONFIG_HOME', kind: 'config-home' },
  { name: 'XDG_CONFIG_HOME', kind: 'config-home', subdir: 'stellar' },
];

/** Files looked up in each project directory, relative to it. */
export const PROJECT_FILES = [
  'stellar-core.cfg',
  'captive-core.cfg',
  'stellar-captive-core.cfg',
  'stellar-rpc.toml',
  'soroban-rpc.toml',
  'environments.toml',
  'stellar.toml',
  '.well-known/stellar.toml',
  'public/.well-known/stellar.toml',
  'config/stellar-core.cfg',
  'config/captive-core.cfg',
  'config/stellar-rpc.toml',
  'config/soroban-rpc.toml',
];
/** Stellar CLI directories. Only their network folder is read, never identities. */
const PROJECT_CONFIG_HOMES = ['.stellar', '.soroban'];

// ---------------------------------------------------------------------------
// File inspection
// ---------------------------------------------------------------------------

const SENSITIVE_FIELD =
  /(secret|seed|passw|token|api[_-]?key|private[_-]?key|credential|authorization|database|header|mnemonic|dsn)/i;
const SECRET_SEED = /S[A-Z2-7]{55}/;

interface ConfigField {
  name: string;
  /** Only strings are kept, because only passphrases and URLs are reported. */
  value: string | null;
}

const normalizeName = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

function formatOf(filePath: string): ConfigCandidate['format'] {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.json') return 'json';
  return extension === '.toml' || extension === '.cfg' ? 'toml' : null;
}

function readTomlFields(content: string): { fields: ConfigField[]; issues: TomlIssue[] } {
  const { lines, issues } = toLogicalLines(content);
  const fields: ConfigField[] = [];
  lines.forEach((text, i) => {
    const trimmed = text.trim();
    if (trimmed === '') return;
    const line = i + 1;
    const alreadyReported = issues.some((issue) => issue.line === line);
    const table = /^\[{1,2}\s*([^[\]]+?)\s*\]{1,2}$/.exec(trimmed);
    if (table) {
      fields.push({ name: table[1], value: null });
      return;
    }
    const setting = /^((?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*'))*)\s*=(.*)$/.exec(trimmed);
    if (!setting) {
      if (!alreadyReported) issues.push({ line, message: 'The line is not a valid setting.' });
      return;
    }
    const value = parseTomlValue(setting[2]);
    if (value.kind === 'invalid' && !alreadyReported) {
      issues.push({ line, message: 'The setting has an invalid value.' });
    }
    const name = setting[1].split('.').pop()!.trim().replace(/^["']|["']$/g, '');
    fields.push({ name, value: value.kind === 'string' ? value.value : null });
  });
  return { fields, issues };
}

function readJsonFields(value: unknown, depth = 0): ConfigField[] {
  if (depth > 8 || typeof value !== 'object' || value === null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => readJsonFields(item, depth + 1));
  return Object.entries(value).flatMap(([name, item]) => [
    { name, value: typeof item === 'string' ? item : null },
    ...readJsonFields(item, depth + 1),
  ]);
}

function detectApplication(fields: ConfigField[]): ConfigApplication | null {
  const names = new Set(fields.map((f) => f.name));
  const normalized = new Set(fields.map((f) => normalizeName(f.name)));
  const hasAny = (...keys: string[]) => keys.some((key) => names.has(key));
  if (hasAny('CAPTIVE_CORE_CONFIG_PATH', 'STELLAR_CORE_BINARY_PATH', 'HISTORY_ARCHIVE_URLS')) {
    return 'stellar-rpc';
  }
  if (
    hasAny(
      'NODE_SEED',
      'KNOWN_PEERS',
      'PREFERRED_PEERS',
      'PEER_PORT',
      'BUCKET_DIR_PATH',
      'QUORUM_SET',
      'VALIDATORS',
      'HOME_DOMAINS',
      'UNSAFE_QUORUM',
      'RUN_STANDALONE',
      'NODE_IS_VALIDATOR',
      'NODE_NAMES',
      'CATCHUP_COMPLETE',
    ) &&
    !hasAny('DOCUMENTATION', 'CURRENCIES')
  ) {
    return 'stellar-core';
  }
  if (
    hasAny(
      'DOCUMENTATION',
      'CURRENCIES',
      'PRINCIPALS',
      'WEB_AUTH_ENDPOINT',
      'TRANSFER_SERVER',
      'TRANSFER_SERVER_SEP0024',
      'FEDERATION_SERVER',
    )
  ) {
    return 'stellar-toml';
  }
  const hasEndpoint = ['rpcurl', 'horizonurl', 'sorobanrpcurl'].some((n) => normalized.has(n));
  if (normalized.has('networkpassphrase') && (hasEndpoint || !hasAny('NETWORK_PASSPHRASE'))) {
    return 'network-config';
  }
  return null;
}

function networkOf(passphrase: string): ConfigCandidate['networks'][number] {
  const known = Object.entries(Networks).find(([, value]) => value === passphrase);
  if (known) return { name: known[0].toLowerCase(), passphrase };
  // Refuse to repeat a value that does not look like a network passphrase.
  const safe = passphrase.length <= 100 && !SECRET_SEED.test(passphrase);
  return { name: 'custom', passphrase: safe ? passphrase : null };
}

function originOf(value: string): string | null {
  try {
    const url = new URL(value);
    // The path and query are dropped because providers often put API keys there.
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

function inspectFile(
  filePath: string,
  source: CandidateSource,
  readFile: (filePath: string) => string,
): ConfigCandidate {
  const format = formatOf(filePath);
  const candidate: ConfigCandidate = {
    path: filePath,
    source,
    alsoFoundBy: [],
    status: 'unrecognized',
    format,
    application: null,
    networks: [],
    endpoints: [],
    redactedFields: [],
    diagnostics: [],
  };
  const fail = (status: ConfigCandidate['status'], message: string): ConfigCandidate => ({
    ...candidate,
    status,
    diagnostics: [message],
  });

  let content: string;
  try {
    const stats = fs.statSync(filePath);
    if (format === null) {
      return fail('unrecognized', 'Only .cfg, .toml and .json files are supported.');
    }
    if (!stats.isFile()) return fail('unrecognized', 'The path is not a regular file.');
    if (stats.size > MAX_FILE_BYTES) return fail('unrecognized', 'The file is larger than 1 MiB.');
    content = readFile(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR'
      ? fail('missing', 'The file does not exist.')
      : fail('inaccessible', `The file could not be read (${code ?? 'unknown error'}).`);
  }

  let fields: ConfigField[];
  if (format === 'json') {
    try {
      fields = readJsonFields(JSON.parse(content));
    } catch {
      // Parser messages can quote the file, so they are not repeated.
      return fail('malformed', 'The file is not valid JSON.');
    }
  } else {
    const toml = readTomlFields(content);
    fields = toml.fields;
    if (toml.issues.length > 0) {
      candidate.status = 'malformed';
      candidate.diagnostics = toml.issues.map((i) => `Line ${i.line}: ${i.message}`);
    }
  }

  candidate.application = detectApplication(fields);
  if (candidate.status !== 'malformed') {
    candidate.status = candidate.application === null ? 'unrecognized' : 'recognized';
    if (candidate.application === null) {
      candidate.diagnostics.push('No Stellar-related settings were recognized.');
    }
  }
  const passphrases = new Set<string>();
  const redacted = new Set<string>();
  for (const { name, value } of fields) {
    const normalized = normalizeName(name);
    if (normalized === 'networkpassphrase') {
      if (value !== null) passphrases.add(value);
    } else if (['rpcurl', 'horizonurl', 'sorobanrpcurl'].includes(normalized)) {
      const origin = value === null ? null : originOf(value);
      if (origin !== null) candidate.endpoints.push({ field: name, origin });
    } else if (SENSITIVE_FIELD.test(name) && /^[\w.-]{1,64}$/.test(name) && !SECRET_SEED.test(name)) {
      redacted.add(name);
    }
  }
  candidate.networks = [...passphrases].map(networkOf);
  candidate.redactedFields = [...redacted].sort();
  return candidate;
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

function listDirectory(directory: string): string[] {
  return fs
    .readdirSync(directory)
    .filter((name) => formatOf(name) !== null)
    .sort()
    .map((name) => path.join(directory, name));
}

export function discoverStellarConfigs(
  options: ConfigDiscoveryOptions = {},
): ConfigDiscoveryReport {
  const { paths = [], env = {} } = options;
  const readFile = options.readFile ?? ((filePath: string) => fs.readFileSync(filePath, 'utf8'));
  const searchDirs = (options.searchDirs?.length ? options.searchDirs : ['.']).map((d) =>
    path.resolve(d),
  );

  const diagnostics: string[] = [];
  const candidates = new Map<string, ConfigCandidate>();
  /** Adds a file. Files found by listing a directory are dropped when they are unrelated. */
  const consider = (filePath: string, source: CandidateSource, listed: boolean) => {
    const resolved = path.resolve(filePath);
    const existing = candidates.get(resolved);
    if (existing) {
      const sources = [existing.source, ...existing.alsoFoundBy];
      if (!sources.some((s) => s.kind === source.kind && s.reference === source.reference)) {
        existing.alsoFoundBy.push(source);
      }
      return;
    }
    const candidate = inspectFile(resolved, source, readFile);
    if (listed && candidate.status === 'unrecognized') return;
    candidates.set(resolved, candidate);
  };
  const considerDirectory = (directory: string, source: CandidateSource) => {
    try {
      const files = listDirectory(directory);
      const before = candidates.size;
      files.forEach((file) => consider(file, source, true));
      if (source.kind === 'explicit' && candidates.size === before) {
        diagnostics.push(`${source.reference}: no new Stellar configuration files were found.`);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? 'unknown error';
      diagnostics.push(`${source.reference}: the directory could not be read (${code}).`);
    }
  };
  const isDirectory = (target: string): boolean => {
    try {
      return fs.statSync(target).isDirectory();
    } catch {
      return false;
    }
  };

  for (const supplied of paths) {
    const source: CandidateSource = { kind: 'explicit', reference: supplied };
    if (isDirectory(supplied)) considerDirectory(path.resolve(supplied), source);
    else consider(supplied, source, false);
  }

  for (const { name, kind, subdir } of CONFIG_ENV_VARS) {
    const value = env[name];
    if (!value) continue;
    const source: CandidateSource = { kind: 'environment', reference: name };
    if (kind === 'file') {
      consider(value, source, false);
      continue;
    }
    const networks = path.join(path.resolve(value), subdir ?? '', 'network');
    if (isDirectory(networks)) considerDirectory(networks, source);
    else if (subdir === undefined) {
      diagnostics.push(`${name}: no network directory was found at the configured location.`);
    }
  }

  for (const directory of searchDirs) {
    if (!isDirectory(directory)) {
      diagnostics.push(`${directory}: the search directory does not exist or cannot be read.`);
      continue;
    }
    const source: CandidateSource = { kind: 'project', reference: directory };
    for (const file of PROJECT_FILES) {
      const target = path.join(directory, file);
      if (fs.existsSync(target)) consider(target, source, false);
    }
    for (const home of PROJECT_CONFIG_HOMES) {
      const networks = path.join(directory, home, 'network');
      if (isDirectory(networks)) considerDirectory(networks, source);
    }
  }

  const all = [...candidates.values()];
  const recognized = all.filter((c) => c.status === 'recognized');
  let selected: ConfigDiscoveryReport['selected'] = null;
  if (recognized.length > 0) {
    // Candidates are already in precedence order.
    const [first] = recognized;
    const sameLevel = recognized.filter((c) => c.source.kind === first.source.kind).length - 1;
    const origin = {
      explicit: `it was found through the supplied path ${first.source.reference}`,
      environment: `it was found through ${first.source.reference} and no supplied path was usable`,
      project: `it was found in ${first.source.reference} and no supplied path or environment variable was usable`,
    }[first.source.kind];
    selected = {
      path: first.path,
      reason: `Selected because ${origin}.${sameLevel > 0 ? ` ${sameLevel} other file(s) have the same precedence; this one comes first in search order.` : ''}`,
      otherCandidates: recognized.length - 1,
    };
  }

  return {
    precedence: PRECEDENCE,
    searchedDirectories: searchDirs,
    candidates: all,
    selected,
    validation:
      options.validate === undefined
        ? null
        : validateCandidate(options.validate, all, selected?.path ?? null, readFile),
    diagnostics,
    notes: [
      'Selection only follows the search order. It does not show that a running service uses the file.',
    ],
  };
}

function validateCandidate(
  requested: string | true,
  candidates: ConfigCandidate[],
  selectedPath: string | null,
  readFile: (filePath: string) => string,
): NonNullable<ConfigDiscoveryReport['validation']> {
  const target = requested === true ? selectedPath : path.resolve(requested);
  if (target === null) throw new Error('No configuration was selected, so none can be validated.');
  const candidate = candidates.find((c) => c.path === target);
  if (!candidate) throw new Error(`The file to validate is not a discovered candidate: ${target}`);
  if (candidate.application !== 'stellar-core' || candidate.status !== 'recognized') {
    return {
      path: target,
      validator: null,
      message: 'Validation is only available for well-formed Stellar Core configurations.',
      findings: [],
    };
  }
  const report = auditConfigCompatibility({
    configPath: target,
    // Joined lines keep fragments of multi-line values out of the validator's messages.
    configContent: toLogicalLines(readFile(target)).lines.join('\n'),
  });
  const findings = report.findings.filter((f) => f.key !== '<malformed>');
  return {
    path: target,
    validator: 'core-config-compat',
    message: `${findings.length} finding(s). Run core-config-compat for details.`,
    findings: findings.map(({ severity, key, title, line }) => ({
      severity,
      key,
      title,
      line: line ?? null,
    })),
  };
}

export function formatConfigDiscovery(r: ConfigDiscoveryReport): string {
  const describe = (s: CandidateSource) => `${s.kind} (${s.reference})`;
  const lines = [
    'Stellar Configuration Discovery',
    `Precedence: ${r.precedence.join(' > ')}`,
    `Project directories: ${r.searchedDirectories.join(', ')}`,
    '',
    `Candidates (${r.candidates.length}):`,
  ];
  for (const c of r.candidates) {
    lines.push(
      `  ${c.path} [${c.status}]`,
      `    Source: ${[c.source, ...c.alsoFoundBy].map(describe).join(', ')}`,
      `    Type: ${c.application ?? 'unknown'} (${c.format ?? 'unsupported format'})`,
    );
    for (const n of c.networks) {
      lines.push(`    Network: ${n.name}${n.passphrase ? ` "${n.passphrase}"` : ''}`);
    }
    for (const e of c.endpoints) lines.push(`    ${e.field}: ${e.origin}`);
    if (c.redactedFields.length > 0) {
      lines.push(`    Sensitive fields (values hidden): ${c.redactedFields.join(', ')}`);
    }
    lines.push(...c.diagnostics.map((d) => `    Diagnostic: ${d}`));
  }
  lines.push('', `Selected: ${r.selected?.path ?? 'none'}`);
  if (r.selected) {
    lines.push(`  ${r.selected.reason}`, `  Other candidates: ${r.selected.otherCandidates}`);
  }
  if (r.validation) {
    lines.push('', `Validation of ${r.validation.path}: ${r.validation.message}`);
    for (const f of r.validation.findings) {
      lines.push(`  [${f.severity}] ${f.title}${f.line === null ? '' : ` (line ${f.line})`}`);
    }
  }
  lines.push(
    '',
    ...r.diagnostics.map((d) => `Diagnostic: ${d}`),
    ...r.notes.map((n) => `Note: ${n}`),
  );
  return lines.join('\n');
}
