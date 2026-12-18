/**
 * ISSUE-334: Human-readable formatter for signed-payload signer inspection.
 *
 * Pure function — no I/O, no side effects.
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type { SignedPayloadSignerReport } from '../services/signed-payload-signer-inspection';

function describeSource(r: SignedPayloadSignerReport): string {
  const s = r.source;
  return s.type === 'strkey'
    ? 'Direct strkey'
    : `Account response${s.accountId ? ` ${s.accountId}` : ''}, signer #${s.signerIndex}`;
}

export function formatSignedPayloadSigners(reports: SignedPayloadSignerReport[]): string {
  let text = `\n${chalk.bold.green('=== Stellar Signed-Payload Signer Inspection ===')}\n`;

  reports.forEach((r, i) => {
    const d = r.decoded;
    const status =
      r.validation.status === 'valid' ? chalk.green('VALID') : r.validation.status === 'invalid' ? chalk.red('INVALID') : chalk.red('ERROR');
    text += `\n${chalk.bold.cyan(`--- Signer ${i + 1} ---`)}\n`;
    text += formatTable([
      ['Field', 'Value'],
      ['Source', describeSource(r)],
      ['Status', status],
      ['Signer Strkey (encoded)', r.encoded.strkey || chalk.gray('(none)')],
      ['Encoded Body Bytes', r.encoded.byteLength !== null ? String(r.encoded.byteLength) : chalk.gray('n/a')],
      ['Ed25519 Public Key', d.ed25519PublicKey ?? chalk.gray('n/a')],
      ['Payload Length', d.payloadLength !== null ? String(d.payloadLength) : chalk.gray('n/a')],
      ['Payload (hex)', d.payloadHex ?? chalk.gray('n/a')],
      ['Payload (base64)', d.payloadBase64 ?? chalk.gray('n/a')],
      ['Payload (text)', d.payloadText ?? chalk.gray('not printable')],
    ]);

    if (r.validation.findings.length > 0) {
      text += `\n${chalk.bold.cyan('Findings:')}\n`;
      for (const f of r.validation.findings) {
        const mark = f.severity === 'error' ? chalk.red('✖') : f.severity === 'warning' ? chalk.yellow('!') : chalk.gray('•');
        text += `${mark} [${f.code}] ${f.message}\n`;
      }
    }
  });

  return text;
}
