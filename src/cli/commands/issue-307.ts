/**
 * ISSUE-307: Stellar Core Consensus Quorum Availability and Validator Participation Monitor
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import {
  monitorQuorumValidators,
  MonitorInput,
  QuorumSlice,
  ValidatorObservation,
} from '../../services/quorum-validator-monitor';
import { formatQuorumValidatorMonitorReport } from '../../output/quorum-validator-monitor-report';
import { ExitCode, exitCodeForError, reportFindings } from '../exit-codes';

function emit(data: unknown, options: { json?: boolean; output?: string }, text: string): void {
  const out = options.json ? JSON.stringify({ ok: true, data }, null, 2) : text;
  if (options.output) {
    // eslint-disable-next-line no-control-regex
    fs.writeFileSync(options.output, out.replace(/\u001b\[[0-9;]*m/g, ''), 'utf8');
    process.stderr.write(chalk.green(`[SUCCESS] Output saved to ${options.output}\n`));
  } else {
    process.stdout.write(out + '\n');
  }
}

function fail(message: string, json?: boolean, exitCode: number = ExitCode.INVALID_INPUT): never {
  if (json) outputJsonError(message, exitCode);
  process.stderr.write(`${message}\n`);
  process.exit(exitCode);
}

function readJsonFile(filePath: string, label: string, json?: boolean): unknown {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    fail(
      `Unable to read ${label} '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    fail(
      `Invalid JSON in ${label} '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
}

export function registerIssue307Commands(program: Command): void {
  program
    .command('quorum-validator-monitor')
    .description(
      'Monitor validator participation and quorum slice availability from observation snapshots (ISSUE-307)',
    )
    .requiredOption(
      '--quorum-file <path>',
      'JSON file containing quorum slice definitions (array of QuorumSlice objects)',
    )
    .requiredOption(
      '--observations-file <path>',
      'JSON file containing validator observation snapshots (array of ValidatorObservation objects)',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        quorumFile: string;
        observationsFile: string;
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        const rawSlices = readJsonFile(options.quorumFile, 'quorum file', options.json);
        const rawObs = readJsonFile(options.observationsFile, 'observations file', options.json);

        const quorumSlices: QuorumSlice[] = Array.isArray(rawSlices)
          ? (rawSlices as QuorumSlice[])
          : ([rawSlices] as QuorumSlice[]);

        const observations: ValidatorObservation[] = Array.isArray(rawObs)
          ? (rawObs as ValidatorObservation[])
          : ([rawObs] as ValidatorObservation[]);

        let report;
        try {
          const input: MonitorInput = { quorumSlices, observations };
          report = monitorQuorumValidators(input);
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }

        emit(report, options, formatQuorumValidatorMonitorReport(report));

        if (report.status === 'degraded') reportFindings('error');
      },
    );
}
