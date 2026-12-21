/**
 * Behavior shared by every command: configuration profiles, execution profiling, exit codes and
 * redaction of error output (ISSUE-356, ISSUE-357, ISSUE-358).
 */

import { Command, CommanderError, Option } from 'commander';
import fs from 'fs';
import { env } from 'process';
import { outputJsonError } from '../output/json';
import { ActiveProfile, resolveActiveProfile } from '../services/config-profiles';
import {
  addProfileToJson,
  ExecutionProfile,
  formatExecutionProfile,
  profiler,
} from '../utils/execution-profiler';
import { redactSensitive } from '../utils/redact';
import { ExitCode, exitCodeForError, FAIL_ON_LEVELS, FailOnLevel, setFailOn } from './exit-codes';

/** Command groups that do not use a configuration profile themselves. */
const WITHOUT_CONFIG_PROFILE = new Set(['config-profile', 'completion']);

interface SharedOptions {
  json?: boolean;
  failOn?: FailOnLevel;
  configProfile?: string;
  profile?: unknown;
  profileOutput?: string;
}

function topLevelName(command: Command): string {
  let current = command;
  while (current.parent?.parent) current = current.parent;
  return current.name();
}

function pathOf(command: Command): string {
  const names: string[] = [];
  for (let c: Command | null = command; c?.parent; c = c.parent) names.unshift(c.name());
  return names.join(' ');
}

/** Adds the shared options to each command, except where the command defines the same option. */
function addSharedOptions(command: Command): void {
  command.exitOverride();
  if (command.commands.length > 0) {
    command.commands.forEach(addSharedOptions);
    return;
  }
  const add = (option: Option) => {
    if (!command.options.some((existing) => existing.long === option.long)) {
      command.addOption(option);
    }
  };
  add(
    new Option('--fail-on <level>', 'Lowest finding severity that returns a non-zero exit code')
      .choices(FAIL_ON_LEVELS),
  );
  add(new Option('--profile', 'Show how long the command and its stages took'));
  add(new Option('--profile-output <file>', 'Write the timing profile to a JSON file'));
  if (!WITHOUT_CONFIG_PROFILE.has(topLevelName(command))) {
    add(new Option('--config-profile <name>', 'Configuration profile for this command, or "none"'));
  }
}

// ---------------------------------------------------------------------------
// Configuration profiles
// ---------------------------------------------------------------------------

/** Options that a profile can fill, and the environment variable that overrides the profile. */
const PROFILE_OPTIONS = [
  { option: 'horizon', setting: 'horizonUrl', variable: 'HORIZON_URL' },
  { option: 'rpc', setting: 'rpcUrl', variable: 'SOROBAN_RPC_URL' },
  { option: 'networkPassphrase', setting: 'networkPassphrase', variable: 'STELLAR_NETWORK_PASSPHRASE' },
] as const;

/**
 * Fills options that were not given on the command line, from the environment or the profile.
 * Returns a description of each value that was applied.
 */
export function applyConfigProfile(
  command: Command,
  { profile }: ActiveProfile,
  environment: Record<string, string | undefined> = env,
): string[] {
  const applied: string[] = [];
  const definitionOf = (name: string) => command.options.find((o) => o.attributeName() === name);
  const isUnset = (name: string) =>
    [undefined, 'default'].includes(command.getOptionValueSource(name));

  for (const { option, setting, variable } of PROFILE_OPTIONS) {
    const definition = definitionOf(option);
    if (!definition || !isUnset(option)) continue;
    // Without a default, an endpoint option switches a command from offline to live. A profile
    // must not cause network requests that were not asked for.
    if (option !== 'networkPassphrase' && definition.defaultValue === undefined) continue;
    const fromEnvironment = environment[variable]?.trim();
    const value = fromEnvironment || profile[setting];
    if (!value) continue;
    command.setOptionValueWithSource(option, value, fromEnvironment ? 'env' : 'config');
    applied.push(`${setting} from ${fromEnvironment ? variable : 'profile'}`);
  }
  if (profile.outputFormat === 'json' && definitionOf('json') && isUnset('json')) {
    command.setOptionValueWithSource('json', true, 'config');
    applied.push('outputFormat from profile');
  }
  return applied;
}

// ---------------------------------------------------------------------------
// Execution profiling
// ---------------------------------------------------------------------------

