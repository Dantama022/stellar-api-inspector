/**
 * ISSUE-310: Stellar Core Graceful Shutdown and Restart Readiness Diagnostics
 *
 * Evaluates Stellar Core shutdown and restart readiness from supplied process
 * exit information, service-manager status, recent log lines, and local
 * node configuration.
 *
 * Read-only: this utility never stops, restarts, signals, or modifies a running
 * Stellar Core process.
 */

export type ShutdownDiagnosticsStatus = 'healthy' | 'warning' | 'abnormal' | 'inconclusive';

/** Process exit evidence, as reported by the OS or a service manager. */
export interface ProcessExitEvidence {
  /** Whether a process entry for stellar-core is currently visible. */
  processRunning: boolean;
  /** Exit code returned by the process, if available. */
  exitCode?: number;
  /** Signal that terminated the process, if available (e.g. "SIGTERM", "SIGKILL"). */
  terminationSignal?: string;
  /** PID of the most recently observed process, if known. */
  pid?: number;
}

/** Service manager (systemd, launchd, supervisord, etc.) status report. */
export interface ServiceManagerStatus {
  /** Name of the service manager (e.g. "systemd", "supervisord", "launchd", "unknown"). */
  manager: string;
  /** Raw status string as returned by the service manager. */
  rawStatus?: string;
  /** Whether the service is currently active/running according to the manager. */
  active: boolean;
  /** Whether the service is configured to start automatically. */
  enabledForAutostart?: boolean;
  /** Number of restarts observed since the last clean start, if tracked. */
  restartCount?: number;
}

/** A single parsed log event relevant to shutdown or startup. */
export interface CoreLogEvent {
  /** ISO-8601 timestamp, if parseable from the log line. */
  timestamp?: string;
  /** Raw log line. */
  line: string;
  /** Categorised event type. */
  kind:
    | 'shutdown_initiated'
    | 'shutdown_complete'
    | 'startup_complete'
    | 'startup_error'
    | 'abnormal_exit'
    | 'other';
}

/** Summary of a readiness check. */
export interface ReadinessCheck {
  name: string;
  available: boolean;
  passed: boolean | null;
  detail?: string;
}

export interface CoreShutdownDiagnosticsReport {
  status: ShutdownDiagnosticsStatus;
  processEvidence: ProcessExitEvidence | null;
  serviceManagerStatus: ServiceManagerStatus | null;
  logEvents: CoreLogEvent[];
  checks: ReadinessCheck[];
  findings: string[];
  limitations: string[];
  readOnly: true;
}

const LIMITATIONS: string[] = [
  'This utility is read-only and never stops, restarts, signals, or modifies a running Stellar Core process.',
  'A process that is no longer running does not prove a graceful shutdown; the absence of a process entry is not sufficient evidence of clean termination.',
  'Not all deployments expose identical service manager or lifecycle information; unavailable checks are reported rather than assumed to pass.',
  'Log parsing is keyword-based and may miss events if log format differs from expected patterns or if relevant lines fall outside the supplied window.',
  'Restart readiness is assessed from available evidence only; this utility does not probe the node state machine or ledger sync status.',
];

/** Known log line patterns associated with lifecycle events. */
const LOG_PATTERNS: Array<{ pattern: RegExp; kind: CoreLogEvent['kind'] }> = [
  { pattern: /shutdown\s+initiated|graceful\s+shutdown|stopping\s+stellar-core/i, kind: 'shutdown_initiated' },
  { pattern: /shutdown\s+complete|core\s+stopped|exiting\s+cleanly/i, kind: 'shutdown_complete' },
  { pattern: /stellar-core\s+started|application\s+started|node\s+is\s+synced/i, kind: 'startup_complete' },
  { pattern: /startup\s+error|failed\s+to\s+start|could\s+not\s+bind|database\s+error/i, kind: 'startup_error' },
  { pattern: /segfault|assertion\s+failed|core\s+dumped|killed\s+by\s+signal\s+9|SIGKILL/i, kind: 'abnormal_exit' },
];

function parseLogLine(line: string): CoreLogEvent {
  const trimmed = line.trim();
  // Try to extract an ISO-ish timestamp at the start of the line
  const tsMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)/);
  const timestamp = tsMatch ? tsMatch[1] : undefined;

  for (const { pattern, kind } of LOG_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { timestamp, line: trimmed, kind };
    }
  }
  return { timestamp, line: trimmed, kind: 'other' };
}

