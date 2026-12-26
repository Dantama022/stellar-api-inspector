/**
 * ISSUE-334: CLI command for inspecting Ed25519 signed-payload signer entries.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { outputJsonError } from '../../output/json';
import { inspectSignedPayloadSigners } from '../../services/signed-payload-signer-inspection';
import { formatSignedPayloadSigners } from '../../output/signed-payload-signer-report';
import { ExitCode, exitCodeForError, reportFindings } from '../exit-codes';

function fail(message: string, json?: boolean, exitCode: number = ExitCode.INVALID_INPUT): never {
  if (json) outputJsonError(message, exitCode);
  process.stderr.write(`${chalk.red(message)}\n`);
  process.exit(exitCode);
}

function readInput(input: string, json?: boolean): string {
  if (input === '-') {
    try {
      return fs.readFileSync(0, 'utf8');
    } catch (err) {
      fail(`Cannot read stdin: ${(err as Error).message}`, json, exitCodeForError(err));
    }
  }
  if (fs.existsSync(input)) {
    try {
      return fs.readFileSync(input, 'utf8');
    } catch (err) {
      fail(`Cannot read ${input}: ${(err as Error).message}`, json, exitCodeForError(err));
    }
  }
  return input;
}

export function registerSignedPayloadSignerCommands(program: Command): void {
  program
    .command('signed-payload-signer <input>')
    .description(
      'Decode and validate an Ed25519 signed-payload signer (P...) or extract them from an account response JSON file (ISSUE-334)',
    )
    .option('-j, --json', 'Output raw JSON envelope')
    .option('-o, --output <path>', 'Save output to file')
    .addHelpText(
      'after',
      '\n<input> may be a P... strkey, a path to a JSON account response / signer file, or - for stdin.\n' +
        'Exits with code 1 when any signed-payload signer is invalid. Weights and thresholds are not evaluated.',
    )
    .action((inputArg: string, options: { json?: boolean; output?: string }) => {
      const raw = readInput(inputArg, options.json);
      const reports = inspectSignedPayloadSigners(raw);

      const out = options.json
        ? JSON.stringify({ ok: true, data: { reports } }, null, 2)
        : formatSignedPayloadSigners(reports);
      if (options.output) {
        // eslint-disable-next-line no-control-regex
        fs.writeFileSync(options.output, out.replace(/\u001b\[[0-9;]*m/g, ''), 'utf8');
        process.stderr.write(chalk.green(`[SUCCESS] Output saved to ${options.output}\n`));
      } else {
        process.stdout.write(out + '\n');
      }

      if (reports.some((r) => r.validation.status !== 'valid')) {
        reportFindings('error');
      }
    });
}
