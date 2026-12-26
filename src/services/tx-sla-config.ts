/**
 * Transaction SLA configuration and observation parsing.
 *
 * Both documents are versioned and strictly validated: unknown keys are rejected so that a
 * misspelled objective is an error instead of an objective that is silently never evaluated.
 */

export const TX_SLA_SCHEMA_VERSION = 1;

export interface InclusionDurationObjective {
  /** A transaction complies when its submission-to-inclusion duration is at most this value. */
  maxMs: number;
  /** Percentage of measured transactions that must comply. */
  targetPercent: number;
  /** Fewest measured transactions needed before the objective is judged. */
  minSamples: number;
}

export interface FailureRatioObjective {
  /** Highest acceptable failed / (failed + succeeded) ratio, from 0 to 1. */
  maxRatio: number;
  minSamples: number;
}

export interface UnresolvedAgeObjective {
  /** Age after which an unresolved transaction is overdue. */
  maxMs: number;
  /** Number of overdue transactions tolerated. */
  maxCount: number;
}

export interface TxSlaObjectives {
  inclusionDuration?: InclusionDurationObjective;
  failureRatio?: FailureRatioObjective;
  unresolvedAge?: UnresolvedAgeObjective;
}

export type TxSlaWindow =
  | { type: 'rolling'; durationMs: number }
  | { type: 'fixed'; start: string; end: string };

export interface TxSlaWorkflow {
  id: string;
  description?: string;
  window: TxSlaWindow;
  objectives: TxSlaObjectives;
}

export interface TxSlaConfig {
  schemaVersion: typeof TX_SLA_SCHEMA_VERSION;
  workflows: TxSlaWorkflow[];
}

export type SuppliedOutcome = 'succeeded' | 'failed' | 'rejected' | 'pending';

export interface TxObservation {
  workflow: string;
  hash?: string;
  id?: string;
  /** Recorded by the application's own clock; never a network observation. */
  submittedAt?: string;
  includedAt?: string;
  ledger?: number;
  outcome?: SuppliedOutcome;
  /** When a `pending` outcome was last checked. */
  observedAt?: string;
}

export interface TxObservationSet {
  /** Period during which the application was recording every submission, when known. */
  coverage?: { start: string; end: string };
  observations: TxObservation[];
}

type Json = Record<string, unknown>;

/** Parses an ISO-8601 timestamp with an explicit timezone, or returns null. */
export function parseSlaTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
    value,
  );
  if (!match) return null;
  // Date.parse can roll impossible days such as 30 February into the next month.
  const daysInMonth = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
  if (Number(match[3]) > daysInMonth) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asObject(value: unknown, path: string, allowedKeys: string[]): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  const unknown = Object.keys(value).filter((key) => !allowedKeys.includes(key));
  if (unknown.length > 0) {
    throw new Error(
      `${path} has unknown field(s): ${unknown.join(', ')}. Allowed: ${allowedKeys.join(', ')}`,
    );
  }
  return value as Json;
}

function asNumber(
  value: unknown,
  path: string,
  rule: { min: number; max?: number; exclusiveMin?: boolean; integer?: boolean },
): number {
  const valid =
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (rule.exclusiveMin ? value > rule.min : value >= rule.min) &&
    (rule.max === undefined || value <= rule.max) &&
    (!rule.integer || Number.isInteger(value));
  if (!valid) {
    const upper = rule.max === undefined ? '' : ` and at most ${rule.max}`;
    throw new Error(
      `${path} must be ${rule.integer ? 'an integer' : 'a number'} ` +
        `${rule.exclusiveMin ? 'greater than' : 'at least'} ${rule.min}${upper}`,
    );
  }
  return value as number;
}

