import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import { Command } from 'commander';
import { logger } from '../utils/logger';
import { formatTable } from '../utils/formatters';
import { outputJson, outputJsonError } from '../output/json';
import { disposePlugins, loadPlugins } from './loader';
import { MANIFEST_FILE_NAME, readManifest } from './manifest';
import { getRegistryPath, installPlugin, readRegistry, removePlugin } from './registry';
import { PluginExecutionError, runPluginCommand } from './runner';
import type { ClientFactories } from './services';
import type {
  LoadedPlugin,
  PluginCommand,
  PluginConfig,
  PluginHostState,
  PluginResult,
} from './types';

const DEFAULT_HORIZON = 'https://horizon-testnet.stellar.org';
const DEFAULT_RPC = 'https://soroban-testnet.stellar.org';
export const RESERVED_COMMANDS = ['plugin', 'help'];

/** Names of every command currently on the program (including aliases). */
export function coreCommandNames(program: Command): string[] {
  const names = new Set<string>(RESERVED_COMMANDS);
  for (const c of program.commands) {
    names.add(c.name());
    c.aliases().forEach((a) => names.add(a));
  }
  return [...names];
}

/** Locations of bundled example plugins (manifests are listed, never executed). */
function bundledPluginDirs(): string[] {
  const candidates = [
    path.resolve(__dirname, '../../examples/plugins'),
    path.resolve(__dirname, '../../../examples/plugins'),
  ];
  const root = candidates.find((c) => fs.existsSync(c));
  if (!root) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(root, d.name, MANIFEST_FILE_NAME))
    .filter((p) => fs.existsSync(p));
}

export function renderResult(r: PluginResult): string {
  const badge = { pass: chalk.green('PASS'), warn: chalk.yellow('WARN'), fail: chalk.red('FAIL') }[
    r.status
  ];
  const lines = [`${badge}  ${r.summary}`];
  for (const f of r.findings ?? []) {
    const mark = { info: chalk.blue('•'), warn: chalk.yellow('!'), error: chalk.red('✖') }[f.level];
    lines.push(`  ${mark} ${f.message}`);
  }
  return lines.join('\n');
}

function configFrom(options: Record<string, unknown>): PluginConfig {
  return Object.freeze({
    horizonUrl: (options.horizonUrl as string) || process.env.HORIZON_URL || DEFAULT_HORIZON,
    rpcUrl: (options.rpcUrl as string) || process.env.SOROBAN_RPC_URL || DEFAULT_RPC,
    json: Boolean(options.json),
  });
}

function registerPluginCommand(
  program: Command,
  plugin: LoadedPlugin,
  command: PluginCommand,
  factories?: ClientFactories,
): void {
  const sub = program
    .command(command.name)
    .description(`${command.description} [plugin: ${plugin.manifest.id}]`);
  const argNames: string[] = [];
  for (const a of command.arguments ?? []) {
    sub.argument(a.required ? `<${a.name}>` : `[${a.name}]`, a.description ?? '');
    argNames.push(a.name);
  }
  for (const o of command.options ?? []) {
    sub.option(o.flags, o.description, o.defaultValue as string | boolean | undefined);
  }
  sub
    .option('-j, --json', 'Output JSON (machine-readable)')
    .option('--horizon-url <url>', 'Horizon endpoint to use')
    .option('--rpc-url <url>', 'Soroban RPC endpoint to use');

  sub.action(async (...actionArgs: unknown[]) => {
    const cmd = actionArgs[actionArgs.length - 1] as Command;
    const options = cmd.opts() as Record<string, unknown>;
    const args: Record<string, string | undefined> = {};
    argNames.forEach((n, i) => (args[n] = actionArgs[i] as string | undefined));
    if (options.json) logger.setJsonMode(true);

    const controller = new AbortController();
    const onSigint = () => controller.abort();
    process.once('SIGINT', onSigint);
    try {
      const result = await runPluginCommand({
        plugin,
        command,
        args,
        options,
        config: configFrom(options),
        signal: controller.signal,
        factories,
      });
      if (options.json) {
        outputJson({ plugin: plugin.manifest.id, command: command.name, result });
      } else {
        // eslint-disable-next-line no-console
        console.log(renderResult(result));
      }
      if (result.status === 'fail') process.exitCode = 1;
    } catch (err) {
      const message = err instanceof PluginExecutionError ? err.message : String(err);
      if (options.json) outputJsonError(message);
      logger.error(message);
      process.exitCode = 1;
    } finally {
      process.removeListener('SIGINT', onSigint);
    }
  });
}

export interface InstallPluginsOptions {
  registryPath?: string;
  factories?: ClientFactories;
}

