import fs from 'fs';
import os from 'os';
import path from 'path';
import { Command } from 'commander';
import nock from 'nock';
import { registerTxSlaMonitorCommands } from '../src/cli/commands/tx-sla-monitor';
import { formatTxSlaPrometheus, formatTxSlaReport } from '../src/output/tx-sla-report';
import {
  parseSlaTimestamp,
  parseTxObservations,
  parseTxSlaConfig,
} from '../src/services/tx-sla-config';
import { monitorTransactionSla, type TxSlaDeps } from '../src/services/tx-sla-monitor';

const HORIZON = 'https://horizon.example';
const AS_OF = '2026-01-01T01:00:00Z';
const HASH = 'a'.repeat(64);
const FULL_COVERAGE = { start: '2025-12-31T00:00:00Z', end: '2026-01-02T00:00:00Z' };

const at = (seconds: number): string =>
  new Date(Date.parse('2026-01-01T00:30:00Z') + seconds * 1000).toISOString();

const DURATION = { inclusionDuration: { maxMs: 10_000, targetPercent: 90 } };
const FAILURE = { failureRatio: { maxRatio: 0.1 } };
const UNRESOLVED = { unresolvedAge: { maxMs: 60_000 } };

const configFor = (objectives: object, extra: object = {}) => ({
  schemaVersion: 1,
  window: { durationMs: 3_600_000 },
  workflows: [{ id: 'pay', objectives }],
  ...extra,
});

const timed = (id: string, seconds: number, extra: object = {}) => ({
  workflow: 'pay',
  id,
  submittedAt: at(0),
  includedAt: at(seconds),
  ...extra,
});

const many = (count: number, make: (id: string) => object, prefix = 'tx') =>
  Array.from({ length: count }, (_, index) => make(`${prefix}${index}`));

async function run(
  objectives: object,
  observations: object[],
  options: { coverage?: object; config?: object; deps?: TxSlaDeps } = {},
) {
  return monitorTransactionSla({
    config: parseTxSlaConfig(configFor(objectives, options.config)),
    observations: parseTxObservations({
      schemaVersion: 1,
      observations,
      ...(options.coverage ? { coverage: options.coverage } : {}),
    }),
    asOf: new Date(AS_OF),
    ...(options.deps ? { horizonUrl: HORIZON, deps: options.deps } : {}),
  });
}

const notFound = () =>
  Promise.reject(Object.assign(new Error('nope'), { response: { status: 404 } }));

const depsWith = (overrides: Partial<TxSlaDeps> = {}): TxSlaDeps => ({
  getTransaction: async (hash) => ({
    hash,
    ledger: 7,
    successful: true,
    created_at: at(5),
  }),
  getLedger: async (sequence) => ({ sequence, closed_at: at(5) }),
  getHistoryRange: async () => ({
    oldestLedgerClosedAt: '2025-01-01T00:00:00Z',
    latestLedgerClosedAt: '2026-01-01T00:59:55Z',
  }),
  ...overrides,
});

