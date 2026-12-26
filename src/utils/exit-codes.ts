/**
 * Standard process exit codes for the CLI.
 *
 * CANCELLED follows the shell convention 128 + SIGINT(2). It is used for every
 * supported interruption source (SIGINT, SIGTERM, SIGBREAK, IPC cancel) so
 * callers have one stable value to test for.
 */
export const ExitCode = {
  SUCCESS: 0,
  FAILURE: 1,
  CANCELLED: 130,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];
