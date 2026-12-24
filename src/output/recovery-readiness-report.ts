import {
  RecoveryReadinessAssessment,
  RecoveryReadinessFinding,
  RecoveryReadinessEvidence,
  RecoveryReadinessEvidenceSource,
  RecoveryReadinessStatus,
  RecoveryReadinessPolicySummary,
  RecoveryReadinessSignerEvaluation,
  RecoveryReadinessRequirementResult,
  RecoveryReadinessDependency,
} from '../types/recovery-readiness';

/**
 * Options controlling the human-readable recovery readiness report.
 */
export interface RecoveryReadinessReportOptions {
  /** Include ANSI color codes in the output. Defaults to false. */
  color?: boolean;
  /** Include detailed evidence listings. Defaults to true. */
  includeEvidence?: boolean;
  /** Include the assumptions and limitations disclaimer. Defaults to true. */
  includeDisclaimer?: boolean;
  /** Maximum width used for table rendering. Defaults to 100. */
  maxWidth?: number;
}

const DEFAULT_OPTIONS: Required<RecoveryReadinessReportOptions> = {
  color: false,
  includeEvidence: true,
  includeDisclaimer: true,
  maxWidth: 100,
};

const ANSI = {
  reset: '\u001b[0m',
  bold: '\u001b[1m',
  dim: '\u001b[2m',
  red: '\u001b[31m',
  green: '\u001b[32m',
  yellow: '\u001b[33m',
  blue: '\u001b[34m',
  magenta: '\u001b[35m',
  cyan: '\u001b[36m',
  gray: '\u001b[90m',
};

type ColorName = keyof typeof ANSI;

function colorize(text: string, color: ColorName, enabled: boolean): string {
  if (!enabled) {
    return text;
  }
  return `${ANSI[color]}${text}${ANSI.reset}`;
}

function statusColor(status: RecoveryReadinessStatus): ColorName {
  switch (status) {
    case 'satisfied':
      return 'green';
    case 'violated':
      return 'red';
    case 'inconclusive':
      return 'yellow';
    case 'unsupported':
      return 'magenta';
    case 'not-applicable':
      return 'gray';
    default:
      return 'reset';
  }
}

function statusLabel(status: RecoveryReadinessStatus): string {
  switch (status) {
    case 'satisfied':
      return 'SATISFIED';
    case 'violated':
      return 'VIOLATED';
    case 'inconclusive':
      return 'INCONCLUSIVE';
    case 'unsupported':
      return 'UNSUPPORTED';
    case 'not-applicable':
      return 'N/A';
    default:
      return String(status).toUpperCase();
  }
}

function sourceLabel(source: RecoveryReadinessEvidenceSource): string {
  switch (source) {
    case 'ledger':
      return 'Ledger-confirmed';
    case 'external':
      return 'Externally supplied';
    case 'unavailable':
      return 'Unavailable';
    default:
      return String(source);
  }
}

function padRight(value: string, width: number): string {
  if (value.length >= width) {
    return value;
  }
  return value + ' '.repeat(width - value.length);
}

function truncate(value: string, width: number): string {
  if (width <= 0) {
    return '';
  }
  if (value.length <= width) {
    return value;
  }
  if (width <= 3) {
    return value.slice(0, width);
  }
  return value.slice(0, width - 3) + '...';
}

function wrapText(text: string, width: number): string[] {
  const safeWidth = Math.max(20, width);
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (current.length === 0) {
      current = word;
    } else if (current.length + 1 + word.length <= safeWidth) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current.length > 0) {
    lines.push(current);
  }
  return lines.length > 0 ? lines : [''];
}

function renderTable(
  headers: string[],
  rows: string[][],
  maxWidth: number,
  colorEnabled: boolean,
): string[] {
  const columnCount = headers.length;
  const widths = headers.map((h) => h.length);

  for (const row of rows) {
    for (let i = 0; i < columnCount; i++) {
      const cell = row[i] ?? '';
      widths[i] = Math.max(widths[i], cell.length);
    }
  }

  // Shrink the widest columns if the table exceeds maxWidth.
  const totalWidth = () =>
    widths.reduce((sum, w) => sum + w, 0) + (columnCount - 1) * 3;
  while (totalWidth() > maxWidth) {
    let widestIndex = 0;
    for (let i = 1; i < columnCount; i++) {
      if (widths[i] > widths[widestIndex]) {
        widestIndex = i;
      }
    }
    if (widths[widestIndex] <= 8) {
      break;
    }
    widths[widestIndex] -= 1;
  }

  const lines: string[] = [];
  const headerLine = headers
    .map((h, i) => padRight(truncate(h, widths[i]), widths[i]))
    .join(' | ');
  lines.push(colorize(headerLine, 'bold', colorEnabled));
  lines.push(widths.map((w) => '-'.repeat(w)).join('-+-'));

  for (const row of rows) {
    const cells = row.map((cell, i) =>
      padRight(truncate(cell ?? '', widths[i]), widths[i]),
    );
    lines.push(cells.join(' | '));
  }

  return lines;
}