function checkProcessExit(evidence: ProcessExitEvidence): ReadinessCheck[] {
  const checks: ReadinessCheck[] = [];

  checks.push({
    name: 'Process not running',
    available: true,
    passed: !evidence.processRunning,
    detail: evidence.processRunning
      ? `A stellar-core process (PID ${evidence.pid ?? 'unknown'}) is still running.`
      : evidence.pid
      ? `No running process found (last known PID: ${evidence.pid}).`
      : 'No running process found.',
  });

  if (evidence.exitCode !== undefined) {
    checks.push({
      name: 'Clean exit code',
      available: true,
      passed: evidence.exitCode === 0,
      detail: evidence.exitCode === 0
        ? 'Process exited with code 0 (clean).'
        : `Process exited with code ${evidence.exitCode}; a non-zero exit code may indicate an error.`,
    });
  } else {
    checks.push({
      name: 'Clean exit code',
      available: false,
      passed: null,
      detail: 'Exit code not available from supplied evidence.',
    });
  }

  if (evidence.terminationSignal !== undefined) {
    const forceful = ['SIGKILL', 'SIGABRT', 'SIGSEGV'].includes(
      evidence.terminationSignal.toUpperCase(),
    );
    checks.push({
      name: 'Graceful termination signal',
      available: true,
      passed: !forceful,
      detail: forceful
        ? `Process was terminated by ${evidence.terminationSignal}; this indicates a forceful or abnormal shutdown.`
        : `Process was terminated by ${evidence.terminationSignal}.`,
    });
  }

  return checks;
}

function checkServiceManager(status: ServiceManagerStatus): ReadinessCheck[] {
  const checks: ReadinessCheck[] = [];

  checks.push({
    name: 'Service manager reports stopped',
    available: true,
    passed: !status.active,
    detail: status.active
      ? `Service manager (${status.manager}) reports the service as still active.`
      : `Service manager (${status.manager}) reports the service as stopped.`,
  });

  if (status.restartCount !== undefined) {
    const excessive = status.restartCount > 3;
    checks.push({
      name: 'Restart count',
      available: true,
      passed: !excessive,
      detail: excessive
        ? `Service has restarted ${status.restartCount} time(s) since last clean start; investigate for a crash loop.`
        : `Service has restarted ${status.restartCount} time(s).`,
    });
  }

  return checks;
}

function checkLogEvents(events: CoreLogEvent[]): ReadinessCheck[] {
  const checks: ReadinessCheck[] = [];

  const hasShutdownInitiated = events.some((e) => e.kind === 'shutdown_initiated');
  const hasShutdownComplete = events.some((e) => e.kind === 'shutdown_complete');
  const hasStartupComplete = events.some((e) => e.kind === 'startup_complete');
  const hasStartupError = events.some((e) => e.kind === 'startup_error');
  const hasAbnormalExit = events.some((e) => e.kind === 'abnormal_exit');

  checks.push({
    name: 'Shutdown initiated in logs',
    available: events.length > 0,
    passed: events.length > 0 ? hasShutdownInitiated : null,
    detail: hasShutdownInitiated
      ? 'Log evidence of shutdown initiation found.'
      : events.length > 0
      ? 'No shutdown initiation event found in the supplied log window.'
      : 'No log lines supplied.',
  });

  checks.push({
    name: 'Shutdown complete in logs',
    available: events.length > 0,
    passed: events.length > 0 ? hasShutdownComplete : null,
    detail: hasShutdownComplete
      ? 'Log evidence of clean shutdown completion found.'
      : events.length > 0
      ? 'No shutdown-complete event found in the supplied log window; shutdown may have been interrupted.'
      : 'No log lines supplied.',
  });

  checks.push({
    name: 'No abnormal exit indicators',
    available: events.length > 0,
    passed: events.length > 0 ? !hasAbnormalExit : null,
    detail: hasAbnormalExit
      ? 'Abnormal exit indicator(s) found in logs (e.g. SIGKILL, segfault, assertion failure).'
      : events.length > 0
      ? 'No abnormal exit indicators found in the supplied log window.'
      : 'No log lines supplied.',
  });

  if (hasStartupComplete || hasStartupError) {
    checks.push({
      name: 'Startup completed without errors',
      available: true,
      passed: hasStartupComplete && !hasStartupError,
      detail: hasStartupError
        ? 'Startup error event(s) found in logs.'
        : 'Startup-complete event found with no startup error events.',
    });
  }

  return checks;
}

