import http from 'http';
import net from 'net';
import { spawn, spawnSync } from 'child_process';
import path from 'path';
import { Horizon, rpc } from '@stellar/stellar-sdk';
import {
  DEFAULT_TIMEOUT_POLICY,
  TimeoutError,
  describeEndpoint,
  findTimeoutError,
  installSdkTimeouts,
  isTimeoutError,
  parseTimeoutOptions,
  parseTimeoutValue,
  resetDefaultTimeoutPolicy,
  resolveTimeoutPolicy,
  setDefaultTimeoutPolicy,
  timedFetch,
  timeoutOptionsFromEnv,
  withOperationDeadline,
} from '../src/utils/timeout';
import { fetchOperations } from '../src/services/operations';
import { inspectSoroban } from '../src/inspectors/soroban';
import { fetchLedger } from '../src/inspectors/horizon';

jest.setTimeout(30_000);

// ---------------------------------------------------------------------------
// Local test servers
// ---------------------------------------------------------------------------

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

interface TestServer {
  url: string;
  closedRequests: number;
  hits: number;
  close(): Promise<void>;
}

async function startServer(handler: Handler): Promise<TestServer> {
  const sockets = new Set<net.Socket>();
  const state = { closedRequests: 0, hits: 0 };
  const server = http.createServer((req, res) => {
    state.hits += 1;
    res.on('close', () => {
      if (!res.writableFinished) state.closedRequests += 1;
    });
    handler(req, res);
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    get closedRequests() {
      return state.closedRequests;
    },
    get hits() {
      return state.hits;
    },
    close: () =>
      new Promise<void>((resolve) => {
        sockets.forEach((s) => s.destroy());
        server.close(() => resolve());
      }),
  };
}

const json = (res: http.ServerResponse, body: unknown) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

/** Accepts the request but never sends anything. */
const silent: Handler = () => undefined;
/** Sends headers and part of the body, then stalls. */
const stallsMidBody: Handler = (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.write('{"partial":');
};
const delayed =
  (ms: number, body: unknown): Handler =>
  (_req, res) => {
    const t = setTimeout(() => json(res, body), ms);
    res.on('close', () => clearTimeout(t));
  };

let servers: TestServer[] = [];
async function serve(handler: Handler): Promise<TestServer> {
  const s = await startServer(handler);
  servers.push(s);
  return s;
}

beforeAll(() => installSdkTimeouts());
afterEach(async () => {
  resetDefaultTimeoutPolicy();
  await Promise.all(servers.map((s) => s.close()));
  servers = [];
});

const catchError = async (p: Promise<unknown>): Promise<unknown> => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected promise to reject');
};

// ---------------------------------------------------------------------------
// Validation & precedence
// ---------------------------------------------------------------------------

describe('timeout value validation', () => {
  it.each([
    ['5000', 5000],
    ['5000ms', 5000],
    ['30s', 30_000],
    ['2m', 120_000],
    ['1.5s', 1500],
    [250, 250],
  ])('parses %p', (raw, expected) => {
    expect(parseTimeoutValue(raw, '--x')).toBe(expected);
  });

  it.each(['0', '-5', '-1s', 'abc', '', '1h', '5 seconds', 'NaN', 'Infinity', '0ms', '0s'])(
    'rejects %p with an actionable message naming the flag',
    (raw) => {
      expect(() => parseTimeoutValue(raw, '--connect-timeout')).toThrow(/--connect-timeout/);
      expect(() => parseTimeoutValue(raw, '--connect-timeout')).toThrow(
        /positive|greater than zero/,
      );
    },
  );

  it('rejects values beyond the timer limit', () => {
    expect(() => parseTimeoutValue('99999999999', '--overall-timeout')).toThrow(/maximum/);
  });

  it('validates each option independently', () => {
    expect(parseTimeoutOptions({ connectTimeout: '1s' })).toEqual({ connectMs: 1000 });
    expect(() => parseTimeoutOptions({ responseTimeout: '-1' })).toThrow(/--response-timeout/);
    expect(() => parseTimeoutOptions({ overallTimeout: '0' })).toThrow(/--overall-timeout/);
  });

  it('reads and validates environment variables', () => {
    expect(timeoutOptionsFromEnv({ STELLAR_INSPECTOR_RESPONSE_TIMEOUT: '5s' })).toEqual({
      responseMs: 5000,
    });
    expect(() => timeoutOptionsFromEnv({ STELLAR_INSPECTOR_CONNECT_TIMEOUT: '0' })).toThrow(
      /STELLAR_INSPECTOR_CONNECT_TIMEOUT/,
    );
  });
});