describe('SLA configuration', () => {
  it('applies defaults, overrides and disabled objectives per workflow', () => {
    const config = parseTxSlaConfig({
      schemaVersion: 1,
      window: { durationMs: 1000 },
      defaults: { ...DURATION, ...FAILURE },
      workflows: [
        { id: 'a' },
        {
          id: 'b',
          window: { start: at(0), end: at(60) },
          objectives: { failureRatio: null, inclusionDuration: { maxMs: 5, targetPercent: 50 } },
        },
      ],
    });
    expect(config.workflows[0].objectives).toEqual({
      inclusionDuration: { maxMs: 10_000, targetPercent: 90, minSamples: 1 },
      failureRatio: { maxRatio: 0.1, minSamples: 1 },
    });
    expect(config.workflows[1].window.type).toBe('fixed');
    expect(config.workflows[1].objectives).toEqual({
      inclusionDuration: { maxMs: 5, targetPercent: 50, minSamples: 1 },
    });
  });

  it.each([
    [{ ...configFor(DURATION), schemaVersion: 2 }, /schemaVersion must be 1/],
    [{ ...configFor(DURATION), window: undefined }, /no measurement window/],
    [{ ...configFor(DURATION), workflows: [] }, /non-empty array/],
    [configFor({}), /defines no objectives/],
    [configFor({ failureRate: { maxRatio: 1 } }), /unknown field\(s\): failureRate/],
    [configFor({ failureRatio: { maxRatio: 5 } }), /maxRatio must be .* at most 1/],
    [configFor({ inclusionDuration: { maxMs: 0, targetPercent: 9 } }), /maxMs must be/],
    [configFor({ inclusionDuration: { maxMs: 1, targetPercent: 101 } }), /targetPercent must be/],
    [configFor({ unresolvedAge: { maxMs: '60' } }), /maxMs must be/],
    [configFor(DURATION, { window: { durationMs: 1, start: at(0) } }), /not both/],
    [configFor(DURATION, { window: { start: at(9), end: at(1) } }), /must be after/],
    [
      configFor(DURATION, {
        workflows: [
          { id: 'x', objectives: DURATION },
          { id: 'x', objectives: DURATION },
        ],
      }),
      /duplicates workflow/,
    ],
  ])('rejects invalid configuration %#', (input, message) => {
    expect(() => parseTxSlaConfig(input)).toThrow(message);
  });

  it('rejects structurally invalid observations', () => {
    const parse = (observation: object) =>
      parseTxObservations({ schemaVersion: 1, observations: [observation] });
    expect(() => parse({ workflow: 'pay' })).toThrow(/hash or an id/);
    expect(() => parse({ workflow: 'pay', hash: 'xyz' })).toThrow(/64-character/);
    expect(() => parse({ workflow: 'pay', id: '1', outcome: 'ok' })).toThrow(/outcome must be/);
    expect(() => parseTxObservations([])).toThrow(/must be an object/);
  });

  it('requires real timestamps with a timezone', () => {
    expect(parseSlaTimestamp('2026-01-01T00:00:00')).toBeNull();
    expect(parseSlaTimestamp('2026-02-30T00:00:00Z')).toBeNull();
    expect(parseSlaTimestamp('2026-01-01T01:00:00+01:00')).toBe(Date.UTC(2026, 0, 1));
  });
});

describe('inclusion duration', () => {
  it('calculates durations, compliance, period and sample size', async () => {
    const report = await run(DURATION, [...many(9, (id) => timed(id, 4)), timed('slow', 10.001)]);
    const [result] = report.workflows[0].objectives;
    expect(result).toMatchObject({
      status: 'met',
      sampleSize: 10,
      compliancePercent: 90,
      nonCompliantTransactions: ['slow'],
      observed: { minMs: 4000, p50Ms: 4000, p95Ms: 10_001, maxMs: 10_001 },
      measurementPeriod: {
        start: '2026-01-01T00:00:00.000Z',
        end: '2026-01-01T01:00:00.000Z',
        completeness: 'unknown',
      },
    });
  });

  it('treats the threshold itself as compliant and explains violations', async () => {
    const report = await run(DURATION, [timed('edge', 10), timed('slow', 11)]);
    const [result] = report.workflows[0].objectives;
    expect(result).toMatchObject({ status: 'violated', compliant: 1, nonCompliant: 1 });
    expect(result.explanation).toBe(
      'Violated: 1 of 2 measured transaction(s) (50%) were included within 10000 ms; the target is 90%.',
    );
    expect(report.status).toBe('violated');
  });

  it('reports missing timestamps as unavailable, not as violations', async () => {
    const report = await run(DURATION, [
      { workflow: 'pay', id: 'no-submission', includedAt: at(5) },
      { workflow: 'pay', id: 'no-inclusion', submittedAt: at(0), outcome: 'succeeded' },
      { workflow: 'pay', id: 'bad', submittedAt: 'yesterday', includedAt: at(5) },
      { workflow: 'pay', id: 'nothing' },
    ]);
    expect(report.workflows[0].objectives[0]).toMatchObject({
      status: 'inconclusive',
      sampleSize: 0,
      unavailable: 4,
      compliancePercent: null,
      nonCompliant: 0,
    });
    expect(report.measurements.every((m) => m.submissionToInclusionMs === null)).toBe(true);
    expect(report.findings.map((f) => f.code)).toEqual(
      expect.arrayContaining([
        'MISSING_SUBMISSION_TIME',
        'MISSING_INCLUSION_TIME',
        'INVALID_TIMESTAMP',
      ]),
    );
  });

  it('is inconclusive when missing measurements could change the result', async () => {
    const missing = (id: string) => ({
      workflow: 'pay',
      id,
      submittedAt: at(0),
      outcome: 'failed',
    });
    // 1 slow of 2 measured looks like 50%, but 8 missing measurements could make it 90%.
    const open = await run(DURATION, [timed('ok', 1), timed('slow', 20), ...many(8, missing)]);
    expect(open.workflows[0].objectives[0]).toMatchObject({
      status: 'inconclusive',
      unavailable: 8,
    });
    // 2 slow of 10 cannot reach 90% whatever the missing ones were.
    const certain = await run(DURATION, [
      ...many(2, (id) => timed(id, 20), 'slow'),
      ...many(8, missing),
    ]);
    expect(certain.workflows[0].objectives[0].status).toBe('violated');
    // 7 good of 10 is not enough to call it met either.
    const hopeful = await run(DURATION, [
      ...many(7, (id) => timed(id, 1), 'ok'),
      ...many(3, missing),
    ]);
    expect(hopeful.workflows[0].objectives[0]).toMatchObject({
      status: 'inconclusive',
      compliancePercent: 100,
    });
  });

  it('handles conflicting timestamps', async () => {
    const report = await run(DURATION, [
      timed('reversed', -5),
      timed('same-second', -0.4),
      timed('twice', 5),
      timed('twice', 5, { submittedAt: at(1) }),
    ]);
    const duration = Object.fromEntries(
      report.measurements.map((m) => [m.transaction, m.submissionToInclusionMs]),
    );
    expect(duration).toEqual({ reversed: null, 'same-second': 0, twice: null });
    expect(report.findings.map((f) => f.code)).toEqual(
      expect.arrayContaining(['SUBMISSION_AFTER_INCLUSION', 'CONFLICTING_RECORDS']),
    );
    expect(report.workflows[0].objectives[0].nonCompliant).toBe(0);
  });
});

