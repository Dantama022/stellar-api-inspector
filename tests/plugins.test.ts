import fs from 'fs';
import os from 'os';
import path from 'path';
import { Command } from 'commander';
import { satisfies } from '../src/plugins/semver';
import { checkCompatibility, readManifest, validateManifest } from '../src/plugins/manifest';
import { installPlugin, readRegistry, removePlugin } from '../src/plugins/registry';
import { loadPlugins } from '../src/plugins/loader';
import { normalizeResult, PluginExecutionError, runPluginCommand } from '../src/plugins/runner';
import { createServices } from '../src/plugins/services';
import { setupPlugins } from '../src/plugins/cli';
import type { PluginConfig, PluginManifest } from '../src/plugins/types';

const config: PluginConfig = {
  horizonUrl: 'https://h.test',
  rpcUrl: 'https://r.test',
  json: false,
};
let tmp: string;
let registryPath: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sai-plugins-'));
  registryPath = path.join(tmp, 'registry', 'plugins.json');
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function baseManifest(over: Partial<PluginManifest> = {}): PluginManifest {
  return {
    id: 'demo',
    name: 'Demo',
    version: '1.0.0',
    description: 'demo plugin',
    entry: 'index.js',
    commands: ['demo-cmd'],
    compatibility: { pluginApi: 1, inspector: '>=1.0.0 <2.0.0' },
    ...over,
  };
}

const GOOD_ENTRY = `module.exports = { commands: [{ name: 'demo-cmd', description: 'd',
  run: async (ctx) => ({ status: 'pass', summary: 'ok ' + ctx.plugin.id, data: { h: ctx.services.horizon() ? 1 : 0 } }) }] };`;

function writePlugin(
  name: string,
  manifest: Partial<PluginManifest> = {},
  entry: string | null = GOOD_ENTRY,
): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const m = baseManifest({ id: name, ...manifest });
  fs.writeFileSync(path.join(dir, 'stellar-plugin.json'), JSON.stringify(m));
  if (entry !== null) fs.writeFileSync(path.join(dir, m.entry), entry);
  return path.join(dir, 'stellar-plugin.json');
}

const entriesFor = (...paths: string[]) =>
  paths.map((p) => ({
    id: JSON.parse(fs.readFileSync(p, 'utf8')).id as string,
    manifestPath: p,
    installedAt: '',
  }));

describe('semver', () => {
  it.each([
    ['1.0.0', '>=1.0.0 <2.0.0', true],
    ['2.0.0', '>=1.0.0 <2.0.0', false],
    ['1.4.2', '^1.2.0', true],
    ['0.3.0', '^0.2.0', false],
    ['1.2.9', '~1.2.0', true],
    ['1.3.0', '~1.2.0', false],
    ['1.9.0', '1.x', true],
    ['3.0.0', '*', true],
  ])('%s satisfies %s -> %s', (v, r, expected) => {
    expect(satisfies(v, r)).toBe(expected);
  });
});

describe('manifest validation', () => {
  it('accepts a valid manifest', () => {
    expect(validateManifest(baseManifest()).ok).toBe(true);
  });

  it('reports every invalid field', () => {
    const r = validateManifest({
      id: 'Bad ID',
      name: '',
      version: '1',
      entry: '/abs/path.js',
      commands: [],
      compatibility: { pluginApi: 0, inspector: 'nonsense' },
    });
    expect(r.ok).toBe(false);
    const text = r.errors.join('\n');
    expect(text).toMatch(/"id"/);
    expect(text).toMatch(/"name"/);
    expect(text).toMatch(/"version"/);
    expect(text).toMatch(/"description"/);
    expect(text).toMatch(/"entry"/);
    expect(text).toMatch(/"commands"/);
    expect(text).toMatch(/pluginApi/);
    expect(text).toMatch(/inspector/);
  });

  it('rejects non-objects and invalid JSON files', () => {
    expect(validateManifest(null).ok).toBe(false);
    const p = path.join(tmp, 'bad.json');
    fs.writeFileSync(p, '{nope');
    expect(readManifest(p).errors[0]).toMatch(/not valid JSON/);
    expect(readManifest(path.join(tmp, 'missing.json')).ok).toBe(false);
  });

  it('rejects duplicate command declarations', () => {
    expect(validateManifest(baseManifest({ commands: ['a', 'a'] })).errors.join()).toMatch(
      /more than once/,
    );
  });
});

