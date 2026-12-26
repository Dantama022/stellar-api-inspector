/**
 * CLI commands for configuration discovery, peer diagnostics and event profiles
 * (ISSUE-351, ISSUE-352, ISSUE-353, ISSUE-354).
 */

import { Command } from 'commander';
import fs from 'fs';
import { env } from 'process';
import { outputJsonError } from '../../output/json';
import {
  applyEventProfiles,
  formatEventProfileReport,
  parseEventRecords,
  parseProfileFile,
} from '../../services/soroban-event-profiles';
import {
  discoverStellarConfigs,
  formatConfigDiscovery,
} from '../../services/stellar-config-discovery';
import {
  formatPeerConfigReport,
  validatePeerConfigFile,
} from '../../services/stellar-core-peer-config-validation';
import {
  auditPeerIdentities,
  fetchPeerSource,
  formatPeerIdentityReport,
  parsePeerFile,
} from '../../services/stellar-core-peer-identity-audit';

const collect = (value: string, previous: string[]): string[] => [...previous, value];

/** Prints a report. Exits with code 1 on errors or when `isClean` rejects the report. */
async function run<T>(
  json: boolean | undefined,
  inspect: () => T | Promise<T>,
  format: (report: T) => string,
  isClean: (report: T) => boolean,
): Promise<void> {
  try {
    const report = await inspect();
    const text = json ? JSON.stringify({ ok: true, data: report }, null, 2) : format(report);
    process.stdout.write(text + '\n');
    if (!isClean(report)) process.exitCode = 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (json) outputJsonError(message);
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = 1;
  }
}

function parsePositiveInteger(value: string, option: string): number {
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`${option} must be a positive integer.`);
  return Number(value);
}

export function registerConfigPeerEventDiagnosticsCommands(program: Command): void {
  program
    .command('config-discover [paths...]')
    .description('Find Stellar configuration files without showing secrets (ISSUE-351)')
    .option(
      '--search-dir <dir>',
      'Project directory to search instead of the current one (repeatable)',
      collect,
      [] as string[],
    )
    .option('--validate [path]', 'Validate the selected candidate, or the given one')
    .option('-j, --json', 'Output raw JSON')
    .action(
      (
        paths: string[],
        options: { searchDir: string[]; validate?: string | true; json?: boolean },
      ) =>
        run(
          options.json,
          () =>
            discoverStellarConfigs({
              paths,
              searchDirs: options.searchDir,
              env,
              validate: options.validate,
            }),
          formatConfigDiscovery,
          (r) => r.selected !== null,
        ),
    );

  program
    .command('core-peer-config <config>')
    .description('Validate peer settings in a Stellar Core configuration file (ISSUE-352)')
    .option('-j, --json', 'Output raw JSON')
    .action((config: string, options: { json?: boolean }) =>
      run(
        options.json,
        () => validatePeerConfigFile(config),
        formatPeerConfigReport,
        (r) => r.status !== 'invalid',
      ),
    );

  program
    .command('soroban-event-profile <events>')
    .description('Decode Soroban events with user-supplied profiles (ISSUE-353)')
    .requiredOption('--profile-file <path>', 'JSON or YAML file with decoding profiles')
    .option('--profile <name>', 'Use only the profile with this name')
    .option('-j, --json', 'Output raw JSON')
    .action(
      (events: string, options: { profileFile: string; profile?: string; json?: boolean }) =>
        run(
          options.json,
          () => {
            const profiles = parseProfileFile(
              fs.readFileSync(options.profileFile, 'utf8'),
              options.profileFile,
            );
            const text = fs.readFileSync(events === '-' ? 0 : events, 'utf8');
            return applyEventProfiles(parseEventRecords(text), profiles, options.profile);
          },
          formatEventProfileReport,
          (r) => r.summary.decoded === r.events.length,
        ),
    );

  program
    .command('core-peer-identity [files...]')
    .description('Audit peer identities reported by a Stellar Core node (ISSUE-354)')
    .option(
      '--url <url>',
      'Administrative HTTP endpoint of a node to query (repeatable)',
      collect,
      [] as string[],
    )
    .option('--expected-network <network>', 'Passphrase, or public, testnet or futurenet')
    .option('--expected-overlay-version <n>', 'Overlay version that peers should report')
    .option('--timeout <ms>', 'Request timeout in milliseconds', '10000')
    .option('-j, --json', 'Output raw JSON')
    .action(
      (
        files: string[],
        options: {
          url: string[];
          expectedNetwork?: string;
          expectedOverlayVersion?: string;
          timeout: string;
          json?: boolean;
        },
      ) =>
        run(
          options.json,
          async () => {
            const timeout = parsePositiveInteger(options.timeout, '--timeout');
            const overlayVersion =
              options.expectedOverlayVersion === undefined
                ? undefined
                : parsePositiveInteger(
                    options.expectedOverlayVersion,
                    '--expected-overlay-version',
                  );
            const saved = files.map((file) => parsePeerFile(fs.readFileSync(file, 'utf8'), file));
            const live = await Promise.all(options.url.map((url) => fetchPeerSource(url, timeout)));
            return auditPeerIdentities([...saved, ...live], {
              network: options.expectedNetwork,
              overlayVersion,
            });
          },
          formatPeerIdentityReport,
          (r) => r.summary.warnings === 0,
        ),
    );
}
