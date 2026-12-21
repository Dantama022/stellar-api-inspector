/**
 * ISSUE-355: Shell completion scripts, generated from the registered commander commands.
 */

import { Argument, Command, Option } from 'commander';

export const COMPLETION_SHELLS = ['bash', 'zsh', 'fish'] as const;
export type CompletionShell = (typeof COMPLETION_SHELLS)[number];

interface CompletionOption {
  /** For example ["-j", "--json"]. */
  flags: string[];
  description: string;
  takesValue: boolean;
  choices: string[];
}

export interface CompletionNode {
  /** Command names from the root, for example ["config-profile", "create"]. */
  path: string[];
  description: string;
  options: CompletionOption[];
  argumentChoices: string[];
  subcommands: CompletionNode[];
}

const firstLine = (text: string): string => text.split('\n')[0].trim();

/** Describes the visible commands. Hidden commands and options follow commander's help rules. */
export function describeCommands(command: Command, path: string[] = []): CompletionNode {
  const help = command.createHelp();
  const seen = new Set<string>();
  const subcommands = help.visibleCommands(command).filter((sub) => {
    if (seen.has(sub.name())) return false;
    seen.add(sub.name());
    return true;
  });
  return {
    path,
    description: firstLine(command.description()),
    options: help.visibleOptions(command).map((option: Option) => ({
      flags: [option.short, option.long].filter((flag): flag is string => Boolean(flag)),
      description: firstLine(option.description),
      takesValue: option.required || option.optional,
      choices: option.argChoices ?? [],
    })),
    argumentChoices: (command.registeredArguments ?? []).flatMap(
      (argument: Argument) => argument.argChoices ?? [],
    ),
    subcommands: subcommands.map((sub) => describeCommands(sub, [...path, sub.name()])),
  };
}

const flatten = (node: CompletionNode): CompletionNode[] => [
  node,
  ...node.subcommands.flatMap(flatten),
];
const pathOf = (node: CompletionNode): string => node.path.join(' ');
const wordsOf = (node: CompletionNode): string[] => [
  ...node.subcommands.map((sub) => sub.path[sub.path.length - 1]),
  ...node.argumentChoices,
];
/** Quotes text for Bash and Zsh. */
const quote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;
/** Fish also treats backslashes inside single quotes as escapes. */
const quoteFish = (text: string): string =>
  `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** `case` branches that follow the typed words down the command tree. */
function pathBranches(nodes: CompletionNode[], indent: string): string[] {
  return nodes
    .filter((node) => node.path.length > 0)
    .map((node) => {
      const parent = node.path.slice(0, -1).join(' ');
      const name = node.path[node.path.length - 1];
      return `${indent}${quote(`${parent}|${name}`)}) command_path=${quote(pathOf(node))} ;;`;
    });
}

/** `case` branches for options that take a value, keyed by command path and option. */
function valueBranches(nodes: CompletionNode[], render: (choices: string[]) => string): string[] {
  return nodes.flatMap((node) =>
    node.options
      .filter((option) => option.takesValue)
      .map((option) => {
        const patterns = option.flags.map((flag) => quote(`${pathOf(node)}|${flag}`)).join('|');
        return `    ${patterns}) ${render(option.choices)} ;;`;
      }),
  );
}

function bashScript(root: CompletionNode, program: string, fn: string): string {
  const nodes = flatten(root);
  return [
    `# Bash completion for ${program}`,
    `${fn}() {`,
    '  local current="${COMP_WORDS[COMP_CWORD]}" previous="${COMP_WORDS[COMP_CWORD-1]}"',
    '  local command_path="" words="" options="" i',
    '  COMPREPLY=()',
    '  for ((i = 1; i < COMP_CWORD; i++)); do',
    '    case "$command_path|${COMP_WORDS[i]}" in',
    ...pathBranches(nodes, '      '),
    '    esac',
    '  done',
    '  # An empty reply makes Bash fall back to file names.',
    '  case "$command_path|$previous" in',
    ...valueBranches(nodes, (choices) =>
      choices.length > 0
        ? `COMPREPLY=($(compgen -W ${quote(choices.join(' '))} -- "$current")); return`
        : 'return',
    ),
    '  esac',
    '  case "$command_path" in',
    ...nodes.map((node) => {
      const options = node.options.flatMap((option) => option.flags).join(' ');
      return `    ${quote(pathOf(node))}) words=${quote(wordsOf(node).join(' '))} options=${quote(options)} ;;`;
    }),
    '  esac',
    '  if [[ "$current" == -* ]]; then',
    '    COMPREPLY=($(compgen -W "$options" -- "$current"))',
    '  elif [[ -n "$words" ]]; then',
    '    COMPREPLY=($(compgen -W "$words" -- "$current"))',
    '  fi',
    '}',
    `complete -o bashdefault -o default -F ${fn} ${program}`,
    '',
  ].join('\n');
}