describe('precedence', () => {
  it('command overrides global, global overrides env, env overrides defaults', () => {
    const policy = resolveTimeoutPolicy(
      { connectMs: 1, responseMs: 2, overallMs: 3 }, // env
      { responseMs: 20, overallMs: 30 }, // global
      { overallMs: 300 }, // command
    );
    expect(policy).toEqual({ connectMs: 1, responseMs: 20, overallMs: 300 });
  });

  it('falls back to documented defaults', () => {
    expect(resolveTimeoutPolicy()).toEqual(DEFAULT_TIMEOUT_POLICY);
    expect(DEFAULT_TIMEOUT_POLICY).toEqual({
      connectMs: 10_000,
      responseMs: 30_000,
      overallMs: 120_000,
    });
  });

  it('a command-level scope override beats the global default at request time', async () => {
    setDefaultTimeoutPolicy({ connectMs: 5000, responseMs: 5000, overallMs: 5000 });
    const server = await serve(silent);
    const err = await catchError(
      withOperationDeadline('cmd', () => timedFetch(server.url), { connectMs: 80 }),
    );
    expect(err).toBeInstanceOf(TimeoutError);
    expect((err as TimeoutError).kind).toBe('connect');
    expect((err as TimeoutError).limitMs).toBe(80);
  });
});

// ---------------------------------------------------------------------------
// fetch enforcement
// ---------------------------------------------------------------------------

