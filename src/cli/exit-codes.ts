/**
 * ISSUE-356: Exit codes shared by every command. See docs/exit-codes.md.
 */

export const ExitCode = {
  /** The command completed. Any findings were below the --fail-on level. */
  SUCCESS: 0,
  /** The command completed and its report contains findings. */
  FINDINGS: 1,
  /** Arguments, files or other input were missing, malformed or not found. */
  INVALID_INPUT: 2,
  /** Horizon, Soroban RPC, Stellar Core or another service could not be used. */
  SERVICE_UNAVAILABLE: 3,
  /** Unexpected error inside the CLI. */
  INTERNAL_ERROR: 70,
} as const;

export type FindingSeverity = 'warning' | 'error';

export const FAIL_ON_LEVELS = ['warning', 'error', 'never'] as const;
export type FailOnLevel = (typeof FAIL_ON_LEVELS)[number];

let failOn: FailOnLevel = 'warning';

/** Sets which findings produce a non-zero exit code. */
export function setFailOn(level: FailOnLevel): void {
  failOn = level;
}

/**
 * Records that a completed inspection has findings. The process keeps running, so the report
 * is always written before the exit code is returned.
 */
export function reportFindings(severity: FindingSeverity = 'error'): void {
  if (failOn === 'never' || (failOn === 'error' && severity === 'warning')) return;
  process.exitCode = ExitCode.FINDINGS;
}

const SERVICE_ERROR_CODE =
  /^(ECONN|ENOTFOUND|ETIMEDOUT|EAI_|EHOSTUNREACH|ENETUNREACH|EPIPE|ERR_NETWORK|ERR_TLS|ERR_SSL|UND_ERR|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO)/;
const SERVICE_ERROR_MESSAGE =
  /\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|network error|socket hang up|timed out|request timeout|timeout of \d+ ?ms|unreachable|service unavailable|bad gateway|gateway timeout|rate limit(ed)?)\b|\b(HTTP|status(?: code)?)[ :]*(408|429|5\d\d)\b/i;

const isServiceStatus = (status: unknown): boolean =>
  typeof status === 'number' && (status >= 500 || status === 429 || status === 408);

function isServiceError(err: unknown, depth = 0): boolean {
  if (typeof err !== 'object' || err === null || depth > 5) return false;
  const { code, name, message, cause, status, response, errors } = err as Record<string, unknown>;
  if (typeof code === 'string' && SERVICE_ERROR_CODE.test(code)) return true;
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  if (isServiceStatus(status)) return true;
  if (typeof response === 'object' && response !== null) {
    const responseStatus = (response as { status?: unknown }).status;
    if (typeof responseStatus === 'number') return isServiceStatus(responseStatus);
  }
  if (typeof message === 'string' && SERVICE_ERROR_MESSAGE.test(message)) return true;
  return (
    isServiceError(cause, depth + 1) ||
    (Array.isArray(errors) && errors.some((inner) => isServiceError(inner, depth + 1)))
  );
}

/** Errors that decoders throw for malformed input, although their type suggests a bug. */
const INPUT_ERROR_MESSAGE = /XDR|union switch|Invalid URL|JSON|base64|out of range|outside.*bound/i;

function isInternalError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'UnavailableFeatureError') return true;
  // SyntaxError is excluded because it usually comes from parsing user-supplied JSON.
  return (
    ['TypeError', 'ReferenceError', 'RangeError'].includes(err.name) &&
    !INPUT_ERROR_MESSAGE.test(err.message)
  );
}

/**
 * Maps a caught error to an exit code. Errors that are neither service failures nor clearly
 * bugs return `fallback`; commands report those for invalid or missing input.
 */
export function exitCodeForError(err: unknown, fallback: number = ExitCode.INVALID_INPUT): number {
  if (isServiceError(err)) return ExitCode.SERVICE_UNAVAILABLE;
  if (isInternalError(err)) return ExitCode.INTERNAL_ERROR;
  return fallback;
}

let handledError: unknown;

/** Remembers an error that a lookup handles by returning null instead of throwing it. */
export function recordHandledError(err: unknown): void {
  handledError = err;
}

/** Exit code for a lookup that returned null: a service failure, or a resource not found. */
export function exitCodeForMissingResult(): number {
  return handledError === undefined ? ExitCode.INVALID_INPUT : exitCodeForError(handledError);
}
