import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import { RpcRecordingReport, RpcReplayReport } from '../services/soroban-rpc-recorder';

function statusColor(status: string): string {
  switch (status) {
    case 'ok':
      return chalk.green(status.toUpperCase());
    case 'warning':
    case 'incomplete':
      return chalk.yellow(status.toUpperCase());
    case 'invalid':
      return chalk.red(status.toUpperCase());
    default:
      return chalk.gray(status.toUpperCase());
  }
}

export function formatRpcRecordingReport(report: RpcRecordingReport): string {
  const { recording } = report;
  let text = `\n${chalk.bold('=== Soroban RPC Interaction Recording ===')}\n`;
  text += `${chalk.cyan('Status:')} ${statusColor(report.status)}\n`;
  text += `${chalk.cyan('Version:')} ${recording.version}\n`;
  text += `${chalk.cyan('Captured at:')} ${recording.capturedAt}\n`;
  text += `${chalk.cyan('Exchanges recorded:')} ${recording.exchangeCount}\n`;
  text += `${chalk.cyan('Redacted:')} ${recording.redacted ? chalk.yellow('yes — ' + recording.redactedFields.join(', ')) : 'no'}\n`;
  text += `${chalk.cyan('Read-only:')} Yes; nothing was submitted to the network.\n`;

  if (recording.exchanges.length > 0) {
    text += `\n${chalk.bold.cyan('--- Recorded Exchanges ---')}\n`;
    text += formatTable([
      ['#', 'Method', 'Captured At', 'Incomplete', 'Is Error'],
      ...recording.exchanges.map((e) => [
        String(e.index),
        e.method,
        e.capturedAt ?? '-',
        e.incomplete ? chalk.yellow('yes') : 'no',
        e.response.isError ? chalk.red('yes') : 'no',
      ]),
    ]);
  }

  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  for (const f of report.findings) text += `  - ${f}\n`;

  text += `\n${chalk.bold.cyan('--- Limitations ---')}\n`;
  for (const l of report.limitations) text += `  - ${l}\n`;

  return text;
}

export function formatRpcReplayReport(report: RpcReplayReport): string {
  let text = `\n${chalk.bold('=== Soroban RPC Interaction Replay ===')}\n`;
  text += `${chalk.cyan('Status:')} ${statusColor(report.status)}\n`;
  text += `${chalk.bold.yellow('⚠  HISTORICAL DATA — these responses are from the recording, not the live network.')}\n`;
  text += `${chalk.cyan('Source:')} ${report.source}\n`;
  text += `${chalk.cyan('Total exchanges:')} ${report.totalExchanges}\n`;
  text += `${chalk.cyan('Replayed:')} ${report.replayed}\n`;
  text += `${chalk.cyan('Skipped:')} ${report.skipped}\n`;
  text += `${chalk.cyan('Read-only:')} Yes; no live network requests were made.\n`;

  if (report.entries.length > 0) {
    text += `\n${chalk.bold.cyan('--- Replay Entries ---')}\n`;
    text += formatTable([
      ['#', 'Method', 'Replayed', 'Error Response', 'Skipped', 'Note'],
      ...report.entries.map((e) => [
        String(e.index),
        e.method,
        e.replayed ? chalk.green('yes') : chalk.gray('no'),
        e.responseIsError ? chalk.red('yes') : 'no',
        e.skipped ? chalk.yellow('yes') : 'no',
        e.note ?? '-',
      ]),
    ]);
  }

  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  for (const f of report.findings) text += `  - ${f}\n`;

  text += `\n${chalk.bold.cyan('--- Limitations ---')}\n`;
  for (const l of report.limitations) text += `  - ${l}\n`;

  return text;
}
