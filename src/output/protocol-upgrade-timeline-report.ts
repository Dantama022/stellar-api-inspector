/**
 * ISSUE-336: Human-readable formatter for the protocol upgrade timeline.
 *
 * Pure function — no I/O, no side effects.
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type { ProtocolUpgradeTimelineReport } from '../services/protocol-upgrade-timeline';

function describeSource(report: ProtocolUpgradeTimelineReport): string {
  const s = report.source;
  return s.type === 'horizon'
    ? `Horizon ${s.horizonUrl} (${s.pagesFetched} page(s))`
    : `Offline file ${s.path} (${s.recordCount} record(s))`;
}

export function formatProtocolUpgradeTimeline(report: ProtocolUpgradeTimelineReport): string {
  const c = report.coverage;
  let text = `\n${chalk.bold.green('=== Stellar Ledger Header Protocol Upgrade Timeline ===')}\n\n`;

  const overview: string[][] = [
    ['Field', 'Value'],
    ['Source', describeSource(report)],
    ['Requested Range', `${report.range.startSequence} – ${report.range.endSequence}`],
    ['Requested Ledgers', String(c.requestedLedgerCount)],
    ['Observed Ledgers', String(c.observedLedgerCount)],
    ['Missing Ledgers', c.missingLedgerCount > 0 ? chalk.yellow(String(c.missingLedgerCount)) : chalk.green('0')],
    ['Coverage', `${(c.coverageRatio * 100).toFixed(2)}%`],
    ['Coverage Complete', c.complete ? chalk.green('YES') : chalk.yellow('NO (partial)')],
    ['Protocol Segments', String(report.segments.length)],
    ['Transitions', String(report.transitions.length)],
  ];
  text += formatTable(overview);

  if (report.segments.length > 0) {
    text += `\n${chalk.bold.cyan('--- Protocol Segments ---')}\n`;
    text += formatTable([
      ['Protocol', 'Start Ledger', 'End Ledger', 'Ledgers'],
      ...report.segments.map((s) => [
        String(s.protocolVersion),
        String(s.startSequence),
        String(s.endSequence),
        String(s.ledgerCount),
      ]),
    ]);
  }

  text += `\n${chalk.bold.cyan('--- Transitions ---')}\n`;
  if (report.transitions.length === 0) {
    text += `${chalk.gray('No protocol-version transitions observed in the retrieved ledgers.')}\n`;
  } else {
    text += formatTable([
      ['#', 'From → To', 'Status', 'Transition Ledger', 'Last On Old', 'First On New', 'Release Metadata'],
      ...report.transitions.map((t, i) => [
        String(i + 1),
        `${t.fromProtocolVersion} → ${t.toProtocolVersion}`,
        t.status === 'confirmed' ? chalk.green('confirmed') : chalk.yellow('unresolved'),
        t.transitionSequence !== null ? String(t.transitionSequence) : chalk.gray('not established'),
        String(t.lastSequenceOnFromVersion),
        String(t.firstSequenceOnToVersion),
        t.releaseMetadata
          ? `${t.releaseMetadata.name ?? `protocol ${t.releaseMetadata.protocolVersion}`} (${t.releaseMetadata.source} v${t.releaseMetadata.datasetVersion})`
          : chalk.gray('none'),
      ]),
    ]);
  }

  if (c.missingRanges.length > 0) {
    text += `\n${chalk.bold.cyan('--- Missing Ledger Ranges ---')}\n`;
    text += formatTable([
      ['From', 'To', 'Ledgers'],
      ...c.missingRanges.map((m) => [String(m.fromSequence), String(m.toSequence), String(m.ledgerCount)]),
    ]);
  }

  if (report.warnings.length > 0) {
    text += `\n${chalk.bold.yellow('--- Warnings ---')}\n`;
    for (const w of report.warnings) text += `${chalk.yellow('•')} ${w}\n`;
  }

  if (report.metadataSource) {
    text += `\n${chalk.gray(`Release metadata source: ${report.metadataSource.source} (dataset ${report.metadataSource.datasetVersion}). Observed protocol values come from ledger headers.`)}\n`;
  }

  return text;
}
