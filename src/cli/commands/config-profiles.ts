/** ISSUE-358: CLI commands that manage configuration profiles. */

import { Command, Option } from 'commander';
import { formatJsonSuccess, outputJsonError } from '../../output/json';
import {
  ConfigProfile,
  NO_PROFILE,
  OUTPUT_FORMATS,
  PROFILE_TEMPLATES,
  ProfileStore,
} from '../../services/config-profiles';
import { ExitCode, FAIL_ON_LEVELS, exitCodeForError } from '../exit-codes';

interface SettingOptions extends ConfigProfile {
  template?: string;
  unset?: (keyof ConfigProfile)[];
  json?: boolean;
}

const SETTINGS = [
  'horizonUrl',
  'rpcUrl',
  'networkPassphrase',
  'outputFormat',
  'failOn',
] as const satisfies readonly (keyof ConfigProfile)[];

function addSettingOptions(command: Command): Command {
  return command
    .option('--horizon-url <url>', 'Horizon endpoint')
    .option('--rpc-url <url>', 'Soroban RPC endpoint')
    .option('--network-passphrase <passphrase>', 'Stellar network passphrase')
    .addOption(new Option('--output-format <format>', 'Default output').choices(OUTPUT_FORMATS))
    .addOption(
      new Option('--fail-on <level>', 'Lowest finding severity that fails').choices(FAIL_ON_LEVELS),
    )
    .option('-j, --json', 'Output raw JSON');
}

const pickSettings = (options: SettingOptions): ConfigProfile =>
  Object.fromEntries(
    SETTINGS.filter((field) => options[field] !== undefined).map((field) => [field, options[field]]),
  );

function describe(profile: ConfigProfile): string {
  return SETTINGS.filter((field) => profile[field] !== undefined)
    .map((field) => `  ${field}: ${profile[field]}`)
    .join('\n');
}

function run<T>(json: boolean | undefined, action: () => T, format: (result: T) => string): void {
  try {
    const result = action();
    process.stdout.write(`${json ? formatJsonSuccess(result) : format(result)}\n`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const exitCode = exitCodeForError(err, ExitCode.INVALID_INPUT);
    if (json) outputJsonError(message, exitCode);
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = exitCode;
  }
}

export function registerConfigProfileCommands(program: Command): void {
  const group = program
    .command('config-profile')
    .description('Manage named profiles of endpoints and preferences (ISSUE-358)');

  addSettingOptions(
    group
      .command('create <name>')
      .description('Create a profile')
      .addOption(
        new Option('--template <network>', 'Start from a built-in network').choices(
          Object.keys(PROFILE_TEMPLATES),
        ),
      ),
  ).action((name: string, options: SettingOptions) =>
    run(
      options.json,
      () => {
        const template = options.template ? PROFILE_TEMPLATES[options.template] : {};
        const profile = { ...template, ...pickSettings(options) };
        new ProfileStore().create(name, profile);
        return { name, profile };
      },
      (r) => `Created profile "${r.name}":\n${describe(r.profile)}`,
    ),
  );

  group
    .command('list')
    .description('List profiles')
    .option('-j, --json', 'Output raw JSON')
    .action((options: { json?: boolean }) =>
      run(
        options.json,
        () => {
          const store = new ProfileStore();
          const { selected, profiles } = store.read();
          const names = Object.keys(profiles).sort();
          return {
            file: store.filePath,
            selected,
            profiles: names.map((name) => ({ name, ...profiles[name] })),
          };
        },
        (r) =>
          r.profiles.length === 0
            ? 'No profiles have been created.'
            : r.profiles
                .map(
                  (p) =>
                    `${p.name === r.selected ? '*' : ' '} ${p.name}  ${p.horizonUrl ?? p.rpcUrl ?? ''}`,
                )
                .join('\n'),
      ),
    );

  group
    .command('show [name]')
    .description('Show a profile, or the selected one')
    .option('-j, --json', 'Output raw JSON')
    .action((name: string | undefined, options: { json?: boolean }) =>
      run(
        options.json,
        () => {
          const store = new ProfileStore();
          const { selected } = store.read();
          const target = name ?? selected;
          if (target === null) throw new Error('No profile is selected. Give a profile name.');
          return { name: target, selected: target === selected, profile: store.get(target) };
        },
        (r) => `${r.name}${r.selected ? ' (selected)' : ''}\n${describe(r.profile)}`,
      ),
    );

  group
    .command('use <name>')
    .description(`Select a profile for later commands, or "${NO_PROFILE}" to clear the selection`)
    .option('-j, --json', 'Output raw JSON')
    .action((name: string, options: { json?: boolean }) =>
      run(
        options.json,
        () => {
          const selected = name === NO_PROFILE ? null : name;
          new ProfileStore().select(selected);
          return { selected };
        },
        (r) => (r.selected ? `Selected profile "${r.selected}".` : 'No profile is selected.'),
      ),
    );

  addSettingOptions(
    group
      .command('update <name>')
      .description('Change settings of a profile')
      .addOption(new Option('--unset <settings...>', 'Settings to remove').choices(SETTINGS)),
  ).action((name: string, options: SettingOptions) =>
    run(
      options.json,
      () => ({
        name,
        profile: new ProfileStore().update(name, pickSettings(options), options.unset),
      }),
      (r) => `Updated profile "${r.name}":\n${describe(r.profile)}`,
    ),
  );

  group
    .command('delete <name>')
    .description('Delete a profile')
    .option('-j, --json', 'Output raw JSON')
    .action((name: string, options: { json?: boolean }) =>
      run(
        options.json,
        () => ({ deleted: name, wasSelected: new ProfileStore().delete(name) }),
        (r) =>
          `Deleted profile "${r.deleted}".${r.wasSelected ? ' No profile is selected now.' : ''}`,
      ),
    );
}
