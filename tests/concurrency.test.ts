import http from 'http';
import net from 'net';
import path from 'path';
import { spawnSync } from 'child_process';
import { Horizon, rpc } from '@stellar/stellar-sdk';
import {
  ConcurrencyConfigError,
  ConcurrencyLimiter,
  DEFAULT_CONCURRENCY,
  concurrencyOptionsFromEnv,
  getConcurrencyManager,
  mapConcurrent,
  parseConcurrencyOptions,
  parseConcurrencyValue,
  resetConcurrencyConfig,
  resolveConcurrency,
  runDependentTasks,
  setConcurrencyConfig,
} from '../src/utils/concurrency';
import { getCancellation, isCancellationError, resetCancellation } from '../src/utils/cancellation';
import {
  installSdkTimeouts,
  isTimeoutError,
  resetDefaultTimeoutPolicy,
  timedFetch,
  withOperationDeadline,
} from '../src/utils/timeout';

jest.setTimeout(30_000);

// ---------------------------------------------------------------------------
// Instrumented mock endpoint: records the maximum simultaneous requests
// ---------------------------------------------------------------------------

interface Instrumented {
  url: string;
  hits: number;
  inFlight: number;
  maxInFlight: number;
  close(): Promise<void>;
}

async function instrumented(
  delayMs: number,
  body: unknown = { ok: true },
  status = 200,
): Promise<Instrumented> {
  const sockets = new Set<net.Socket>();
  const state = { hits: 0, inFlight: 0, maxInFlight: 0 };
  const server = http.createServer((req, res) => {
    state.hits += 1;
    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      state.inFlight -= 1;
    };
    res.on('close', end);
    req.resume();
    const t = setTimeout(() => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    }, delayMs);
    res.on('close', () => clearTimeout(t));
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    get hits() {
      return state.hits;
    },
    get inFlight() {
      return state.inFlight;
    },
    get maxInFlight() {
      return state.maxInFlight;
    },
    close: () =>
      new Promise<void>((r) => {
        sockets.forEach((s) => s.destroy());
        server.close(() => r());
      }),
  };
}

let servers: Instrumented[] = [];
async function serve(delayMs: number, body?: unknown, status?: number): Promise<Instrumented> {
  const s = await instrumented(delayMs, body, status);
  servers.push(s);
  return s;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const catchError = async (p: Promise<unknown>): Promise<unknown> => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected promise to reject');
};

const fetchOk = (url: string, pool: 'horizon' | 'soroban' = 'horizon') =>
  timedFetch(url, {}, { pool }).then((r) => r.json());

beforeAll(() => installSdkTimeouts());
beforeEach(() => resetCancellation());
afterEach(async () => {
  resetDefaultTimeoutPolicy();
  resetConcurrencyConfig();
  resetCancellation();
  await Promise.all(servers.map((s) => s.close()));
  servers = [];
});

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

