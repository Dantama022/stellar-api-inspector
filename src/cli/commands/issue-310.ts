/**
 * ISSUE-310: Stellar Core Graceful Shutdown and Restart Readiness Diagnostics
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import {
  diagnoseShutdownReadiness,
  ShutdownDiagnosticsInput,
  ProcessExitEvidence,
  ServiceManagerStatus,
} from '../../services/stellar-core-shutdown-diagnostics';
import { formatCoreShutdownDiagnosticsReport } from '../../output/stellar-core-shutdown-diagnostics-report';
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

export function registerIssue310Commands(program: Command): void {
  program
    .command('core-shutdown-diagnostics')
    .description(
      'Evaluate Stellar Core shutdown and restart readiness from process, service, and log evidence (ISSUE-310)',
    )
    .option(
      '--process-file <path>',
      'JSON file containing ProcessExitEvidence (processRunning, exitCode, terminationSignal, pid)',
    )
    .option(
      '--service-file <path>',
      'JSON file containing ServiceManagerStatus (manager, active, restartCount, rawStatus, …)',
    )
    .option(
      '--log-file <path>',
      'Text file containing recent Stellar Core log lines to scan for shutdown/startup events',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        processFile?: string;
        serviceFile?: string;
        logFile?: string;
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        if (!options.processFile && !options.serviceFile && !options.logFile) {
          fail(
            'Provide at least one input: --process-file, --service-file, or --log-file.',
            options.json,
          );
        }

        const input: ShutdownDiagnosticsInput = {};

        if (options.processFile) {
          input.processEvidence = readJsonFile(
            options.processFile,
            'process file',
            options.json,
          ) as ProcessExitEvidence;
        }

        if (options.serviceFile) {
          input.serviceManagerStatus = readJsonFile(
            options.serviceFile,
            'service file',
            options.json,
          ) as ServiceManagerStatus;
        }

        if (options.logFile) {
          let raw: string;
          try {
            raw = fs.readFileSync(options.logFile, 'utf8');
          } catch (err) {
            fail(
              `Unable to read log file '${options.logFile}': ${err instanceof Error ? err.message : String(err)}`,
              options.json, exitCodeForError(err),
            );
          }
          input.logLines = raw.split('\n').filter((l) => l.trim().length > 0);
        }

        let report;
        try {
          report = diagnoseShutdownReadiness(input);
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }

        emit(report, options, formatCoreShutdownDiagnosticsReport(report));

        if (report.status === 'abnormal') reportFindings('error');
      },
    );
}
