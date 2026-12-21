/**
 * ISSUE-338: Transaction Envelope Signature Hint Inspector
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { formatTable } from '../../utils/formatters';
import { outputJson, outputJsonError } from '../../output/json';
import {
  inspectSignatureHints,
  SignatureHintCollection,
  SignatureHintInspection,
} from '../../inspectors/signature-hint-inspector';
import { ExitCode } from '../exit-codes';

function collectSigner(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function formatCollection(
  collection: SignatureHintCollection,
  title: string,
  compared: boolean,
): string {
  let text = `\n${chalk.bold.cyan(`--- ${title} (${collection.signatureCount}) ---`)}\n`;
  if (collection.signatureCount === 0) {
    text += `${chalk.yellow('No signatures present in this collection.')}\n`;
    return text;
  }
  const header = ['#', 'Hint (hex)', 'Signature bytes'];
  if (compared) header.push('Comparison', 'Candidate signers', 'Duplicate');
  const rows = [header];
  for (const signature of collection.signatures) {
    const row = [String(signature.index), signature.hint, String(signature.signatureBytes)];
    if (compared && signature.comparison) {
      row.push(
        signature.comparison.status,
        signature.comparison.candidateSigners.join(', ') || '-',
        signature.comparison.duplicateInCollection ? 'yes' : 'no',
      );
    }
    rows.push(row);
  }
  text += formatTable(rows);
  return text;
}

function formatInspection(inspection: SignatureHintInspection): string {
  const typeLabel: Record<SignatureHintInspection['envelopeType'], string> = {
    transaction: 'Transaction',
    transaction_v0: 'Transaction (V0)',
    fee_bump: 'Fee-bump transaction',
  };
  const compared = inspection.comparison !== null;

  let text = `\n${chalk.bold.green('=== Transaction Envelope Signature Hints ===')}\n\n`;
  text += formatTable([
    ['Field', 'Value'],
    ['Envelope type', typeLabel[inspection.envelopeType]],
    ['Total signatures', String(inspection.totalSignatureCount)],
    ['Signer comparison', compared ? 'requested (hint match only)' : 'not requested'],
    ['Signature verification', 'NOT PERFORMED'],
  ]);

  if (inspection.comparison) {
    const c = inspection.comparison;
    text += `\n${chalk.bold.cyan('--- Signer Hint Comparison ---')}\n`;
    text += formatTable([
      ['Measure', 'Count'],
      ['Supplied signers', String(c.suppliedSignerCount)],
      ['Matched hints', String(c.matchedCount)],
      ['Ambiguous hints', String(c.ambiguousCount)],
      ['Unmatched hints', String(c.unmatchedCount)],
      ['Duplicate hint groups', String(c.duplicateHints.length)],
    ]);
  }

  if (inspection.outer) {
    text += formatCollection(inspection.outer, 'Outer fee-bump signature hints', compared);
  }
  text += formatCollection(
    inspection.inner,
    inspection.envelopeType === 'fee_bump'
      ? 'Inner transaction signature hints'
      : 'Transaction signature hints',
    compared,
  );

  if (inspection.diagnostics.length > 0) {
    text += `\n${chalk.yellow('Diagnostics:')}\n`;
    for (const diagnostic of inspection.diagnostics) text += `  - ${diagnostic}\n`;
  }

  text += `\n${chalk.bold.cyan('--- Boundaries ---')}\n`;
  text += 'Hint matching is not cryptographic signature verification.\n';
  for (const boundary of inspection.boundaries) text += `  - ${boundary}\n`;
  return text;
}

export function registerIssue338Commands(program: Command): void {
  program
    .command('signature-hints <xdr>')
    .description(
      'Extract decorated signature hints (hex), signature lengths, and indexes from a TransactionEnvelope, optionally comparing them with signer public keys; hint matching is not signature verification (offline) (ISSUE-338)',
    )
    .option(
      '-s, --signer <publicKey>',
      'Signer G... public key to compare hints against (repeatable)',
      collectSigner,
      [] as string[],
    )
    .option('-j, --json', 'Output raw JSON')
    .action((xdr: string, options: { signer: string[]; json?: boolean }) => {
      if (options.json) logger.setJsonMode(true);

      const result = inspectSignatureHints(xdr, options.signer);
      if (!result.inspection) {
        const message = result.error ?? 'Failed to inspect signature hints';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      if (options.json) {
        outputJson(result.inspection);
        return;
      }
      process.stdout.write(formatInspection(result.inspection) + '\n');
    });
}