function renderSectionTitle(title: string, colorEnabled: boolean): string {
  return colorize(title, 'cyan', colorEnabled);
}

function renderPolicySummary(
  policy: RecoveryReadinessPolicySummary | undefined,
  colorEnabled: boolean,
): string[] {
  const lines: string[] = [];
  lines.push(renderSectionTitle('Recovery Policy', colorEnabled));

  if (!policy) {
    lines.push('  No recovery policy was supplied.');
    lines.push(
      '  ' +
        colorize(
          'Assessment is inconclusive: a recovery policy is required to evaluate readiness.',
          'yellow',
          colorEnabled,
        ),
    );
    return lines;
  }

  if (policy.name) {
    lines.push(`  Policy name:        ${policy.name}`);
  }
  if (policy.description) {
    lines.push(`  Description:        ${policy.description}`);
  }
  if (policy.policyId) {
    lines.push(`  Policy ID:          ${policy.policyId}`);
  }

  if (typeof policy.requiredWeight === 'number') {
    lines.push(`  Required weight:    ${policy.requiredWeight}`);
  }
  if (typeof policy.requiredSigners === 'number') {
    lines.push(`  Required signers:   ${policy.requiredSigners}`);
  }
  if (typeof policy.minimumParticipants === 'number') {
    lines.push(`  Min participants:   ${policy.minimumParticipants}`);
  }
  if (typeof policy.maximumSingleParticipantWeight === 'number') {
    lines.push(
      `  Max single weight:  ${policy.maximumSingleParticipantWeight}`,
    );
  }
  if (typeof policy.allowSingleParticipant === 'boolean') {
    lines.push(
      `  Single participant: ${
        policy.allowSingleParticipant ? 'allowed' : 'not allowed'
      }`,
    );
  }
  if (policy.requiredSignerKeys && policy.requiredSignerKeys.length > 0) {
    lines.push(
      `  Required signers:   ${policy.requiredSignerKeys.join(', ')}`,
    );
  }
  if (policy.requiredRecoveryService) {
    lines.push(
      `  Recovery service:   ${
        policy.requiredRecoveryService ? 'required' : 'optional'
      }`,
    );
  }
  if (policy.notes && policy.notes.length > 0) {
    lines.push('  Notes:');
    for (const note of policy.notes) {
      lines.push(`    - ${note}`);
    }
  }

  return lines;
}

function renderSignerEvaluation(
  evaluations: RecoveryReadinessSignerEvaluation[],
  maxWidth: number,
  colorEnabled: boolean,
): string[] {
  const lines: string[] = [];
  lines.push(renderSectionTitle('Signer & Threshold Evaluation', colorEnabled));

  if (!evaluations || evaluations.length === 0) {
    lines.push('  No signer evaluation data available.');
    return lines;
  }

  const headers = ['Signer', 'Type', 'Weight', 'Status', 'Detail'];
  const rows = evaluations.map((evaluation) => [
    evaluation.signerKey ?? evaluation.signerId ?? '(unknown)',
    evaluation.signerType ?? 'unknown',
    typeof evaluation.weight === 'number' ? String(evaluation.weight) : '-',
    statusLabel(evaluation.status),
    evaluation.detail ?? evaluation.reason ?? '',
  ]);

  lines.push(...renderTable(headers, rows, maxWidth, colorEnabled));

  // Colorize status column by re-rendering statuses on separate lines for clarity
  // when color is enabled, since table cells are plain text.
  if (colorEnabled) {
    lines.push('');
    for (const evaluation of evaluations) {
      const label = statusLabel(evaluation.status);
      const colored = colorize(
        label,
        statusColor(evaluation.status),
        colorEnabled,
      );
      const signer = evaluation.signerKey ?? evaluation.signerId ?? '(unknown)';
      lines.push(`  ${signer}: ${colored}`);
    }
  }

  return lines;
}