function asNonEmptyString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${path} must be a non-empty string`);
  }
  return value.trim();
}

function checkVersion(value: unknown, path: string): void {
  if (value !== TX_SLA_SCHEMA_VERSION) {
    throw new Error(
      `${path}.schemaVersion must be ${TX_SLA_SCHEMA_VERSION} (received ${JSON.stringify(value)})`,
    );
  }
}

function parsePeriod(raw: Json, path: string): { start: string; end: string } {
  const start = parseSlaTimestamp(raw.start);
  const end = parseSlaTimestamp(raw.end);
  if (start === null || end === null) {
    throw new Error(`${path} needs start and end as ISO-8601 timestamps with a timezone`);
  }
  if (end <= start) throw new Error(`${path}.end must be after ${path}.start`);
  return { start: raw.start as string, end: raw.end as string };
}

export function parseSlaWindow(value: unknown, path: string): TxSlaWindow {
  const raw = asObject(value, path, ['durationMs', 'start', 'end']);
  if (raw.durationMs === undefined) return { type: 'fixed', ...parsePeriod(raw, path) };
  if (raw.start !== undefined || raw.end !== undefined) {
    throw new Error(`${path} must use either durationMs or start and end, not both`);
  }
  return {
    type: 'rolling',
    durationMs: asNumber(raw.durationMs, `${path}.durationMs`, { min: 0, exclusiveMin: true }),
  };
}

/** `null` disables an objective that would otherwise be inherited from `defaults`. */
function parseObjectives(value: unknown, path: string, inherited: TxSlaObjectives) {
  const objectives: TxSlaObjectives = { ...inherited };
  if (value === undefined) return objectives;
  const raw = asObject(value, path, ['inclusionDuration', 'failureRatio', 'unresolvedAge']);
  const minSamples = (item: Json, at: string) =>
    item.minSamples === undefined
      ? 1
      : asNumber(item.minSamples, `${at}.minSamples`, { min: 1, integer: true });

  if (raw.inclusionDuration === null) delete objectives.inclusionDuration;
  else if (raw.inclusionDuration !== undefined) {
    const at = `${path}.inclusionDuration`;
    const item = asObject(raw.inclusionDuration, at, ['maxMs', 'targetPercent', 'minSamples']);
    objectives.inclusionDuration = {
      maxMs: asNumber(item.maxMs, `${at}.maxMs`, { min: 0, exclusiveMin: true }),
      targetPercent: asNumber(item.targetPercent, `${at}.targetPercent`, {
        min: 0,
        max: 100,
        exclusiveMin: true,
      }),
      minSamples: minSamples(item, at),
    };
  }

  if (raw.failureRatio === null) delete objectives.failureRatio;
  else if (raw.failureRatio !== undefined) {
    const at = `${path}.failureRatio`;
    const item = asObject(raw.failureRatio, at, ['maxRatio', 'minSamples']);
    objectives.failureRatio = {
      maxRatio: asNumber(item.maxRatio, `${at}.maxRatio`, { min: 0, max: 1 }),
      minSamples: minSamples(item, at),
    };
  }

  if (raw.unresolvedAge === null) delete objectives.unresolvedAge;
  else if (raw.unresolvedAge !== undefined) {
    const at = `${path}.unresolvedAge`;
    const item = asObject(raw.unresolvedAge, at, ['maxMs', 'maxCount']);
    objectives.unresolvedAge = {
      maxMs: asNumber(item.maxMs, `${at}.maxMs`, { min: 0, exclusiveMin: true }),
      maxCount:
        item.maxCount === undefined
          ? 0
          : asNumber(item.maxCount, `${at}.maxCount`, { min: 0, integer: true }),
    };
  }
  return objectives;
}

export function parseTxSlaConfig(input: unknown): TxSlaConfig {
  const raw = asObject(input, 'config', ['schemaVersion', 'window', 'defaults', 'workflows']);
  checkVersion(raw.schemaVersion, 'config');
  const sharedWindow =
    raw.window === undefined ? undefined : parseSlaWindow(raw.window, 'config.window');
  const defaults = parseObjectives(raw.defaults, 'config.defaults', {});
  if (!Array.isArray(raw.workflows) || raw.workflows.length === 0) {
    throw new Error('config.workflows must be a non-empty array');
  }

  const seen = new Set<string>();
  const workflows = raw.workflows.map((entry: unknown, index): TxSlaWorkflow => {
    const path = `config.workflows[${index}]`;
    const item = asObject(entry, path, ['id', 'description', 'window', 'objectives']);
    const id = asNonEmptyString(item.id, `${path}.id`);
    if (seen.has(id)) throw new Error(`${path}.id duplicates workflow "${id}"`);
    seen.add(id);
    const window =
      item.window === undefined ? sharedWindow : parseSlaWindow(item.window, `${path}.window`);
    if (!window) {
      throw new Error(`${path} has no measurement window; set ${path}.window or config.window`);
    }
    const objectives = parseObjectives(item.objectives, `${path}.objectives`, defaults);
    if (Object.keys(objectives).length === 0) {
      throw new Error(`${path} defines no objectives and inherits none from config.defaults`);
    }
    const description =
      item.description === undefined
        ? {}
        : { description: asNonEmptyString(item.description, `${path}.description`) };
    return { id, ...description, window, objectives };
  });
  return { schemaVersion: TX_SLA_SCHEMA_VERSION, workflows };
}

const OUTCOMES: SuppliedOutcome[] = ['succeeded', 'failed', 'rejected', 'pending'];

/**
 * Structural problems throw. Malformed timestamps do not: they are kept here and reported by the
 * engine as unavailable measurements, so one bad record cannot stop monitoring.
 */
export function parseTxObservations(input: unknown): TxObservationSet {
  const raw = asObject(input, 'observations file', ['schemaVersion', 'coverage', 'observations']);
  checkVersion(raw.schemaVersion, 'observations file');
  if (!Array.isArray(raw.observations)) {
    throw new Error('observations file.observations must be an array');
  }
  const observations = raw.observations.map((entry: unknown, index): TxObservation => {
    const path = `observations[${index}]`;
    const item = asObject(entry, path, [
      'workflow',
      'hash',
      'id',
      'submittedAt',
      'includedAt',
      'ledger',
      'outcome',
      'observedAt',
    ]);
    const observation: TxObservation = {
      workflow: asNonEmptyString(item.workflow, `${path}.workflow`),
    };
    if (item.hash != null) {
      const hash = asNonEmptyString(item.hash, `${path}.hash`).toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(hash)) {
        throw new Error(`${path}.hash must be a 64-character hexadecimal string`);
      }
      observation.hash = hash;
    }
    if (item.id != null) observation.id = asNonEmptyString(item.id, `${path}.id`);
    if (!observation.hash && !observation.id) throw new Error(`${path} needs a hash or an id`);
    for (const key of ['submittedAt', 'includedAt', 'observedAt'] as const) {
      if (item[key] != null) observation[key] = String(item[key]);
    }
    if (item.ledger != null) {
      observation.ledger = asNumber(item.ledger, `${path}.ledger`, { min: 1, integer: true });
    }
    if (item.outcome != null) {
      if (!OUTCOMES.includes(item.outcome as SuppliedOutcome)) {
        throw new Error(`${path}.outcome must be one of: ${OUTCOMES.join(', ')}`);
      }
      observation.outcome = item.outcome as SuppliedOutcome;
    }
    return observation;
  });
  if (raw.coverage === undefined) return { observations };
  const coverage = asObject(raw.coverage, 'coverage', ['start', 'end']);
  return { coverage: parsePeriod(coverage, 'coverage'), observations };
}
