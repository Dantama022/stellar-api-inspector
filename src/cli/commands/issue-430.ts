/**
 * CLI commands for ISSUE-430:
 * Soroban RPC Event Response Integrity and Cursor Continuity Audit.
 *
 * All commands are strictly read-only and diagnostic.
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { outputJsonError } from '../../output/json';
import {
  runSorobanEventIntegrityAudit,
  SorobanEventPage,
} from '../../services/soroban-event-integrity-audit';
import { formatSorobanEventIntegrityReport } from '../../output/soroban-event-integrity-audit-report';
import { ExitCode, exitCodeForError, reportFindings } from '../exit-codes';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emit(
  data: unknown,
  options: { json?: boolean; output?: string },
  text: string,
): void {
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

function readJsonFile<T>(filePath: string, json?: boolean): T {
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
    return JSON.parse(content) as T;
  } catch (err) {
    return fail(
      `Invalid JSON in '${filePath}': ${err instanceof Error ? err.message : String(err)}`,
      json, exitCodeForError(err),
    );
  }
}

// ---------------------------------------------------------------------------
// Command registration
// ---------------------------------------------------------------------------

export function registerIssue430Commands(program: Command): void {
  program
    .command('soroban-event-integrity-audit')
    .description(
      'Audit Soroban RPC getEvents response integrity and cursor continuity (ISSUE-430). ' +
        'Validates event ID uniqueness, cursor monotonicity, page boundary continuity, and ' +
        'ledger sequence consistency across one or more paginated response pages.',
    )
    .option(
      '--pages <paths...>',
      'One or more JSON files, each containing a single getEvents response page ' +
        '(object with an "events" array and optional "cursor" and "latestLedger" fields). ' +
        'Pages are processed in the order supplied.',
    )
    .option(
      '--pages-file <path>',
      'JSON file containing an array of getEvents response pages ' +
        '(alternative to --pages when all pages are stored in one file).',
    )
    .option(
      '--start-ledger <n>',
      'Start ledger of the queried range (inclusive). Used to flag out-of-range events.',
    )
    .option(
      '--end-ledger <n>',
      'End ledger of the queried range (inclusive). Used to flag out-of-range events.',
    )
    .option(
      '--flag-ledger-gaps',
      'Emit an informational finding for ledger sequences within the observed range that have no events. ' +
        'Off by default because a ledger may legitimately contain no matching events.',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      (options: {
        pages?: string[];
        pagesFile?: string;
        startLedger?: string;
        endLedger?: string;
        flagLedgerGaps?: boolean;
        json?: boolean;
        output?: string;
      }) => {
        if (!options.pages && !options.pagesFile) {
          fail(
            'Provide at least one of --pages <paths...> or --pages-file <path>.',
            options.json,
          );
        }

        let pages: SorobanEventPage[] = [];

        if (options.pagesFile) {
          const loaded = readJsonFile<SorobanEventPage | SorobanEventPage[]>(
            options.pagesFile,
            options.json,
          );
          if (Array.isArray(loaded)) {
            pages = loaded;
          } else {
            // Single page object
            pages = [loaded];
          }
        }

        if (options.pages) {
          for (let i = 0; i < options.pages.length; i++) {
            const filePath = options.pages[i];
            const loaded = readJsonFile<SorobanEventPage>(filePath, options.json);
            // Attach a label derived from the filename if the page has none
            if (!loaded.label) {
              loaded.label = filePath.replace(/^.*[\\/]/, '').replace(/\.json$/, '');
            }
            pages.push(loaded);
          }
        }

        try {
          const report = runSorobanEventIntegrityAudit({
            pages,
            startLedger: options.startLedger ? parseInt(options.startLedger, 10) : undefined,
            endLedger: options.endLedger ? parseInt(options.endLedger, 10) : undefined,
            flagLedgerGaps: options.flagLedgerGaps ?? false,
          });

          emit(report, options, formatSorobanEventIntegrityReport(report));

          if (report.summary.errorCount > 0) reportFindings('error');
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err), options.json, exitCodeForError(err));
        }
      },
    );
}
