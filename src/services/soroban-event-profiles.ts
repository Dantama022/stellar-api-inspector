/**
 * ISSUE-353: Soroban contract event decoding profiles.
 *
 * Applies user-supplied profiles to event records. A profile states what the user expects; it is
 * not contract metadata, and nothing is inferred when no profile matches.
 */

import { StrKey, scValToNative, xdr } from '@stellar/stellar-sdk';
import { parseSimpleYaml } from '../utils/simple-yaml';

/** Scalar type names mapped to the ScVal variants that carry them. */
const SCALAR_TYPES: Record<string, string> = {
  bool: 'scvBool',
  void: 'scvVoid',
  error: 'scvError',
  u32: 'scvU32',
  i32: 'scvI32',
  u64: 'scvU64',
  i64: 'scvI64',
  timepoint: 'scvTimepoint',
  duration: 'scvDuration',
  u128: 'scvU128',
  i128: 'scvI128',
  u256: 'scvU256',
  i256: 'scvI256',
  bytes: 'scvBytes',
  string: 'scvString',
  symbol: 'scvSymbol',
  address: 'scvAddress',
};

export type EventType =
  | { kind: 'any' }
  | { kind: 'scalar'; name: string }
  | { kind: 'vec' | 'option'; item: EventType }
  | { kind: 'map'; key: EventType; value: EventType }
  | { kind: 'tuple'; items: EventType[] }
  | { kind: 'struct'; fields: [string, EventType][] };

export interface EventProfile {
  name: string;
  contractId: string | null;
  eventName: string | null;
  topics: { name: string; type: EventType }[];
  data: EventType;
}

export interface DecodedPart {
  status: 'decoded' | 'mismatch' | 'malformed' | 'missing' | 'unexpected';
  name: string | null;
  expectedType: string | null;
  /** ScVal variant found in the event, or null when it could not be read. */
  actualType: string | null;
  /** Encoded value exactly as supplied, or null when absent. */
  original: string | null;
  /** Decoded value. Parts that do not match the profile are null. */
  value: unknown;
  issues: string[];
}

export interface EventDecodeResult {
  index: number;
  id: string | null;
  contractId: string | null;
  ledger: number | null;
  transactionHash: string | null;
  status: 'decoded' | 'partial' | 'failed' | 'no-match' | 'ambiguous';
  profile: string | null;
  topics: DecodedPart[];
  data: DecodedPart;
  issues: string[];
}

