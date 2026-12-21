import { createServer, get, Server } from 'http';
import { AddressInfo } from 'net';
import { performance } from 'perf_hooks';
import { xdr } from '@stellar/stellar-sdk';
import {
  addProfileToJson,
  ExecutionProfile,
  ExecutionProfiler,
  formatExecutionProfile,
} from '../src/utils/execution-profiler';

const symbol = xdr.ScVal.scvSymbol('x').toXDR('base64');
const busyWait = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};

describe('ExecutionProfiler', () => {
  let server: Server;
  let url: string;
  beforeAll(async () => {
    server = createServer((request, response) => {
      setTimeout(() => {
        response.statusCode = request.url?.startsWith('/missing') ? 404 : 200;
        response.end('secret-response');
      }, 30);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  it('records nothing and changes nothing when disabled', () => {
    const profiler = new ExecutionProfiler();
    const { fromXDR } = xdr.ScVal;
    expect(profiler.measure('report-generation', () => 5)).toBe(5);
    expect(profiler.enabled).toBe(false);
    expect(xdr.ScVal.fromXDR).toBe(fromXDR);
    expect(profiler.finish(0)).toMatchObject({ stages: [], externalRequests: [] });
  });

  it('measures stages, including those that throw, and counts nested calls once', () => {
    const profiler = new ExecutionProfiler();
    profiler.start('demo');
    profiler.measure('report-generation', () => {
      profiler.measure('report-generation', () => busyWait(10));
    });
    expect(() =>
      profiler.measure('report-generation', () => {
        throw new Error('failed');
      }),
    ).toThrow('failed');
    const profile = profiler.finish(2);
    expect(profile).toMatchObject({ schemaVersion: 1, command: 'demo', exitCode: 2 });
    expect(profile.stages).toHaveLength(1);
    expect(profile.stages[0].count).toBe(2);
    expect(profile.stages[0].durationMs).toBeGreaterThanOrEqual(9);
    expect(profile.commandMs).toBeGreaterThanOrEqual(profile.stages[0].durationMs);
    expect(profile.totalMs).toBeCloseTo(profile.startupMs + profile.commandMs, 1);
  });

  it('measures XDR decoding and restores the SDK afterwards', () => {
    const profiler = new ExecutionProfiler();
    const { fromXDR } = xdr.ScVal;
    profiler.start('decode');
    for (let i = 0; i < 50; i += 1) xdr.ScVal.fromXDR(symbol, 'base64');
    expect(() => xdr.ScVal.fromXDR('AAAA', 'base64')).toThrow();
    const profile = profiler.finish(0);
    expect(profile.stages).toMatchObject([{ name: 'xdr-decoding', count: 51 }]);
    expect(xdr.ScVal.fromXDR).toBe(fromXDR);
  });

  it('separates overlapping external requests from local time', async () => {
    const profiler = new ExecutionProfiler();
    profiler.start('requests');
    await Promise.all([
      fetch(`${url}/a?token=secret-query`).then((r) => r.text()),
      new Promise((resolve) => {
        get(`${url}/missing`, (response) => response.resume().on('close', resolve));
      }),
    ]);
    busyWait(20);
    await new Promise((resolve) => setImmediate(resolve));
    const profile = profiler.finish(0);
    expect(profile.externalRequests.map((r) => [r.status, r.outcome]).sort()).toEqual([
      [200, 'completed'],
      [404, 'completed'],
    ]);
    expect(profile.externalMs).toBeGreaterThanOrEqual(25);
    expect(profile.localMs).toBeGreaterThanOrEqual(15);
    // Overlapping requests must not be added together.
    const sum = profile.externalRequests.reduce((total, r) => total + r.durationMs, 0);
    expect(profile.externalMs).toBeLessThan(sum);
    expect(profile.externalMs + profile.localMs).toBeCloseTo(profile.commandMs, 1);
    const text = JSON.stringify(profile) + formatExecutionProfile(profile);
    expect(text).not.toContain('secret');
    expect(text).not.toContain('/missing');
  });

  it('records failed requests', async () => {
    const profiler = new ExecutionProfiler();
    profiler.start('offline');
    await expect(fetch('http://127.0.0.1:1/')).rejects.toThrow();
    await new Promise<void>((resolve) => {
      get('http://127.0.0.1:2/').on('error', () => setTimeout(resolve, 10));
    });
    const { externalRequests } = profiler.finish(3);
    expect(externalRequests.length).toBeGreaterThanOrEqual(1);
    expect(externalRequests.every((r) => r.outcome === 'failed' && r.status === null)).toBe(true);
  });

  it('has low overhead', () => {
    const time = (enabled: boolean) => {
      const profiler = new ExecutionProfiler();
      if (enabled) profiler.start('benchmark');
      const startedAt = performance.now();
      for (let i = 0; i < 20000; i += 1) profiler.measure('report-generation', () => i);
      const elapsed = performance.now() - startedAt;
      profiler.finish(0);
      return elapsed / 20000;
    };
    // Average cost per call, with a wide margin for busy machines.
    expect(time(false)).toBeLessThan(0.05);
    expect(time(true)).toBeLessThan(0.1);
  });
});

describe('addProfileToJson', () => {
  const profile = { schemaVersion: 1, command: 'x' } as ExecutionProfile;

  it('adds the profile without changing the original values', () => {
    const output = '{\n  "ok": true,\n  "data": { "big": 12345678901234567890 }\n}\n';
    const result = addProfileToJson(output, profile);
    expect(JSON.parse(result!)).toMatchObject({ ok: true, profile });
    expect(result).toContain('12345678901234567890');
  });

  it('leaves output that is not a JSON object alone', () => {
    for (const output of ['', 'text', '[1]', 'null', '{}{}']) {
      expect(addProfileToJson(output, profile)).toBeNull();
    }
    expect(JSON.parse(addProfileToJson('{}', profile)!)).toEqual({ profile });
  });
});
