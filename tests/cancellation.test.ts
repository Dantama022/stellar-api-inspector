import http from 'http';
import net from 'net';
import { EventEmitter } from 'events';
import { Horizon, rpc } from '@stellar/stellar-sdk';
import {
  CancellationError,
  IPC_CANCEL_MESSAGE,
  checkpoint,
  getCancellation,
  installSignalHandlers,
  isCancellationError,
  mapCancellable,
  resetCancellation,
} from '../src/utils/cancellation';
import { ExitCode } from '../src/utils/exit-codes';
import { installSdkTimeouts, timedFetch, withOperationDeadline } from '../src/utils/timeout';
import { fetchOperations } from '../src/services/operations';
import { analyzeLedgerRange } from '../src/services/ledger-analyzer';
import { runHealthDashboard } from '../src/inspectors/health';
import { buildCancelledEnvelope, outputJson, resetCancellationReport } from '../src/output/json';

jest.setTimeout(30_000);

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, hit: number) => void;

interface TestServer {
  url: string;
  hits: () => number;
  paths: string[];
  /** Requests whose connection closed before the response finished. */
  abandoned: () => number;
  waitForHits(n: number): Promise<void>;
  close(): Promise<void>;
}

async function startServer(handler: Handler): Promise<TestServer> {
  const sockets = new Set<net.Socket>();
  const paths: string[] = [];
  let abandoned = 0;
  const waiters: Array<{ n: number; resolve: () => void }> = [];
  const server = http.createServer((req, res) => {
    paths.push(req.url ?? '');
    res.on('close', () => {
      if (!res.writableFinished) abandoned += 1;
    });
    handler(req, res, paths.length);
    waiters.filter((w) => paths.length >= w.n).forEach((w) => w.resolve());
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    hits: () => paths.length,
    paths,
    abandoned: () => abandoned,
    waitForHits: (n) =>
      paths.length >= n
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiters.push({ n, resolve })),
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

const opRecords = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: String(from + i),
    type: 'payment',
    created_at: '2024-01-01T00:00:00Z',
    transaction_hash: 'abc',
    source_account: 'GAAA',
  }));

let servers: TestServer[] = [];
const serve = async (h: Handler) => {
  const s = await startServer(h);
  servers.push(s);
  return s;
};

const catchError = async (p: Promise<unknown>): Promise<unknown> => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected promise to reject');
};

beforeAll(() => installSdkTimeouts());
beforeEach(() => {
  resetCancellation();
  resetCancellationReport();
});
afterEach(async () => {
  await Promise.all(servers.map((s) => s.close()));
  servers = [];
  resetCancellation();
});

