import fs from 'fs';
import path from 'path';
import { Networks } from '@stellar/stellar-sdk';
import {
  DEFAULT_CONFIG,
  loadConfig,
  LocalNetConfigError,
  resolveConfig,
} from '../src/services/local-net/config';
import { horizonServerOptions, isLoopbackHostname } from '../src/utils/urls';

function problems(raw: unknown, env: NodeJS.ProcessEnv = {}): string {
  try {
    resolveConfig(raw, env);
  } catch (err) {
    expect(err).toBeInstanceOf(LocalNetConfigError);
    return (err as LocalNetConfigError).problems.join('\n');
  }
  throw new Error('expected the configuration to be rejected');
}

describe('local-net configuration', () => {
  it('uses the documented defaults, which match the example file', () => {
    const example = path.join(__dirname, '../config/local-net.example.json');
    expect(resolveConfig({})).toEqual(DEFAULT_CONFIG);
    expect(JSON.parse(fs.readFileSync(example, 'utf8'))).toEqual(DEFAULT_CONFIG);
    expect(loadConfig(example, {})).toEqual(DEFAULT_CONFIG);
  });

  it('applies custom endpoints, passphrase and environment overrides', () => {
    const config = resolveConfig(
      { networkPassphrase: 'From file', endpoints: { rpc: 'http://[::1]:9000/rpc/', core: null } },
      {
        LOCAL_STELLAR_NETWORK_PASSPHRASE: 'From env',
        LOCAL_STELLAR_HORIZON_URL: 'http://localhost:9000/',
      },
    );
    expect(config.networkPassphrase).toBe('From env');
    expect(config.endpoints).toEqual({
      horizon: 'http://localhost:9000',
      rpc: 'http://[::1]:9000/rpc',
      friendbot: DEFAULT_CONFIG.endpoints.friendbot,
      core: null,
    });
  });

  it('ignores the variables used for public network diagnostics', () => {
    const env = {
      HORIZON_URL: 'https://horizon.stellar.org',
      SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
      STELLAR_NETWORK_PASSPHRASE: Networks.PUBLIC,
    };
    expect(resolveConfig({}, env)).toEqual(DEFAULT_CONFIG);
  });

  it.each([
    'https://horizon.stellar.org',
    'https://horizon-testnet.stellar.org',
    'http://192.168.1.20:8000',
    'http://127.0.0.1.example.com:8000',
    'http://localhost.example.com',
    'http://0.0.0.0:8000',
  ])('rejects the non-loopback endpoint %s', (horizon) => {
    expect(problems({ endpoints: { horizon } })).toContain('not a loopback address');
  });

  it('rejects a public endpoint supplied through the environment', () => {
    expect(problems({}, { LOCAL_STELLAR_RPC_URL: 'https://mainnet.example.com' })).toContain(
      'endpoints.rpc',
    );
  });

  it.each([Networks.PUBLIC, Networks.TESTNET, Networks.FUTURENET, ` ${Networks.PUBLIC} `])(
    'rejects the public passphrase "%s"',
    (networkPassphrase) => {
      expect(problems({ networkPassphrase })).toContain('must use a private network passphrase');
    },
  );

  it('reports every problem at once', () => {
    const text = problems({
      typo: 1,
      networkPassphrase: '',
      endpoints: {
        horizon: 'nope',
        rpc: 'ftp://localhost',
        core: 5,
        friendbot: 'http://user:pw@localhost',
        horizn: '',
      },
      container: { image: '--privileged' },
      timeouts: { requestMs: -1, scenarioMs: 3e9 },
    });
    for (const expected of [
      'unknown setting "typo"',
      'networkPassphrase must be',
      'endpoints.horizon is not a valid URL',
      'endpoints.rpc must use http',
      'endpoints.core must be a URL',
      'endpoints.friendbot must not contain credentials',
      'unknown setting "endpoints.horizn"',
      'container.image',
      'timeouts.requestMs',
      'timeouts.scenarioMs',
    ]) {
      expect(text).toContain(expected);
    }
  });

  it('reports missing files', () => {
    expect(() => loadConfig('/does/not/exist.json', {})).toThrow(/unable to load/);
    expect(problems([])).toContain('must be a JSON object');
  });
});

describe('loopback URL helpers', () => {
  it('allows plain HTTP for loopback endpoints only', () => {
    expect(horizonServerOptions('http://127.0.0.1:8000')).toEqual({ allowHttp: true });
    expect(horizonServerOptions('http://horizon.stellar.org')).toEqual({ allowHttp: false });
    expect(horizonServerOptions('https://localhost')).toEqual({ allowHttp: false });
    expect(horizonServerOptions('invalid')).toEqual({ allowHttp: false });
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('1270.0.0.1')).toBe(false);
  });
});