/** Writes synchronously, because the process is already exiting. */
function writeSync(fd: number, text: string): void {
  const bytes = Buffer.from(text, 'utf8');
  let offset = 0;
  while (offset < bytes.length) {
    try {
      offset += fs.writeSync(fd, bytes, offset);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EAGAIN') return;
    }
  }
}

function emitProfile(profile: ExecutionProfile, json: boolean, stdout: string, file?: string): void {
  if (file) {
    try {
      fs.writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`);
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      writeSync(2, `Could not write the timing profile (${code ?? 'unknown error'}).\n`);
    }
  }
  if (!json) {
    writeSync(2, `${formatExecutionProfile(profile)}\n`);
    return;
  }
  const combined = addProfileToJson(stdout, profile);
  writeSync(1, combined ?? stdout);
  // Output that is not a JSON object, or was saved to a file, is left as it is.
  if (combined === null) writeSync(2, `${JSON.stringify({ profile })}\n`);
}

function startProfiling(command: Command, options: SharedOptions): void {
  const json = options.json === true;
  let buffered = '';
  if (json) {
    // Held back so that the profile can be added to the same JSON document.
    process.stdout.write = ((
      chunk: string | Uint8Array,
      encoding?: BufferEncoding | (() => void),
      callback?: () => void,
    ): boolean => {
      buffered += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      const done = typeof encoding === 'function' ? encoding : callback;
      if (done) process.nextTick(done);
      return true;
    }) as typeof process.stdout.write;
  }
  profiler.start(pathOf(command));
  process.once('exit', (code) =>
    emitProfile(profiler.finish(code), json, buffered, options.profileOutput),
  );
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function prepareCommand(command: Command): void {
  const initial = command.opts<SharedOptions>();
  // Commands with their own --profile option can still be profiled with --profile-output.
  const ownProfile = command.options.some((o) => o.long === '--profile' && (o.required || o.optional));
  if ((initial.profile === true && !ownProfile) || initial.profileOutput) {
    startProfiling(command, initial);
  }

  let failOn = initial.failOn;
  if (!WITHOUT_CONFIG_PROFILE.has(topLevelName(command))) {
    const active = resolveActiveProfile(initial.configProfile);
    if (active) {
      const applied = applyConfigProfile(command, active);
      if (!failOn && active.profile.failOn) {
        failOn = active.profile.failOn;
        applied.push('failOn from profile');
      }
      if (applied.length > 0) {
        process.stderr.write(
          `Using configuration profile "${active.name}" (${active.source}): ${applied.join(', ')}\n`,
        );
      }
    }
  }
  setFailOn(failOn ?? 'warning');
}

/** Removes credentials from everything written to stderr. */
function redactStderr(): void {
  const write = process.stderr.write.bind(process.stderr) as (...args: unknown[]) => boolean;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) =>
    write(typeof chunk === 'string' ? redactSensitive(chunk) : chunk, ...rest)) as typeof process.stderr.write;
}

function reportUnexpected(err: unknown, json = false): void {
  const message = err instanceof Error ? err.message : String(err);
  const exitCode = exitCodeForError(err, ExitCode.INTERNAL_ERROR);
  if (json) outputJsonError(message, exitCode);
  process.stderr.write(`Error: ${message}\n`);
  process.exitCode = exitCode;
}

export function configureRuntime(program: Command): void {
  addSharedOptions(program);
  program.hook('preAction', (_program, command) => {
    try {
      prepareCommand(command);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const exitCode = exitCodeForError(err, ExitCode.INVALID_INPUT);
      if (command.opts<SharedOptions>().json) outputJsonError(message, exitCode);
      process.stderr.write(`Error: ${message}\n`);
      process.exit(exitCode);
    }
  });
}

/** Parses arguments and runs the command, turning every failure into a documented exit code. */
export async function runCommand(program: Command, argv: string[]): Promise<void> {
  try {
    await program.parseAsync(argv);
  } catch (err) {
    if (err instanceof CommanderError) {
      // Commander has already printed the help text or the usage error.
      process.exitCode = err.exitCode === 0 ? ExitCode.SUCCESS : ExitCode.INVALID_INPUT;
      return;
    }
    reportUnexpected(err, argv.includes('--json') || argv.includes('-j'));
  }
}

export function installProcessHandlers(): void {
  redactStderr();
  const onUnexpected = (err: unknown) => {
    reportUnexpected(err);
    process.exit();
  };
  process.on('uncaughtException', onUnexpected);
  process.on('unhandledRejection', onUnexpected);
}
