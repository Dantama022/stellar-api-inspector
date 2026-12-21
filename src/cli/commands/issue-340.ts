/**
 * ISSUE-340: Transaction Envelope Signature Count and Structure Inspector
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { logger } from '../../utils/logger';
import { formatTable } from '../../utils/formatters';
import { outputJson, outputJsonError } from '../../output/json';
import {
  inventoryEnvelopeSignatures,
  EnvelopeSignatureInventory,
  SignatureCollectionInventory,
} from '../../inspectors/envelope-signature-inventory';
import { ExitCode } from '../exit-codes';

function formatCollection(collection: SignatureCollectionInventory, title: string): string {
  let text = `\n${chalk.bold.cyan(`--- ${title} (${collection.signatureCount}) ---`)}\n`;
  if (collection.empty) {
    text += `${chalk.yellow('No signatures present in this collection.')}\n`;
    return text;
  }
  const rows = [['#', 'Signature bytes', 'Base64 length']];
  for (const signature of collection.signatures) {
    rows.push([
      String(signature.index),
      String(signature.signatureBytes),
      String(signature.base64Length),
    ]);
  }
  text += formatTable(rows);
  return text;
}

function formatInventory(inventory: EnvelopeSignatureInventory): string {
  const typeLabel: Record<EnvelopeSignatureInventory['envelopeType'], string> = {
    transaction: 'Transaction',
    transaction_v0: 'Transaction (V0)',
    fee_bump: 'Fee-bump transaction',
  };

  let text = `\n${chalk.bold.green('=== Transaction Envelope Signature Inventory ===')}\n\n`;
  text += formatTable([
    ['Field', 'Value'],
    ['Envelope type', typeLabel[inventory.envelopeType]],
    ['Total signatures', String(inventory.totalSignatureCount)],
  ]);

  if (inventory.outer) {
    text += formatCollection(inventory.outer, 'Outer fee-bump signatures');
  }
  text += formatCollection(
    inventory.inner,
    inventory.envelopeType === 'fee_bump' ? 'Inner transaction signatures' : 'Transaction signatures',
  );

  if (inventory.diagnostics.length > 0) {
    text += `\n${chalk.yellow('Diagnostics:')}\n`;
    for (const diagnostic of inventory.diagnostics) text += `  - ${diagnostic}\n`;
  }

  text += `\n${chalk.bold.cyan('--- Boundaries ---')}\n`;
  text += 'This is a structural inventory only.\n';
  for (const boundary of inventory.boundaries) text += `  - ${boundary}\n`;
  return text;
}

export function registerIssue340Commands(program: Command): void {
  program
    .command('envelope-signatures <xdr>')
    .description(
      'Inventory decorated signature counts, indexes, and encoded sizes in a TransactionEnvelope, separating fee-bump outer and inner collections (offline, structural only) (ISSUE-340)',
    )
    .option('-j, --json', 'Output raw JSON')
    .action((xdr: string, options: { json?: boolean }) => {
      if (options.json) logger.setJsonMode(true);

      const result = inventoryEnvelopeSignatures(xdr);
      if (!result.inventory) {
        const message = result.error ?? 'Failed to inventory envelope signatures';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      if (options.json) {
        outputJson(result.inventory);
        return;
      }
      process.stdout.write(formatInventory(result.inventory) + '\n');
    });
}
