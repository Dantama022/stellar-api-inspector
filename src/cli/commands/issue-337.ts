/**
 * ISSUE-337: Account Public Key Encoding and Identity Fingerprint Inspector
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { formatTable } from '../../utils/formatters';
import { outputJson, outputJsonError } from '../../output/json';
import {
  AccountPublicKeyFingerprintReport,
  inspectAccountPublicKeyFingerprints,
} from '../../inspectors/account-public-key-fingerprint';
import { ExitCode, reportFindings } from '../exit-codes';

function formatReport(report: AccountPublicKeyFingerprintReport): string {
  let text = `\n${chalk.bold.green('=== Account Public Key Fingerprints ===')}\n\n`;
  text += formatTable([
    ['Field', 'Value'],
    ['Fingerprint algorithm', report.fingerprintAlgorithm],
    ['Fingerprint input', 'raw 32-byte Ed25519 public key'],
    ['Identifiers', String(report.summary.total)],
    ['Valid', String(report.summary.valid)],
    ['Invalid', String(report.summary.invalid)],
    ['Unique public keys', String(report.summary.uniquePublicKeys)],
    ['Duplicate groups', String(report.summary.duplicateGroupCount)],
  ]);

  text += `\n${chalk.bold.cyan('--- Identifiers ---')}\n`;
  const rows = [['#', 'Identifier', 'Status', 'Normalized account ID', 'Fingerprint (sha256)']];
  for (const entry of report.entries) {
    rows.push([
      String(entry.index),
      entry.identifier || '-',
      entry.valid ? chalk.green('valid') : chalk.red('invalid'),
      entry.normalizedAccountId ?? '-',
      entry.fingerprint ?? '-',
    ]);
  }
  text += formatTable(rows);

  for (const entry of report.entries) {
    if (entry.valid) continue;
    text += `${chalk.yellow(`#${entry.index}`)}: ${entry.diagnostic}\n`;
  }

  text += `\n${chalk.bold.cyan('--- Duplicate Public Keys ---')}\n`;
  if (report.duplicateGroups.length === 0) {
    text += `${chalk.green('No valid identifiers resolve to identical public key bytes.')}\n`;
  } else {
    for (const group of report.duplicateGroups) {
      const kind =
        group.matchKind === 'identical_encoding'
          ? 'exact encoded-string match'
          : 'equivalent decoded public key (different encodings)';
      text += `${chalk.yellow(group.normalizedAccountId)}: positions ${group.indexes.join(', ')} (${kind})\n`;
      text += `  fingerprint: ${group.fingerprint}\n`;
    }
  }

  text += `\n${chalk.bold.cyan('--- Boundaries ---')}\n`;
  for (const boundary of report.boundaries) text += `  - ${boundary}\n`;
  return text;
}

export function registerIssue337Commands(program: Command): void {
  program
    .command('public-key-fingerprint <accountIds...>')
    .description(
      'Validate Stellar account public keys and generate deterministic SHA-256 identity fingerprints, offline (ISSUE-337)',
    )
    .option('-j, --json', 'Output raw JSON')
    .action(async (accountIds: string[], options: { json?: boolean }) => {
      if (options.json) logger.setJsonMode(true);

      const result = inspectAccountPublicKeyFingerprints(accountIds);
      if (!result.report) {
        // Never log the supplied identifiers: an invalid entry may be a secret seed.
        const message = result.error ?? 'Failed to fingerprint account identifiers';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      if (options.json) {
        outputJson(result.report);
      } else {
        process.stdout.write(formatReport(result.report) + '\n');
      }

      // Invalid entries are reported per item; a non-zero exit lets scripts notice them.
      if (result.report.summary.invalid > 0) reportFindings('error');
    });
}