function renderDependencyWarnings(
  dependencies: RecoveryReadinessDependency[],
  colorEnabled: boolean,
): string[] {
  const lines: string[] = [];
  lines.push(
    renderSectionTitle('Single-Participant Dependency Warnings', colorEnabled),
  );

  if (!dependencies || dependencies.length === 0) {
    lines.push('  No single-participant dependencies detected.');
    return lines;
  }

  for (const dependency of dependencies) {
    const severity = dependency.severity ?? 'warning';
    const severityColor: ColorName =
      severity === 'critical' ? 'red' : severity === 'warning' ? 'yellow' : 'gray';
    const prefix = colorize(
      `[${severity.toUpperCase()}]`,
      severityColor,
      colorEnabled,
    );
    lines.push(`  ${prefix} ${dependency.message}`);
    if (dependency.signerKey) {
      lines.push(`      Signer: ${dependency.signerKey}`);
    }
    if (typeof dependency.weight === 'number') {
      lines.push(`      Weight: ${dependency.weight}`);
    }
    if (dependency.recommendation) {
      lines.push(`      Recommendation: ${dependency.recommendation}`);
    }
  }

  return lines;
}

function renderEvidenceSection(
  title: string,
  evidence: RecoveryReadinessEvidence[],
  colorEnabled: boolean,
): string[] {
  const lines: string[] = [];
  lines.push(renderSectionTitle(title, colorEnabled));

  if (!evidence || evidence.length === 0) {
    lines.push('  (none)');
    return lines;
  }

  for (const item of evidence) {
    const label = item.label ?? item.id ?? item.source;
    const status = item.status ? ` [${statusLabel(item.status)}]` : '';
    lines.push(`  - ${label}${status}`);
    if (item.description) {
      lines.push(`      ${item.description}`);
    }
    if (item.sourceDetail) {
      lines.push(`      Source: ${item.sourceDetail}`);
    }
    if (item.observedAt) {
      lines.push(`      Observed: ${item.observedAt}`);
    }
    if (item.value !== undefined && item.value !== null) {
      lines.push(`      Value: ${String(item.value)}`);
    }
  }

  return lines;
}

function renderEvidence(
  assessment: RecoveryReadinessAssessment,
  colorEnabled: boolean,
): string[] {
  const lines: string[] = [];
  lines.push(renderSectionTitle('Evidence', colorEnabled));

  const allEvidence: RecoveryReadinessEvidence[] = assessment.evidence ?? [];

  const ledgerEvidence = allEvidence.filter((e) => e.source === 'ledger');
  const externalEvidence = allEvidence.filter((e) => e.source === 'external');
  const unavailableEvidence = allEvidence.filter(
    (e) => e.source === 'unavailable',
  );

  lines.push(
    colorize(
      'Ledger-confirmed data is retrieved from Horizon and reflects on-ledger account state.',
      'dim',
      colorEnabled,
    ),
  );
  lines.push(
    colorize(
      'Externally supplied data is provided by the developer and is not verified against the ledger.',
      'dim',
      colorEnabled,
    ),
  );
  lines.push('');

  lines.push(
    ...renderEvidenceSection(
      'Ledger-Confirmed Evidence',
      ledgerEvidence,
      colorEnabled,
    ),
  );
  lines.push('');
  lines.push(
    ...renderEvidenceSection(
      'Externally Supplied Evidence',
      externalEvidence,
      colorEnabled,
    ),
  );
  lines.push('');
  lines.push(
    ...renderEvidenceSection(
      'Unavailable Evidence',
      unavailableEvidence,
      colorEnabled,
    ),
  );

  return lines;
}

function renderRequirements(
  requirements: RecoveryReadinessRequirementResult[],
  colorEnabled: boolean,
): string[] {
  const lines: string[] = [];
  lines.push(renderSectionTitle('Requirement Evaluation', colorEnabled));

  if (!requirements || requirements.length === 0) {
    lines.push('  No requirement evaluation data available.');
    return lines;
  }

  for (const requirement of requirements) {
    const label = colorize(
      `[${statusLabel(requirement.status)}]`,
      statusColor(requirement.status),
      colorEnabled,
    );
    lines.push(`  ${label} ${requirement.description ?? requirement.id}`);
    if (requirement.explanation) {
      lines.push(`      ${requirement.explanation}`);
    }
    if (requirement.requirementId) {
      lines.push(`      Requirement ID: ${requirement.requirementId}`);
    }
    if (requirement.observed !== undefined) {
      lines.push(`      Observed: ${String(requirement.observed)}`);
    }
    if (requirement.expected !== undefined) {
      lines.push(`      Expected: ${String(requirement.expected)}`);
    }
  }

  return lines;
}

function renderFindings(
  findings: RecoveryReadinessFinding[],
  colorEnabled: boolean,
): string[] {
  const lines: string[] = [];
  lines.push(renderSectionTitle('Findings', colorEnabled));

  if (!findings || findings.length === 0) {
    lines.push('  No findings reported.');
    return lines;
  }

  for (const finding of findings) {
    const severity = finding.severity ?? 'info';
    const severityColor: ColorName =
      severity === 'critical'
        ? 'red'
        : severity === 'error'
          ? 'red'
          : severity === 'warning'
            ? 'yellow'
            : 'blue';
    const prefix = colorize(
      `[${severity.toUpperCase()}]`,
      severityColor,
      colorEnabled,
    );
    lines.push(`  ${prefix} ${finding.message}`);
    if (finding.code) {
      lines.push(`      Code: ${finding.code}`);
    }
    if (finding.recommendation) {
      lines.push(`      Recommendation: ${finding.recommendation}`);
    }
    if (finding.relatedSigner) {
      lines.push(`      Related signer: ${finding.relatedSigner}`);
    }
  }

  return lines;
}