describe('concurrency configuration', () => {
  it('uses documented defaults', () => {
    expect(DEFAULT_CONCURRENCY).toEqual({ horizon: 6, soroban: 4 });
    expect(resolveConcurrency()).toEqual({ horizon: 6, soroban: 4 });
  });

  it.each(['0', '-1', '1.5', 'abc', '', '1e3', '257', '4 requests'])(
    'rejects invalid value %p with an actionable error',
    (raw) => {
      expect(() => parseConcurrencyValue(raw, '--concurrency')).toThrow(ConcurrencyConfigError);
      expect(() => parseConcurrencyValue(raw, '--concurrency')).toThrow(/--concurrency/);
    },
  );

  it('accepts whole numbers 1..256', () => {
    expect(parseConcurrencyValue('1', 'x')).toBe(1);
    expect(parseConcurrencyValue(' 12 ', 'x')).toBe(12);
    expect(parseConcurrencyValue(256, 'x')).toBe(256);
  });

  it('names the offending flag/variable in errors', () => {
    expect(() => parseConcurrencyOptions({ horizonConcurrency: '0' })).toThrow(
      /--horizon-concurrency.*at least 1/,
    );
    expect(() =>
      concurrencyOptionsFromEnv({ STELLAR_INSPECTOR_SOROBAN_CONCURRENCY: 'many' }),
    ).toThrow(/STELLAR_INSPECTOR_SOROBAN_CONCURRENCY/);
  });

  it('applies --concurrency to both pools; pool-specific flags win', () => {
    expect(parseConcurrencyOptions({ concurrency: '3' })).toEqual({ horizon: 3, soroban: 3 });
    expect(parseConcurrencyOptions({ concurrency: '3', sorobanConcurrency: '9' })).toEqual({
      horizon: 3,
      soroban: 9,
    });
  });

  it('resolves precedence: defaults < env < global < command', () => {
    const env = concurrencyOptionsFromEnv({
      STELLAR_INSPECTOR_CONCURRENCY: '10',
      STELLAR_INSPECTOR_SOROBAN_CONCURRENCY: '2',
    });
    expect(env).toEqual({ horizon: 10, soroban: 2 });
    const global = parseConcurrencyOptions({ horizonConcurrency: '5' });
    const command = parseConcurrencyOptions({ sorobanConcurrency: '7' });
    expect(resolveConcurrency(env, global, command)).toEqual({ horizon: 5, soroban: 7 });
    expect(resolveConcurrency(env)).toEqual({ horizon: 10, soroban: 2 });
  });

  it('rejects an invalid limiter limit', () => {
    expect(() => new ConcurrencyLimiter(0)).toThrow(ConcurrencyConfigError);
    expect(() => setConcurrencyConfig({ horizon: 0, soroban: 1 })).toThrow(ConcurrencyConfigError);
  });
});

describe('CLI options', () => {
  const cli = path.join(__dirname, '..', 'src', 'cli', 'index.ts');
  const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    spawnSync(
      process.execPath,
      [require.resolve('ts-node/dist/bin.js'), '--transpile-only', cli, ...args],
      { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60_000 },
    );

  it('reports an invalid global setting and exits 1', () => {
    const out = run(['--horizon-concurrency', '0', 'ledger', '1', '--json']);
    expect(out.status).toBe(1);
    expect(out.stdout + out.stderr).toMatch(/--horizon-concurrency/);
    expect(out.stdout + out.stderr).toMatch(/at least 1/);
  });

  it('reports an invalid command-level setting', () => {
    const out = run(['ledger', '1', '--soroban-concurrency', 'abc', '--json']);
    expect(out.status).toBe(1);
    expect(out.stdout + out.stderr).toMatch(/--soroban-concurrency/);
  });

  it('reports an invalid environment setting', () => {
    const out = run(['ledger', '1', '--json'], { STELLAR_INSPECTOR_HORIZON_CONCURRENCY: '-3' });
    expect(out.status).toBe(1);
    expect(out.stdout + out.stderr).toMatch(/STELLAR_INSPECTOR_HORIZON_CONCURRENCY/);
  });
});

// ---------------------------------------------------------------------------
// Limiter unit behaviour
// ---------------------------------------------------------------------------