describe('timedFetch', () => {
  it('enforces the connect timeout when the server never responds', async () => {
    const server = await serve(silent);
    const started = Date.now();
    const err = await catchError(
      withOperationDeadline('probe', () => timedFetch(server.url), {
        connectMs: 100,
        responseMs: 5000,
        overallMs: 5000,
      }),
    );
    expect(err).toBeInstanceOf(TimeoutError);
    expect((err as TimeoutError).kind).toBe('connect');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('enforces the response timeout while the body is stalled after headers', async () => {
    const server = await serve(stallsMidBody);
    const err = await catchError(
      withOperationDeadline(
        'probe',
        async () => {
          const res = await timedFetch(server.url);
          return res.json();
        },
        { connectMs: 5000, responseMs: 150, overallMs: 5000 },
      ),
    );
    expect(err).toBeInstanceOf(TimeoutError);
    expect((err as TimeoutError).kind).toBe('response');
  });

  it('succeeds when the server answers within all limits', async () => {
    const server = await serve(delayed(30, { ok: true }));
    const data = await withOperationDeadline('probe', async () => {
      const res = await timedFetch(server.url);
      return res.json();
    });
    expect(data).toEqual({ ok: true });
  });

  it('shares one overall deadline across multiple requests instead of restarting it', async () => {
    const server = await serve(delayed(120, { ok: true }));
    let completed = 0;
    const started = Date.now();
    const err = await catchError(
      withOperationDeadline(
        'multi',
        async () => {
          for (let i = 0; i < 10; i += 1) {
            const res = await timedFetch(server.url);
            await res.json();
            completed += 1;
          }
        },
        { connectMs: 1000, responseMs: 1000, overallMs: 400 },
      ),
    );
    expect((err as TimeoutError).kind).toBe('overall');
    expect(completed).toBeGreaterThanOrEqual(1);
    expect(completed).toBeLessThan(5); // 10 x 120ms would have been 1200ms
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('fails immediately without sending a request once the overall deadline is spent', async () => {
    const server = await serve(delayed(0, {}));
    const err = await catchError(
      withOperationDeadline(
        'late',
        async () => {
          await new Promise((r) => setTimeout(r, 120));
          await timedFetch(server.url);
        },
        { overallMs: 60 },
      ),
    );
    expect((err as TimeoutError).kind).toBe('overall');
    expect(server.hits).toBe(0);
  });

  it('nested scopes can tighten but never extend the parent deadline', async () => {
    const server = await serve(silent);
    const started = Date.now();
    const err = await catchError(
      withOperationDeadline(
        'outer',
        () => withOperationDeadline('inner', () => timedFetch(server.url), { overallMs: 60_000 }),
        { overallMs: 150, connectMs: 5000, responseMs: 5000 },
      ),
    );
    expect((err as TimeoutError).kind).toBe('overall');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('aborts the underlying request and releases the connection after a timeout', async () => {
    const server = await serve(silent);
    await catchError(
      withOperationDeadline('probe', () => timedFetch(server.url), {
        connectMs: 80,
        responseMs: 5000,
        overallMs: 5000,
      }),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(server.hits).toBe(1);
    expect(server.closedRequests).toBe(1); // server observed the client hang up
  });

  it('cancels in-flight requests when the operation scope ends', async () => {
    const server = await serve(silent);
    let pending: Promise<Response> | undefined;
    await withOperationDeadline('leaky', async () => {
      pending = timedFetch(server.url);
      pending.catch(() => undefined);
      await new Promise((r) => setTimeout(r, 50));
    });
    await expect(pending).rejects.toBeDefined();
    await new Promise((r) => setTimeout(r, 100));
    expect(server.closedRequests).toBe(1);
  });

  it('does not enforce anything surprising for calls made outside a scope', async () => {
    setDefaultTimeoutPolicy({ connectMs: 80, responseMs: 5000, overallMs: 5000 });
    const server = await serve(silent);
    const err = await catchError(timedFetch(server.url));
    expect((err as TimeoutError).kind).toBe('connect');
  });
});

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

describe('error classification', () => {
  it('distinguishes timeouts from HTTP errors and connection failures', async () => {
    const slow = await serve(silent);
    const broken = await serve((_req, res) => {
      res.writeHead(500);
      res.end('boom');
    });

    const timeout = await catchError(
      withOperationDeadline('t', () => timedFetch(slow.url), { connectMs: 60 }),
    );
    const httpRes = await withOperationDeadline('h', () => timedFetch(broken.url));
    const refused = await catchError(
      withOperationDeadline('c', () => timedFetch('http://127.0.0.1:1/')),
    );

    expect(isTimeoutError(timeout)).toBe(true);
    expect((timeout as TimeoutError).code).toBe('TIMEOUT');
    expect(httpRes.status).toBe(500); // HTTP errors are responses, not timeouts
    expect(isTimeoutError(httpRes)).toBe(false);
    expect(isTimeoutError(refused)).toBe(false); // connection refused is not a timeout
    expect((refused as Error).message).toBeDefined();
  });

  it('finds timeouts wrapped in a cause chain', () => {
    const inner = new TimeoutError({
      kind: 'response',
      limitMs: 1,
      elapsedMs: 2,
      operation: 'op',
    });
    expect(findTimeoutError(new Error('wrapped', { cause: inner }))).toBe(inner);
    expect(findTimeoutError(new Error('plain'))).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Sensitive data
// ---------------------------------------------------------------------------

describe('timeout diagnostics hide sensitive data', () => {
  const SECRET = 'S3CR3T-API-KEY';

  it('describeEndpoint strips credentials, queries, fragments and opaque path segments', () => {
    const out = describeEndpoint(
      `https://user:pass${SECRET}@horizon.example.org:8443/accounts/GABC?api_key=${SECRET}#frag`,
    );
    expect(out).toBe('https://horizon.example.org:8443/accounts/GABC');
    const keyed = describeEndpoint(`https://rpc.example.org/v1/${'a'.repeat(40)}`);
    expect(keyed).not.toContain('a'.repeat(40));
    expect(describeEndpoint('not a url')).toBe('[invalid-url]');
  });

  it('never leaks headers, bodies, URL credentials or query strings in a timeout', async () => {
    const server = await serve(silent);
    const url = `${server.url}/rpc?token=${SECRET}`;
    const err = (await catchError(
      withOperationDeadline(
        'secret-op',
        () =>
          timedFetch(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${SECRET}`, 'X-Api-Key': SECRET },
            body: JSON.stringify({ secretKey: SECRET }),
          }),
        { connectMs: 60 },
      ),
    )) as TimeoutError;

    expect(err).toBeInstanceOf(TimeoutError);
    const serialised = `${err.message} ${JSON.stringify(err)} ${err.stack ?? ''}`;
    expect(serialised).not.toContain(SECRET);
    expect(err.endpoint).toContain('127.0.0.1');
    expect(err.operation).toBe('secret-op');
  });
});

// ---------------------------------------------------------------------------
// Horizon / Soroban clients
// ---------------------------------------------------------------------------

describe('Horizon clients', () => {
  it('fetchLedger surfaces a timeout (not a generic network error)', async () => {
    const server = await serve(silent);
    const err = await catchError(
      withOperationDeadline('ledger', () => fetchLedger(server.url, 1), { connectMs: 80 }),
    );
    expect(err).toBeInstanceOf(TimeoutError);
    expect((err as TimeoutError).message).not.toMatch(/Failed to reach/);
  });

  it('paginated operations respect one overall deadline across pages', async () => {
    let base = '';
    const server = await serve((req, res) => {
      const page = Number(new URL(req.url ?? '/', 'http://x').searchParams.get('page') ?? '0');
      const t = setTimeout(
        () =>
          json(res, {
            _embedded: { records: [{ id: `${page}`, type: 'payment', created_at: '2024-01-01' }] },
            _links: { next: { href: `${base}/operations?page=${page + 1}` } },
          }),
        120,
      );
      res.on('close', () => clearTimeout(t));
    });
    base = server.url;
    setDefaultTimeoutPolicy({ connectMs: 2000, responseMs: 2000, overallMs: 380 });

    const started = Date.now();
    const err = await catchError(fetchOperations({ horizonUrl: server.url, limit: 200 }));
    expect((err as TimeoutError).kind).toBe('overall');
    expect((err as TimeoutError).operation).toBe('operations');
    // 10 pages x 120ms would take 1.2s; the shared deadline cut it short.
    expect(Date.now() - started).toBeLessThan(1000);
    expect(server.hits).toBeLessThan(10);
  });

  it('Horizon.Server (SDK) calls honour the response timeout and cancel the request', async () => {
    const server = await serve(silent);
    const horizon = new Horizon.Server(server.url, { allowHttp: true });
    const err = await catchError(
      withOperationDeadline('sdk-fees', () => horizon.feeStats(), {
        connectMs: 5000,
        responseMs: 120,
        overallMs: 5000,
      }),
    );
    expect(isTimeoutError(err)).toBe(true);
    expect(findTimeoutError(err)!.kind).toBe('response');
    expect(findTimeoutError(err)!.operation).toBe('sdk-fees');
    await new Promise((r) => setTimeout(r, 100));
    expect(server.closedRequests).toBe(1);
  });

  it('Horizon.Server (SDK) calls honour the overall deadline', async () => {
    const server = await serve(delayed(200, {}));
    const horizon = new Horizon.Server(server.url, { allowHttp: true });
    const err = await catchError(
      withOperationDeadline('sdk', () => horizon.feeStats(), {
        responseMs: 5000,
        overallMs: 80,
      }),
    );
    expect(findTimeoutError(err)!.kind).toBe('overall');
  });

  it('SDK connect timeout fires on an unreachable host', async () => {
    // 10.255.255.1 is non-routable, so the TCP handshake never completes.
    const horizon = new Horizon.Server('http://10.255.255.1', { allowHttp: true });
    const err = await catchError(
      withOperationDeadline('sdk-connect', () => horizon.feeStats(), {
        connectMs: 150,
        responseMs: 5000,
        overallMs: 5000,
      }),
    );
    const code = (err as { code?: string; cause?: { code?: string } }).code;
    if (!(err instanceof TimeoutError) && /UNREACH|ENETDOWN|EHOSTDOWN/.test(String(code))) {
      return; // sandbox without a network route: nothing to time out on
    }
    expect(isTimeoutError(err)).toBe(true);
    expect(findTimeoutError(err)!.kind).toBe('connect');
  });
});

describe('Soroban RPC clients', () => {
  it('JSON-RPC inspection reports a distinguishable timeout', async () => {
    const server = await serve(silent);
    setDefaultTimeoutPolicy({ connectMs: 80, responseMs: 5000, overallMs: 5000 });
    const result = await inspectSoroban(server.url);
    expect(result.status).toBe('offline');
    expect(result.error).toMatch(/^Timeout \(connect\)/);
  });

  it('JSON-RPC fails the whole inspection when the overall deadline is spent mid-way', async () => {
    let calls = 0;
    const server = await serve((_req, res) => {
      calls += 1;
      const t = setTimeout(
        () => json(res, { jsonrpc: '2.0', id: 1, result: { status: 'healthy' } }),
        120,
      );
      res.on('close', () => clearTimeout(t));
    });
    const err = await catchError(
      withOperationDeadline('soroban', () => inspectSoroban(server.url), {
        connectMs: 2000,
        responseMs: 2000,
        overallMs: 200,
      }),
    );
    expect((err as TimeoutError).kind).toBe('overall');
    expect(calls).toBeLessThanOrEqual(2);
  });

  it('rpc.Server (SDK) calls honour the shared policy', async () => {
    const server = await serve(silent);
    const client = new rpc.Server(server.url, { allowHttp: true });
    const err = await catchError(
      withOperationDeadline('rpc-health', () => client.getHealth(), {
        connectMs: 5000,
        responseMs: 120,
        overallMs: 5000,
      }),
    );
    expect(err).toBeInstanceOf(TimeoutError);
    expect((err as TimeoutError).kind).toBe('response');
  });
});

// ---------------------------------------------------------------------------
// CLI wiring
// ---------------------------------------------------------------------------

describe('CLI options', () => {
  const cli = path.join(__dirname, '..', 'src', 'cli', 'index.ts');
  const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    spawnSync(
      process.execPath,
      [require.resolve('ts-node/dist/bin.js'), '--transpile-only', cli, ...args],
      { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60_000 },
    );

  it('rejects zero / negative / malformed global values with an actionable error', () => {
    const out = run(['--connect-timeout', '0', 'ledger', '1', '--json']);
    expect(out.status).toBe(1);
    expect(out.stdout + out.stderr).toMatch(/--connect-timeout/);
    expect(out.stdout + out.stderr).toMatch(/greater than zero/);

    const neg = run(['--overall-timeout=-5', 'ledger', '1', '--json']);
    expect(neg.status).toBe(1);
    expect(neg.stdout + neg.stderr).toMatch(/--overall-timeout/);
  });

  it('rejects invalid command-level overrides', () => {
    const out = run(['ledger', '1', '--response-timeout', 'abc', '--json']);
    expect(out.status).toBe(1);
    expect(out.stdout + out.stderr).toMatch(/--response-timeout/);
  });

  it('rejects invalid environment values', () => {
    const out = run(['ledger', '1', '--json'], { STELLAR_INSPECTOR_RESPONSE_TIMEOUT: '-1' });
    expect(out.status).toBe(1);
    expect(out.stdout + out.stderr).toMatch(/STELLAR_INSPECTOR_RESPONSE_TIMEOUT/);
  });

  it('command-level override beats a generous global setting against a stalled server', async () => {
    const server = await serve(silent);
    const started = Date.now();
    const out = await new Promise<{ status: number | null; text: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [
          require.resolve('ts-node/dist/bin.js'),
          '--transpile-only',
          cli,
          '--connect-timeout',
          '60s',
          '--overall-timeout',
          '60s',
          'ledger',
          '1',
          '--horizon',
          server.url,
          '--connect-timeout',
          '200ms',
          '--json',
        ],
        { env: process.env },
      );
      let text = '';
      child.stdout.on('data', (d) => (text += d));
      child.stderr.on('data', (d) => (text += d));
      child.on('close', (status) => resolve({ status, text }));
    });
    expect(out.status).toBe(1);
    expect(out.text).toMatch(/Timeout \(connect\)/);
    expect(out.text).toMatch(/200ms/);
    expect(Date.now() - started).toBeLessThan(45_000);
  });
});