describe('failure ratio', () => {
  const outcome = (value: string, prefix: string, count: number) =>
    many(count, (id) => ({ workflow: 'pay', id, submittedAt: at(0), outcome: value }), prefix);

  it('calculates ratios and separates rejected from failed', async () => {
    const report = await run(FAILURE, [
      ...outcome('succeeded', 's', 6),
      ...outcome('failed', 'f', 1),
      ...outcome('rejected', 'r', 1),
    ]);
    expect(report.workflows[0].objectives[0]).toMatchObject({
      status: 'violated',
      sampleSize: 8,
      compliancePercent: 75,
      observed: {
        failureRatio: 0.25,
        successRatio: 0.75,
        failedOnLedger: 1,
        rejectedBeforeInclusion: 1,
      },
    });
  });

  it('counts only transactions inside the window', async () => {
    const report = await run(FAILURE, [
      ...outcome('succeeded', 's', 2),
      { workflow: 'pay', id: 'old', submittedAt: '2025-12-31T23:59:59Z', outcome: 'failed' },
      { workflow: 'pay', id: 'at-end', submittedAt: AS_OF, outcome: 'failed' },
    ]);
    expect(report.workflows[0].transactions).toMatchObject({ inWindow: 2, outsideWindow: 2 });
    expect(report.workflows[0].objectives[0]).toMatchObject({ status: 'met', sampleSize: 2 });
  });

  it('does not judge failures that cannot be placed in the window', async () => {
    const report = await run(FAILURE, [{ workflow: 'pay', id: 'x', outcome: 'failed' }]);
    expect(report.workflows[0].transactions.unplaced).toBe(1);
    expect(report.workflows[0].objectives[0]).toMatchObject({
      status: 'inconclusive',
      sampleSize: 0,
      unavailable: 1,
    });
  });

  it('is inconclusive below minSamples', async () => {
    const report = await run({ failureRatio: { maxRatio: 0, minSamples: 5 } }, [
      ...outcome('failed', 'f', 4),
    ]);
    expect(report.workflows[0].objectives[0].status).toBe('inconclusive');
  });
});

