/**
 * ISSUE-352: Stellar Core peer configuration validation.
 *
 * Checks peer settings against the limits and address syntax that Stellar Core enforces when it
 * loads a configuration. It never connects to a peer, resolves a host name, or writes a file.
 */

import fs from 'fs';
import { StrKey } from '@stellar/stellar-sdk';
import { TomlValue, parseTomlValue, toLogicalLines } from '../utils/toml-lines';
import { ParsedConfigEntry, parseStellarCoreConfig } from './stellar-core-config-compat-audit';

export type PeerConfigSeverity = 'error' | 'warning' | 'info';

export interface PeerConfigFinding {
  severity: PeerConfigSeverity;
  code: string;
  field: string | null;
  line: number | null;
  message: string;
}

export interface PeerConfigReport {
  configPath: string;
  status: 'valid' | 'warnings' | 'invalid';
  settings: {
    field: string;
    line: number;
    /** Numbers and booleans as configured; lists are summarized by their length. */
    value: number | boolean | null;
    itemCount: number | null;
  }[];
  summary: Record<PeerConfigSeverity, number>;
  findings: PeerConfigFinding[];
  notChecked: string[];
}

const UINT16_MAX = 65535;
const UINT32_MAX = 4294967295;
const DEFAULT_PEER_PORT = 11625;
const DEFAULT_TARGET_PEERS = 8;
const DEFAULT_FLOOD_CAPACITY = 200;
const DEFAULT_SEND_MORE_BATCH = 40;

/** Ranges enforced by Stellar Core (src/main/Config.cpp). */
const INTEGER_RANGES: Record<string, [number, number]> = {
  PEER_PORT: [1, UINT16_MAX],
  TARGET_PEER_CONNECTIONS: [1, UINT16_MAX],
  MAX_ADDITIONAL_PEER_CONNECTIONS: [-1, UINT16_MAX],
  MAX_PENDING_CONNECTIONS: [1, UINT16_MAX],
  PEER_AUTHENTICATION_TIMEOUT: [1, UINT16_MAX],
  PEER_TIMEOUT: [1, UINT16_MAX],
  PEER_STRAGGLER_TIMEOUT: [1, UINT16_MAX],
  PEER_READING_CAPACITY: [1, UINT32_MAX],
  PEER_FLOOD_READING_CAPACITY: [1, UINT32_MAX],
  PEER_FLOOD_READING_CAPACITY_BYTES: [1, UINT32_MAX],
  FLOW_CONTROL_SEND_MORE_BATCH_SIZE: [1, UINT32_MAX],
  FLOW_CONTROL_SEND_MORE_BATCH_SIZE_BYTES: [1, UINT32_MAX],
};
const ADDRESS_LISTS = ['KNOWN_PEERS', 'PREFERRED_PEERS'];
const KEY_LIST = 'PREFERRED_PEER_KEYS';
const BOOLEANS = ['PREFERRED_PEERS_ONLY'];
/** Read only to detect conflicts with peer settings. */
const CONTEXT_FIELDS = ['HTTP_PORT', 'RUN_STANDALONE'];
const SUPPORTED = new Set([
  ...Object.keys(INTEGER_RANGES),
  ...ADDRESS_LISTS,
  KEY_LIST,
  ...BOOLEANS,
]);

const NOT_CHECKED = [
  'Whether peers are reachable, trustworthy, or on the expected network.',
  'Whether host names resolve, or resolve to an address that is also listed.',
  'Whether ports are free, and whether operating system limits reduce the connection limits.',
];

/** Parses an address the way Stellar Core does: IPv4 or host name, with an optional port. */
export function parsePeerAddress(address: string): { normalized: string } | { problem: string } {
  const match = /^(?:(\d{1,3}(?:\.\d{1,3}){3})|([A-Za-z0-9.-]+))(?::(\d{1,5}))?$/.exec(address);
  if (!match) {
    if ((address.match(/:/g) ?? []).length > 1) {
      return { problem: 'IPv6 addresses are not supported by Stellar Core.' };
    }
    return { problem: 'expected an IPv4 address or host name with an optional numeric port.' };
  }
  if (match[1]?.split('.').some((octet) => Number(octet) > 255)) {
    return { problem: 'the IPv4 address has a number above 255.' };
  }
  const port = match[3] === undefined ? DEFAULT_PEER_PORT : Number(match[3]);
  if (port < 1 || port > UINT16_MAX) {
    return { problem: `the port must be between 1 and ${UINT16_MAX}.` };
  }
  return { normalized: `${(match[1] ?? match[2]).toLowerCase()}:${port}` };
}

