import { spawnSync } from 'child_process';
import { Argument, Command, Option } from 'commander';
import { lazyFunction, registerOptional, unavailableModules } from '../src/cli/optional-modules';
import {
  COMPLETION_SHELLS,
  describeCommands,
  generateCompletion,
} from '../src/services/shell-completion';

function buildProgram(): Command {
  const program = new Command('demo-cli').description('Demo');
  program
    .command('inspect <file>')
    .description("Inspect a file's contents: quickly")
    .addOption(new Option('-f, --format <format>', 'Output format').choices(['text', 'json']))
    .option('--output <path>', 'Save output')
    .option('-j, --json', 'JSON output')
    .addOption(new Option('--internal', 'Internal').hideHelp());
  program.command('shell').addArgument(new Argument('<name>').choices(['bash', 'zsh']));
  const group = program.command('group').description('Grouped commands');
  group.command('nested <name>').option('--deep', 'Nested option');
  program.command('secret', { hidden: true }).option('--hidden-flag');
  return program;
}

const available = (shell: string) => spawnSync(shell, ['-c', 'exit 0']).status === 0;

describe('shell completion', () => {
  it('describes commands, options and choices from the definitions', () => {
    const root = describeCommands(buildProgram());
    expect(root.subcommands.map((c) => c.path.join(' '))).toEqual([
      'inspect',
      'shell',
      'group',
      'help',
    ]);
    const [inspect, shell, group] = root.subcommands;
    expect(inspect.options.map((o) => [o.flags, o.takesValue, o.choices])).toEqual([
      [['-f', '--format'], true, ['text', 'json']],
      [['--output'], true, []],
      [['-j', '--json'], false, []],
      [['-h', '--help'], false, []],
    ]);
    expect(shell.argumentChoices).toEqual(['bash', 'zsh']);
    expect(group.subcommands[0].path).toEqual(['group', 'nested']);
  });

  it.each(COMPLETION_SHELLS)('includes visible commands and options for %s', (shell) => {
    const script = generateCompletion(buildProgram(), shell);
    const flag = (name: string) => (shell === 'fish' ? `-l '${name}'` : `--${name}`);
    for (const text of ['inspect', 'group', 'nested', flag('format'), flag('deep'), 'text', 'json']) {
      expect(script).toContain(text);
    }
    for (const text of ['secret', 'hidden-flag', 'internal']) expect(script).not.toContain(text);
  });

  it('lists the supported shells for an unknown one', () => {
    expect(() => generateCompletion(buildProgram(), 'tcsh')).toThrow(
      'Supported shells: bash, zsh, fish.',
    );
  });

  it.each(COMPLETION_SHELLS)('generates valid %s syntax', (shell) => {
    if (!available(shell)) return;
    const result = spawnSync(shell, ['-n'], { input: generateCompletion(buildProgram(), shell) });
    expect(result.stderr.toString()).toBe('');
    expect(result.status).toBe(0);
  });

  (available('bash') ? it.each : it.skip.each)([
    [['demo-cli', ''], ['inspect', 'shell', 'group', 'help']],
    [['demo-cli', 'in'], ['inspect']],
    [['demo-cli', 'inspect', '--f'], ['--format']],
    [['demo-cli', 'inspect', '--format', ''], ['text', 'json']],
    [['demo-cli', 'inspect', '-f', 'j'], ['json']],
    [['demo-cli', 'inspect', '--output', ''], []],
    [['demo-cli', 'shell', ''], ['bash', 'zsh']],
    [['demo-cli', 'group', ''], ['nested', 'help']],
    [['demo-cli', 'group', 'nested', 'x', '--d'], ['--deep']],
  ])('completes %j in Bash', (words, expected) => {
    const script = `${generateCompletion(buildProgram(), 'bash')}
COMP_WORDS=(${words.map((w) => `'${w}'`).join(' ')})
COMP_CWORD=${words.length - 1}
_demo_cli
printf '%s\\n' "\${COMPREPLY[@]}"`;
    const result = spawnSync('bash', ['--norc'], { input: script });
    expect(result.stdout.toString().split('\n').filter(Boolean)).toEqual(expected);
  });
});

describe('optional modules', () => {
  it('skips a command group that cannot be loaded', () => {
    const program = new Command();
    registerOptional(program, 'broken', () => {
      throw new Error('missing module');
    });
    registerOptional(program, 'working', () => (p) => void p.command('works'));
    expect(program.commands.map((c) => c.name())).toEqual(['works']);
    expect(unavailableModules()).toEqual(['broken']);
    expect(generateCompletion(program.name('demo'), 'bash')).toContain('works');
  });

  it('fails only when an unavailable function is used', () => {
    const missing = lazyFunction<() => void>('Feature', () => {
      throw new Error('missing module');
    });
    expect(() => missing()).toThrow('Feature is not available');
    expect(lazyFunction('Sum', () => (a: number, b: number) => a + b)(1, 2)).toBe(3);
  });
});