describe('measurement windows', () => {
  const slow = [timed('slow', 60)];

  it('does not infer a violation from an incomplete window', async () => {
    const partial = await run(DURATION, slow, { coverage: { start: at(-60), end: AS_OF } });
    expect(partial.workflows[0].window.completeness).toBe('incomplete');
    expect(partial.workflows[0].objectives[0].status).toBe('inconclusive');

    const open = await run(DURATION, slow, {
      config: { window: { start: at(-60), end: '2026-01-01T02:00:00Z' } },
      coverage: FULL_COVERAGE,
    });
    expect(open.workflows[0].window.completeness).toBe('incomplete');
    expect(open.workflows[0].objectives[0].status).toBe('inconclusive');
  });

  it('judges a fully covered window', async () => {
    const report = await run(DURATION, slow, { coverage: FULL_COVERAGE });
    expect(report.workflows[0].window.completeness).toBe('complete');
    expect(report.workflows[0].objectives[0].status).toBe('violated');
  });

  it('is inconclusive without any transactions', async () => {
    const report = await run({ ...DURATION, ...FAILURE, ...UNRESOLVED }, []);
    expect(report.workflows[0].objectives.map((o) => o.status)).toEqual(
      Array(3).fill('inconclusive'),
    );
  });
});

describe('unresolved transactions', () => {
  const pending = (id: string, age: number, extra: object = {}) => ({
    workflow: 'pay',
    id,
    submittedAt: at(0),
    outcome: 'pending',
    observedAt: at(age),
    ...extra,
  });

  it('flags only transactions shown to be older than the threshold', async () => {
    const report = await run(UNRESOLVED, [pending('over', 61)]);
    expect(report.workflows[0].objectives[0]).toMatchObject({
      status: 'violated',
      nonCompliantTransactions: ['over'],
      observed: { unresolved: 1, overdue: 1, oldestUnresolvedAgeMs: 61_000 },
      measurementPeriod: { start: null, completeness: 'not_applicable' },
    });
    // Last seen at the threshold; whether it was resolved afterwards is not known.
    const edge = await run(UNRESOLVED, [pending('edge', 60)]);
    expect(edge.workflows[0].objectives[0]).toMatchObject({
      status: 'inconclusive',
      nonCompliant: 0,
    });
  });

  it('finds stuck transactions submitted before the window and honours maxCount', async () => {
    const old = pending('old', 0, { submittedAt: '2025-12-30T00:00:00Z' });
    const strict = await run(UNRESOLVED, [old]);
    expect(strict.workflows[0].transactions.outsideWindow).toBe(1);
    expect(strict.status).toBe('violated');
    const lenient = await run({ unresolvedAge: { maxMs: 60_000, maxCount: 1 } }, [old]);
    expect(lenient.status).toBe('met');
  });

  it('accepts a recent transaction, and a final record after a pending one', async () => {
    const report = await run(UNRESOLVED, [
      { workflow: 'pay', id: 'recent', submittedAt: '2026-01-01T00:59:30Z' },
      pending('done', 61),
      timed('done', 90, { outcome: 'succeeded' }),
    ]);
    expect(report.status).toBe('met');
    expect(report.findings.some((f) => f.code === 'CONFLICTING_RECORDS')).toBe(false);
  });

  it('does not treat an unexplained absence as overdue', async () => {
    const report = await run(UNRESOLVED, [{ workflow: 'pay', id: 'quiet', submittedAt: at(0) }]);
    expect(report.measurements[0].state).toBe('unknown');
    expect(report.workflows[0].objectives[0]).toMatchObject({
      status: 'inconclusive',
      unavailable: 1,
    });
  });
});

