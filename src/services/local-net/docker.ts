/**
 * Lifecycle of the tool-managed Quickstart container (ISSUE-397).
 *
 * Ownership is tracked with a Docker label, so cleanup can only ever remove
 * containers this tool created. No state files are written to disk.
 */

import { spawn } from 'child_process';
import { LocalNetConfig } from './config';
import { ServiceStatus, waitForServices } from './probe';

export const INSTANCE_LABEL = 'stellar-api-inspector.local-net.instance';
export const DEFAULT_INSTANCE = 'default';

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type DockerRunner = (args: string[], signal?: AbortSignal) => Promise<CommandResult>;

/** An environment problem the user can fix, as opposed to a failed scenario. */
export class LocalNetError extends Error {
  constructor(
    message: string,
    readonly guidance?: string,
    readonly services: ServiceStatus[] = [],
  ) {
    super(message);
    this.name = 'LocalNetError';
  }
}

export const runDocker: DockerRunner = (args, signal) =>
  new Promise((resolve, reject) => {
    // `detached` keeps Ctrl+C in the terminal from killing a cleanup command.
    const child = spawn('docker', args, {
      detached: true,
      signal,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', (err: NodeJS.ErrnoException) => {
      reject(
        err.code === 'ENOENT'
          ? new LocalNetError(
              'The docker command was not found',
              'Install Docker, or run the services yourself and configure their endpoints',
            )
          : err,
      );
    });
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });

export function containerName(instance: string): string {
  return `stellar-api-inspector-local-${instance}`;
}

export function validateInstance(instance: string): void {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(instance)) {
    throw new LocalNetError(
      `Invalid instance name "${instance}"`,
      'Use up to 40 lowercase letters, digits and hyphens',
    );
  }
}

function lastLine(text: string): string {
  return text.trim().split('\n').pop() ?? '';
}

function portOf(url: URL): string {
  return url.port || '80';
}

/** Translate the configured endpoints into `docker run` arguments. */
export function buildRunArgs(config: LocalNetConfig, instance: string): string[] {
  const { horizon, rpc, friendbot, core } = config.endpoints;
  if (!horizon || !rpc || !friendbot) {
    throw new LocalNetError(
      'A managed network needs the horizon, rpc and friendbot endpoints',
      'Remove the null endpoints, or run the services yourself',
    );
  }
  const base = new URL(horizon);
  if (
    base.protocol !== 'http:' ||
    base.pathname !== '/' ||
    rpc !== `${horizon}/rpc` ||
    friendbot !== `${horizon}/friendbot`
  ) {
    throw new LocalNetError(
      'The configured endpoints do not match the layout of a managed network',
      'Use http://127.0.0.1:<port>, with /rpc and /friendbot on the same port',
    );
  }
  // The image substitutes the passphrase into its config files with perl.
  if (!/^[\w .,:;()-]+$/.test(config.networkPassphrase)) {
    throw new LocalNetError(
      'networkPassphrase contains characters the managed image cannot handle',
      'Use letters, digits, spaces and . , : ; ( ) _ -',
    );
  }
  // Always bind to loopback so the test network is not exposed to the LAN.
  const host = base.hostname === '[::1]' ? '[::1]' : '127.0.0.1';
  const args = [
    ...['run', '--detach', '--name', containerName(instance)],
    ...['--label', `${INSTANCE_LABEL}=${instance}`],
    ...['--env', `NETWORK_PASSPHRASE=${config.networkPassphrase}`],
    ...['--publish', `${host}:${portOf(base)}:8000`],
  ];
  if (core) {
    const coreUrl = new URL(core);
    if (coreUrl.protocol !== 'http:' || coreUrl.pathname !== '/') {
      throw new LocalNetError(
        'endpoints.core does not match the layout of a managed network',
        'Use http://127.0.0.1:<port>, or null to disable it',
      );
    }
    const coreHost = coreUrl.hostname === '[::1]' ? '[::1]' : '127.0.0.1';
    args.push('--publish', `${coreHost}:${portOf(coreUrl)}:11626`);
  }
  return [...args, config.container.image, '--local', '--enable', 'core,horizon,rpc'];
}

