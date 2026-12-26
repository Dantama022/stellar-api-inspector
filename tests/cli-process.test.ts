import { execFile } from 'child_process';
import fs from 'fs';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import ts from 'typescript';
import { Account, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

/** Compiles the CLI once, because compiling it for every process would be slow. */
function compile(source: string, target: string): void {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    if (entry.isDirectory()) {
      compile(from, path.join(target, entry.name));
    } else if (entry.name.endsWith('.ts')) {
      const { outputText } = ts.transpileModule(fs.readFileSync(from, 'utf8'), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
        },
      });
      fs.writeFileSync(path.join(target, entry.name.replace(/\.ts$/, '.js')), outputText);
    }
  }
}

/** Runs the real CLI in a separate process. */
describe('CLI process', () => {
  const OFFLINE = 'http://127.0.0.1:1';
  const root = path.resolve(__dirname, '..');
  let directory: string;
  let server: Server;
  let horizon: string;
  let requests: string[] = [];

  const run = (...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [path.join(directory, 'build/cli/index.js'), ...args],
        {
          cwd: root,
          env: {
            PATH: process.env.PATH,
            NODE_PATH: path.join(root, 'node_modules'),
            STELLAR_API_INSPECTOR_CONFIG_DIR: path.join(directory, 'config'),
          },
          maxBuffer: 64 * 1024 * 1024,
        },
        (error, stdout, stderr) =>
          resolve({ code: error ? Number(error.code) : 0, stdout, stderr }),
      );
    });

  const envelope = new TransactionBuilder(new Account(Keypair.random().publicKey(), '1'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
    memo: Memo.text('hi'),
  })
    .addOperation(Operation.bumpSequence({ bumpTo: '5' }))
    .setTimeout(0)
    .build()
    .toEnvelope()
    .toXDR('base64');

  beforeAll(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-process-'));
    compile(path.join(root, 'src'), path.join(directory, 'build'));
    server = createServer((request, response) => {
      requests.push(request.url ?? '');
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end('{"title":"Service Unavailable","status":503}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    horizon = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 300000);
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  beforeEach(() => {
    requests = [];
  });

  it('returns 0 for a clean inspection and 1 for findings, after writing the report', async () => {
    const [clean, findings, ignored] = await Promise.all([
      run('tx-memo-encoding', envelope, '--json'),
      run('tx-memo-encoding', 'AAAA', '--json'),
      run('tx-memo-encoding', 'AAAA', '--json', '--fail-on', 'never'),
    ]);
    expect([clean.code, findings.code, ignored.code]).toEqual([0, 1, 0]);
    expect(JSON.parse(findings.stdout).ok).toBe(true);
    expect(findings.stdout).toBe(ignored.stdout);
  }, 120000);

  it('returns 2 for invalid usage and input', async () => {
    const results = await Promise.all([
      run('no-such-command'),
      run('tx-memo-encoding'),
      run('horizon', 'not-a-url', '--json'),
    ]);
    expect(results.map((r) => r.code)).toEqual([2, 2, 2]);
    expect(JSON.parse(results[2].stdout)).toMatchObject({ ok: false, code: 2 });
  }, 120000);

  it('returns 3 when Horizon or Soroban RPC cannot be used', async () => {
    const results = await Promise.all([
      run('horizon', OFFLINE, '--json'),
      run('soroban', OFFLINE, '--json'),
      run('ledger', '5', '--horizon', horizon, '--json'),
      // This lookup returns null for every failure. The SDK only accepts https here.
      run('account', Keypair.random().publicKey(), '--horizon', 'https://127.0.0.1:1', '--json'),
    ]);
    expect(results.map((r) => r.code)).toEqual([3, 3, 3, 3]);
    for (const r of results) expect(JSON.parse(r.stdout)).toMatchObject({ ok: false, code: 3 });
  }, 120000);

  it('returns 70 for an internal failure', async () => {
    const file = path.join(directory, 'metrics.txt');
    fs.writeFileSync(file, 'x 1\n');
    const r = await run('core-metrics-validate', file, '--json');
    expect(r.code).toBe(70);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false, code: 70 });
  }, 120000);

  it('profiles successful and failed commands without changing their result', async () => {
    const file = path.join(directory, 'profile.json');
    const [text, json, failed] = await Promise.all([
      run('tx-memo-encoding', envelope, '--profile'),
      run('tx-memo-encoding', envelope, '--json', '--profile'),
      run('horizon', OFFLINE, '--json', '--profile-output', file),
    ]);
    expect(text.stdout).not.toContain('Execution profile');
    expect(text.stderr).toContain('Execution profile: tx-memo-encoding');
    const output = JSON.parse(json.stdout);
    expect(output.ok).toBe(true);
    expect(output.profile).toMatchObject({ schemaVersion: 1, exitCode: 0 });
    expect(output.profile.stages.map((s: { name: string }) => s.name)).toContain('xdr-decoding');
    expect(json.stdout).not.toContain(envelope);

    expect(failed.code).toBe(3);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(saved).toEqual(JSON.parse(failed.stdout).profile);
    expect(saved).toMatchObject({ command: 'horizon', exitCode: 3 });
  }, 120000);

  it('uses profiles visibly, and only for the requested command', async () => {
    expect(
      (await run('config-profile', 'create', 'mock', '--horizon-url', horizon, '--json')).code,
    ).toBe(0);
    const [used, list, missing] = await Promise.all([
      run('ledger', '5', '--config-profile', 'mock'),
      run('config-profile', 'list', '--json'),
      run('ledger', '5', '--config-profile', 'other', '--json'),
    ]);
    expect(requests).toEqual(['/ledgers/5']);
    expect(used.code).toBe(3);
    expect(used.stderr).toContain('Using configuration profile "mock" (command line)');
    expect(JSON.parse(list.stdout).data).toMatchObject({ selected: null });
    expect(missing.code).toBe(2);
    expect(JSON.parse(missing.stdout).error).toContain('does not exist');
  }, 120000);

  it('generates completions for every visible command without network access', async () => {
    const [bash, help, invalid] = await Promise.all([
      run('completion', 'bash'),
      run('--help'),
      run('completion', 'tcsh'),
    ]);
    const names = [...help.stdout.matchAll(/^ {2}([a-z][\w-]*) ?(?:\[| <|$| )/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(150);
    for (const name of names) expect(bash.stdout).toContain(`'|${name}'`);
    expect(bash.stdout).toContain('--config-profile');
    expect(requests).toEqual([]);
    expect(invalid.code).toBe(2);
    expect(invalid.stderr).toContain('bash, zsh, fish');
  }, 120000);
});