describe('ConcurrencyLimiter', () => {
  it('runs strictly one at a time with a limit of one, in FIFO order', async () => {
    const limiter = new ConcurrencyLimiter(1);
    let active = 0;
    let max = 0;
    const order: number[] = [];
    await Promise.all(
      [0, 1, 2, 3, 4].map((i) =>
        limiter.run(async () => {
          active += 1;
          max = Math.max(max, active);
          order.push(i);
          await sleep(5);
          active -= 1;
        }),
      ),
    );
    expect(max).toBe(1);
    expect(order).toEqual([0, 1, 2, 3, 4]);
    expect(limiter.stats()).toMatchObject({ active: 0, queued: 0 });
  });

  it('runs up to the limit simultaneously and never beyond', async () => {
    const limiter = new ConcurrencyLimiter(4);
    let active = 0;
    let max = 0;
    await Promise.all(
      Array.from({ length: 40 }, () =>
        limiter.run(async () => {
          active += 1;
          max = Math.max(max, active);
          await sleep(5);
          active -= 1;
        }),
      ),
    );
    expect(max).toBe(4);
    expect(limiter.stats().peakActive).toBe(4);
  });

  it('starts a queued waiter as soon as a slot frees up', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const first = await limiter.acquire();
    let started = false;
    const second = limiter.acquire().then((release) => {
      started = true;
      return release;
    });
    await sleep(10);
    expect(started).toBe(false);
    expect(limiter.stats().queued).toBe(1);
    first();
    (await second)();
    expect(started).toBe(true);
    expect(limiter.stats()).toMatchObject({ active: 0, queued: 0 });
  });

  it('release is idempotent', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const release = await limiter.acquire();
    release();
    release();
    expect(limiter.stats().active).toBe(0);
    const a = await limiter.acquire();
    const queued = limiter.acquire();
    release(); // stale release must not free `a`'s slot
    await sleep(5);
    expect(limiter.stats()).toMatchObject({ active: 1, queued: 1 });
    a();
    (await queued)();
  });

  it('removes a cancelled queued waiter without ever running it', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const holder = await limiter.acquire();
    const ac = new AbortController();
    const ran = jest.fn();
    const queued = limiter.run(ran, ac.signal);
    const behind = limiter.run(async () => 'behind');
    expect(limiter.stats().queued).toBe(2);
    ac.abort(new Error('stop'));
    await expect(queued).rejects.toThrow('stop');
    expect(limiter.stats().queued).toBe(1);
    holder();
    await expect(behind).resolves.toBe('behind');
    expect(ran).not.toHaveBeenCalled();
    expect(limiter.stats()).toMatchObject({ active: 0, queued: 0 });
  });

  it('rejects immediately for an already-aborted signal', async () => {
    const limiter = new ConcurrencyLimiter(2);
    const ac = new AbortController();
    ac.abort(new Error('already'));
    await expect(limiter.acquire(ac.signal)).rejects.toThrow('already');
    expect(limiter.stats().active).toBe(0);
  });

  it('releases the slot when the task fails', async () => {
    const limiter = new ConcurrencyLimiter(1);
    await expect(
      limiter.run(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(limiter.stats().active).toBe(0);
    await expect(limiter.run(async () => 'next')).resolves.toBe('next');
  });

  it('raising the limit starts queued waiters immediately', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const a = await limiter.acquire();
    const b = limiter.acquire();
    const c = limiter.acquire();
    limiter.setLimit(3);
    const [rb, rc] = await Promise.all([b, c]);
    expect(limiter.stats().active).toBe(3);
    [a, rb, rc].forEach((r) => r());
  });
});

// ---------------------------------------------------------------------------
// Workflow helpers
// ---------------------------------------------------------------------------

describe('mapConcurrent', () => {
  it('preserves input order and bounds in-flight tasks', async () => {
    let active = 0;
    let max = 0;
    const out = await mapConcurrent(
      Array.from({ length: 30 }, (_, i) => i),
      async (n) => {
        active += 1;
        max = Math.max(max, active);
        await sleep(n % 3);
        active -= 1;
        return n * 2;
      },
      5,
    );
    expect(out).toEqual(Array.from({ length: 30 }, (_, i) => i * 2));
    expect(max).toBe(5);
  });

  it('runs everything concurrently with no limit and propagates the first failure', async () => {
    let started = 0;
    const err = await catchError(
      mapConcurrent([1, 2, 3], async (n) => {
        started += 1;
        if (n === 2) throw new Error('two failed');
        await sleep(5);
        return n;
      }),
    );
    expect((err as Error).message).toBe('two failed');
    expect(started).toBe(3);
  });

  it('does not start new tasks after a failure', async () => {
    const started: number[] = [];
    await catchError(
      mapConcurrent(
        [0, 1, 2, 3, 4, 5],
        async (n) => {
          started.push(n);
          if (n === 0) throw new Error('first');
          await sleep(5);
        },
        1,
      ),
    );
    expect(started).toEqual([0]);
  });
});