export interface ShutdownDiagnosticsInput {
  /** Process exit evidence from the OS or service manager. */
  processEvidence?: ProcessExitEvidence;
  /** Service manager status, if available. */
  serviceManagerStatus?: ServiceManagerStatus;
  /** Raw log lines to scan for shutdown/startup events. */
  logLines?: string[];
}

export function diagnoseShutdownReadiness(
  input: ShutdownDiagnosticsInput,
): CoreShutdownDiagnosticsReport {
  const findings: string[] = [];
  const allChecks: ReadinessCheck[] = [];

  if (!input.processEvidence && !input.serviceManagerStatus && (!input.logLines || input.logLines.length === 0)) {
    return {
      status: 'inconclusive',
      processEvidence: null,
      serviceManagerStatus: null,
      logEvents: [],
      checks: [],
      findings: [
        'No evidence supplied. Provide at least one of: --process-file, --service-file, or --log-file.',
      ],
      limitations: LIMITATIONS,
      readOnly: true,
    };
  }

  // --- Process evidence checks ---
  const processEvidence = input.processEvidence ?? null;
  if (processEvidence) {
    const checks = checkProcessExit(processEvidence);
    allChecks.push(...checks);
    if (processEvidence.processRunning) {
      findings.push(
        `A Stellar Core process is still running (PID ${processEvidence.pid ?? 'unknown'}); shutdown may not be complete.`,
      );
    }
  } else {
    allChecks.push({
      name: 'Process exit evidence',
      available: false,
      passed: null,
      detail: 'No process exit evidence supplied.',
    });
  }

  // --- Service manager checks ---
  const svcStatus = input.serviceManagerStatus ?? null;
  if (svcStatus) {
    const checks = checkServiceManager(svcStatus);
    allChecks.push(...checks);
    if (svcStatus.active) {
      findings.push(
        `Service manager (${svcStatus.manager}) reports the service is still active.`,
      );
    }
    if (svcStatus.restartCount !== undefined && svcStatus.restartCount > 3) {
      findings.push(
        `Elevated restart count (${svcStatus.restartCount}) reported by ${svcStatus.manager}; investigate for a crash loop.`,
      );
    }
  } else {
    allChecks.push({
      name: 'Service manager status',
      available: false,
      passed: null,
      detail: 'No service manager status supplied.',
    });
  }

  // --- Log parsing ---
  const logLines = input.logLines ?? [];
  const logEvents = logLines.map(parseLogLine).filter((e) => e.kind !== 'other');
  if (logLines.length > 0) {
    const checks = checkLogEvents(logEvents);
    allChecks.push(...checks);
    for (const e of logEvents) {
      if (e.kind === 'abnormal_exit') {
        findings.push(`Abnormal exit indicator in logs: ${e.line}`);
      }
      if (e.kind === 'startup_error') {
        findings.push(`Startup error in logs: ${e.line}`);
      }
    }
  } else {
    allChecks.push({
      name: 'Log evidence',
      available: false,
      passed: null,
      detail: 'No log lines supplied.',
    });
  }

  // --- Overall status ---
  const failedChecks = allChecks.filter((c) => c.available && c.passed === false);
  const passedChecks = allChecks.filter((c) => c.available && c.passed === true);
  const unavailableChecks = allChecks.filter((c) => !c.available);

  let status: ShutdownDiagnosticsStatus;
  const hasAbnormal = allChecks.some(
    (c) =>
      c.available &&
      c.passed === false &&
      (c.name.includes('abnormal') || c.name.includes('Graceful')),
  );

  if (hasAbnormal || findings.some((f) => /abnormal|SIGKILL|crash/i.test(f))) {
    status = 'abnormal';
  } else if (failedChecks.length > 0) {
    status = 'warning';
  } else if (unavailableChecks.length === allChecks.length) {
    status = 'inconclusive';
  } else if (passedChecks.length > 0 && failedChecks.length === 0) {
    status = 'healthy';
  } else {
    status = 'inconclusive';
  }

  if (findings.length === 0) {
    findings.push(
      `Available evidence supports a ${status === 'healthy' ? 'healthy' : status} shutdown and restart readiness assessment.`,
    );
  }

  return {
    status,
    processEvidence,
    serviceManagerStatus: svcStatus,
    logEvents,
    checks: allChecks,
    findings,
    limitations: LIMITATIONS,
    readOnly: true,
  };
}
