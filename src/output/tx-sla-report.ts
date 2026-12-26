/** Human-readable and Prometheus renderings of the transaction SLA report. */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type { SlaStatus, TxSlaReport } from '../services/tx-sla-monitor';

const MAX_LISTED = 20;

function statusCell(status: SlaStatus): string {
  if (status === 'met') return chalk.green('MET');
  return status === 'violated' ? chalk.red('VIOLATED') : chalk.yellow('INCONCLUSIVE');
}

function more(total: number): string {
  return total > MAX_LISTED ? `  … and ${total - MAX_LISTED} more (see the JSON report)\n` : '';
}

export function formatTxSlaReport(report: TxSlaReport): string {
  const heading = (text: string): string => `\n${chalk.bold.cyan(`--- ${text} ---`)}\n`;
  let text = `\n${chalk.bold.green('=== Transaction SLA Monitoring ===')}\n\n`;
  text += `Overall:          ${statusCell(report.status)}\n`;
  text += `Evaluated at:     ${report.evaluatedAt}\n`;
  text += `Network evidence: ${report.horizonUrl ?? 'none (supplied observations only)'}\n`;

  for (const workflow of report.workflows) {
    const { window, transactions } = workflow;
    text += heading(`Workflow: ${workflow.workflow}`);
    if (workflow.description) text += `${workflow.description}\n`;
    text += `Status: ${statusCell(workflow.status)}\n`;
    text += `Window: ${window.start} to ${window.end} (coverage: ${window.completeness})\n`;
    text +=
      `Transactions: ${transactions.inWindow} in window, ${transactions.outsideWindow} outside, ` +
      `${transactions.unplaced} without a usable time\n`;
    text += formatTable([
      ['Objective', 'Status', 'Compliance', 'Sample', 'Unavailable'],
      ...workflow.objectives.map((objective) => [
        objective.objective,
        statusCell(objective.status),
        objective.compliancePercent === null
          ? 'n/a'
          : `${Number(objective.compliancePercent.toFixed(3))}%`,
        String(objective.sampleSize),
        String(objective.unavailable),
      ]),
    ]);
    for (const objective of workflow.objectives) {
      const { start, end } = objective.measurementPeriod;
      text += `• ${objective.explanation}\n`;
      text += `  Period: ${start ? `${start} to ${end}` : `all supplied transactions, as of ${end}`}\n`;
      const listed = objective.nonCompliantTransactions;
      for (const transaction of listed.slice(0, MAX_LISTED)) text += `  - ${transaction}\n`;
      text += more(listed.length);
    }
  }

  if (report.findings.length > 0) {
    text += heading('Data Quality');
    for (const finding of report.findings.slice(0, MAX_LISTED)) {
      text += `[${finding.code}] ${finding.workflow} / ${finding.transaction}: ${finding.message}\n`;
    }
    text += more(report.findings.length);
  }
  const unconfigured = Object.entries(report.unconfiguredWorkflows);
  if (unconfigured.length > 0) {
    text += heading('Not Evaluated (workflow has no configuration)');
    for (const [workflow, count] of unconfigured) text += `${workflow}: ${count} observation(s)\n`;
  }
  text += heading('Assumptions');
  for (const assumption of report.assumptions) text += chalk.gray(`• ${assumption}\n`);
  return text;
}

/** Prometheus text exposition format. Values that could not be measured are omitted, not zero. */
export function formatTxSlaPrometheus(report: TxSlaReport): string {
  const escape = (value: string): string =>
    value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
  const lines: string[] = [];
  const gauge = (
    name: string,
    help: string,
    samples: Array<[labels: Record<string, string>, value: number | null]>,
  ): void => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
    for (const [labels, value] of samples) {
      if (value === null) continue;
      const rendered = Object.entries(labels).map(([key, label]) => `${key}="${escape(label)}"`);
      lines.push(`${name}${rendered.length > 0 ? `{${rendered.join(',')}}` : ''} ${value}`);
    }
  };
  const objectives = report.workflows.flatMap(({ workflow, objectives: results }) =>
    results.map((result) => ({ labels: { workflow, objective: result.objective }, result })),
  );
  const statuses: SlaStatus[] = ['met', 'violated', 'inconclusive'];

  gauge(
    'stellar_tx_sla_status',
    'Objective status; 1 for the current status, 0 for the others.',
    objectives.flatMap(({ labels, result }) =>
      statuses.map((status): [Record<string, string>, number] => [
        { ...labels, status },
        result.status === status ? 1 : 0,
      ]),
    ),
  );
  gauge(
    'stellar_tx_sla_compliance_percent',
    'Percentage of measured transactions that complied.',
    objectives.map(({ labels, result }) => [labels, result.compliancePercent]),
  );
  gauge(
    'stellar_tx_sla_sample_size',
    'Transactions with a usable measurement.',
    objectives.map(({ labels, result }) => [labels, result.sampleSize]),
  );
  gauge(
    'stellar_tx_sla_unavailable_measurements',
    'Transactions that could not be measured.',
    objectives.map(({ labels, result }) => [labels, result.unavailable]),
  );
  gauge(
    'stellar_tx_sla_noncompliant_transactions',
    'Measured transactions that did not comply.',
    objectives.map(({ labels, result }) => [labels, result.nonCompliant]),
  );
  gauge(
    'stellar_tx_sla_period_start_timestamp_seconds',
    'Start of the measurement period.',
    objectives.map(({ labels, result }) => {
      const { start } = result.measurementPeriod;
      return [labels, start === null ? null : Date.parse(start) / 1000];
    }),
  );
  gauge(
    'stellar_tx_sla_period_end_timestamp_seconds',
    'End of the measurement period.',
    objectives.map(({ labels, result }) => [
      labels,
      Date.parse(result.measurementPeriod.end) / 1000,
    ]),
  );
  gauge('stellar_tx_sla_evaluated_timestamp_seconds', 'When the objectives were evaluated.', [
    [{}, Date.parse(report.evaluatedAt) / 1000],
  ]);
  return `${lines.join('\n')}\n`;
}
