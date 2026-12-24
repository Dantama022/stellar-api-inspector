import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import { LedgerTxInclusionReport } from '../services/ledger-tx-inclusion-report';

function statusColor(status: string): string {
  switch (status) {
    case 'ok':
      return chalk.green(status.toUpperCase());
    case 'warning':
      return chalk.yellow(status.toUpperCase());
    case 'failed':
      return chalk.red(status.toUpperCase());
    default:
      return chalk.gray(status.toUpperCase());
  }
}

function opsColor(value: boolean | null): string {
  if (value === true) return chalk.green('yes');
  if (value === false) return chalk.red('no');
  return chalk.gray('unknown');
}

export function formatLedgerTxInclusionReport(report: LedgerTxInclusionReport): string {
  let text = `\n${chalk.bold('=== Ledger Transaction Inclusion and Processing Attribution Report ===')}\n`;
  text += `${chalk.cyan('Status:')} ${statusColor(report.status)}\n`;
  if (report.ledgerSequence !== null) {
    text += `${chalk.cyan('Ledger sequence:')} ${report.ledgerSequence}\n`;
  }
  text += `${chalk.cyan('Transactions in set:')} ${report.totalInSet}\n`;
  text += `${chalk.cyan('Result records supplied:')} ${report.totalWithResults}\n`;
  text += `${chalk.cyan('Correlated:')} ${report.totalCorrelated}\n`;
  text += `${chalk.cyan('Read-only:')} Yes; nothing was submitted or modified.\n`;

  if (report.transactions.length > 0) {
    text += `\n${chalk.bold.cyan('--- Transaction Attribution ---')}\n`;
    text += formatTable([
      ['Hash (truncated)', 'Source Account', 'Has Result', 'Ops Succeeded', 'Result Code'],
      ...report.transactions.map((t) => [
        t.hash.length > 16 ? t.hash.slice(0, 8) + '…' + t.hash.slice(-8) : t.hash,
        t.sourceAccount
          ? t.sourceAccount.length > 20
            ? t.sourceAccount.slice(0, 8) + '…' + t.sourceAccount.slice(-8)
            : t.sourceAccount
          : '-',
        t.hasResult ? chalk.green('yes') : chalk.red('no'),
        opsColor(t.operationsSucceeded),
        t.resultCode ?? '-',
      ]),
    ]);
  }

  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  for (const f of report.findings) text += `  - ${f}\n`;

  text += `\n${chalk.bold.cyan('--- Limitations ---')}\n`;
  for (const l of report.limitations) text += `  - ${l}\n`;

  return text;
}