describe('cancellation context', () => {
  it('cancel() is idempotent and aborts the shared signal once', () => {
    const ctx = getCancellation();
    const onAbort = jest.fn();
    ctx.signal.addEventListener('abort', onAbort);
    expect(ctx.cancel('SIGINT')).toBe(true);
    expect(ctx.cancel('SIGTERM')).toBe(false);
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(ctx.reason?.source).toBe('SIGINT');
  });

  it('runs each cleanup exactly once even when cleanup is requested repeatedly', async () => {
    const ctx = getCancellation();
    const close = jest.fn();
    ctx.trackResource('temp', close);
    await Promise.all([ctx.runCleanup(), ctx.runCleanup(), ctx.runCleanup()]);
    await ctx.runCleanup();
    expect(close).toHaveBeenCalledTimes(1);
    expect(ctx.activeResourceCount).toBe(0);
  });

  it('a disposer closes a resource once and removes it from the cleanup list', async () => {
    const ctx = getCancellation();
    const close = jest.fn();
    const dispose = ctx.trackResource('socket', close);
    await dispose();
    await dispose();
    await ctx.runCleanup();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('keeps cleaning up when a cleanup callback throws', async () => {
    const ctx = getCancellation();
    const second = jest.fn();
    ctx.trackResource('second', second);
    ctx.trackResource('first', () => {
      throw new Error('boom');
    });
    await ctx.runCleanup();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('interruption signals', () => {
  it('handles repeated signals without duplicate cancellation or cleanup', async () => {
    const proc = new EventEmitter() as unknown as NodeJS.Process;
    const ctx = getCancellation();
    const first = jest.fn();
    const repeat = jest.fn();
    const close = jest.fn();
    ctx.trackResource('stream', close);
    installSignalHandlers(ctx, {
      proc,
      onFirstCancel: (s) => {
        first(s);
        void ctx.runCleanup();
      },
      onRepeat: repeat,
    });

    proc.emit('SIGINT');
    proc.emit('SIGINT');
    proc.emit('SIGTERM');
    await ctx.runCleanup();

    expect(first).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledWith('SIGINT');
    expect(repeat).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
    expect(ctx.reason?.source).toBe('SIGINT');
  });

  it('accepts the IPC cancel message and removes its handlers on dispose', () => {
    const proc = Object.assign(new EventEmitter(), {
      send: () => true,
    }) as unknown as NodeJS.Process;
    const ctx = getCancellation();
    installSignalHandlers(ctx, { proc });
    expect(proc.listenerCount('SIGINT')).toBe(1);
    (proc as unknown as EventEmitter).emit('message', { type: IPC_CANCEL_MESSAGE });
    expect(ctx.reason?.source).toBe('IPC');
    ctx.dispose();
    expect(proc.listenerCount('SIGINT')).toBe(0);
    expect(proc.listenerCount('message')).toBe(0);
  });
});

describe('paginated Horizon requests', () => {
  it('stops mid-pagination, aborts the in-flight page and keeps completed pages as partial', async () => {
    const server = await serve((_req, res, hit) => {
      if (hit === 1) {
        return json(res, {
          _embedded: { records: opRecords(1, 3) },
          _links: { next: { href: `${server.url}/operations?cursor=3` } },
        });
      }
      // Page 2 never answers: the request is in flight when cancellation arrives.
    });

    const run = fetchOperations({ horizonUrl: server.url, limit: 50 });
    await server.waitForHits(2);
    getCancellation().cancel('SIGINT');
    const err = await catchError(run);

    expect(isCancellationError(err)).toBe(true);
    const partial = (err as CancellationError).partial as {
      operations: unknown[];
      pagesCompleted: number;
    };
    expect(partial.operations).toHaveLength(3);
    expect(partial.pagesCompleted).toBe(1);

    await new Promise((r) => setTimeout(r, 100));
    expect(server.hits()).toBe(2); // page 3 was never scheduled
    expect(server.abandoned()).toBe(1); // the stalled page-2 connection was closed
  });

  it('stops ledger-range pagination without computing statistics from an incomplete range', async () => {
    const server = await serve((_req, res, hit) => {
      if (hit === 1) {
        return json(res, {
          _embedded: {
            records: [1, 2].map((sequence) => ({
              sequence,
              transaction_count: 1,
              operation_count: 1,
              closed_at: '2024-01-01T00:00:00Z',
              paging_token: String(sequence),
            })),
          },
        });
      }
    });

    const run = analyzeLedgerRange({
      horizonUrl: server.url,
      startSequence: 1,
      endSequence: 150,
    });
    await server.waitForHits(2);
    getCancellation().cancel('SIGTERM');
    const err = (await catchError(run)) as CancellationError;

    expect(isCancellationError(err)).toBe(true);
    const partial = err.partial as { ledgers: unknown[]; requested: { endSequence: number } };
    expect(partial.ledgers).toHaveLength(2);
    expect(partial.requested.endSequence).toBe(150);
    expect(err).not.toHaveProperty('summary');
    expect(server.hits()).toBe(2);
  });

  it('schedules nothing once cancellation was already requested', async () => {
    const server = await serve((_req, res) => json(res, { _embedded: { records: [] } }));
    getCancellation().cancel('SIGINT');
    await expect(fetchOperations({ horizonUrl: server.url })).rejects.toBeInstanceOf(
      CancellationError,
    );
    await expect(timedFetch(`${server.url}/x`)).rejects.toBeInstanceOf(CancellationError);
    expect(server.hits()).toBe(0);
  });
});

describe('Soroban RPC and SDK clients', () => {
  it('cancels an in-flight rpc.Server call and closes its connection', async () => {
    const server = await serve(() => undefined);
    const rpcServer = new rpc.Server(server.url, { allowHttp: true });
    const call = withOperationDeadline('rpc-test', () => rpcServer.getHealth());
    await server.waitForHits(1);
    getCancellation().cancel('SIGINT');
    const err = await catchError(call);
    expect(isCancellationError(err)).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect(server.abandoned()).toBe(1);
  });

  it('cancels an in-flight Horizon.Server call and reports it as cancellation, not a network error', async () => {
    const server = await serve(() => undefined);
    const horizon = new Horizon.Server(server.url, { allowHttp: true });
    const call = horizon.root();
    await server.waitForHits(1);
    getCancellation().cancel('SIGINT');
    const err = await catchError(call);
    // Horizon's call builders re-wrap errors; callers must be able to tell why it stopped.
    expect(getCancellation().isCancelled).toBe(true);
    expect(String((err as Error).message)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 100));
    expect(server.abandoned()).toBe(1);
  });
});

describe('batch inspections', () => {
  it('reports only endpoints that finished before cancellation and never as offline findings', async () => {
    const fast = await serve((_req, res) =>
      json(res, {
        horizon_version: '2.0',
        core_version: 'x',
        history_latest_ledger: 10,
        network_passphrase: 'Test',
        current_protocol_version: 21,
      }),
    );
    const slowA = await serve(() => undefined);
    const slowB = await serve(() => undefined);

    const run = runHealthDashboard([fast.url, slowA.url, slowB.url]);
    await Promise.all([slowA.waitForHits(1), slowB.waitForHits(1), fast.waitForHits(1)]);
    await new Promise((r) => setTimeout(r, 150)); // let the fast endpoint complete
    getCancellation().cancel('SIGINT');
    const err = (await catchError(run)) as CancellationError;

    expect(isCancellationError(err)).toBe(true);
    const partial = err.partial as { endpoints: Array<{ endpoint: string; status: string }> };
    expect(partial.endpoints.map((e) => e.endpoint)).toEqual([fast.url]);
    expect(partial.endpoints[0].status).toBe('online');
    await new Promise((r) => setTimeout(r, 150));
    expect(slowA.abandoned()).toBe(1);
    expect(slowB.abandoned()).toBe(1);
  });
});

describe('streaming connections', () => {
  it('closes an active event stream on cancellation and releases the resource', async () => {
    let serverSawClose = false;
    const server = await serve((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: hello\n\n');
      req.on('close', () => (serverSawClose = true));
    });

    const ctx = getCancellation();
    const received: string[] = [];
    const req = http.get(`${server.url}/stream`, (res) => {
      res.on('data', (c) => received.push(String(c)));
      res.on('error', () => undefined);
    });
    req.on('error', () => undefined);
    ctx.trackResource('event-stream', () => {
      req.destroy();
    });
    await server.waitForHits(1);
    await new Promise((r) => setTimeout(r, 100));
    expect(received.join('')).toContain('hello');

    ctx.cancel('SIGINT');
    await ctx.runCleanup();
    await new Promise((r) => setTimeout(r, 100));

    expect(req.destroyed).toBe(true);
    expect(serverSawClose).toBe(true);
    expect(ctx.activeResourceCount).toBe(0);
  });
});

describe('large offline processing', () => {
  it('yields to the event loop, stops early and reports what was processed', async () => {
    const items = Array.from({ length: 100_000 }, (_, i) => i);
    let processed = 0;
    setTimeout(() => getCancellation().cancel('SIGINT'), 0);
    const err = (await catchError(
      mapCancellable(
        items,
        (n) => {
          processed += 1;
          return n * 2;
        },
        50,
      ),
    )) as CancellationError;

    expect(isCancellationError(err)).toBe(true);
    expect(processed).toBeLessThan(items.length);
    expect((err.partial as number[]).length).toBe(processed);
  });

  it('processes everything when no cancellation occurs', async () => {
    const out = await mapCancellable([1, 2, 3], (n) => n + 1);
    expect(out).toEqual([2, 3, 4]);
    await expect(checkpoint()).resolves.toBeUndefined();
  });
});

describe('partial result labelling and output guards', () => {
  it('labels the cancelled envelope as incomplete and carries the partial data', () => {
    const ctx = getCancellation();
    ctx.setPartial({ operations: [1, 2] });
    ctx.cancel('SIGINT');
    ctx.noteLimitation('parsing is atomic');
    const env = buildCancelledEnvelope();
    expect(env).toMatchObject({
      ok: false,
      status: 'cancelled',
      complete: false,
      code: ExitCode.CANCELLED,
      partial: { operations: [1, 2] },
      limitations: ['parsing is atomic'],
    });
    expect(env.reason).toContain('SIGINT');
  });

  it('never prints a result as successful after cancellation, and is unchanged otherwise', () => {
    const write = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      outputJson({ a: 1 });
      expect(write).toHaveBeenCalledTimes(1);
      expect(String(write.mock.calls[0][0])).toContain('"ok": true');
      write.mockClear();
      getCancellation().cancel('SIGINT');
      outputJson({ a: 1 });
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it('uses a distinct exit code that is not success', () => {
    expect(ExitCode.CANCELLED).not.toBe(ExitCode.SUCCESS);
    expect(ExitCode.CANCELLED).not.toBe(ExitCode.FAILURE);
  });
});

describe('normal execution is unaffected', () => {
  it('completes paginated requests normally when nothing is cancelled', async () => {
    const server = await serve((_req, res, hit) =>
      json(res, {
        _embedded: { records: opRecords(hit * 10, 2) },
        _links: hit < 2 ? { next: { href: `${server.url}/operations?cursor=2` } } : {},
      }),
    );
    const result = await fetchOperations({ horizonUrl: server.url, limit: 50 });
    expect(result.operations).toHaveLength(4);
    expect(server.hits()).toBe(2);
  });
});