function zshScript(root: CompletionNode, program: string, fn: string): string {
  const nodes = flatten(root);
  const item = (name: string, description: string) =>
    quote(`${name.replace(/:/g, '\\:')}${description ? `:${description}` : ''}`);
  const list = (items: string[]) => `(${items.join(' ')})`;
  return [
    `#compdef ${program}`,
    `${fn}() {`,
    '  local command_path="" word',
    '  local -a commands options',
    '  for word in "${(@)words[2,CURRENT-1]}"; do',
    '    case "$command_path|$word" in',
    ...pathBranches(nodes, '      '),
    '    esac',
    '  done',
    '  case "$command_path|${words[CURRENT-1]}" in',
    ...valueBranches(nodes, (choices) =>
      choices.length > 0 ? `compadd -- ${choices.map(quote).join(' ')}; return` : '_files; return',
    ),
    '  esac',
    '  case "$command_path" in',
    ...nodes.map((node) => {
      const commands = [
        ...node.subcommands.map((sub) => item(sub.path[sub.path.length - 1], sub.description)),
        ...node.argumentChoices.map((choice) => item(choice, '')),
      ];
      const options = node.options.flatMap((option) =>
        option.flags.map((flag) => item(flag, option.description)),
      );
      return `    ${quote(pathOf(node))}) commands=${list(commands)} options=${list(options)} ;;`;
    }),
    '  esac',
    '  if [[ "$PREFIX" == -* ]]; then',
    "    _describe -o 'option' options",
    '  elif (( ${#commands} )); then',
    "    _describe 'command' commands",
    '  else',
    '    _files',
    '  fi',
    '}',
    '# Works both from fpath and when sourced.',
    `if [[ "\${funcstack[1]}" == ${quote(fn)} ]]; then`,
    `  ${fn} "$@"`,
    'else',
    `  compdef ${fn} ${program}`,
    'fi',
    '',
  ].join('\n');
}

function fishScript(root: CompletionNode, program: string, fn: string): string {
  const lines = [
    `# Fish completion for ${program}`,
    '# Succeeds when the typed words start with the given command path.',
    `function ${fn}_in`,
    '  set -l typed (commandline -opc)',
    '  set -e typed[1]',
    '  test (count $typed) -ge (count $argv); or return 1',
    '  for i in (seq (count $argv))',
    '    test "$typed[$i]" = "$argv[$i]"; or return 1',
    '  end',
    'end',
    '# Succeeds when exactly the given command path has been typed.',
    `function ${fn}_at`,
    '  test (count (commandline -opc)) -eq (math (count $argv) + 1); and ' + `${fn}_in $argv`,
    'end',
  ];
  for (const node of flatten(root)) {
    const path = node.path.join(' ');
    const at = `complete -c ${program} -n ${quoteFish(`${fn}_at ${path}`.trim())}`;
    for (const sub of node.subcommands) {
      const name = sub.path[sub.path.length - 1];
      lines.push(`${at} -f -a ${quoteFish(name)} -d ${quoteFish(sub.description)}`);
    }
    if (node.argumentChoices.length > 0) {
      lines.push(`${at} -f -a ${quoteFish(node.argumentChoices.join(' '))}`);
    }
    // Root options are only valid before a command.
    const condition = path === '' ? `${fn}_at` : `${fn}_in ${path}`;
    for (const option of node.options) {
      const flags = option.flags.map((flag) =>
        flag.startsWith('--') ? `-l ${quoteFish(flag.slice(2))}` : `-s ${quoteFish(flag.slice(1))}`,
      );
      const value = option.takesValue
        ? option.choices.length > 0
          ? ` -x -a ${quoteFish(option.choices.join(' '))}`
          : ' -r'
        : '';
      lines.push(
        `complete -c ${program} -n ${quoteFish(condition)} ${flags.join(' ')}${value} -d ${quoteFish(option.description)}`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

export function generateCompletion(program: Command, shell: string): string {
  const root = describeCommands(program);
  const name = program.name();
  const fn = `_${name.replace(/[^A-Za-z0-9]/g, '_')}`;
  switch (shell) {
    case 'bash':
      return bashScript(root, name, fn);
    case 'zsh':
      return zshScript(root, name, fn);
    case 'fish':
      return fishScript(root, name, `_${fn}`);
    default:
      throw new Error(
        `Unsupported shell "${shell}". Supported shells: ${COMPLETION_SHELLS.join(', ')}.`,
      );
  }
}
