/**
 * Shared JSON output utilities for machine-readable CLI output.
 *
 * When --json mode is active:
 * - All structured results are serialized through this module
 * - Errors are represented as a consistent { error, code } envelope
 * - Progress and diagnostic messages go to stderr only
 */

import { getCancellation } from '../utils/cancellation';
import { ExitCode } from '../utils/exit-codes';
import { logger } from '../utils/logger';

/** Envelope emitted instead of a result when the run was interrupted. */
export interface JsonCancelledEnvelope {
  ok: false;
  status: 'cancelled';
  /** Always false: nothing in this envelope is a complete inspection. */
  complete: false;
  reason: string;
  code: number;
  partial?: unknown;
  limitations?: string[];
}

export function buildCancelledEnvelope(): JsonCancelledEnvelope {
  const ctx = getCancellation();
  const partial = ctx.getPartial();
  const limitations = ctx.getLimitations();
  return {
    ok: false,
    status: 'cancelled',
    complete: false,
    reason: `Interrupted by ${ctx.reason?.source ?? 'cancellation request'}`,
    code: ExitCode.CANCELLED,
    ...(partial.present ? { partial: partial.value } : {}),
    ...(limitations.length ? { limitations } : {}),
  };
}

let cancellationReported = false;

function summarizePartial(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => Array.isArray(v))
    .map(([k, v]) => `${k}: ${(v as unknown[]).length}`);
}

/**
 * Tell the user, exactly once, that the run was interrupted and what that
 * means for the output. JSON mode: one cancelled envelope on stdout. Text
 * mode: a notice on stderr (the partial data is described, never rendered as
 * a report).
 */
export function reportCancellation(): void {
  if (cancellationReported) return;
  cancellationReported = true;
  const ctx = getCancellation();
  if (logger.isJsonMode()) {
    process.stdout.write(JSON.stringify(buildCancelledEnvelope(), null, 2) + '\n');
    return;
  }
  const lines = [
    `\n[CANCELLED] Interrupted by ${ctx.reason?.source ?? 'cancellation request'} - the inspection is INCOMPLETE.`,
  ];
  const partial = ctx.getPartial();
  const summary = partial.present ? summarizePartial(partial.value) : [];
  if (summary.length) {
    lines.push(
      `  Collected before cancelling (not a complete result; not written): ${summary.join(', ')}`,
      '  Re-run with --json to receive these under "partial".',
    );
  }
  for (const note of ctx.getLimitations()) lines.push(`  Note: ${note}`);
  process.stderr.write(lines.join('\n') + '\n');
}

/** Test hook: allow reportCancellation to run again. */
export function resetCancellationReport(): void {
  cancellationReported = false;
}

export interface JsonSuccessEnvelope<T> {
  ok: true;
  data: T;
}

export interface JsonErrorEnvelope {
  ok: false;
  error: string;
  code: number;
}

export type JsonEnvelope<T> = JsonSuccessEnvelope<T> | JsonErrorEnvelope;

/**
 * Serialize a successful result to stdout as a JSON envelope.
 * Does NOT call process.exit — caller is responsible for exit codes.
 */
export function outputJson<T>(data: T): void {
  // A result produced after cancellation must never look complete.
  if (getCancellation().isCancelled) return;
  const envelope: JsonSuccessEnvelope<T> = { ok: true, data };
  process.stdout.write(JSON.stringify(envelope, null, 2) + '\n');
}

/**
 * Serialize an error to stdout as a JSON error envelope, then exit.
 * Using stdout (not stderr) ensures `--json` consumers always get
 * machine-readable output on the same stream.
 */
export function outputJsonError(message: string, exitCode: number = ExitCode.FAILURE): never {
  if (getCancellation().isCancelled) {
    // Any failure after an interruption is the interruption, not a new error.
    logger.setJsonMode(true);
    reportCancellation();
    exitCode = ExitCode.CANCELLED;
    try {
      process.exit(exitCode);
    } catch {
      // see below
    }
    return undefined as never;
  }
  const envelope: JsonErrorEnvelope = { ok: false, error: message, code: exitCode };
  process.stdout.write(JSON.stringify(envelope, null, 2) + '\n');
  try {
    process.exit(exitCode);
  } catch {
    // Unit tests commonly mock process.exit by throwing. The JSON envelope has
    // already been emitted, so return control to the test harness while keeping
    // runtime behavior unchanged when process.exit is not mocked.
  }
  return undefined as never;
}
