/**
 * CLI commands for ISSUE-436: Stellar Core Peer Connection Churn and Stability Analysis.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import { runPeerChurnAnalysis } from '../../services/stellar-core-peer-churn-analysis';
import { formatPeerChurnAnalysisReport } from '../../output/stellar-core-peer-churn-analysis-report';
import { ExitCode, exitCodeForError, reportFindings } from '../exit-codes';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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
  process.stderr.write(`Error: ${message}\n`);
  process.exit(exitCode);
}

function readJsonFile(filePath: string, json?: boolean): unknown {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return fail(
      `Unable to read file '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
  try {
    return JSON.parse(content);
  } catch (err) {
    return fail(
      `Invalid JSON in '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerIssue436Commands(program: Command): void {
  program
    .command('core-peer-churn')
    .description(
      'Analyze Stellar Core peer connection churn and stability across observation snapshots (ISSUE-436)',
    )
    .option(
      '--snapshots <path>',
      'JSON file containing an array of peer snapshot objects, each with a "timestamp" and "peers" array',
    )
    .option(
      '--absence-tolerance <n>',
      'Number of consecutive absent snapshots before a peer is recorded as disconnected (default: 1)',
      '1',
    )
    .option(
      '--short-session-threshold <seconds>',
      'Session duration in seconds below which a session is flagged as short-lived (default: 60)',
      '60',
    )
    .option(
      '--churn-threshold <n>',
      'Number of reconnections above which a peer is flagged as churning (default: 2)',
      '2',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        snapshots?: string;
        absenceTolerance?: string;
        shortSessionThreshold?: string;
        churnThreshold?: string;
        json?: boolean;
        output?: string;
      }) => {
        if (options.json) logger.setJsonMode(true);

        if (!options.snapshots) {
          fail(
            'Provide --snapshots <path> pointing to a JSON file with peer snapshot data.',
            options.json,
          );
        }

        try {
          const snapshots = readJsonFile(options.snapshots!, options.json) as unknown[];
          if (!Array.isArray(snapshots)) {
            fail('The --snapshots file must contain a JSON array.', options.json);
          }

          const report = runPeerChurnAnalysis({
            snapshots: snapshots as any[],
            absenceToleranceIntervals: options.absenceTolerance
              ? parseInt(options.absenceTolerance, 10)
              : undefined,
            shortSessionThresholdSeconds: options.shortSessionThreshold
              ? parseInt(options.shortSessionThreshold, 10)
              : undefined,
            churnReconnectThreshold: options.churnThreshold
              ? parseInt(options.churnThreshold, 10)
              : undefined,
          });

          emit(report, options, formatPeerChurnAnalysisReport(report));

          if (report.summary.warningCount > 0 || report.summary.errorCount > 0) {
            reportFindings(report.summary.errorCount > 0 ? 'error' : 'warning');
          }
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }
      },
    );
}
