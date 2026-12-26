/**
 * ISSUE-360: Offline Diagnostic Replay Mode
 *
 * CLI commands:
 *   replay verify  <manifest>         — validate a manifest and check fixture integrity
 *   replay run     <manifest> <cmd>   — run a supported inspection command against captured fixtures
 */

import { Command } from 'commander';
import fs from 'fs';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { outputJsonError } from '../../output/json';
import { formatTable } from '../../utils/formatters';
import { loadManifest, ManifestDiagnostic } from '../../services/replay-manifest';
import {
  createReplayProvider,
  ReplayAmbiguousFixtureError,
  ReplayMissingFixtureError,
  ReplayProvider,
  ReplayUnsupportedCommandError,
} from '../../services/replay-provider';

// ---------------------------------------------------------------------------
// Output helper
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

function fail(message: string, json?: boolean): never {
  if (json) outputJsonError(message);
  process.stderr.write(chalk.red(`Error: ${message}\n`));
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Diagnostic rendering
// ---------------------------------------------------------------------------

function renderDiagnostics(
  diagnostics: ManifestDiagnostic[],
  json: boolean | undefined,
): void {
  for (const d of diagnostics) {
    const prefix = d.level === 'error' ? chalk.red('✗') : chalk.yellow('⚠');
    const loc = d.fixtureIndex !== undefined ? ` [fixture ${d.fixtureIndex}]` : '';
    if (!json) process.stderr.write(`${prefix}${loc} ${d.message}\n`);
  }
}

// ---------------------------------------------------------------------------
// Built-in replay commands
//
// Each entry maps a command name to a function that accepts a ReplayProvider
// and returns a formatted text report.
// ---------------------------------------------------------------------------

type ReplayCommandFn = (provider: ReplayProvider) => string;

const REPLAY_COMMANDS: Record<string, ReplayCommandFn> = {
  'replay-horizon-health': (provider) => {
    const response = provider.getHorizonFixture<Record<string, unknown>>('/');
    const data = response.data;
    let text = `\n${chalk.bold.magenta('=== [REPLAYED DIAGNOSTIC DATA] Horizon Health ===')}`;
    text += chalk.magenta(`\n  Captured at: ${response.capturedAt ?? 'unknown'}`);
    text += chalk.magenta(`\n  HTTP status:  ${response.httpStatus}`);
    text += '\n\n';

    const rows: string[][] = [
      ['Property', 'Value'],
      ['network_passphrase', String(data['network_passphrase'] ?? 'N/A')],
      ['horizon_version', String(data['horizon_version'] ?? 'N/A')],
      ['core_version', String(data['core_version'] ?? 'N/A')],
      ['history_latest_ledger', String(data['history_latest_ledger'] ?? 'N/A')],
      ['core_latest_ledger', String(data['core_latest_ledger'] ?? 'N/A')],
      ['protocol_version', String(data['protocol_version'] ?? 'N/A')],
    ];
    text += formatTable(rows);
    return text;
  },

  'replay-soroban-health': (provider) => {
    const response = provider.getSorobanFixture<Record<string, unknown>>('getHealth');
    const data = response.data;
    let text = `\n${chalk.bold.magenta('=== [REPLAYED DIAGNOSTIC DATA] Soroban RPC Health ===')}`;
    text += chalk.magenta(`\n  Captured at: ${response.capturedAt ?? 'unknown'}`);
    if (response.wasRpcError) text += chalk.red('\n  ⚠ Original response was an RPC error');
    text += '\n\n';

    const rows: string[][] = [
      ['Property', 'Value'],
      ['status', String(data?.['status'] ?? 'N/A')],
    ];
    text += formatTable(rows);
    return text;
  },

  'replay-soroban-network': (provider) => {
    const response = provider.getSorobanFixture<Record<string, unknown>>('getNetwork');
    const data = response.data;
    let text = `\n${chalk.bold.magenta('=== [REPLAYED DIAGNOSTIC DATA] Soroban Network ===')}`;
    text += chalk.magenta(`\n  Captured at: ${response.capturedAt ?? 'unknown'}`);
    if (response.wasRpcError) text += chalk.red('\n  ⚠ Original response was an RPC error');
    text += '\n\n';

    const rows: string[][] = [
      ['Property', 'Value'],
      ['networkPassphrase', String(data?.['networkPassphrase'] ?? data?.['passphrase'] ?? 'N/A')],
      ['protocolVersion', String(data?.['protocolVersion'] ?? 'N/A')],
    ];
    text += formatTable(rows);
    return text;
  },

  'replay-soroban-latest-ledger': (provider) => {
    const response = provider.getSorobanFixture<Record<string, unknown>>('getLatestLedger');
    const data = response.data;
    let text = `\n${chalk.bold.magenta('=== [REPLAYED DIAGNOSTIC DATA] Soroban Latest Ledger ===')}`;
    text += chalk.magenta(`\n  Captured at: ${response.capturedAt ?? 'unknown'}`);
    if (response.wasRpcError) text += chalk.red('\n  ⚠ Original response was an RPC error');
    text += '\n\n';

    const rows: string[][] = [
      ['Property', 'Value'],
      ['sequence', String(data?.['sequence'] ?? 'N/A')],
      ['closedAt', String(data?.['closedAt'] ?? data?.['closeTime'] ?? 'N/A')],
    ];
    text += formatTable(rows);
    return text;
  },

  'replay-horizon-fee-stats': (provider) => {
    const response = provider.getHorizonFixture<Record<string, unknown>>('/fee_stats');
    const data = response.data;
    let text = `\n${chalk.bold.magenta('=== [REPLAYED DIAGNOSTIC DATA] Horizon Fee Stats ===')}`;
    text += chalk.magenta(`\n  Captured at: ${response.capturedAt ?? 'unknown'}`);
    text += chalk.magenta(`\n  HTTP status:  ${response.httpStatus}`);
    text += '\n\n';

    const fc = (data?.['fee_charged'] as Record<string, unknown>) ?? {};
    const rows: string[][] = [
      ['Property', 'Value'],
      ['last_ledger_base_fee', String(data?.['last_ledger_base_fee'] ?? 'N/A')],
      ['ledger_capacity_usage', String(data?.['ledger_capacity_usage'] ?? 'N/A')],
      ['fee_charged.min', String(fc['min'] ?? 'N/A')],
      ['fee_charged.max', String(fc['max'] ?? 'N/A')],
      ['fee_charged.p50', String(fc['p50'] ?? 'N/A')],
      ['fee_charged.p99', String(fc['p99'] ?? 'N/A')],
    ];
    text += formatTable(rows);
    return text;
  },

  'replay-horizon-ledger': (provider) => {
    // We retrieve the first ledger fixture — in real integration a sequence
    // number option would narrow the lookup; here we serve the first match.
    const response = provider.getHorizonFixture<Record<string, unknown>>(
      '/ledgers',
      'GET',
    );
    const data = response.data;
    let text = `\n${chalk.bold.magenta('=== [REPLAYED DIAGNOSTIC DATA] Horizon Ledger ===')}`;
    text += chalk.magenta(`\n  Captured at: ${response.capturedAt ?? 'unknown'}`);
    text += chalk.magenta(`\n  HTTP status:  ${response.httpStatus}`);
    text += '\n\n';

    const rows: string[][] = [
      ['Property', 'Value'],
      ['sequence', String(data?.['sequence'] ?? 'N/A')],
      ['hash', String(data?.['hash'] ?? 'N/A')],
      ['closed_at', String(data?.['closed_at'] ?? 'N/A')],
      ['transaction_count', String(data?.['transaction_count'] ?? 'N/A')],
      ['operation_count', String(data?.['operation_count'] ?? 'N/A')],
    ];
    text += formatTable(rows);
    return text;
  },
};

const SUPPORTED_REPLAY_COMMANDS = Object.keys(REPLAY_COMMANDS);

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerIssue360Commands(program: Command): void {
  const replay = program
    .command('replay')
    .description(
      'Offline diagnostic replay mode: run inspection workflows against captured API fixtures without contacting live Stellar services (ISSUE-360)',
    );

  // ── replay verify ──────────────────────────────────────────────────────

  replay
    .command('verify <manifest>')
    .description(
      'Validate a replay manifest file, check fixture integrity, and list supported commands',
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(async (manifestPath: string, options: { json?: boolean; output?: string }) => {
      if (options.json) logger.setJsonMode(true);

      const result = loadManifest(manifestPath);
      renderDiagnostics(result.diagnostics, options.json);

      if (!result.manifest) {
        fail(
          `Manifest is invalid. Resolve the errors above before running replay.`,
          options.json,
        );
      }

      const m = result.manifest;

      const summary = {
        version: m.version,
        name: m.name ?? '(unnamed)',
        createdAt: m.createdAt ?? 'unknown',
        fixtureCount: m.fixtures.length,
        horizonFixtures: m.fixtures.filter((f) => f.kind === 'horizon').length,
        sorobanFixtures: m.fixtures.filter((f) => f.kind === 'soroban').length,
        redacted: m.redacted ?? false,
        integrityOk: result.integrityOk,
        warnings: result.diagnostics.filter((d) => d.level === 'warning').length,
        supportedCommands: m.supportedCommands ?? '(all)',
      };

      let text =
        `\n${chalk.bold.green('=== Replay Manifest Verification ===')}\n\n` +
        formatTable([
          ['Property', 'Value'],
          ['Manifest version', summary.version],
          ['Dataset name', summary.name],
          ['Created at', summary.createdAt],
          ['Total fixtures', String(summary.fixtureCount)],
          ['Horizon fixtures', String(summary.horizonFixtures)],
          ['Soroban fixtures', String(summary.sorobanFixtures)],
          ['Redacted', summary.redacted ? chalk.yellow('YES') : 'No'],
          ['Integrity', summary.integrityOk ? chalk.green('OK') : chalk.red('FAILED')],
          ['Warnings', summary.warnings > 0 ? chalk.yellow(String(summary.warnings)) : '0'],
          [
            'Supported commands',
            Array.isArray(summary.supportedCommands)
              ? summary.supportedCommands.join(', ')
              : '(all)',
          ],
        ]);

      if (!result.integrityOk) {
        text += chalk.red('\n✗ One or more fixtures failed integrity verification.\n');
      } else {
        text += chalk.green('\n✓ All fixture digests verified successfully.\n');
      }

      text +=
        `\n${chalk.bold.cyan('--- Available replay commands ---')}\n` +
        SUPPORTED_REPLAY_COMMANDS.map((c) => `  ${chalk.cyan(c)}`).join('\n') +
        '\n';

      emit(summary, options, text);

      if (!result.integrityOk) process.exitCode = 1;
    });

  // ── replay run ─────────────────────────────────────────────────────────

  replay
    .command('run <manifest> <command>')
    .description(
      `Run a supported inspection command against captured fixtures.\n` +
        `Supported commands: ${SUPPORTED_REPLAY_COMMANDS.join(', ')}`,
    )
    .option('-j, --json', 'Output raw JSON')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      async (
        manifestPath: string,
        commandName: string,
        options: { json?: boolean; output?: string },
      ) => {
        if (options.json) logger.setJsonMode(true);

        // ── Load manifest ──────────────────────────────────────────────
        const result = loadManifest(manifestPath);
        renderDiagnostics(result.diagnostics, options.json);

        if (!result.manifest) {
          fail(
            `Manifest is invalid. Run "replay verify ${manifestPath}" for details.`,
            options.json,
          );
        }

        // ── Warn on integrity failures — do not silently continue ──────
        if (!result.integrityOk) {
          fail(
            `One or more fixtures failed integrity verification in "${manifestPath}". ` +
              `Resolve the digest mismatches before replaying.`,
            options.json,
          );
        }

        // ── Validate the requested command ─────────────────────────────
        if (!SUPPORTED_REPLAY_COMMANDS.includes(commandName)) {
          fail(
            `"${commandName}" is not a supported replay command. ` +
              `Supported commands: ${SUPPORTED_REPLAY_COMMANDS.join(', ')}`,
            options.json,
          );
        }

        const provider = createReplayProvider(result.manifest, { enforceCommandSupport: true });

        try {
          provider.assertCommandSupported(commandName);
        } catch (err) {
          if (err instanceof ReplayUnsupportedCommandError) {
            fail(err.message, options.json);
          }
          throw err;
        }

        // ── Execute the replay command ─────────────────────────────────
        const fn = REPLAY_COMMANDS[commandName]!;
        let reportText: string;

        try {
          reportText = fn(provider);
        } catch (err) {
          if (
            err instanceof ReplayMissingFixtureError ||
            err instanceof ReplayAmbiguousFixtureError
          ) {
            fail(err.message, options.json);
          }
          throw err;
        }

        // Prepend the replay banner so output is never mistaken for live data
        const banner =
          chalk.bold.magenta(
            `\n⏮  REPLAYED DIAGNOSTIC DATA — not a live observation\n` +
              `   Source: ${manifestPath}\n` +
              (result.manifest.name ? `   Dataset: ${result.manifest.name}\n` : '') +
              (result.manifest.redacted ? chalk.yellow('   ⚠ Dataset contains redacted fields\n') : ''),
          ) + '\n';

        emit({ command: commandName, manifest: manifestPath }, options, banner + reportText);
      },
    );

  // ── replay list-commands ───────────────────────────────────────────────

  replay
    .command('list-commands')
    .description('List all supported replay command names')
    .option('-j, --json', 'Output raw JSON')
    .action((options: { json?: boolean }) => {
      if (options.json) {
        process.stdout.write(
          JSON.stringify({ ok: true, data: SUPPORTED_REPLAY_COMMANDS }, null, 2) + '\n',
        );
        return;
      }
      let text = `\n${chalk.bold.green('=== Supported Replay Commands ===')}\n`;
      for (const c of SUPPORTED_REPLAY_COMMANDS) {
        text += `  ${chalk.cyan(c)}\n`;
      }
      process.stdout.write(text + '\n');
    });
}