describe('runDependentTasks', () => {
  it('runs independent tasks concurrently and dependents strictly after', async () => {
    const log: string[] = [];
    const task = (id: string, ms: number, dependsOn?: string[]) => ({
      id,
      dependsOn,
      run: async (deps: Record<string, unknown>) => {
        log.push(`start:${id}`);
        await sleep(ms);
        log.push(`end:${id}`);
        return { id, saw: Object.keys(deps).sort() };
      },
    });
    const results = await runDependentTasks([
      task('a', 20),
      task('b', 5),
      task('c', 1, ['a', 'b']),
      task('d', 1, ['c']),
    ]);
    expect(log.indexOf('start:b')).toBeLessThan(log.indexOf('end:a')); // a, b overlap
    expect(log.indexOf('start:c')).toBeGreaterThan(log.indexOf('end:a'));
    expect(log.indexOf('start:c')).toBeGreaterThan(log.indexOf('end:b'));
    expect(log.indexOf('start:d')).toBeGreaterThan(log.indexOf('end:c'));
    expect(results.c).toEqual({ id: 'c', saw: ['a', 'b'] });
  });

  it('never starts dependents of a failed task and surfaces the failure', async () => {
    const dependent = jest.fn();
    const err = await catchError(
      runDependentTasks([
        {
          id: 'a',
          run: async () => {
            throw new Error('a failed');
          },
        },
        { id: 'b', dependsOn: ['a'], run: dependent },
      ]),
    );
    expect((err as Error).message).toBe('a failed');
    expect(dependent).not.toHaveBeenCalled();
  });

  it('rejects cycles, unknown dependencies and duplicate ids before running', async () => {
    const run = jest.fn(async () => 1);
    await expect(
      runDependentTasks([
        { id: 'a', dependsOn: ['b'], run },
        { id: 'b', dependsOn: ['a'], run },
      ]),
    ).rejects.toThrow(/Circular/);
    await expect(runDependentTasks([{ id: 'a', dependsOn: ['zzz'], run }])).rejects.toThrow(
      /unknown task "zzz"/,
    );
    await expect(
      runDependentTasks([
        { id: 'a', run },
        { id: 'a', run },
      ]),
    ).rejects.toThrow(/Duplicate/);
    expect(run).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Request layer against instrumented mock endpoints
// ---------------------------------------------------------------------------

describe('request concurrency (timedFetch)', () => {
  it('limit 1: the endpoint never sees overlapping requests', async () => {
    const srv = await serve(15);
    setConcurrencyConfig({ horizon: 1, soroban: 1 });
    await Promise.all(Array.from({ length: 6 }, () => fetchOk(srv.url)));
    expect(srv.hits).toBe(6);
    expect(srv.maxInFlight).toBe(1);
  });

  it('multiple simultaneous requests run concurrently up to the limit, never above', async () => {
    const srv = await serve(30);
    setConcurrencyConfig({ horizon: 3, soroban: 1 });
    await Promise.all(Array.from({ length: 12 }, () => fetchOk(srv.url)));
    expect(srv.hits).toBe(12); // nothing dropped
    expect(srv.maxInFlight).toBe(3);
    expect(getConcurrencyManager().stats().horizon.peakActive).toBe(3);
  });

  it('keeps Horizon and Soroban limits independent', async () => {
    const horizon = await serve(30);
    const soroban = await serve(30);
    setConcurrencyConfig({ horizon: 1, soroban: 3 });
    await Promise.all([
      ...Array.from({ length: 6 }, () => fetchOk(horizon.url, 'horizon')),
      ...Array.from({ length: 9 }, () => fetchOk(soroban.url, 'soroban')),
    ]);
    expect(horizon.maxInFlight).toBe(1);
    expect(soroban.maxInFlight).toBe(3);
    expect(horizon.hits).toBe(6);
    expect(soroban.hits).toBe(9);
  });

  it('a saturated Horizon pool does not block Soroban requests', async () => {
    const horizon = await serve(300);
    const soroban = await serve(5);
    setConcurrencyConfig({ horizon: 1, soroban: 1 });
    const slow = Promise.all([fetchOk(horizon.url), fetchOk(horizon.url)]);
    await sleep(20);
    const started = Date.now();
    await fetchOk(soroban.url, 'soroban');
    expect(Date.now() - started).toBeLessThan(200);
    await slow;
  });

  it('handles a large batch within the limit and completes every request', async () => {
    const srv = await serve(2);
    setConcurrencyConfig({ horizon: 5, soroban: 1 });
    const results = await Promise.all(Array.from({ length: 300 }, () => fetchOk(srv.url)));
    expect(results).toHaveLength(300);
    expect(srv.hits).toBe(300);
    expect(srv.maxInFlight).toBeLessThanOrEqual(5);
    expect(getConcurrencyManager().stats().horizon).toMatchObject({ active: 0, queued: 0 });
  });

  it('survives repeated and concurrent command-style executions without leaking slots', async () => {
    const srv = await serve(3);
    setConcurrencyConfig({ horizon: 4, soroban: 1 });
    for (let round = 0; round < 5; round += 1) {
      await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          withOperationDeadline(`cmd-${round}-${i}`, () =>
            Promise.all(Array.from({ length: 5 }, () => fetchOk(srv.url))),
          ),
        ),
      );
    }
    expect(srv.hits).toBe(100);
    expect(srv.maxInFlight).toBeLessThanOrEqual(4);
    expect(getConcurrencyManager().stats().horizon).toMatchObject({ active: 0, queued: 0 });
  });

  it('releases slots after failed (HTTP error) requests and does not stall the queue', async () => {
    const srv = await serve(5, { err: true }, 500);
    setConcurrencyConfig({ horizon: 1, soroban: 1 });
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => timedFetch(srv.url, {}).then((r) => r.status)),
    );
    expect(responses).toEqual([500, 500, 500, 500]);
    expect(srv.maxInFlight).toBe(1);
    expect(getConcurrencyManager().stats().horizon.active).toBe(0);
  });

  it('releases slots after network failures', async () => {
    const dead = net.createServer((s) => s.destroy());
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
    const { port } = dead.address() as net.AddressInfo;
    setConcurrencyConfig({ horizon: 1, soroban: 1 });
    const results = await Promise.allSettled(
      Array.from({ length: 3 }, () => timedFetch(`http://127.0.0.1:${port}/`, {})),
    );
    dead.close();
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    expect(getConcurrencyManager().stats().horizon).toMatchObject({ active: 0, queued: 0 });
  });

  it('releases the slot when a request times out', async () => {
    const hang = await serve(5_000);
    const fast = await serve(2);
    setConcurrencyConfig({ horizon: 1, soroban: 1 });
    const err = await catchError(
      timedFetch(hang.url, {}, { policy: { connectMs: 5_000, responseMs: 100 } }),
    );
    expect(isTimeoutError(err)).toBe(true);
    // The single slot must be free again.
    await expect(fetchOk(fast.url)).resolves.toEqual({ ok: true });
    expect(getConcurrencyManager().stats().horizon.active).toBe(0);
  });

  it('request timers do not start until a slot is acquired (queue wait != response time)', async () => {
    const srv = await serve(120);
    setConcurrencyConfig({ horizon: 1, soroban: 1 });
    // Each request needs ~120ms; the 3rd waits ~240ms queued, longer than responseMs.
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        timedFetch(srv.url, {}, { policy: { responseMs: 200 } }).then((r) => r.json()),
      ),
    );
    expect(results).toHaveLength(3);
  });
});

