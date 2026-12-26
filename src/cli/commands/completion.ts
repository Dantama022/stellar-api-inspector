/** ISSUE-355: CLI command that prints shell completion scripts. */

import { Argument, Command } from 'commander';
import { COMPLETION_SHELLS, generateCompletion } from '../../services/shell-completion';

export function registerCompletionCommand(program: Command): void {
  program
    .command('completion')
    .description('Print a shell completion script (ISSUE-355)')
    .addArgument(new Argument('<shell>', 'Shell to generate the script for').choices(COMPLETION_SHELLS))
    .addHelpText(
      'after',
      '\nThe script is only printed; shell configuration files are never changed.\nSee docs/shell-completion.md for installation.',
    )
    .action((shell: string) => {
      process.stdout.write(generateCompletion(program, shell));
    });
}