interface Setting {
  field: string;
  line: number;
  value: TomlValue;
}

export function validatePeerConfig(content: string, configPath: string): PeerConfigReport {
  const findings: PeerConfigFinding[] = [];
  const add = (
    severity: PeerConfigSeverity,
    code: string,
    field: string | null,
    line: number | null,
    message: string,
  ) => findings.push({ severity, code, field, line, message });

  const { lines, issues } = toLogicalLines(content);
  for (const issue of issues) add('error', 'malformed-config', null, issue.line, issue.message);

  const parsed = parseStellarCoreConfig(lines.join('\n'), configPath);
  // Parser messages can contain configuration text, so only the line number is used.
  for (const malformed of parsed.malformedLines) {
    const line = Number(/^line (\d+)/.exec(malformed)?.[1]);
    if (!issues.some((issue) => issue.line === line)) {
      add('error', 'malformed-config', null, line, 'The line is not a valid KEY=value setting.');
    }
  }

  // The parser redacts some keys and drops quotes, so typed values come from the source line.
  const valueOf = (entry: ParsedConfigEntry): TomlValue => {
    const text = lines[entry.line - 1];
    return parseTomlValue(text.slice(text.indexOf('=') + 1));
  };

  const settings = new Map<string, Setting>();
  for (const entry of parsed.entries) {
    const known = SUPPORTED.has(entry.key) || CONTEXT_FIELDS.includes(entry.key);
    if (entry.section !== undefined) {
      if (SUPPORTED.has(entry.key)) {
        add(
          'warning',
          'misplaced-setting',
          entry.key,
          entry.line,
          `The setting is inside the ${entry.section} table, so it is not read as a node setting. Move it above the first table.`,
        );
      }
      continue;
    }
    if (!known) {
      if (entry.key.includes('PEER') && entry.key !== 'PEER_SEED') {
        add(
          'info',
          'unsupported-setting',
          entry.key,
          entry.line,
          'This peer-related setting is not known to this validator and was not checked.',
        );
      }
      continue;
    }
    const existing = settings.get(entry.key);
    if (existing) {
      add(
        'error',
        'duplicate-setting',
        entry.key,
        entry.line,
        `The setting is already defined on line ${existing.line}.`,
      );
      continue;
    }
    settings.set(entry.key, { field: entry.key, line: entry.line, value: valueOf(entry) });
  }

  // Integers and booleans -----------------------------------------------------
  const integers = new Map<string, number>();
  for (const [field, [min, max]] of Object.entries(INTEGER_RANGES)) {
    const setting = settings.get(field);
    if (!setting) continue;
    if (setting.value.kind !== 'integer') {
      add('error', 'invalid-type', field, setting.line, 'The value must be an unquoted integer.');
    } else if (setting.value.value < min || setting.value.value > max) {
      add(
        'error',
        'out-of-range',
        field,
        setting.line,
        `The value ${setting.value.value} must be between ${min} and ${max}.`,
      );
    } else {
      integers.set(field, setting.value.value);
    }
  }
  const booleanOf = (field: string): boolean => {
    const setting = settings.get(field);
    return setting?.value.kind === 'boolean' && setting.value.value;
  };
  for (const field of BOOLEANS) {
    const setting = settings.get(field);
    if (setting && setting.value.kind !== 'boolean') {
      add('error', 'invalid-type', field, setting.line, 'The value must be true or false.');
    }
  }

  // Lists ---------------------------------------------------------------------
  const stringItems = (field: string): (string | null)[] => {
    const setting = settings.get(field);
    if (!setting) return [];
    if (setting.value.kind !== 'array') {
      add('error', 'invalid-type', field, setting.line, 'The value must be a list of strings.');
      return [];
    }
    return setting.value.items.map((item, i) => {
      if (item.kind === 'string') return item.value;
      add('error', 'invalid-type', field, setting.line, `Entry ${i + 1} must be a string.`);
      return null;
    });
  };

  /** Normalized address to the first place that defines it. */
  const seen = new Map<string, { field: string; line: number }>();
  const checkAddress = (field: string, line: number, address: string, label: string) => {
    const result = parsePeerAddress(address);
    if ('problem' in result) {
      // The value is not repeated because a malformed address could contain credentials.
      add('error', 'malformed-address', field, line, `${label}: ${result.problem}`);
      return;
    }
    const first = seen.get(result.normalized);
    if (!first) {
      seen.set(result.normalized, { field, line });
    } else if (first.field === field) {
      add('warning', 'duplicate-peer', field, line, `${label} repeats ${result.normalized}.`);
    } else {
      add(
        'info',
        'peer-in-multiple-settings',
        field,
        line,
        `${label} (${result.normalized}) is also defined by ${first.field} on line ${first.line}.`,
      );
    }
  };
  for (const field of ADDRESS_LISTS) {
    stringItems(field).forEach((address, i) => {
      if (address !== null) {
        checkAddress(field, settings.get(field)!.line, address, `Entry ${i + 1}`);
      }
    });
  }
  // Stellar Core adds validator addresses to its peer lists.
  for (const entry of parsed.entries) {
    if (entry.section !== 'VALIDATORS' || entry.key !== 'ADDRESS') continue;
    const value = valueOf(entry);
    if (value.kind !== 'string') {
      add('error', 'invalid-type', 'VALIDATORS.ADDRESS', entry.line, 'The value must be a string.');
    } else if (value.value !== '') {
      checkAddress('VALIDATORS.ADDRESS', entry.line, value.value, 'Validator address');
    }
  }

  const names = new Set<string>();
  for (const entry of parsed.entries) {
    const value = valueOf(entry);
    if (entry.section === 'VALIDATORS' && entry.key === 'NAME' && value.kind === 'string') {
      names.add(value.value);
    } else if (entry.key === 'NODE_NAMES' && value.kind === 'array') {
      for (const item of value.items) {
        const name = item.kind === 'string' ? item.value.trim().split(/\s+/)[1] : undefined;
        if (name) names.add(name);
      }
    }
  }
  const seenKeys = new Set<string>();
  stringItems(KEY_LIST).forEach((item, i) => {
    if (item === null) return;
    const { line } = settings.get(KEY_LIST)!;
    const label = `Entry ${i + 1}`;
    const key = item.trim().split(/\s+/)[0];
    if (key.startsWith('$')) {
      if (!names.has(key.slice(1))) {
        add(
          'warning',
          'unresolved-name',
          KEY_LIST,
          line,
          `${label} uses a name that was not found in NODE_NAMES or [[VALIDATORS]].`,
        );
      }
    } else if (!StrKey.isValidEd25519PublicKey(key)) {
      add(
        'error',
        'invalid-peer-key',
        KEY_LIST,
        line,
        key.startsWith('S')
          ? `${label} looks like a secret seed. Only public keys (G...) belong here.`
          : `${label} is not a valid public key (G...) or $name.`,
      );
      return;
    }
    if (seenKeys.has(key)) {
      add('warning', 'duplicate-peer', KEY_LIST, line, `${label} repeats an earlier entry.`);
    }
    seenKeys.add(key);
  });

  // Combinations --------------------------------------------------------------
  const lineOf = (field: string): number | null => settings.get(field)?.line ?? null;
  const countOf = (field: string): number => {
    const value = settings.get(field)?.value;
    return value?.kind === 'array' ? value.items.length : 0;
  };

  const target = integers.get('TARGET_PEER_CONNECTIONS') ?? DEFAULT_TARGET_PEERS;
  const additional = integers.get('MAX_ADDITIONAL_PEER_CONNECTIONS') ?? -1;
  if (additional >= 0) {
    // Stellar Core caps outbound connections relative to the inbound limit.
    const cap = Math.floor(additional / 3) + 3;
    if (target > cap) {
      add(
        'warning',
        'target-will-be-reduced',
        'TARGET_PEER_CONNECTIONS',
        lineOf('TARGET_PEER_CONNECTIONS') ?? lineOf('MAX_ADDITIONAL_PEER_CONNECTIONS'),
        `Stellar Core will reduce the target from ${target} to ${cap} because MAX_ADDITIONAL_PEER_CONNECTIONS is ${additional}.`,
      );
    }
  }
  if (additional === 0) {
    add(
      'warning',
      'no-inbound-peers',
      'MAX_ADDITIONAL_PEER_CONNECTIONS',
      lineOf('MAX_ADDITIONAL_PEER_CONNECTIONS'),
      'The value 0 leaves no capacity for inbound peers.',
    );
  }
  const batch =
    integers.get('FLOW_CONTROL_SEND_MORE_BATCH_SIZE') ?? DEFAULT_SEND_MORE_BATCH;
  const capacity = integers.get('PEER_FLOOD_READING_CAPACITY') ?? DEFAULT_FLOOD_CAPACITY;
  const batchBytes = integers.get('FLOW_CONTROL_SEND_MORE_BATCH_SIZE_BYTES');
  const capacityBytes = integers.get('PEER_FLOOD_READING_CAPACITY_BYTES');
  if (batch > capacity) {
    add(
      'error',
      'flow-control-conflict',
      'FLOW_CONTROL_SEND_MORE_BATCH_SIZE',
      lineOf('FLOW_CONTROL_SEND_MORE_BATCH_SIZE') ?? lineOf('PEER_FLOOD_READING_CAPACITY'),
      `The batch size (${batch}) cannot exceed PEER_FLOOD_READING_CAPACITY (${capacity}).`,
    );
  }
  if (batchBytes !== undefined && capacityBytes !== undefined && batchBytes > capacityBytes) {
    add(
      'error',
      'flow-control-conflict',
      'FLOW_CONTROL_SEND_MORE_BATCH_SIZE_BYTES',
      lineOf('FLOW_CONTROL_SEND_MORE_BATCH_SIZE_BYTES'),
      `The batch size (${batchBytes}) cannot exceed PEER_FLOOD_READING_CAPACITY_BYTES (${capacityBytes}).`,
    );
  }
  if (booleanOf('PREFERRED_PEERS_ONLY')) {
    const line = lineOf('PREFERRED_PEERS_ONLY');
    if (countOf('PREFERRED_PEERS') === 0 && countOf(KEY_LIST) === 0) {
      add(
        'warning',
        'no-preferred-peers',
        'PREFERRED_PEERS_ONLY',
        line,
        'Only preferred peers are allowed, but PREFERRED_PEERS and PREFERRED_PEER_KEYS are empty.',
      );
    }
    if (countOf('KNOWN_PEERS') > 0) {
      add(
        'warning',
        'known-peers-ignored',
        'KNOWN_PEERS',
        lineOf('KNOWN_PEERS'),
        'PREFERRED_PEERS_ONLY is true, so the node only connects to preferred peers.',
      );
    }
  }
  if (countOf('PREFERRED_PEERS') > target) {
    add(
      'info',
      'more-preferred-than-target',
      'PREFERRED_PEERS',
      lineOf('PREFERRED_PEERS'),
      `There are more preferred peers (${countOf('PREFERRED_PEERS')}) than target connections (${target}).`,
    );
  }
  const http = settings.get('HTTP_PORT');
  const peerPort = integers.get('PEER_PORT') ?? DEFAULT_PEER_PORT;
  if (http?.value.kind === 'integer' && http.value.value === peerPort) {
    add(
      'warning',
      'port-conflict',
      'PEER_PORT',
      lineOf('PEER_PORT') ?? http.line,
      `PEER_PORT and HTTP_PORT both use port ${peerPort}.`,
    );
  }
  if (booleanOf('RUN_STANDALONE') && [...ADDRESS_LISTS, KEY_LIST].some((f) => countOf(f) > 0)) {
    add(
      'info',
      'standalone-with-peers',
      'RUN_STANDALONE',
      lineOf('RUN_STANDALONE'),
      'The node runs standalone, so the configured peers are not used.',
    );
  }

  findings.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  const summary: Record<PeerConfigSeverity, number> = { error: 0, warning: 0, info: 0 };
  for (const f of findings) summary[f.severity] += 1;
  return {
    configPath,
    status: summary.error > 0 ? 'invalid' : summary.warning > 0 ? 'warnings' : 'valid',
    settings: [...settings.values()]
      .filter((s) => SUPPORTED.has(s.field))
      .map(({ field, line, value }) => ({
        field,
        line,
        value: value.kind === 'integer' || value.kind === 'boolean' ? value.value : null,
        itemCount: value.kind === 'array' ? value.items.length : null,
      })),
    summary,
    findings,
    notChecked: NOT_CHECKED,
  };
}

export function validatePeerConfigFile(configPath: string): PeerConfigReport {
  return validatePeerConfig(fs.readFileSync(configPath, 'utf8'), configPath);
}

export function formatPeerConfigReport(r: PeerConfigReport): string {
  const lines = [
    'Stellar Core Peer Configuration',
    `File: ${r.configPath}`,
    `Status: ${r.status} (${r.summary.error} errors, ${r.summary.warning} warnings, ${r.summary.info} info)`,
    '',
    `Peer settings (${r.settings.length}):`,
  ];
  for (const s of r.settings) {
    const value = s.itemCount !== null ? `${s.itemCount} entries` : (s.value ?? 'invalid value');
    lines.push(`  ${s.field} (line ${s.line}): ${value}`);
  }
  lines.push('', `Findings (${r.findings.length}):`);
  for (const f of r.findings) {
    const place = [f.field, f.line === null ? null : `line ${f.line}`].filter(Boolean).join(', ');
    lines.push(`  [${f.severity}] ${f.code}${place ? ` (${place})` : ''}: ${f.message}`);
  }
  lines.push('', 'Not checked:', ...r.notChecked.map((n) => `  - ${n}`));
  return lines.join('\n');
}
