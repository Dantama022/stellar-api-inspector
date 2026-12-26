import { resolveConfig } from '../src/services/local-net/config';
import {
  buildRunArgs,
  CommandResult,
  DockerRunner,
  INSTANCE_LABEL,
  removeNetwork,
  startNetwork,
} from '../src/services/local-net/docker';

const config = resolveConfig({});
const ok = (stdout = ''): CommandResult => ({ code: 0, stdout, stderr: '' });
const fail = (stderr: string): CommandResult => ({ code: 125, stdout: '', stderr });

/** In-memory Docker that tracks containers by name and instance label. */
function fakeDocker(overrides: Record<string, CommandResult> = {}) {
  const containers = new Map<string, string | null>([['users-own-stellar', null]]);
  const calls: string[][] = [];
  const docker: DockerRunner = async (args) => {
    calls.push(args);
    const [command] = args;
    if (command === 'run') {
      const label = args[args.indexOf('--label') + 1];
      containers.set(args[args.indexOf('--name') + 1], label);
    }
    if (overrides[command]) return overrides[command];
    if (command === 'ps') {
      const filter = args[args.indexOf('--filter') + 1].replace('label=', '');
      const matches = [...containers].filter(
        ([, label]) => label === filter || (filter === INSTANCE_LABEL && label !== null),
      );
      return ok(matches.map(([name]) => `${name} ${name}`).join('\n'));
    }
    if (command === 'rm') args.slice(3).forEach((id) => containers.delete(id));
    return ok();
  };
  return { docker, containers, calls };
}

const ready = async () => ({ ready: true, services: [] });

describe('managed local network', () => {
  it('publishes ports on loopback only and passes the passphrase', () => {
    const args = buildRunArgs(
      resolveConfig({
        networkPassphrase: 'My Net ; 2026',
        endpoints: {
          horizon: 'http://localhost:9000',
          rpc: 'http://localhost:9000/rpc',
          friendbot: 'http://localhost:9000/friendbot',
          core: null,
        },
      }),
      'x',
    );
    expect(args.join(' ')).toContain('--env NETWORK_PASSPHRASE=My Net ; 2026');
    expect(args.filter((_, i) => args[i - 1] === '--publish')).toEqual(['127.0.0.1:9000:8000']);
    expect(args).toContain('--local');
  });

  it.each([
    [{ endpoints: { rpc: 'http://127.0.0.1:9999/rpc' } }, /do not match the layout/],
    [{ endpoints: { rpc: null } }, /needs the horizon, rpc and friendbot/],
    [{ networkPassphrase: 'a/$(b)' }, /characters the managed image cannot handle/],
  ])('refuses configurations it cannot manage: %j', (raw, message) => {
    expect(() => buildRunArgs(resolveConfig(raw), 'x')).toThrow(message);
  });

  it('removes only the requested instance, never unrelated containers', async () => {
    const { docker, containers } = fakeDocker();
    await startNetwork(config, 'one', { docker, wait: ready });
    await startNetwork(config, 'two', { docker, wait: ready });
    expect(await removeNetwork('one', docker)).toEqual(['stellar-api-inspector-local-one']);
    expect([...containers.keys()]).toEqual([
      'users-own-stellar',
      'stellar-api-inspector-local-two',
    ]);
    await removeNetwork('all', docker);
    expect([...containers.keys()]).toEqual(['users-own-stellar']);
    expect(await removeNetwork('all', docker)).toEqual([]);
  });

  it('refuses to replace an instance that already exists', async () => {
    const { docker } = fakeDocker();
    await startNetwork(config, 'one', { docker, wait: ready });
    await expect(startNetwork(config, 'one', { docker, wait: ready })).rejects.toThrow(
      /already exists/,
    );
  });

  it('cleans up and explains a port conflict', async () => {
    const { docker, containers } = fakeDocker({
      run: fail('failed to bind host port 127.0.0.1:8000/tcp: address already in use'),
    });
    await expect(startNetwork(config, 'one', { docker, wait: ready })).rejects.toMatchObject({
      guidance: expect.stringContaining('different local ports'),
    });
    expect([...containers.keys()]).toEqual(['users-own-stellar']);
  });

  it('cleans up when startup times out or is interrupted', async () => {
    const { docker, containers } = fakeDocker({ logs: ok('horizon: starting') });
    const slow = async () => ({ ready: false, services: [] });
    await expect(startNetwork(config, 'one', { docker, wait: slow })).rejects.toMatchObject({
      guidance: expect.stringContaining('horizon: starting'),
    });

    const controller = new AbortController();
    const interrupted = async () => {
      controller.abort();
      return { ready: false, services: [] };
    };
    const { signal } = controller;
    await expect(
      startNetwork(config, 'one', { docker, signal, wait: interrupted }),
    ).rejects.toThrow(/abort/i);
    expect([...containers.keys()]).toEqual(['users-own-stellar']);
  });

  it('explains when Docker is not usable', async () => {
    const { docker } = fakeDocker({ version: fail('Cannot connect to the Docker daemon') });
    await expect(startNetwork(config, 'one', { docker })).rejects.toThrow(/Cannot connect/);
    await expect(removeNetwork('one', docker)).rejects.toThrow(/Docker is not usable/);
  });

  it('rejects unsafe instance names', async () => {
    await expect(startNetwork(config, '--rm', { docker: fakeDocker().docker })).rejects.toThrow(
      /Invalid instance name/,
    );
  });
});
