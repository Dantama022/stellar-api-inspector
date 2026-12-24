/**
 * Human-readable formatter for the Stellar Core Peer Connection Churn and
 * Stability Analysis report (ISSUE-436).
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  PeerChurnAnalysisReport,
  PeerChurnProfile,
  ChurnFindingSeverity,
} from '../services/stellar-core-peer-churn-analysis';

function severityCell(severity: ChurnFindingSeverity): string {
  switch (severity) {
    case 'error':
      return chalk.red('ERROR');
    case 'warning':
      return chalk.yellow('WARNING');
    case 'info':
      return chalk.blue('INFO');
  }
}

function durationLabel(seconds: number | undefined, source: string): string {
  if (seconds === undefined) return '—';
  const label = seconds < 60 ? `${seconds.toFixed(0)}s` : `${(seconds / 60).toFixed(1)}m`;
  return source === 'estimated-from-snapshots' ? `~${label} (est.)` : label;
}

function formatPeerProfile(profile: PeerChurnProfile): string {
  const churnBadge = profile.flaggedAsChurning ? chalk.red(' [CHURN]') : '';
  const shortBadge = profile.hasShortSession ? chalk.yellow(' [SHORT-SESSION]') : '';
  let text = `\n${chalk.bold(`  Peer: ${profile.address}`)}${churnBadge}${shortBadge}\n`;
  if (profile.nodeId) text += `    Node ID: ${profile.nodeId}\n`;
  text += `    Sessions: ${profile.sessionCount}  Reconnections: ${profile.reconnectionCount}\n`;
  if (profile.sessions.length > 0) {
    const rows: string[][] = [['#', 'Start', 'End', 'Duration', 'Active', 'Dir']];
    for (let i = 0; i < profile.sessions.length; i++) {
      const s = profile.sessions[i];
      rows.push([
        String(i + 1),
        s.sessionStart,
        s.sessionEnd ?? '(ongoing)',
        durationLabel(s.durationSeconds, s.durationSource),
        s.active ? chalk.green('yes') : 'no',
        s.direction ?? '—',
      ]);
    }
    text += formatTable(rows)
      .split('\n')
      .map((l) => `    ${l}`)
      .join('\n');
  }
  return text;
}

export function formatPeerChurnAnalysisReport(report: PeerChurnAnalysisReport): string {
  let text = `\n${chalk.bold.green('=== Stellar Core Peer Connection Churn and Stability Analysis ===')}\n\n`;

  // Overview
  text += `${chalk.bold.cyan('--- Overview ---')}\n`;
  const overviewRows: string[][] = [
    ['Property', 'Value'],
    ['Generated At', report.generatedAt],
    ['Snapshots Analyzed', String(report.snapshotsAnalyzed)],
    [
      'Observation Window',
      report.observationWindowSeconds !== undefined
        ? `${report.observationWindowSeconds.toFixed(0)}s`
        : '—',
    ],
    ['Unique Peers Observed', String(report.summary.uniquePeersObserved)],
    ['Currently Active Peers', String(report.summary.activePeers)],
    ['Total Sessions Observed', String(report.summary.totalSessionsObserved)],
    [
      'Peers Flagged (Churn)',
      report.summary.churnPeerCount > 0
        ? chalk.yellow(String(report.summary.churnPeerCount))
        : chalk.green('0'),
    ],
    [
      'Peers with Short Sessions',
      report.summary.shortSessionCount > 0
        ? chalk.yellow(String(report.summary.shortSessionCount))
        : chalk.green('0'),
    ],
    [
      'Warnings',
      report.summary.warningCount > 0
        ? chalk.yellow(String(report.summary.warningCount))
        : chalk.green('0'),
    ],
  ];
  text += formatTable(overviewRows);

  // Per-peer profiles (only show peers with multiple sessions or issues)
  const notable = report.peers.filter(
    (p) => p.sessionCount > 1 || p.flaggedAsChurning || p.hasShortSession,
  );
  if (notable.length > 0) {
    text += `\n${chalk.bold.cyan('--- Notable Peers ---')}\n`;
    for (const p of notable) {
      text += formatPeerProfile(p);
    }
  }

  // All peers summary table
  if (report.peers.length > 0) {
    text += `\n${chalk.bold.cyan('--- All Peers Summary ---')}\n`;
    const rows: string[][] = [
      ['Address', 'Sessions', 'Reconnections', 'Short Session', 'Churn', 'Active'],
    ];
    for (const p of report.peers) {
      rows.push([
        p.address,
        String(p.sessionCount),
        String(p.reconnectionCount),
        p.hasShortSession ? chalk.yellow('yes') : 'no',
        p.flaggedAsChurning ? chalk.red('YES') : 'no',
        p.sessions.some((s) => s.active) ? chalk.green('yes') : 'no',
      ]);
    }
    text += formatTable(rows);
  }

  // Findings
  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += chalk.green('  No churn or stability issues detected.\n');
  } else {
    const rows: string[][] = [['Severity', 'Category', 'Title']];
    for (const f of report.findings) {
      rows.push([severityCell(f.severity), f.category, f.title]);
    }
    text += formatTable(rows);
    // Print descriptions
    for (const f of report.findings) {
      text += `\n${chalk.gray(`[${f.id}]`)} ${f.description}\n`;
    }
  }

  text += `\n${chalk.gray(report.scope.description)}\n`;
  return text;
}