function renderDisclaimer(colorEnabled: boolean): string[] {
  const lines: string[] = [];
  lines.push(renderSectionTitle('Assumptions & Limitations', colorEnabled));
  lines.push(
    '  - This assessment is read-only. It does not modify account signers,',
  );
  lines.push(
    '    thresholds, or any other account state, and it does not initiate',
  );
  lines.push('    or simulate a recovery operation.');
  lines.push(
    '  - Results reflect the configuration observed at the time of the',
  );
  lines.push(
    '    assessment. Account state may change after the assessment runs.',
  );
  lines.push(
    '  - A "satisfied" result indicates that the configured signer weights',
  );
  lines.push(
    '    and thresholds appear to meet the supplied recovery policy. It does',
  );
  lines.push(
    '    not guarantee that an actual recovery operation will succeed.',
  );
  lines.push(
    '  - Externally supplied recovery-service information is not verified',
  );
  lines.push(
    '    against the ledger and may be incomplete or inaccurate.',
  );
  lines.push(
    '  - Unavailable data produces an inconclusive finding rather than a',
  );
  lines.push('    pass. Unsupported recovery mechanisms are reported as such.');
  lines.push(
    '  - Recovery policies are developer-defined and may not capture every',
  );
  lines.push('    operational or security requirement.');
  return lines;
}

function renderHeader(
  assessment: RecoveryReadinessAssessment,
  colorEnabled: boolean,
): string[] {
  const lines: string[] = [];
  const title = 'Stellar Account Recovery Readiness Assessment';
  lines.push(colorize(title, 'bold', colorEnabled));
  lines.push('='.repeat(title.length));

  if (assessment.accountId) {
    lines.push(`Account: ${assessment.accountId}`);
  }
  if (assessment.network) {
    lines.push(`Network: ${assessment.network}`);
  }
  if (assessment.assessedAt) {
    lines.push(`Assessed at: ${assessment.assessedAt}`);
  }

  const overallStatus = assessment.status ?? 'inconclusive';
  lines.push(
    `Overall status: ${colorize(
      statusLabel(overallStatus),
      statusColor(overallStatus),
      colorEnabled,
    )}`,
  );

  if (assessment.summary) {
    lines.push('');
    for (const line of wrapText(assessment.summary, 96)) {
      lines.push(line);
    }
  }

  return lines;
}

/**
 * Formats a recovery readiness assessment as a human-readable report.
 *
 * The formatter is purely presentational and never performs network calls
 * or mutates the assessment object.
 */
export function formatRecoveryReadinessReport(
  assessment: RecoveryReadinessAssessment,
  options: RecoveryReadinessReportOptions = {},
): string {
  const opts: Required<RecoveryReadinessReportOptions> = {
    ...DEFAULT_OPTIONS,
    ...options,
  };
  const colorEnabled = opts.color;

  const lines: string[] = [];

  lines.push(...renderHeader(assessment, colorEnabled));
  lines.push('');

  lines.push(...renderPolicySummary(assessment.policy, colorEnabled));
  lines.push('');

  lines.push(
    ...renderSignerEvaluation(
      assessment.signerEvaluations ?? [],
      opts.maxWidth,
      colorEnabled,
    ),
  );
  lines.push('');

  lines.push(
    ...renderDependencyWarnings(
      assessment.dependencies ?? [],
      colorEnabled,
    ),
  );
  lines.push('');

  lines.push(
    ...renderRequirements(assessment.requirements ?? [], colorEnabled),
  );
  lines.push('');

  if (opts.includeEvidence) {
    lines.push(...renderEvidence(assessment, colorEnabled));
    lines.push('');
  }

  lines.push(...renderFindings(assessment.findings ?? [], colorEnabled));
  lines.push('');

  if (opts.includeDisclaimer) {
    lines.push(...renderDisclaimer(colorEnabled));
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Convenience wrapper that renders a recovery readiness assessment using
 * default options.
 */
export function renderRecoveryReadinessReport(
  assessment: RecoveryReadinessAssessment,
  options?: RecoveryReadinessReportOptions,
): string {
  return formatRecoveryReadinessReport(assessment, options);
}

export default formatRecoveryReadinessReport;