describe('network evidence', () => {
  const submitted = { workflow: 'pay', hash: HASH, submittedAt: at(0) };

  it('keeps network inclusion separate from local submission', async () => {
    const report = await run({ ...DURATION, ...FAILURE }, [submitted], { deps: depsWith() });
    expect(report.measurements[0]).toMatchObject({
      submission: { source: 'local' },
      inclusion: { source: 'network', field: 'ledger_closed_at', ledger: 7 },
      submissionToInclusionMs: 5000,
      outcome: 'succeeded',
      outcomeSource: 'network',
    });
    expect(report.status).toBe('met');
  });

  it('labels supplied evidence and prefers the network when they disagree', async () => {
    const record = { ...submitted, includedAt: at(50), outcome: 'failed' };
    const offline = await run(DURATION, [record]);
    expect(offline.measurements[0].inclusion?.source).toBe('supplied');
    const online = await run(DURATION, [record], { deps: depsWith() });
    expect(online.measurements[0]).toMatchObject({
      submissionToInclusionMs: 5000,
      outcome: 'succeeded',
    });
    expect(online.findings.map((f) => f.code)).toEqual([
      'INCLUSION_TIME_CONFLICT',
      'OUTCOME_CONFLICT',
    ]);
  });

  it('does not use created_at as a submission time', async () => {
    const report = await run(DURATION, [{ workflow: 'pay', hash: HASH }], { deps: depsWith() });
    expect(report.measurements[0]).toMatchObject({
      submission: null,
      submissionToInclusionMs: null,
    });
  });

  it('ages a missing transaction only up to the latest ingested ledger', async () => {
    const report = await run(UNRESOLVED, [submitted], {
      deps: depsWith({ getTransaction: notFound }),
    });
    expect(report.status).toBe('violated');
    expect(report.measurements[0]).toMatchObject({
      state: 'unresolved',
      unresolvedAsOf: '2026-01-01T00:59:55.000Z',
      unresolvedAgeMs: 1_795_000,
    });
  });

  it.each<[string, object, Partial<TxSlaDeps>, string]>([
    [
      'the endpoint does not retain that period',
      submitted,
      {
        getTransaction: notFound,
        getHistoryRange: async () => ({ oldestLedgerClosedAt: at(1), latestLedgerClosedAt: AS_OF }),
      },
      'OUTSIDE_NETWORK_HISTORY',
    ],
    [
      'there is no submission time',
      { workflow: 'pay', hash: HASH },
      { getTransaction: notFound },
      'OUTSIDE_NETWORK_HISTORY',
    ],
    [
      'the retained history is unknown',
      submitted,
      { getTransaction: notFound, getHistoryRange: () => Promise.reject(new Error('down')) },
      'HISTORY_RANGE_UNKNOWN',
    ],
    [
      'the lookup fails',
      submitted,
      { getTransaction: () => Promise.reject(new Error('timeout')) },
      'LOOKUP_UNAVAILABLE',
    ],
    [
      'the endpoint answers for a different transaction',
      submitted,
      { getTransaction: async () => ({ hash: 'b'.repeat(64), ledger: 7, successful: false }) },
      'LOOKUP_UNAVAILABLE',
    ],
  ])('infers no violation when %s', async (_name, record, overrides, code) => {
    const report = await run({ ...DURATION, ...FAILURE, ...UNRESOLVED }, [record], {
      deps: depsWith(overrides),
    });
    expect(report.workflows[0].objectives.map((o) => o.status)).toEqual(
      Array(3).fill('inconclusive'),
    );
    expect(report.findings.map((f) => f.code)).toContain(code);
  });
});

