/**
 * ISSUE-309: Soroban RPC Interaction Recording and Replay Harness
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import {
  buildRecording,
  replayRecording,
  RecordInput,
  ReplayInput,
  RpcRecording,
} from '../../services/soroban-rpc-recorder';
import {
  formatRpcRecordingReport,
  formatRpcReplayReport,
} from '../../output/soroban-rpc-recorder-report';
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

function collect(value: string, previous: string[]): string[] {
  return previous.concat([value]);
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

export function registerIssue309Commands(program: Command): void {
  // -------------------------------------------------------------------------
  // rpc-record: build a validated recording from raw captured exchanges
  // -------------------------------------------------------------------------
  program
    .command('rpc-record')
    .description(
      'Build a validated Soroban RPC recording from captured JSON-RPC exchanges (ISSUE-309)',
    )
    .requiredOption(
      '--exchanges-file <path>',
      'JSON file containing an array of raw RPC exchange objects',
    )
    .option('--save <path>', 'Save the resulting recording JSON to this file')
    .option('--redact', 'Redact default sensitive fields before saving')
    .option(
      '--redact-field <path>',
      'Additional dot-path field to redact (repeatable, e.g. "params.auth")',
      collect,
      [] as string[],
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save report output to file')
    .action(
      (options: {
        exchangesFile: string;
        save?: string;
        redact?: boolean;
        redactField: string[];
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        const rawExchanges = readJsonFile(options.exchangesFile, 'exchanges file', options.json);
        if (!Array.isArray(rawExchanges)) {
          fail('--exchanges-file must contain a JSON array of exchange objects.', options.json);
        }

        let report;
        try {
          const input: RecordInput = {
            rawExchanges: rawExchanges as RecordInput['rawExchanges'],
            redact: !!options.redact,
            extraRedactFields: options.redactField,
          };
          report = buildRecording(input);
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }

        if (options.save) {
          fs.writeFileSync(options.save, JSON.stringify(report.recording, null, 2), 'utf8');
          process.stderr.write(chalk.green(`[SUCCESS] Recording saved to ${options.save}\n`));
        }

        emit(report, options, formatRpcRecordingReport(report));

        if (report.status === 'invalid') reportFindings('error');
      },
    );

  // -------------------------------------------------------------------------
  // rpc-replay: replay a saved recording through the mock transport
  // -------------------------------------------------------------------------
  program
    .command('rpc-replay')
    .description(
      'Replay a saved Soroban RPC recording through a local mock transport (ISSUE-309)',
    )
    .requiredOption('--recording-file <path>', 'JSON file containing a saved RPC recording')
    .option(
      '--methods <method>',
      'Only replay exchanges for this method name (repeatable)',
      collect,
      [] as string[],
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save report output to file')
    .action(
      (options: {
        recordingFile: string;
        methods: string[];
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        const rawRecording = readJsonFile(options.recordingFile, 'recording file', options.json);

        let report;
        try {
          const input: ReplayInput = {
            recording: rawRecording as RpcRecording,
            filterMethods: options.methods,
          };
          report = replayRecording(input);
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }

        emit(report, options, formatRpcReplayReport(report));

        if (report.status === 'invalid') reportFindings('error');
      },
    );
}
