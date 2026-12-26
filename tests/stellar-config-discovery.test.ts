import fs from 'fs';
import os from 'os';
import path from 'path';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import {
  discoverStellarConfigs,
  formatConfigDiscovery,
} from '../src/services/stellar-config-discovery';

const SEED = Keypair.random().secret();
const CORE = [
  `NETWORK_PASSPHRASE="${Networks.TESTNET}"`,
  `NODE_SEED="${SEED} self"`,
  'DATABASE="postgresql://dbname=core password=hunter2"',
  'KNOWN_PEERS=[',
  '"a.org"]',
].join('\n');
const NETWORK = [
  'rpc_url = "https://user:hunter2@rpc.example.com/v1/api-key-123?token=abc"',
  `network_passphrase = "${Networks.PUBLIC}"`,
  'rpc_headers = [["Authorization", "Bearer hunter2"]]',
].join('\n');

describe('configuration discovery', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'config-discovery-'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name: string, content: string): string => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };
  /** An empty project directory keeps the real working directory out of the tests. */
  const emptyDir = (): string => {
    const dir = path.join(root, 'empty');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };

  it('inspects an explicit file', () => {
    const file = write('my-node.cfg', CORE);
    const r = discoverStellarConfigs({ paths: [file], searchDirs: [emptyDir()] });
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({
      path: file,
      source: { kind: 'explicit', reference: file },
      status: 'recognized',
      format: 'toml',
      application: 'stellar-core',
      networks: [{ name: 'testnet', passphrase: Networks.TESTNET }],
      redactedFields: ['DATABASE', 'NODE_SEED'],
    });
    expect(r.selected?.path).toBe(file);
  });

  it('lists an explicit directory without unrelated or nested files', () => {
    write('dir/b.cfg', CORE);
    write('dir/a.json', JSON.stringify({ rpcUrl: 'http://x', networkPassphrase: 'Local' }));
    write('dir/package.json', '{"name":"x"}');
    write('dir/readme.md', 'KNOWN_PEERS=[]');
    write('dir/nested/c.cfg', CORE);
    const r = discoverStellarConfigs({
      paths: [path.join(root, 'dir')],
      searchDirs: [emptyDir()],
    });
    expect(r.candidates.map((c) => path.basename(c.path))).toEqual(['a.json', 'b.cfg']);
    expect(r.candidates[0]).toMatchObject({
      application: 'network-config',
      networks: [{ name: 'custom', passphrase: 'Local' }],
    });
  });

  it('uses documented environment variables', () => {
    const rpc = write('rpc.toml', 'CAPTIVE_CORE_CONFIG_PATH="/x"\nNETWORK_PASSPHRASE="Local"');
    const network = write('home/network/mainnet.toml', NETWORK);
    write('home/identity/alice.toml', `secret_key = "${SEED}"`);
    const r = discoverStellarConfigs({
      env: {
        SOROBAN_RPC_CONFIG_PATH: rpc,
        STELLAR_CONFIG_HOME: path.join(root, 'home'),
        UNRELATED_CONFIG_PATH: write('other.cfg', CORE),
      },
      searchDirs: [emptyDir()],
    });
    expect(r.candidates.map((c) => [c.path, c.source.reference, c.application])).toEqual([
      [rpc, 'SOROBAN_RPC_CONFIG_PATH', 'stellar-rpc'],
      [network, 'STELLAR_CONFIG_HOME', 'network-config'],
    ]);
  });

  it('applies precedence and reports every candidate', () => {
    const project = write('stellar-core.cfg', CORE);
    const second = write('.well-known/stellar.toml', 'DOCUMENTATION = {}');
    write('unlisted.cfg', CORE);
    const fromEnv = write('env/captive.cfg', CORE);
    const explicit = write('explicit/node.cfg', CORE);
    const env = { CAPTIVE_CORE_CONFIG_PATH: fromEnv };

    const all = discoverStellarConfigs({ paths: [explicit], env, searchDirs: [root] });
    expect(all.candidates.map((c) => c.path)).toEqual([explicit, fromEnv, project, second]);
    expect(all.selected).toMatchObject({ path: explicit, otherCandidates: 3 });
    expect(discoverStellarConfigs({ env, searchDirs: [root] }).selected?.path).toBe(fromEnv);

    const projectOnly = discoverStellarConfigs({ searchDirs: [root] });
    expect(projectOnly.selected?.path).toBe(project);
    expect(projectOnly.selected?.reason).toContain('1 other file(s) have the same precedence');
    expect(discoverStellarConfigs({ searchDirs: [root] })).toEqual(projectOnly);
  });

  it('lists a file once and records its other sources', () => {
    const file = write('stellar-core.cfg', CORE);
    const r = discoverStellarConfigs({ paths: [file], searchDirs: [root] });
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0].alsoFoundBy).toEqual([{ kind: 'project', reference: root }]);
  });

  it('reports missing, inaccessible, unsupported and malformed inputs', () => {
    const missing = path.join(root, 'missing.cfg');
    const locked = write('locked.cfg', CORE);
    const toml = write('bad.toml', `KNOWN_PEERS=["a.org"]\nnot a setting ${SEED}`);
    const json = write('bad.json', `{"secret": "${SEED}",`);
    const text = write('notes.txt', CORE);
    const r = discoverStellarConfigs({
      paths: [missing, locked, toml, json, text],
      searchDirs: [path.join(root, 'nowhere')],
      readFile: (file) => {
        if (file === locked) throw Object.assign(new Error('denied'), { code: 'EACCES' });
        return fs.readFileSync(file, 'utf8');
      },
    });
    expect(r.candidates.map((c) => c.status)).toEqual([
      'missing',
      'inaccessible',
      'malformed',
      'malformed',
      'unrecognized',
    ]);
    expect(r.candidates[1].diagnostics[0]).toContain('EACCES');
    expect(r.candidates[2].diagnostics).toEqual(['Line 2: The line is not a valid setting.']);
    expect(r.diagnostics[0]).toContain('does not exist');
    expect(r.selected).toBeNull();
    expect(JSON.stringify(r)).not.toContain(SEED);
  });

  it('never prints secret values', () => {
    const core = write('stellar-core.cfg', CORE);
    const network = write('.stellar/network/main.toml', NETWORK);
    const r = discoverStellarConfigs({ paths: [core, network], searchDirs: [root], validate: true });
    const output = JSON.stringify(r) + formatConfigDiscovery(r);
    for (const secret of [SEED, 'hunter2', 'api-key-123', 'token=abc', 'Bearer']) {
      expect(output).not.toContain(secret);
    }
    expect(r.candidates[1].endpoints).toEqual([
      { field: 'rpc_url', origin: 'https://rpc.example.com' },
    ]);
    expect(r.candidates[1].redactedFields).toEqual(['rpc_headers']);
  });

  it('validates a chosen candidate and leaves files unchanged', () => {
    const core = write('stellar-core.cfg', `${CORE}\nPREFER_SCP=true`);
    const toml = write('stellar.toml', 'DOCUMENTATION = {}');
    const r = discoverStellarConfigs({ searchDirs: [root], validate: true });
    expect(r.validation).toMatchObject({ path: core, validator: 'core-config-compat' });
    expect(r.validation?.findings).toContainEqual(
      expect.objectContaining({ key: 'PREFER_SCP', severity: 'warning', line: 6 }),
    );
    expect(
      discoverStellarConfigs({ searchDirs: [root], validate: toml }).validation?.validator,
    ).toBeNull();
    expect(() =>
      discoverStellarConfigs({ searchDirs: [root], validate: path.join(root, 'x.cfg') }),
    ).toThrow(/not a discovered candidate/);
    expect(fs.readFileSync(core, 'utf8')).toBe(`${CORE}\nPREFER_SCP=true`);
  });

  it('formats sources, selection and limitations', () => {
    write('stellar-core.cfg', CORE);
    const r = discoverStellarConfigs({ searchDirs: [root] });
    const text = formatConfigDiscovery(r);
    expect(text).toContain('Precedence: explicit > environment > project');
    expect(text).toContain(`Selected: ${r.selected?.path}`);
    expect(text).toContain('Sensitive fields (values hidden): DATABASE, NODE_SEED');
    expect(text).toContain('does not show that a running service uses the file');
  });
});
