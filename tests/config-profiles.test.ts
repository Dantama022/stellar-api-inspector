import { execFile } from 'child_process';
import { Command } from 'commander';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { applyConfigProfile } from '../src/cli/runtime';
import {
  ActiveProfile,
  PROFILE_TEMPLATES,
  ProfileStore,
  resolveActiveProfile,
  validateProfile,
} from '../src/services/config-profiles';

const SEED = `S${'A'.repeat(55)}`;

describe('configuration profiles', () => {
  let directory: string;
  let store: ProfileStore;
  beforeEach(() => {
    directory = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'profiles-')), 'config');
    store = new ProfileStore(directory);
  });
  afterEach(() => fs.rmSync(path.dirname(directory), { recursive: true, force: true }));

  it('creates, updates, selects and deletes profiles', () => {
    expect(store.read()).toEqual({ version: 1, selected: null, profiles: {} });
    store.create('test', PROFILE_TEMPLATES.testnet);
    store.create('main', PROFILE_TEMPLATES.mainnet);
    store.create('dev', PROFILE_TEMPLATES.local);
    expect(Object.keys(store.read().profiles)).toEqual(['test', 'main', 'dev']);
    // Creating a profile never selects it.
    expect(store.read().selected).toBeNull();

    store.select('test');
    const updated = store.update('test', { failOn: 'error' }, ['rpcUrl']);
    expect(updated).toEqual({
      horizonUrl: PROFILE_TEMPLATES.testnet.horizonUrl,
      networkPassphrase: PROFILE_TEMPLATES.testnet.networkPassphrase,
      failOn: 'error',
    });

    expect(store.delete('main')).toBe(false);
    expect(store.read().selected).toBe('test');
    expect(store.get('dev')).toEqual(PROFILE_TEMPLATES.local);
    expect(store.delete('test')).toBe(true);
    expect(store.read().selected).toBeNull();
  });

  it('has valid templates', () => {
    for (const template of Object.values(PROFILE_TEMPLATES)) {
      expect(() => validateProfile(template)).not.toThrow();
    }
  });

  it('rejects missing, duplicate and invalid names', () => {
    store.create('dev', PROFILE_TEMPLATES.local);
    expect(() => store.create('dev', PROFILE_TEMPLATES.testnet)).toThrow(/already exists/);
    expect(store.get('dev')).toEqual(PROFILE_TEMPLATES.local);
    expect(() => store.select('missing')).toThrow(/does not exist\. Available: dev/);
    expect(() => store.update('missing', { failOn: 'never' })).toThrow(/does not exist/);
    expect(() => store.delete('missing')).toThrow(/does not exist/);
    for (const name of ['', '../x', 'a b', 'none', 'constructor']) {
      expect(() => store.create(name, PROFILE_TEMPLATES.local)).toThrow();
    }
    expect(() => store.create('empty', {})).toThrow(/at least one value/);
  });

  it.each([
    ['URL credentials', { horizonUrl: 'https://user:hunter2@host.example' }],
    ['a query string', { rpcUrl: 'https://host.example/?token=hunter2' }],
    ['a key in the path', { rpcUrl: 'https://host.example/v1/hunter2abcdefghijklmnop' }],
    ['a secret seed', { networkPassphrase: SEED }],
    ['an unknown field', { apiKey: 'hunter2' }],
  ])('refuses to store %s and does not repeat it', (_name, profile) => {
    let message = '';
    try {
      store.create('bad', profile as never);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('hunter2');
    expect(message).not.toContain(SEED);
    expect(fs.existsSync(store.filePath)).toBe(false);
  });

  it.each([
    [{ horizonUrl: 'ftp://host' }],
    [{ horizonUrl: 'nope' }],
    [{ outputFormat: 'xml' }],
    [{ failOn: 'sometimes' }],
    [{ networkPassphrase: ' ' }],
    [{ rpcUrl: 5 }],
    [[]],
  ])('rejects the invalid profile %j', (profile) => {
    expect(() => validateProfile(profile)).toThrow();
  });

  it.each([
    ['malformed JSON', '{bad', /not valid JSON/],
    ['another schema version', '{"version":2,"profiles":{}}', /unsupported schema version/],
    ['no profiles', '{"version":1}', /"profiles" must be an object/],
    ['a stored secret', `{"version":1,"profiles":{"a":{"secretKey":"hunter2"}}}`, /secretKey/],
  ])('reports a file with %s without changing it', (_name, content, message) => {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(store.filePath, content);
    expect(() => store.read()).toThrow(message);
    expect(() => store.create('x', PROFILE_TEMPLATES.local)).toThrow(message);
    expect(fs.readFileSync(store.filePath, 'utf8')).toBe(content);
    expect(fs.readdirSync(directory)).toEqual(['profiles.json']);
  });

  (process.platform === 'win32' ? it.skip : it)('restricts access to the current user', () => {
    store.create('dev', PROFILE_TEMPLATES.local);
    expect(fs.statSync(directory).mode & 0o777).toBe(0o700);
    expect(fs.statSync(store.filePath).mode & 0o777).toBe(0o600);
  });

  it('keeps every change made by concurrent processes', async () => {
    const script = `
      const { ProfileStore } = require('./src/services/config-profiles');
      const store = new ProfileStore(process.argv[1]);
      for (let i = 0; i < 5; i += 1) store.create(process.argv[2] + i, { failOn: 'never' });`;
    await Promise.all(
      ['a', 'b', 'c'].map((name) =>
        promisify(execFile)(process.execPath, [
          '-r',
          'ts-node/register/transpile-only',
          '-e',
          script,
          directory,
          name,
        ]),
      ),
    );
    expect(Object.keys(store.read().profiles)).toHaveLength(15);
    expect(fs.readdirSync(directory)).toEqual(['profiles.json']);
  }, 60000);

  it('prefers the requested profile and never falls back to another one', () => {
    store.create('one', { failOn: 'error' });
    store.create('two', { failOn: 'never' });
    expect(resolveActiveProfile(undefined, store)).toBeNull();
    store.select('one');
    expect(resolveActiveProfile(undefined, store)).toMatchObject({ name: 'one', source: 'selected' });
    expect(resolveActiveProfile('two', store)).toMatchObject({
      name: 'two',
      source: 'command line',
    });
    expect(store.read().selected).toBe('one');
    expect(resolveActiveProfile('none', store)).toBeNull();
    expect(() => resolveActiveProfile('three', store)).toThrow(/does not exist/);
  });
});