async function requireDocker(docker: DockerRunner): Promise<void> {
  const version = await docker(['version', '--format', '{{.Server.Version}}']);
  if (version.code !== 0) {
    throw new LocalNetError(
      `Docker is not usable: ${lastLine(version.stderr)}`,
      'Start the Docker daemon and make sure your user may access it',
    );
  }
}

/** Remove containers created by this tool: one instance, or all of them. */
export async function removeNetwork(
  instance: string | 'all',
  docker: DockerRunner = runDocker,
): Promise<string[]> {
  await requireDocker(docker);
  const label = instance === 'all' ? INSTANCE_LABEL : `${INSTANCE_LABEL}=${instance}`;
  const list = await docker([
    ...['ps', '--all', '--filter', `label=${label}`],
    ...['--format', '{{.ID}} {{.Names}}'],
  ]);
  if (list.code !== 0) throw new LocalNetError(`docker ps failed: ${lastLine(list.stderr)}`);

  const containers = list.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(' '));
  if (containers.length === 0) return [];

  const removal = await docker(['rm', '--force', '--volumes', ...containers.map(([id]) => id)]);
  const names = containers.map(([, name]) => name);
  if (removal.code !== 0) {
    throw new LocalNetError(
      `docker rm failed: ${lastLine(removal.stderr)}`,
      `Remove the containers manually: docker rm --force --volumes ${names.join(' ')}`,
    );
  }
  return names;
}

/**
 * Start a network and wait until it is ready. If startup fails or is
 * interrupted, the container is removed again before the error is thrown.
 */
export async function startNetwork(
  config: LocalNetConfig,
  instance: string,
  options: {
    docker?: DockerRunner;
    signal?: AbortSignal;
    log?: (message: string) => void;
    wait?: typeof waitForServices;
  } = {},
): Promise<ServiceStatus[]> {
  const { docker = runDocker, signal, log = () => undefined, wait = waitForServices } = options;
  validateInstance(instance);
  const args = buildRunArgs(config, instance);
  const { image } = config.container;
  await requireDocker(docker);

  const existing = await docker([
    ...['ps', '--all', '--quiet'],
    ...['--filter', `label=${INSTANCE_LABEL}=${instance}`],
  ]);
  if (existing.stdout.trim()) {
    throw new LocalNetError(
      `Instance "${instance}" already exists`,
      `Remove it with "local-net down --instance ${instance}" first`,
    );
  }

  if ((await docker(['image', 'inspect', '--format', '{{.Id}}', image])).code !== 0) {
    log(`Pulling ${image} (about 500 MB, first run only)...`);
    const pull = await docker(['pull', '--quiet', image], signal);
    if (pull.code !== 0) {
      throw new LocalNetError(
        `Unable to pull ${image}: ${lastLine(pull.stderr)}`,
        'Check your connection and container.image',
      );
    }
  }
  signal?.throwIfAborted();

  try {
    log(`Starting ${containerName(instance)}...`);
    // Not abortable: killing the client midway could leave a container behind.
    const run = await docker(args);
    if (run.code !== 0) {
      const portTaken = /already allocated|already in use|bind/i.test(run.stderr);
      const nameTaken = /container name .* is already in use/i.test(run.stderr);
      throw new LocalNetError(
        `docker run failed: ${lastLine(run.stderr.replace(/\n*Run 'docker run --help'.*/s, ''))}`,
        portTaken && !nameTaken
          ? 'Another program uses a configured port. Stop it, or configure different local ports'
          : undefined,
      );
    }

    log('Waiting for the services to become ready...');
    const { ready, services } = await wait(config, signal);
    signal?.throwIfAborted();
    if (!ready) {
      const logs = await docker(['logs', '--tail', '15', containerName(instance)]);
      throw new LocalNetError(
        'The local network did not become ready in time',
        `Raise timeouts.startupMs if this machine is slow. Last container output:\n${(logs.stdout + logs.stderr).trim()}`,
        services,
      );
    }
    return services;
  } catch (err) {
    // `docker run` leaves a created container behind when a port is taken.
    await removeNetwork(instance, docker).catch((cleanupError: Error) =>
      log(`Cleanup failed: ${cleanupError.message}`),
    );
    throw err;
  }
}