export interface EventProfileReport {
  profiles: { name: string; contractId: string | null; eventName: string | null }[];
  summary: Record<EventDecodeResult['status'], number>;
  events: EventDecodeResult[];
  notes: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

const COMPOSITE_TYPES = ['vec', 'option', 'map', 'tuple', 'struct'];

function compileType(declaration: unknown, path: string, errors: string[]): EventType {
  const any: EventType = { kind: 'any' };
  if (typeof declaration === 'string') {
    if (declaration === 'any') return any;
    if (Object.keys(SCALAR_TYPES).includes(declaration)) {
      return { kind: 'scalar', name: declaration };
    }
    errors.push(
      `${path}: unsupported type "${declaration}". Use any, ${Object.keys(SCALAR_TYPES).join(', ')}, or an object with ${COMPOSITE_TYPES.join(', ')}.`,
    );
    return any;
  }
  const keys = isRecord(declaration) ? Object.keys(declaration) : [];
  if (!isRecord(declaration) || keys.length !== 1 || !COMPOSITE_TYPES.includes(keys[0])) {
    errors.push(
      `${path}: a type must be a type name or an object with exactly one of ${COMPOSITE_TYPES.join(', ')}.`,
    );
    return any;
  }

  const kind = keys[0];
  const inner = declaration[kind];
  const innerPath = `${path}.${kind}`;
  if (kind === 'vec' || kind === 'option') {
    return { kind, item: compileType(inner, innerPath, errors) };
  }
  if (kind === 'tuple') {
    if (!Array.isArray(inner)) {
      errors.push(`${innerPath}: must be a list of types.`);
      return any;
    }
    return { kind, items: inner.map((t, i) => compileType(t, `${innerPath}[${i}]`, errors)) };
  }
  if (!isRecord(inner)) {
    errors.push(`${innerPath}: must be an object.`);
    return any;
  }
  if (kind === 'map') {
    const extra = Object.keys(inner).filter((k) => k !== 'key' && k !== 'value');
    if (extra.length > 0 || !('key' in inner) || !('value' in inner)) {
      errors.push(`${innerPath}: must have exactly the fields key and value.`);
      return any;
    }
    return {
      kind,
      key: compileType(inner.key, `${innerPath}.key`, errors),
      value: compileType(inner.value, `${innerPath}.value`, errors),
    };
  }
  return {
    kind: 'struct',
    fields: Object.entries(inner).map(([name, type]): [string, EventType] => [
      name,
      compileType(type, `${innerPath}.${name}`, errors),
    ]),
  };
}

function describeType(type: EventType): string {
  switch (type.kind) {
    case 'any':
      return 'any';
    case 'scalar':
      return type.name;
    case 'vec':
    case 'option':
      return `${type.kind}<${describeType(type.item)}>`;
    case 'map':
      return `map<${describeType(type.key)}, ${describeType(type.value)}>`;
    case 'tuple':
      return `tuple<${type.items.map(describeType).join(', ')}>`;
    case 'struct':
      return `struct{${type.fields.map(([n, t]) => `${n}: ${describeType(t)}`).join(', ')}}`;
  }
}

const PROFILE_FIELDS = ['name', 'contractId', 'eventName', 'topics', 'data'];

/** Validates a parsed profile file. Reports every problem at once. */
export function validateProfiles(document: unknown): EventProfile[] {
  const errors: string[] = [];
  if (!isRecord(document)) throw new Error('Invalid profile file: the root must be an object.');
  if (document.version !== 1) errors.push('version: must be 1.');
  for (const key of Object.keys(document)) {
    if (key !== 'version' && key !== 'profiles') errors.push(`${key}: unknown field.`);
  }
  if (!Array.isArray(document.profiles) || document.profiles.length === 0) {
    errors.push('profiles: must be a non-empty list.');
  }

  const names = new Set<string>();
  const profiles = (Array.isArray(document.profiles) ? document.profiles : []).map(
    (raw: unknown, i): EventProfile => {
      const path = `profiles[${i}]`;
      const profile = isRecord(raw) ? raw : {};
      if (!isRecord(raw)) errors.push(`${path}: must be an object.`);
      for (const key of Object.keys(profile)) {
        if (!PROFILE_FIELDS.includes(key)) errors.push(`${path}.${key}: unknown field.`);
      }

      const name = typeof profile.name === 'string' ? profile.name.trim() : '';
      if (name === '') errors.push(`${path}.name: must be a non-empty string.`);
      else if (names.has(name)) errors.push(`${path}.name: "${name}" is used more than once.`);
      names.add(name);

      const contractId = profile.contractId ?? null;
      if (
        contractId !== null &&
        !(typeof contractId === 'string' && StrKey.isValidContract(contractId))
      ) {
        errors.push(`${path}.contractId: must be a contract address (C...).`);
      }
      const eventName = profile.eventName ?? null;
      if (eventName !== null && (typeof eventName !== 'string' || eventName === '')) {
        errors.push(`${path}.eventName: must be a non-empty string.`);
      }
      if (contractId === null && eventName === null) {
        errors.push(`${path}: set contractId, eventName, or both to select events.`);
      }

      if (!Array.isArray(profile.topics)) errors.push(`${path}.topics: must be a list.`);
      const topics = (Array.isArray(profile.topics) ? profile.topics : []).map(
        (topic: unknown, t) => {
          const topicPath = `${path}.topics[${t}]`;
          if (!isRecord(topic) || typeof topic.name !== 'string' || !('type' in topic)) {
            errors.push(`${topicPath}: must be an object with name and type.`);
            return { name: '', type: { kind: 'any' } as EventType };
          }
          return { name: topic.name, type: compileType(topic.type, `${topicPath}.type`, errors) };
        },
      );
      if (!('data' in profile)) errors.push(`${path}.data: is required; use any to skip checks.`);
      return {
        name,
        contractId: typeof contractId === 'string' ? contractId : null,
        eventName: typeof eventName === 'string' ? eventName : null,
        topics,
        data: 'data' in profile ? compileType(profile.data, `${path}.data`, errors) : { kind: 'any' },
      };
    },
  );
  if (errors.length > 0) throw new Error(`Invalid profile file:\n- ${errors.join('\n- ')}`);
  return profiles;
}

/** Parses JSON or YAML, chosen by file extension and otherwise by content. */
export function parseProfileFile(text: string, fileName: string): EventProfile[] {
  const isJson = /\.json$/i.test(fileName) || (!/\.ya?ml$/i.test(fileName) && /^\s*\{/.test(text));
  let document: unknown;
  try {
    document = isJson ? JSON.parse(text) : parseSimpleYaml(text);
  } catch (err) {
    throw new Error(
      `Profile file is not valid ${isJson ? 'JSON' : 'YAML'}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return validateProfiles(document);
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

interface EventRecord {
  id: string | null;
  contractId: string | null;
  ledger: number | null;
  transactionHash: string | null;
  topics: unknown[];
  data: unknown;
}

const stringOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Reads an event, a list of events, or a saved RPC getEvents response. */
export function parseEventRecords(text: string): EventRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `Event file is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const container = isRecord(parsed) && isRecord(parsed.result) ? parsed.result : parsed;
  const list =
    isRecord(container) && Array.isArray(container.events)
      ? container.events
      : Array.isArray(container)
        ? container
        : [container];

  return list.map((raw: unknown, i) => {
    const topics = isRecord(raw) ? (raw.topic ?? raw.topics) : undefined;
    if (!isRecord(raw) || !Array.isArray(topics)) {
      throw new Error(`Event #${i}: expected an object with a topic list and a value.`);
    }
    // Older RPC versions wrap the encoded value in an object.
    const data = isRecord(raw.value) ? raw.value.xdr : raw.value;
    return {
      id: stringOrNull(raw.id),
      contractId: stringOrNull(raw.contractId),
      ledger: typeof raw.ledger === 'number' ? raw.ledger : null,
      transactionHash: stringOrNull(raw.txHash ?? raw.transactionHash),
      topics,
      data,
    };
  });
}

// ---------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------

function decodeScVal(encoded: unknown): { value: xdr.ScVal } | { issue: string } {
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    return { issue: 'The value is not base64 XDR.' };
  }
  try {
    return { value: xdr.ScVal.fromXDR(encoded, 'base64') };
  } catch (err) {
    return {
      issue: `The value could not be decoded as ScVal: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Converts SDK-native values to JSON: large integers become strings and bytes become hex. */
function toJson(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex');
  if (Array.isArray(value)) return value.map(toJson);
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJson(v)]));
  }
  return value ?? null;
}

/** Decodes without expectations. Map entries stay a list, because keys need not be strings. */
function decodeAny(val: xdr.ScVal): unknown {
  switch (val.switch().name) {
    case 'scvVec':
      return (val.vec() ?? []).map(decodeAny);
    case 'scvMap':
      return (val.map() ?? []).map((e) => ({ key: decodeAny(e.key()), value: decodeAny(e.val()) }));
    case 'scvLedgerKeyContractInstance':
    case 'scvLedgerKeyNonce':
    case 'scvContractInstance':
      return { xdr: val.toXDR('base64') };
    default:
      return toJson(scValToNative(val));
  }
}

function decodeAs(val: xdr.ScVal, type: EventType, path: string, issues: string[]): unknown {
  const actual = val.switch().name;
  const mismatch = (expected: string): null => {
    issues.push(`${path}: expected ${expected}, found ${actual}.`);
    return null;
  };
  switch (type.kind) {
    case 'any':
      return decodeAny(val);
    case 'scalar':
      return actual === SCALAR_TYPES[type.name] ? decodeAny(val) : mismatch(type.name);
    case 'option':
      return actual === 'scvVoid' ? null : decodeAs(val, type.item, path, issues);
    case 'vec':
      if (actual !== 'scvVec') return mismatch('vec');
      return (val.vec() ?? []).map((v, i) => decodeAs(v, type.item, `${path}[${i}]`, issues));
    case 'tuple': {
      if (actual !== 'scvVec') return mismatch('tuple');
      const items = val.vec() ?? [];
      if (items.length !== type.items.length) {
        issues.push(`${path}: expected ${type.items.length} items, found ${items.length}.`);
        return null;
      }
      return items.map((v, i) => decodeAs(v, type.items[i], `${path}[${i}]`, issues));
    }
    case 'map':
      if (actual !== 'scvMap') return mismatch('map');
      return (val.map() ?? []).map((entry, i) => ({
        key: decodeAs(entry.key(), type.key, `${path}[${i}].key`, issues),
        value: decodeAs(entry.val(), type.value, `${path}[${i}].value`, issues),
      }));
    case 'struct': {
      if (actual !== 'scvMap') return mismatch('struct');
      const found = new Map<string, xdr.ScVal>();
      (val.map() ?? []).forEach((entry, i) => {
        if (entry.key().switch().name !== 'scvSymbol') {
          issues.push(`${path}: entry ${i} does not have a symbol key.`);
        } else {
          found.set(String(scValToNative(entry.key())), entry.val());
        }
      });
      const result = type.fields.map(([name, fieldType]): [string, unknown] => {
        const field = found.get(name);
        found.delete(name);
        if (field === undefined) {
          issues.push(`${path}.${name}: the field is missing.`);
          return [name, null];
        }
        return [name, decodeAs(field, fieldType, `${path}.${name}`, issues)];
      });
      for (const name of found.keys()) issues.push(`${path}.${name}: the field is not in the profile.`);
      return Object.fromEntries(result);
    }
  }
}

function decodePart(
  encoded: unknown,
  name: string | null,
  type: EventType | null,
  path: string,
): DecodedPart {
  const base = {
    name,
    expectedType: type === null ? null : describeType(type),
    original: stringOrNull(encoded),
  };
  if (encoded === undefined || encoded === null) {
    const issues = [`${path}: the event has no value here.`];
    return { ...base, status: 'missing', actualType: null, value: null, issues };
  }
  const decoded = decodeScVal(encoded);
  if ('issue' in decoded) {
    const issues = [`${path}: ${decoded.issue}`];
    return { ...base, status: 'malformed', actualType: null, value: null, issues };
  }
  const actualType = decoded.value.switch().name;
  if (type === null) {
    return { ...base, status: 'unexpected', actualType, value: null, issues: [] };
  }
  const issues: string[] = [];
  const value = decodeAs(decoded.value, type, path, issues);
  return { ...base, status: issues.length > 0 ? 'mismatch' : 'decoded', actualType, value, issues };
}

function eventNameOf(topics: unknown[]): string | null {
  const decoded = decodeScVal(topics[0]);
  if ('issue' in decoded) return null;
  const type = decoded.value.switch().name;
  return type === 'scvSymbol' || type === 'scvString' ? String(scValToNative(decoded.value)) : null;
}

function matchProfiles(event: EventRecord, profiles: EventProfile[]): EventProfile[] {
  const eventName = eventNameOf(event.topics);
  const matches = profiles.filter(
    (p) =>
      (p.contractId === null || p.contractId === event.contractId) &&
      (p.eventName === null || p.eventName === eventName),
  );
  if (matches.length < 2) return matches;
  // Profiles for the same event can be told apart by the number of topics.
  const sameTopicCount = matches.filter((p) => p.topics.length === event.topics.length);
  return sameTopicCount.length > 0 ? sameTopicCount : matches;
}

function decodeEvent(
  event: EventRecord,
  index: number,
  profiles: EventProfile[],
): EventDecodeResult {
  const { topics, data, ...metadata } = event;
  const base = { index, ...metadata };
  const matches = matchProfiles(event, profiles);
  if (matches.length !== 1) {
    return {
      ...base,
      status: matches.length === 0 ? 'no-match' : 'ambiguous',
      profile: null,
      topics: topics.map((t, i) => decodePart(t, null, null, `topics[${i}]`)),
      data: decodePart(data, null, null, 'data'),
      issues: [
        matches.length === 0
          ? 'No profile matches this event.'
          : `Several profiles match this event: ${matches.map((p) => p.name).join(', ')}. Select one by name.`,
      ],
    };
  }

  const [profile] = matches;
  const issues: string[] = [];
  if (topics.length !== profile.topics.length) {
    issues.push(`The profile has ${profile.topics.length} topics, the event has ${topics.length}.`);
  }
  const count = Math.max(topics.length, profile.topics.length);
  const decodedTopics = Array.from({ length: count }, (_, i) => {
    const expected = profile.topics[i];
    return decodePart(topics[i], expected?.name ?? null, expected?.type ?? null, `topics[${i}]`);
  });
  const decodedData = decodePart(data, null, profile.data, 'data');
  const parts = [...decodedTopics, decodedData];
  const succeeded = parts.filter((p) => p.status === 'decoded').length;
  return {
    ...base,
    status: succeeded === parts.length ? 'decoded' : succeeded > 0 ? 'partial' : 'failed',
    profile: profile.name,
    topics: decodedTopics,
    data: decodedData,
    issues,
  };
}

export function applyEventProfiles(
  events: EventRecord[],
  allProfiles: EventProfile[],
  profileName?: string,
): EventProfileReport {
  const profiles =
    profileName === undefined ? allProfiles : allProfiles.filter((p) => p.name === profileName);
  if (profiles.length === 0) {
    throw new Error(
      `No profile is named "${profileName}". Available: ${allProfiles.map((p) => p.name).join(', ')}.`,
    );
  }
  const results = events.map((event, i) => decodeEvent(event, i, profiles));
  const summary = { decoded: 0, partial: 0, failed: 0, 'no-match': 0, ambiguous: 0 };
  for (const r of results) summary[r.status] += 1;
  return {
    profiles: profiles.map(({ name, contractId, eventName }) => ({ name, contractId, eventName })),
    summary,
    events: results,
    notes: [
      'Profiles are user-supplied expectations, not verified contract metadata. A successful match does not prove what the values mean.',
    ],
  };
}

export function formatEventProfileReport(r: EventProfileReport): string {
  const lines = [
    'Soroban Event Decoding Profiles',
    `Profiles: ${r.profiles.map((p) => p.name).join(', ')}`,
    `Events: ${r.events.length} (${Object.entries(r.summary)
      .map(([status, count]) => `${count} ${status}`)
      .join(', ')})`,
  ];
  const formatPart = (label: string, part: DecodedPart) => {
    const types = `${part.expectedType ?? 'not in profile'}, found ${part.actualType ?? 'nothing readable'}`;
    lines.push(
      `  ${label}${part.name ? ` ${part.name}` : ''} [${part.status}] (${types})`,
      `    Value: ${JSON.stringify(part.value)}`,
      `    Original: ${part.original ?? 'none'}`,
      ...part.issues.map((issue) => `    Issue: ${issue}`),
    );
  };
  for (const e of r.events) {
    lines.push(
      '',
      `Event #${e.index}${e.id ? ` ${e.id}` : ''} [${e.status}]`,
      `  Contract: ${e.contractId ?? 'unavailable'}`,
      `  Profile: ${e.profile ?? 'none'}`,
      ...e.issues.map((issue) => `  Issue: ${issue}`),
    );
    e.topics.forEach((topic, i) => formatPart(`Topic ${i}`, topic));
    formatPart('Data', e.data);
  }
  lines.push('', ...r.notes.map((n) => `Note: ${n}`));
  return lines.join('\n');
}