describe('queued request deadlines and cancellation', () => {
  it('a queued request that exceeds the overall deadline fails and is never sent', async () => {
    const srv = await serve(400);
    setConcurrencyConfig({ horizon: 1, soroban: 1 });
    const blocker = fetchOk(srv.url);
    await sleep(20);
    const started = Date.now();
    const err = await catchError(
      withOperationDeadline('queued-op', () => fetchOk(srv.url), { overallMs: 100 }),
    );
    expect(isTimeoutError(err)).toBe(true);
    expect((err as { kind: string }).kind).toBe('overall');
    expect(Date.now() - started).toBeLessThan(300);
    await blocker;
    expect(srv.hits).toBe(1); // the queued request never reached the endpoint
    expect(getConcurrencyManager().stats().horizon).toMatchObject({ active: 0, queued: 0 });
  });

  it('cancelling removes queued requests without executing them', async () => {
    const srv = await serve(300);
    setConcurrencyConfig({ horizon: 1, soroban: 1 });
    const results = Promise.allSettled(Array.from({ length: 5 }, () => fetchOk(srv.url)));
    await sleep(40);
    expect(getConcurrencyManager().stats().horizon.queued).toBe(4);
    getCancellation().cancel('manual');
    const settled = await results;
    expect(settled.every((r) => r.status === 'rejected')).toBe(true);
    expect(
      settled.every(
        (r) => r.status === 'rejected' && isCancellationError((r as PromiseRejectedResult).reason),
      ),
    ).toBe(true);
    expect(srv.hits).toBe(1);
    expect(getConcurrencyManager().stats().horizon).toMatchObject({ active: 0, queued: 0 });
  });

  it('requests issued after cancellation are never sent', async () => {
    const srv = await serve(5);
    getCancellation().cancel('manual');
    const err = await catchError(fetchOk(srv.url));
    expect(isCancellationError(err)).toBe(true);
    expect(srv.hits).toBe(0);
    expect(getConcurrencyManager().stats().horizon.active).toBe(0);
  });

  it('releases the slot of an in-flight request that is cancelled', async () => {
    const srv = await serve(2_000);
    setConcurrencyConfig({ horizon: 1, soroban: 1 });
    const inflight = Promise.allSettled([fetchOk(srv.url)]);
    await sleep(40);
    expect(getConcurrencyManager().stats().horizon.active).toBe(1);
    getCancellation().cancel('manual');
    await inflight;
    expect(getConcurrencyManager().stats().horizon.active).toBe(0);
  });

  it('queued requests that survive complete once capacity frees up', async () => {
    const srv = await serve(40);
    setConcurrencyConfig({ horizon: 2, soroban: 1 });
    const out = await Promise.all(Array.from({ length: 6 }, () => fetchOk(srv.url)));
    expect(out).toHaveLength(6);
    expect(srv.maxInFlight).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Stellar SDK clients (axios): Horizon.Server and rpc.Server
// ---------------------------------------------------------------------------

describe('request concurrency (SDK clients)', () => {
  const horizonBody = { _embedded: { records: [] }, _links: { self: { href: '' } } };
  const rpcBody = { jsonrpc: '2.0', id: 1, result: { status: 'healthy' } };

  it('limits Horizon.Server requests', async () => {
    const srv = await serve(30, horizonBody);
    setConcurrencyConfig({ horizon: 2, soroban: 1 });
    const server = new Horizon.Server(srv.url, { allowHttp: true });
    await Promise.all(Array.from({ length: 8 }, () => server.ledgers().limit(1).call()));
    expect(srv.hits).toBe(8);
    expect(srv.maxInFlight).toBe(2);
    expect(getConcurrencyManager().stats().horizon.active).toBe(0);
  });

  it('limits rpc.Server requests independently of Horizon', async () => {
    const h = await serve(30, horizonBody);
    const r = await serve(30, rpcBody);
    setConcurrencyConfig({ horizon: 1, soroban: 3 });
    const horizon = new Horizon.Server(h.url, { allowHttp: true });
    const soroban = new rpc.Server(r.url, { allowHttp: true });
    await Promise.all([
      ...Array.from({ length: 4 }, () => horizon.ledgers().limit(1).call()),
      ...Array.from({ length: 9 }, () => soroban.getHealth()),
    ]);
    expect(h.maxInFlight).toBe(1);
    expect(r.maxInFlight).toBe(3);
    expect(r.hits).toBe(9);
    expect(getConcurrencyManager().stats().soroban.active).toBe(0);
  });

  it('releases SDK slots after failures', async () => {
    const bad = await serve(5, { error: 'nope' }, 500);
    setConcurrencyConfig({ horizon: 1, soroban: 1 });
    const server = new Horizon.Server(bad.url, { allowHttp: true });
    const settled = await Promise.allSettled(
      Array.from({ length: 4 }, () => server.ledgers().limit(1).call()),
    );
    expect(settled.every((s) => s.status === 'rejected')).toBe(true);
    expect(bad.maxInFlight).toBe(1);
    expect(getConcurrencyManager().stats().horizon).toMatchObject({ active: 0, queued: 0 });
  });

  it('does not send SDK requests that were queued when the deadline expired', async () => {
    const srv = await serve(400, horizonBody);
    setConcurrencyConfig({ horizon: 1, soroban: 1 });
    const server = new Horizon.Server(srv.url, { allowHttp: true });
    const blocker = server.ledgers().limit(1).call();
    await sleep(20);
    const err = await catchError(
      withOperationDeadline('sdk-queued', () => server.ledgers().limit(1).call(), {
        overallMs: 100,
      }),
    );
    expect(isTimeoutError(err)).toBe(true);
    await blocker;
    expect(srv.hits).toBe(1);
    expect(getConcurrencyManager().stats().horizon).toMatchObject({ active: 0, queued: 0 });
  });
});