describe('applyConfigProfile', () => {
  const active: ActiveProfile = {
    name: 'p',
    source: 'selected',
    profile: { horizonUrl: 'https://profile', networkPassphrase: 'Profile', outputFormat: 'json' },
  };
  const parse = (...args: string[]) => {
    const command = new Command('x')
      .option('--horizon <url>', '', 'https://default')
      .option('--rpc <url>')
      .option('--network-passphrase <text>')
      .option('--json');
    command.parse(args, { from: 'user' });
    return command;
  };

  it('applies command line, environment, profile and defaults in that order', () => {
    const fromCli = parse('--horizon', 'https://cli');
    applyConfigProfile(fromCli, active, { HORIZON_URL: 'https://env' });
    expect(fromCli.opts().horizon).toBe('https://cli');

    const fromEnvironment = parse();
    applyConfigProfile(fromEnvironment, active, { HORIZON_URL: 'https://env' });
    expect(fromEnvironment.opts().horizon).toBe('https://env');

    const fromProfile = parse();
    expect(applyConfigProfile(fromProfile, active, {})).toEqual([
      'horizonUrl from profile',
      'networkPassphrase from profile',
      'outputFormat from profile',
    ]);
    expect(fromProfile.opts()).toMatchObject({
      horizon: 'https://profile',
      networkPassphrase: 'Profile',
      json: true,
    });

    const fromDefault = parse();
    applyConfigProfile(fromDefault, { ...active, profile: {} }, {});
    expect(fromDefault.opts()).toEqual({ horizon: 'https://default' });
  });

  it('does not enable optional live lookups', () => {
    const command = parse();
    applyConfigProfile(command, { ...active, profile: { rpcUrl: 'https://rpc' } }, {});
    expect(command.opts().rpc).toBeUndefined();
  });
});
