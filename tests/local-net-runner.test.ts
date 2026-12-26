import http from 'http';
import net, { AddressInfo } from 'net';
import { Horizon, Networks } from '@stellar/stellar-sdk';
import { formatRunReport } from '../src/output/local-net-report';
import { LocalNetConfig, resolveConfig } from '../src/services/local-net/config';
import { installNetworkGuard } from '../src/services/local-net/guard';
import { checkServices, waitForServices } from '../src/services/local-net/probe';
import { EXIT_CODES, runIntegrationTests, selectScenarios } from '../src/services/local-net/runner';
import { deriveAccount, Scenario } from '../src/services/local-net/scenarios';

const PASSPHRASE = 'Unit Test Network';

/** Minimal stand-in for the services behind a Quickstart container. */
class FakeStack {
  passphrase = PASSPHRASE;
  down = new Set<string>();
  requests: string[] = [];
  private server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    this.requests.push(url);
    const service = ['rpc', 'friendbot', 'core'].find((s) => url.startsWith(`/${s}`)) ?? 'horizon';
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      if (this.down.has(service)) return void res.writeHead(502).end('Bad Gateway');
      if (url === '/redirect') {
        return void res.writeHead(302, { location: 'http://horizon.stellar.org/' }).end();
      }
      const [status, body] = this.respond(service, raw);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });

  private respond(service: string, raw: string): [number, unknown] {
    if (service === 'friendbot') return [400, { title: 'Bad Request' }];
    if (service === 'core') {
      const ledger = { num: 9, hash: 'aa' };
      return [200, { info: { state: 'Synced!', network: this.passphrase, build: 'v1', ledger } }];
    }
    if (service === 'rpc') {
      const results: Record<string, unknown> = {
        getHealth: { status: 'healthy' },
        getNetwork: { passphrase: this.passphrase, protocolVersion: 30 },
      };
      const result = results[JSON.parse(raw).method];
      return [200, result ? { result } : { error: { code: -32601, message: 'unknown method' } }];
    }
    return [
      200,
      {
        network_passphrase: this.passphrase,
        history_latest_ledger: 9,
        history_elder_ledger: 1,
      },
    ];
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.server.close();
    this.server.closeAllConnections();
  }
}

let stack: FakeStack;
let base: string;
let config: LocalNetConfig;

beforeEach(async () => {
  stack = new FakeStack();
  base = await stack.start();
  config = resolveConfig({
    networkPassphrase: PASSPHRASE,
    endpoints: {
      horizon: base,
      rpc: `${base}/rpc`,
      friendbot: `${base}/friendbot`,
      core: `${base}/core`,
    },
    timeouts: { requestMs: 1_000, scenarioMs: 300, startupMs: 200 },
  });
});

afterEach(() => stack.stop());

function scenario(id: string, run: Scenario['run'], requires: Scenario['requires'] = ['horizon']) {
  return { id, title: id, requires, run };
}

const passing = scenario('passing', (ctx) => ctx.step('horizon', 'noop', async () => undefined));

describe('service checks', () => {
  it('reports version and identity of available services', async () => {
    const services = await checkServices(config);
    expect(services.map((s) => [s.service, s.state])).toEqual([
      ['core', 'available'],
      ['horizon', 'available'],
      ['rpc', 'available'],
      ['friendbot', 'available'],
    ]);
  });

  it.each(['core', 'horizon', 'rpc', 'friendbot'])(
    'reports only %s as unavailable, with guidance',
    async (service) => {
      stack.down.add(service);
      const bad = (await checkServices(config)).filter((s) => s.state !== 'available');
      expect(bad).toHaveLength(1);
      expect(bad[0]).toMatchObject({
        service,
        state: 'unavailable',
        detail: expect.stringContaining('502'),
        guidance: expect.stringContaining('local-net up'),
      });
    },
  );

  it('gives up waiting after the startup timeout', async () => {
    stack.down.add('rpc');
    expect((await waitForServices(config, undefined, 20)).ready).toBe(false);
    stack.down.clear();
    expect((await waitForServices(config, undefined, 20)).ready).toBe(true);
  });
});