/**
 * Load registered plugins and attach their commands plus the `plugin`
 * management command to `program`. Never throws — failures are reported as
 * warnings and the core CLI keeps working.
 */
export async function setupPlugins(
  program: Command,
  opts: InstallPluginsOptions = {},
): Promise<PluginHostState> {
  const registryPath = opts.registryPath ?? getRegistryPath();
  const reserved = coreCommandNames(program);
  let state: PluginHostState = { loaded: [], failures: [] };

  try {
    const entries = readRegistry(registryPath);
    state = await loadPlugins({ entries, reservedCommands: reserved, config: configFrom({}) });
  } catch (err) {
    state.failures.push({
      manifestPath: registryPath,
      stage: 'registry',
      message: (err as Error).message,
    });
  }

  for (const f of state.failures) {
    logger.warn(`Plugin ${f.id ?? f.manifestPath} was not loaded (${f.stage}): ${f.message}`);
  }

  for (const p of state.loaded) {
    for (const c of p.plugin.commands) {
      try {
        registerPluginCommand(program, p, c, opts.factories);
      } catch (err) {
        state.failures.push({
          id: p.manifest.id,
          manifestPath: p.manifestPath,
          stage: 'entry',
          message: `Could not register command "${c.name}": ${(err as Error).message}`,
        });
        logger.warn(`Plugin ${p.manifest.id}: could not register command "${c.name}".`);
      }
    }
  }

  registerManagementCommands(program, state, registryPath, reserved);
  return state;
}

function registerManagementCommands(
  program: Command,
  state: PluginHostState,
  registryPath: string,
  reserved: string[],
): void {
  const plugin = program.command('plugin').description('Manage stellar-api-inspector plugins');

  plugin
    .command('list')
    .description('List installed and available plugins')
    .option('-j, --json', 'Output JSON')
    .action((options: { json?: boolean }) => {
      let installed: Array<Record<string, unknown>> = [];
      try {
        installed = readRegistry(registryPath).map((e) => {
          const loaded = state.loaded.find((l) => l.manifest.id === e.id);
          const failure = state.failures.find((f) => f.id === e.id);
          const m = readManifest(e.manifestPath);
          return {
            id: e.id,
            version: m.manifest?.version ?? '?',
            status: loaded ? 'loaded' : failure ? 'failed' : 'not loaded',
            commands: m.manifest?.commands ?? [],
            detail: failure ? `${failure.stage}: ${failure.message}` : '',
            manifestPath: e.manifestPath,
          };
        });
      } catch (err) {
        if (options.json) outputJsonError((err as Error).message);
        logger.error((err as Error).message);
        process.exitCode = 1;
        return;
      }
      const installedPaths = new Set(installed.map((i) => i.manifestPath as string));
      const available = bundledPluginDirs()
        .filter((p) => !installedPaths.has(p))
        .map((p) => ({ manifestPath: p, manifest: readManifest(p).manifest }))
        .filter((a) => a.manifest)
        .map((a) => ({
          id: a.manifest!.id,
          version: a.manifest!.version,
          description: a.manifest!.description,
          manifestPath: a.manifestPath,
        }));

      if (options.json) {
        outputJson({ installed, available });
        return;
      }
      console.log(chalk.bold('Installed plugins'));
      console.log(
        installed.length
          ? formatTable([
              ['ID', 'Version', 'Status', 'Commands', 'Detail'],
              ...installed.map((i) => [
                String(i.id),
                String(i.version),
                String(i.status),
                (i.commands as string[]).join(', '),
                String(i.detail),
              ]),
            ])
          : '  (none)',
      );
      console.log(chalk.bold('\nAvailable (bundled examples, not installed)'));
      console.log(
        available.length
          ? available
              .map(
                (a) =>
                  `  ${a.id}@${a.version} — ${a.description}\n    install: stellar-api-inspector plugin install "${a.manifestPath}"`,
              )
              .join('\n')
          : '  (none)',
      );
    });

  plugin
    .command('install <manifest>')
    .description(
      `Explicitly register a plugin from its ${MANIFEST_FILE_NAME} (code is not executed)`,
    )
    .action((manifest: string) => {
      try {
        const e = installPlugin(registryPath, manifest, reserved);
        logger.success(`Installed plugin "${e.id}". Its commands are available on the next run.`);
      } catch (err) {
        logger.error((err as Error).message);
        process.exitCode = 1;
      }
    });

  plugin
    .command('remove <id>')
    .description('Unregister a plugin (its files are not deleted)')
    .action((id: string) => {
      try {
        removePlugin(registryPath, id);
        logger.success(`Removed plugin "${id}".`);
      } catch (err) {
        logger.error((err as Error).message);
        process.exitCode = 1;
      }
    });
}

export { disposePlugins };