describe('workflows and output', () => {
  const twoWorkflows = {
    workflows: [
      { id: 'pay', objectives: DURATION },
      {
        id: 'say "batch"',
        objectives: { inclusionDuration: { maxMs: 60_000, targetPercent: 90 } },
      },
    ],
  };
  const records = [
    timed('p', 30),
    { ...timed('b', 30), workflow: 'say "batch"' },
    { ...timed('z', 30), workflow: 'other' },
  ];

  it('evaluates workflows independently', async () => {
    const report = await run({}, records, { config: twoWorkflows });
    expect(report.workflows.map((w) => [w.status, w.transactions.supplied])).toEqual([
      ['violated', 1],
      ['met', 1],
    ]);
    expect(report.unconfiguredWorkflows).toEqual({ other: 1 });
  });

  it('renders text and Prometheus output', async () => {
    const report = await run({}, records, { config: twoWorkflows });
    const text = formatTxSlaReport(report);
    expect(text).toContain('VIOLATED');
    expect(text).toContain('2026-01-01T00:00:00.000Z to 2026-01-01T01:00:00.000Z');
    expect(text).toContain('does not guarantee a confirmation time');

    const metrics = formatTxSlaPrometheus(report);
    expect(metrics).toContain(
      'stellar_tx_sla_status{workflow="pay",objective="inclusion_duration",status="violated"} 1',
    );
    expect(metrics).toContain('workflow="say \\"batch\\""');
    const empty = formatTxSlaPrometheus(await run(DURATION, []));
    expect(empty).not.toMatch(/^stellar_tx_sla_compliance_percent\{/m);
  });
});

describe('tx-sla-monitor command', () => {
  let dir: string;
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tx-sla-'));
    stdout = '';
    stderr = '';
    jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
    nock.disableNetConnect();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.exitCode = undefined;
    nock.cleanAll();
    nock.enableNetConnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function cli(objectives: object, observations: object[], ...args: string[]) {
    const config = path.join(dir, 'config.json');
    const input = path.join(dir, 'observations.json');
    fs.writeFileSync(config, JSON.stringify(configFor(objectives)));
    fs.writeFileSync(input, JSON.stringify({ schemaVersion: 1, observations }));
    const program = new Command();
    registerTxSlaMonitorCommands(program);
    const base = ['tx-sla-monitor', '-c', config, '--observations', input, '--as-of', AS_OF];
    await program.parseAsync([...base, ...args], { from: 'user' });
  }

  it('prints parseable JSON and exits 2 on a violation', async () => {
    await cli(DURATION, [timed('slow', 60)], '--json');
    const { ok, data } = JSON.parse(stdout);
    expect(ok).toBe(true);
    expect(data).toMatchObject({ schemaVersion: 1, status: 'violated', readOnly: true });
    expect(process.exitCode).toBe(2);
  });

  it('exits 0 when inconclusive', async () => {
    await cli(DURATION, []);
    expect(stdout).toContain('INCONCLUSIVE');
    expect(process.exitCode).toBeUndefined();
  });

  it('reports errors as JSON with exit code 1', async () => {
    await cli({ nope: {} }, [], '--json');
    expect(JSON.parse(stdout)).toMatchObject({ ok: false, code: 1 });
    expect(process.exitCode).toBe(1);
  });

  it('applies the window override and writes files without colour codes', async () => {
    const file = path.join(dir, 'report.txt');
    const window = ['--window-start', at(-10), '--window-end', at(10)];
    await cli(DURATION, [timed('ok', 1)], ...window, '-o', file);
    const saved = fs.readFileSync(file, 'utf8');
    expect(saved).toContain(`${at(-10)} to ${at(10)}`);
    // eslint-disable-next-line no-control-regex
    expect(saved).not.toMatch(/\u001b/);
    expect(stdout).toBe('');
    expect(stderr).toContain('Report saved');
  });

  it('reads Horizon using GET requests only', async () => {
    const methods: string[] = [];
    const scope = nock(HORIZON)
      .persist()
      .intercept(/.*/, 'GET')
      .reply(function (uri) {
        methods.push(this.req.method);
        if (uri.startsWith('/ledgers/7')) return [200, { sequence: 7, closed_at: at(5) }];
        if (uri.startsWith('/ledgers')) {
          const closed = uri.includes('order=asc') ? '2025-01-01T00:00:00Z' : AS_OF;
          return [200, { _links: {}, _embedded: { records: [{ closed_at: closed, _links: {} }] } }];
        }
        if (uri.startsWith(`/transactions/${HASH}`)) {
          return [200, { hash: HASH, ledger: 7, successful: true, created_at: at(5), _links: {} }];
        }
        return [404, { status: 404, title: 'Resource Missing' }];
      });
    await cli(
      { ...DURATION, ...UNRESOLVED },
      [
        { workflow: 'pay', hash: HASH, submittedAt: at(0) },
        { workflow: 'pay', hash: 'c'.repeat(64), submittedAt: at(0) },
      ],
      '--horizon',
      `${HORIZON}/`,
      '--json',
    );
    const { data } = JSON.parse(stdout);
    expect(data.networkHistory).toEqual({
      oldestLedgerClosedAt: '2025-01-01T00:00:00Z',
      latestLedgerClosedAt: AS_OF,
    });
    expect(data.measurements).toMatchObject([
      { state: 'included', submissionToInclusionMs: 5000 },
      { state: 'unresolved', unresolvedAgeMs: 1_800_000 },
    ]);
    expect(new Set(methods)).toEqual(new Set(['GET']));
    expect(scope.isDone()).toBe(true);
  });
});
