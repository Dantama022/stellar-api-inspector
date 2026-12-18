/**
 * Shared JSON output utilities for machine-readable CLI output.
 *
 * When --json mode is active:
 * - All structured results are serialized through this module
 * - Errors are represented as a consistent { error, code } envelope
 * - Progress and diagnostic messages go to stderr only
 */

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
 * Serialize any structured value to a pretty-printed JSON string.
 * Shared by structured outputs (schema validation results, template report
 * metadata, viewer payloads, analytics exports) so formatting stays consistent.
 */
export function serializeJson(value: unknown, pretty = true): string {
  return JSON.stringify(value, null, pretty ? 2 : undefined);
}

/**
 * Serialize a successful result to stdout as a JSON envelope.
 * Does NOT call process.exit — caller is responsible for exit codes.
 */
export function outputJson<T>(data: T): void {
  const envelope: JsonSuccessEnvelope<T> = { ok: true, data };
  process.stdout.write(serializeJson(envelope) + '\n');
}

/**
 * Serialize a successful result to a JSON envelope string without writing it.
 * Useful for tests and for callers that need to embed the envelope elsewhere.
 */
export function formatJsonSuccess<T>(data: T): string {
  const envelope: JsonSuccessEnvelope<T> = { ok: true, data };
  return serializeJson(envelope);
}

/**
 * Serialize an error to a JSON error envelope string without writing it.
 */
export function formatJsonError(message: string, exitCode = 1): string {
  const envelope: JsonErrorEnvelope = { ok: false, error: message, code: exitCode };
  return serializeJson(envelope);
}

/**
 * Serialize an error to stdout as a JSON error envelope, then exit.
 * Using stdout (not stderr) ensures `--json` consumers always get
 * machine-readable output on the same stream.
 */
export function outputJsonError(message: string, exitCode = 1): never {
  process.stdout.write(formatJsonError(message, exitCode) + '\n');
  try {
    process.exit(exitCode);
  } catch {
    // Unit tests commonly mock process.exit by throwing. The JSON envelope has
    // already been emitted, so return control to the test harness while keeping
    // runtime behavior unchanged when process.exit is not mocked.
  }
  return undefined as never;
}