describe('compatibility', () => {
  it('accepts compatible plugins', () => {
    expect(checkCompatibility(baseManifest(), '1.2.0')).toEqual([]);
  });

  it('rejects an incompatible plugin API major with advice', () => {
    const errs = checkCompatibility(
      baseManifest({ compatibility: { pluginApi: 2, inspector: '*' } }),
    );
    expect(errs[0]).toMatch(/Plugin API v2/);
    expect(errs[0]).toMatch(/Upgrade/);
  });

  it('rejects an unsupported inspector version', () => {
    const errs = checkCompatibility(
      baseManifest({ compatibility: { pluginApi: 1, inspector: '>=3.0.0' } }),
    );
    expect(errs[0]).toMatch(/requires stellar-api-inspector >=3.0.0/);
  });
});

describe('loading', () => {
  it('loads a valid plugin', async () => {
    const m = writePlugin('good');
    const state = await loadPlugins({ entries: entriesFor(m), reservedCommands: [], config });
    expect(state.failures).toEqual([]);
    expect(state.loaded.map((l) => l.manifest.id)).toEqual(['good']);
  });

  it('fails on missing entry point without throwing', async () => {
    const m = writePlugin('noentry', {}, null);
    const state = await loadPlugins({ entries: entriesFor(m), reservedCommands: [], config });
    expect(state.loaded).toHaveLength(0);
    expect(state.failures[0]).toMatchObject({ stage: 'entry' });
    expect(state.failures[0].message).toMatch(/not found/);
  });

  it('rejects entry paths that escape the plugin directory', async () => {
    fs.writeFileSync(path.join(tmp, 'outside.js'), GOOD_ENTRY);
    const m = writePlugin('escape', { entry: '../outside.js' }, null);
    const state = await loadPlugins({ entries: entriesFor(m), reservedCommands: [], config });
    expect(state.failures[0].message).toMatch(/escapes/);
  });

  it('records invalid metadata and incompatibility as failures', async () => {
    const bad = writePlugin('badmeta', { version: 'x' as string });
    const old = writePlugin('oldapi', { compatibility: { pluginApi: 9, inspector: '*' } });
    const state = await loadPlugins({
      entries: entriesFor(bad, old),
      reservedCommands: [],
      config,
    });
    expect(state.failures.map((f) => f.stage)).toEqual(['manifest', 'compatibility']);
  });

  it('detects duplicate plugin ids and conflicting commands', async () => {
    const a = writePlugin(
      'alpha',
      { commands: ['shared'] },
      GOOD_ENTRY.replace('demo-cmd', 'shared'),
    );
    const b = writePlugin(
      'beta',
      { commands: ['shared'] },
      GOOD_ENTRY.replace('demo-cmd', 'shared'),
    );
    const core = writePlugin(
      'gamma',
      { commands: ['horizon'] },
      GOOD_ENTRY.replace('demo-cmd', 'horizon'),
    );
    const state = await loadPlugins({
      entries: [...entriesFor(a, b, core), ...entriesFor(a)],
      reservedCommands: ['horizon'],
      config,
    });
    expect(state.loaded.map((l) => l.manifest.id)).toEqual(['alpha']);
    const msgs = state.failures.map((f) => f.message).join('\n');
    expect(msgs).toMatch(/"shared" is already provided by plugin "alpha"/);
    expect(msgs).toMatch(/"horizon" is already provided by a core command/);
    expect(msgs).toMatch(/Duplicate plugin id "alpha"/);
  });

  it('rejects plugins whose registered commands differ from the manifest', async () => {
    const m = writePlugin('mismatch', { commands: ['declared'] });
    const state = await loadPlugins({ entries: entriesFor(m), reservedCommands: [], config });
    expect(state.failures[0].message).toMatch(/do not match the manifest/);
  });

  it('isolates entry-point and init failures', async () => {
    const thrower = writePlugin('thrower', {}, `throw new Error('boom at load');`);
    const badInit = writePlugin(
      'badinit',
      {},
      GOOD_ENTRY.replace('commands:', "init() { throw new Error('init boom'); }, commands:"),
    );
    const good = writePlugin('fine');
    const state = await loadPlugins({
      entries: entriesFor(thrower, badInit, good),
      reservedCommands: [],
      config,
    });
    expect(state.loaded.map((l) => l.manifest.id)).toEqual(['fine']);
    expect(state.failures[0].message).toMatch(/boom at load/);
    expect(state.failures[1]).toMatchObject({ stage: 'init' });
    expect(state.failures[1].message).toMatch(/init boom/);
  });

  it('times out hanging initialization', async () => {
    const m = writePlugin(
      'hang',
      {},
      GOOD_ENTRY.replace('commands:', 'init: () => new Promise(() => {}), commands:'),
    );
    const state = await loadPlugins({
      entries: entriesFor(m),
      reservedCommands: [],
      config,
      initTimeoutMs: 20,
    });
    expect(state.failures[0].message).toMatch(/timed out/);
  });

  it('never executes files that are not registered', async () => {
    const marker = path.join(tmp, 'executed.marker').replace(/\\/g, '/');
    const entry = `require('fs').writeFileSync('${marker}', 'x'); ${GOOD_ENTRY}`;
    const m = writePlugin('sneaky', {}, entry);

    // Not registered: loading an empty registry must not touch it.
    await loadPlugins({ entries: [], reservedCommands: [], config });
    expect(fs.existsSync(marker)).toBe(false);

    // Installing only reads the manifest; it still does not run the code.
    installPlugin(registryPath, m, []);
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe('registry: install, list, remove', () => {
  it('installs, lists and removes plugins', () => {
    const m = writePlugin('one');
    const entry = installPlugin(registryPath, m, ['horizon']);
    expect(entry.id).toBe('one');
    expect(readRegistry(registryPath).map((e) => e.id)).toEqual(['one']);
    removePlugin(registryPath, 'one');
    expect(readRegistry(registryPath)).toEqual([]);
    expect(fs.existsSync(m)).toBe(true); // files untouched
    expect(() => removePlugin(registryPath, 'one')).toThrow(/No installed plugin/);
  });

  it('rejects duplicate ids, command conflicts, incompatible and invalid plugins', () => {
    installPlugin(registryPath, writePlugin('one', { commands: ['cmd-a'] }), []);
    expect(() =>
      installPlugin(registryPath, writePlugin('two', { commands: ['cmd-a'] }), []),
    ).toThrow(/plugin "one"/);
    expect(() =>
      installPlugin(registryPath, writePlugin('one', { commands: ['cmd-a'] }), []),
    ).toThrow(/already installed/);
    expect(() =>
      installPlugin(registryPath, writePlugin('three', { commands: ['horizon'] }), ['horizon']),
    ).toThrow(/core command/);
    expect(() =>
      installPlugin(
        registryPath,
        writePlugin('four', { compatibility: { pluginApi: 5, inspector: '*' } }),
        [],
      ),
    ).toThrow(/Incompatible/);
    expect(() => installPlugin(registryPath, writePlugin('five', {}, null), [])).toThrow(
      /not found/,
    );
    expect(() => installPlugin(registryPath, path.join(tmp, 'nope.json'), [])).toThrow(/Invalid/);
  });

  it('reports a corrupt registry clearly', () => {
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    fs.writeFileSync(registryPath, '{garbage');
    expect(() => readRegistry(registryPath)).toThrow(/unreadable/);
  });
});

describe('execution', () => {
  async function loadOne(entry: string) {
    const m = writePlugin('runner', {}, entry);
    const state = await loadPlugins({ entries: entriesFor(m), reservedCommands: [], config });
    expect(state.failures).toEqual([]);
    const plugin = state.loaded[0];
    return { plugin, command: plugin.plugin.commands[0] };
  }

  it('runs a command with shared services and a standard result', async () => {
    const { plugin, command } = await loadOne(GOOD_ENTRY);
    const horizon = {} as never;
    const horizonFactory = jest.fn(() => horizon);
    const result = await runPluginCommand({
      plugin,
      command,
      args: {},
      options: {},
      config,
      factories: { horizon: horizonFactory, sorobanRpc: jest.fn() },
    });
    expect(result).toMatchObject({ status: 'pass', summary: 'ok runner', data: { h: 1 } });
    expect(horizonFactory).toHaveBeenCalledWith('https://h.test');
  });

  it('pools clients so connections are created once', () => {
    const factory = jest.fn(() => ({}) as never);
    const services = createServices(config, { horizon: factory, sorobanRpc: factory });
    expect(services.horizon()).toBe(services.horizon());
    expect(services.sorobanRpc()).toBe(services.sorobanRpc());
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('reports runtime failures as errors, never as results', async () => {
    const { plugin, command } = await loadOne(
      `module.exports = { commands: [{ name: 'demo-cmd', description: 'd', run: async () => { throw new Error('kaboom'); } }] };`,
    );
    await expect(
      runPluginCommand({ plugin, command, args: {}, options: {}, config }),
    ).rejects.toThrow(PluginExecutionError);
    await expect(
      runPluginCommand({ plugin, command, args: {}, options: {}, config }),
    ).rejects.toThrow(/kaboom/);
  });

  it('rejects malformed results', async () => {
    expect(() => normalizeResult(undefined)).toThrow();
    expect(() => normalizeResult({ status: 'great', summary: 'x' })).toThrow(/status/);
    expect(() => normalizeResult({ status: 'pass' })).toThrow(/summary/);
    expect(() => normalizeResult({ status: 'pass', summary: 's', findings: [{}] })).toThrow(
      /finding/,
    );
  });

  it('enforces timeouts and supports cancellation', async () => {
    const { plugin, command } = await loadOne(
      `module.exports = { commands: [{ name: 'demo-cmd', description: 'd', run: () => new Promise(() => {}) }] };`,
    );
    await expect(
      runPluginCommand({ plugin, command, args: {}, options: {}, config, timeoutMs: 20 }),
    ).rejects.toThrow(/timed out/);

    const controller = new AbortController();
    const p = runPluginCommand({
      plugin,
      command,
      args: {},
      options: {},
      config,
      signal: controller.signal,
    });
    controller.abort();
    await expect(p).rejects.toThrow(/cancelled/);
  });
});

describe('CLI integration', () => {
  function makeProgram() {
    const program = new Command();
    program.exitOverride();
    program.command('horizon').action(() => undefined);
    return program;
  }

  it('registers custom commands and executes them', async () => {
    const m = writePlugin('cli-ok', { commands: ['demo-cmd'] });
    installPlugin(registryPath, m, ['horizon']);
    const program = makeProgram();
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const state = await setupPlugins(program, { registryPath });
    expect(program.commands.map((c) => c.name())).toEqual(
      expect.arrayContaining(['horizon', 'demo-cmd', 'plugin']),
    );
    await program.parseAsync(['node', 'x', 'demo-cmd']);
    expect(log.mock.calls.join('\n')).toMatch(/ok cli-ok/);
    expect(state.failures).toEqual([]);
    log.mockRestore();
  });

  it('keeps core commands usable when a plugin fails to load', async () => {
    const m = writePlugin('cli-bad', {}, `throw new Error('nope');`);
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    fs.writeFileSync(registryPath, JSON.stringify({ version: 1, plugins: entriesFor(m) }));
    const program = makeProgram();
    const warn = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const state = await setupPlugins(program, { registryPath });
    expect(state.failures).toHaveLength(1);
    expect(program.commands.map((c) => c.name())).toEqual(
      expect.arrayContaining(['horizon', 'plugin']),
    );
    expect(program.commands.map((c) => c.name())).not.toContain('demo-cmd');
    warn.mockRestore();
  });

  it('survives a corrupt registry', async () => {
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    fs.writeFileSync(registryPath, 'not json');
    const program = makeProgram();
    const warn = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const state = await setupPlugins(program, { registryPath });
    expect(state.failures[0].stage).toBe('registry');
    expect(program.commands.map((c) => c.name())).toContain('horizon');
    warn.mockRestore();
  });

  it('sets a failing exit code when a plugin command throws', async () => {
    const m = writePlugin(
      'cli-throw',
      {},
      `module.exports = { commands: [{ name: 'demo-cmd', description: 'd', run: async () => { throw new Error('bad'); } }] };`,
    );
    installPlugin(registryPath, m, ['horizon']);
    const program = makeProgram();
    const err = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await setupPlugins(program, { registryPath });
    const prev = process.exitCode;
    await program.parseAsync(['node', 'x', 'demo-cmd']);
    expect(process.exitCode).toBe(1);
    process.exitCode = prev;
    err.mockRestore();
  });

  it('lists and removes plugins via the plugin command', async () => {
    installPlugin(registryPath, writePlugin('listed'), ['horizon']);
    const program = makeProgram();
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await setupPlugins(program, { registryPath });
    await program.parseAsync(['node', 'x', 'plugin', 'list']);
    expect(log.mock.calls.join('\n')).toMatch(/listed/);
    const out = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await program.parseAsync(['node', 'x', 'plugin', 'remove', 'listed']);
    expect(readRegistry(registryPath)).toEqual([]);
    out.mockRestore();
    log.mockRestore();
  });
});

describe('bundled example plugin', () => {
  it('loads and runs against a fake Horizon client', async () => {
    const manifest = path.resolve(__dirname, '../examples/plugins/ledger-lag/stellar-plugin.json');
    const state = await loadPlugins({
      entries: [{ id: 'ledger-lag', manifestPath: manifest, installedAt: '' }],
      reservedCommands: [],
      config,
    });
    expect(state.failures).toEqual([]);
    const horizon = {
      ledgers: () => ({
        order: () => ({
          limit: () => ({
            call: async () => ({
              records: [{ sequence: 42, closed_at: new Date(Date.now() - 5000).toISOString() }],
            }),
          }),
        }),
      }),
    } as never;
    const loaded = state.loaded[0];
    const result = await runPluginCommand({
      plugin: loaded,
      command: loaded.plugin.commands[0],
      args: {},
      options: { maxAge: '30' },
      config,
      factories: { horizon: () => horizon, sorobanRpc: jest.fn() },
    });
    expect(result.status).toBe('pass');
    expect(result.summary).toMatch(/ledger 42/i);
  });
});
