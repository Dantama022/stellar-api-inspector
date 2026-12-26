/**
 * End-to-end cancellation: the real CLI runs as a subprocess against a local
 * Horizon stand-in and is interrupted while a request is in flight.
 *
 * Windows cannot deliver SIGINT/SIGTERM to another process gracefully, so
 * interruption is requested over the IPC channel (the same code path the signal
 * handlers use); a real SIGINT test runs on POSIX platforms.
 */
import http from 'http';
import net from 'net';
import path from 'path';
import { ChildProcess, spawn } from 'child_process';
import { IPC_CANCEL_MESSAGE } from '../src/utils/cancellation';
import { ExitCode } from '../src/utils/exit-codes';

jest.setTimeout(180_000);

const cli = path.join(__dirname, '..', 'src', 'cli', 'index.ts');

interface Stub {
  url: string;
  hits: () => number;
  abandoned: () => number;
  waitForHits(n: number): Promise<void>;
  close(): Promise<void>;
}

/** Horizon stand-in: page 1 answers, page 2 hangs (or a custom mode). */
async function startHorizon(mode: 'stall' | 'complete' | 'error'): Promise<Stub> {
  const sockets = new Set<net.Socket>();
  let hits = 0;
  let abandoned = 0;
  const waiters: Array<{ n: number; resolve: () => void }> = [];
  const server = http.createServer((_req, res) => {
    hits += 1;
    res.on('close', () => {
      if (!res.writableFinished) abandoned += 1;
    });
    const records = [1, 2, 3].map((i) => ({
      id: String(hits * 10 + i),
      type: 'payment',
      created_at: '2024-01-01T00:00:00Z',
      transaction_hash: 'abc',
      source_account: 'GAAA',
    }));
    if (mode === 'error') {
      res.writeHead(500);
      res.end('boom');
    } else if (mode === 'complete' || hits === 1) {
      const { port } = server.address() as net.AddressInfo;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          _embedded: { records },
          _links:
            mode === 'stall' || hits < 2
              ? { next: { href: `http://127.0.0.1:${port}/operations?cursor=${hits}` } }
              : {},
        }),
      );
    } // 'stall', hit >= 2: never respond
    waiters.filter((w) => hits >= w.n).forEach((w) => w.resolve());
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    hits: () => hits,
    abandoned: () => abandoned,
    waitForHits: (n) =>
      hits >= n ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ n, resolve })),
    close: () =>
      new Promise<void>((resolve) => {
        sockets.forEach((s) => s.destroy());
        server.close(() => resolve());
      }),
  };
}

interface Run {
  child: ChildProcess;
  result: Promise<{ code: number | null; signal: string | null; stdout: string; stderr: string }>;
}

function runCli(args: string[]): Run {
  const child = spawn(
    process.execPath,
    [require.resolve('ts-node/dist/bin.js'), '--transpile-only', cli, ...args],
    { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, FORCE_COLOR: '0' } },
  );
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (d) => (stdout += d));
  child.stderr?.on('data', (d) => (stderr += d));
  const result = new Promise<{
    code: number | null;
    signal: string | null;
    stdout: string;
    stderr: string;
  }>((resolve) => child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr })));
  return { child, result };
}

const interruptIpc = (child: ChildProcess, times = 1) => {
  for (let i = 0; i < times; i += 1) child.send({ type: IPC_CANCEL_MESSAGE });
};

let stubs: Stub[] = [];
afterEach(async () => {
  await Promise.all(stubs.map((s) => s.close()));
  stubs = [];
});
const horizon = async (mode: Parameters<typeof startHorizon>[0]) => {
  const s = await startHorizon(mode);
  stubs.push(s);
  return s;
};

describe('CLI cancellation (subprocess)', () => {
  it('--json: exits with the cancellation code, labels partial output and survives repeated interrupts', async () => {
    const stub = await horizon('stall');
    const run = runCli(['operations', '--horizon', stub.url, '--limit', '50', '--json']);
    await stub.waitForHits(2); // page 2 is now in flight
    interruptIpc(run.child, 3); // repeated interruption requests
    const out = await run.result;

    expect(out.code).toBe(ExitCode.CANCELLED);
    expect(out.code).not.toBe(0);

    // Exactly one envelope on stdout, never a successful report.
    const envelope = JSON.parse(out.stdout);
    expect(envelope).toMatchObject({
      ok: false,
      status: 'cancelled',
      complete: false,
      code: ExitCode.CANCELLED,
    });
    expect(envelope.reason).toMatch(/IPC/);
    expect(envelope.partial.operations).toHaveLength(3);
    expect(envelope.partial.pagesCompleted).toBe(1);
    expect(out.stdout).not.toContain('"ok": true');

    // Cleanup announced once, in-flight request closed, nothing scheduled afterwards.
    expect(out.stderr.match(/\[CANCELLING\]/g)).toHaveLength(1);
    expect(stub.hits()).toBe(2);
    expect(stub.abandoned()).toBe(1);
  });

  it('text mode: prints a single incomplete notice on stderr and no report', async () => {
    const stub = await horizon('stall');
    const run = runCli(['operations', '--horizon', stub.url, '--limit', '50']);
    await stub.waitForHits(2);
    interruptIpc(run.child);
    const out = await run.result;

    expect(out.code).toBe(ExitCode.CANCELLED);
    expect(out.stdout).not.toMatch(/Operations History/);
    expect(out.stderr).toMatch(/\[CANCELLED\].*INCOMPLETE/);
    expect(out.stderr).toMatch(/operations: 3/);
    expect(out.stderr.match(/\[CANCELLED\]/g)).toHaveLength(1);
    expect(out.stderr).not.toMatch(/\[ERROR\]/);
    expect(stub.hits()).toBe(2);
  });

  (process.platform === 'win32' ? it.skip : it)(
    'a real SIGINT is honoured and repeated SIGINTs do not repeat cleanup',
    async () => {
      const stub = await horizon('stall');
      const run = runCli(['operations', '--horizon', stub.url, '--limit', '50', '--json']);
      await stub.waitForHits(2);
      run.child.kill('SIGINT');
      run.child.kill('SIGINT');
      const out = await run.result;

      expect(out.code).toBe(ExitCode.CANCELLED);
      expect(JSON.parse(out.stdout)).toMatchObject({ status: 'cancelled', complete: false });
      expect(out.stderr.match(/\[CANCELLING\]/g)).toHaveLength(1);
      expect(out.stderr).toContain('SIGINT');
    },
  );

  it('leaves ordinary success and failure behaviour unchanged', async () => {
    const ok = await horizon('complete');
    const bad = await horizon('error');
    const [good, failed] = await Promise.all([
      runCli(['operations', '--horizon', ok.url, '--limit', '5', '--json']).result,
      runCli(['operations', '--horizon', bad.url, '--limit', '5', '--json']).result,
    ]);

    expect(good.code).toBe(ExitCode.SUCCESS);
    const body = JSON.parse(good.stdout);
    expect(body.ok).toBe(true);
    expect(body.data.operations.length).toBeGreaterThan(0);
    expect(good.stdout).not.toContain('cancelled');

    expect(failed.code).toBe(ExitCode.FAILURE);
    expect(JSON.parse(failed.stdout)).toMatchObject({ ok: false, code: 1 });
    expect(failed.stdout).not.toContain('cancelled');
  });
});