describe('integration runner', () => {
  it('passes the configured network and reproducible accounts to scenarios', async () => {
    const seen: string[] = [];
    const probe = scenario('probe', async (ctx) => {
      seen.push(ctx.config.networkPassphrase, ctx.account('a').publicKey());
    });
    const report = await runIntegrationTests(config, { seed: 'x', scenarios: [probe] });
    expect(report).toMatchObject({ target: 'local-network', outcome: 'passed', seed: 'x' });
    expect(seen).toEqual([PASSPHRASE, deriveAccount('x', 'probe', 'a').publicKey()]);
  });

  it('isolates accounts between seeds, scenarios and roles', () => {
    const keys = [
      deriveAccount('1', 's', 'a'),
      deriveAccount('2', 's', 'a'),
      deriveAccount('1', 't', 'a'),
      deriveAccount('1', 's', 'b'),
    ].map((k) => k.publicKey());
    expect(new Set(keys).size).toBe(4);
  });

  it('identifies the service, scenario and step of a failure and continues', async () => {
    const failing = scenario('failing', async (ctx) => {
      await ctx.step('horizon', 'first', async () => 1);
      await ctx.step('rpc', 'second', async () => {
        throw new Error('one is not two');
      });
    });
    const report = await runIntegrationTests(config, { scenarios: [failing, passing] });
    expect(report.outcome).toBe('failed');
    expect(report.summary).toMatchObject({ passed: 1, failed: 1 });
    expect(report.scenarios[0]).toMatchObject({
      id: 'failing',
      failure: { service: 'rpc', step: 'second', message: 'one is not two' },
      steps: [{ status: 'passed' }, { status: 'failed' }],
    });
    const text = formatRunReport(report);
    expect(text).toContain('service: rpc');
    expect(text).toContain('not public network diagnostics');
  });

  it('separates missing dependencies from failures', async () => {
    stack.down.add('rpc');
    const needsRpc = scenario('needs-rpc', async () => undefined, ['horizon', 'rpc']);
    const report = await runIntegrationTests(config, { scenarios: [needsRpc, passing] });
    expect(report.outcome).toBe('missing-dependencies');
    expect(report.scenarios[0]).toMatchObject({ status: 'blocked', blockedBy: ['rpc'] });
    expect(report.scenarios[1].status).toBe('passed');
  });

  it('runs nothing when an endpoint serves a public network', async () => {
    stack.passphrase = Networks.PUBLIC;
    const run = jest.fn();
    const report = await runIntegrationTests(config, { scenarios: [scenario('tx', run)] });
    expect(run).not.toHaveBeenCalled();
    expect(report.outcome).toBe('wrong-network');
    expect(report.services[0].detail).toContain('Public Network');
  });

  it('fails a scenario that exceeds its time limit', async () => {
    const hanging = scenario('hanging', (ctx) =>
      ctx.step('rpc', 'hang', () => new Promise<void>(() => undefined)),
    );
    const report = await runIntegrationTests(config, { scenarios: [hanging] });
    expect(report.scenarios[0].failure).toEqual({
      service: 'rpc',
      step: 'hang',
      message: 'timed out after 300 ms',
    });
  });

  it('reports interrupted runs as incomplete', async () => {
    const controller = new AbortController();
    const interrupted = scenario('interrupted', (ctx) =>
      ctx.step('horizon', 'hang', () => {
        controller.abort();
        return new Promise<void>(() => undefined);
      }),
    );
    const report = await runIntegrationTests(config, {
      signal: controller.signal,
      scenarios: [passing, interrupted, passing],
    });
    expect(report.outcome).toBe('incomplete');
    expect(report.scenarios.map((s) => s.status)).toEqual(['passed', 'incomplete', 'incomplete']);
  });

  it('rejects unknown scenario ids and uses distinct exit codes', () => {
    expect(() => selectScenarios(['nope'])).toThrow(/Unknown scenario: nope/);
    expect(selectScenarios(['ledger-retrieval'])).toHaveLength(1);
    expect(new Set(Object.values(EXIT_CODES)).size).toBe(5);
  });
});

describe('network guard', () => {
  it('fails the run if a scenario tries to reach a public endpoint', async () => {
    const leaky = scenario('leaky', async () => {
      // Swallowing the error, as several inspectors do, must not hide the attempt.
      await fetch('https://horizon.stellar.org/').catch(() => undefined);
      await fetch(`${base}/redirect`).catch(() => undefined);
      await new Horizon.Server('https://horizon-testnet.stellar.org')
        .loadAccount(deriveAccount('1', 'a', 'b').publicKey())
        .catch(() => undefined);
    });
    const report = await runIntegrationTests(config, {
      scenarios: [leaky],
    });
    expect(report.outcome).toBe('failed');
    expect(report.blockedConnections).toEqual([
      'horizon.stellar.org:443',
      'horizon.stellar.org:80',
      'horizon-testnet.stellar.org:443',
    ]);
  });

  it('allows only the exact host and port, and is removed afterwards', async () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = net.Socket.prototype.connect;
    const other = new FakeStack();
    const otherBase = await other.start();
    const guard = installNetworkGuard([base]);
    try {
      expect((await fetch(base)).status).toBe(200);
      await expect(fetch(otherBase)).rejects.toThrow();
      expect(other.requests).toEqual([]);
      expect(guard.blocked).toEqual([new URL(otherBase).host]);
    } finally {
      guard.uninstall();
      other.stop();
    }
    expect(net.Socket.prototype.connect).toBe(original);
  });
});
