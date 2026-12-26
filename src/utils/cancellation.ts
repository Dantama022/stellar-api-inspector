/**
 * Shared cancellation context for CLI commands.
 *
 * One {@link CancellationContext} exists per process. It owns an AbortSignal
 * that the timeout layer relays into every fetch / SDK (axios) request, a
 * registry of command-owned resources (streams, sockets, temp files) that are
 * released exactly once, and the "partial result" slot that tells the CLI what
 * was collected before the interruption.
 *
 * Policy for partial results (applies to every command):
 *  - Work that finished before cancellation is PRESERVED where a service
 *    reports it (CancellationError.partial); it is only ever emitted under an
 *    explicit `complete: false` / `status: "cancelled"` marker.
 *  - A report is never rendered as if it were complete once cancellation has
 *    been requested (see {@link isCancelled} guards in the output helpers).
 *  - The process exits with ExitCode.CANCELLED, never 0.
 */
import { ExitCode } from './exit-codes';

export type CancelSource = 'SIGINT' | 'SIGTERM' | 'SIGBREAK' | 'IPC' | 'manual';

export class CancellationError extends Error {
  readonly code = 'CANCELLED';
  readonly source: CancelSource;
  /** Results gathered before cancellation (labelled incomplete by the CLI). */
  partial?: unknown;

  constructor(source: CancelSource = 'manual', partial?: unknown) {
    super(`Operation cancelled (${source})`);
    this.name = 'CancellationError';
    this.source = source;
    this.partial = partial;
  }
}

export function isCancellationError(err: unknown): err is CancellationError {
  return err instanceof CancellationError;
}

/** Message used by the IPC cancel channel (also how tests drive Windows). */
export const IPC_CANCEL_MESSAGE = 'stellar-inspector:cancel';

type Cleanup = { name: string; fn: () => void | Promise<void> };

export class CancellationContext {
  private readonly controller = new AbortController();
  private readonly cleanups: Cleanup[] = [];
  private cleanupPromise: Promise<void> | undefined;
  private cancelError: CancellationError | undefined;
  private partial: unknown;
  private hasPartial = false;
  private uninstallers: Array<() => void> = [];
  private limitations: string[] = [];

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get isCancelled(): boolean {
    return this.controller.signal.aborted;
  }

  get reason(): CancellationError | undefined {
    return this.cancelError;
  }

  /**
   * Request cancellation. Idempotent: only the first call aborts the signal;
   * repeated signals return false and trigger no further work.
   */
  cancel(source: CancelSource = 'manual'): boolean {
    if (this.isCancelled) return false;
    this.cancelError = new CancellationError(source);
    this.controller.abort(this.cancelError);
    return true;
  }

  /** Throws CancellationError (carrying `partial`, if given) once cancelled. */
  throwIfCancelled(partial?: unknown): void {
    if (!this.isCancelled) return;
    const err = this.cancelError ?? new CancellationError();
    if (partial !== undefined) {
      err.partial = partial;
      this.setPartial(partial);
    }
    throw err;
  }

  setPartial(partial: unknown): void {
    this.partial = partial;
    this.hasPartial = true;
  }

  getPartial(): { present: boolean; value: unknown } {
    return { present: this.hasPartial, value: this.partial };
  }

  /** Describe a step that cannot be interrupted immediately (shown to the user). */
  noteLimitation(text: string): void {
    if (!this.limitations.includes(text)) this.limitations.push(text);
  }

  getLimitations(): string[] {
    return [...this.limitations];
  }

  /**
   * Register a command-owned resource. The returned disposer closes it at most
   * once (and unregisters it) - call it on normal completion; cancellation
   * calls it for everything still registered.
   */
  trackResource(name: string, close: () => void | Promise<void>): () => Promise<void> {
    let closed: Promise<void> | undefined;
    const run = (): Promise<void> => {
      closed ??= Promise.resolve()
        .then(close)
        .catch(() => undefined);
      return closed;
    };
    const entry: Cleanup = { name, fn: run };
    this.cleanups.push(entry);
    return async () => {
      const i = this.cleanups.indexOf(entry);
      if (i >= 0) this.cleanups.splice(i, 1);
      await run();
    };
  }

  /** Run all registered cleanups (LIFO) exactly once, however often it is called. */
  runCleanup(): Promise<void> {
    this.cleanupPromise ??= (async () => {
      for (const entry of [...this.cleanups].reverse()) {
        await entry.fn();
      }
      this.cleanups.length = 0;
    })();
    return this.cleanupPromise;
  }

  /** Active resources (diagnostics / tests). */
  get activeResourceCount(): number {
    return this.cleanups.length;
  }

  onUninstall(fn: () => void): void {
    this.uninstallers.push(fn);
  }

  /** Remove interruption handlers (end of command / tests). */
  dispose(): void {
    const fns = this.uninstallers;
    this.uninstallers = [];
    fns.forEach((fn) => fn());
  }
}

let current = new CancellationContext();

export function getCancellation(): CancellationContext {
  return current;
}

/** Replace the process-wide context (tests). Returns the new one. */
export function resetCancellation(): CancellationContext {
  current = new CancellationContext();
  return current;
}

export function isCancelled(): boolean {
  return current.isCancelled;
}

export function throwIfCancelled(partial?: unknown): void {
  current.throwIfCancelled(partial);
}

/** Resolves on the next macrotask, then throws if cancelled. For long sync-ish loops. */
export async function checkpoint(partial?: unknown): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  current.throwIfCancelled(partial);
}

/**
 * Map over a large in-memory collection, yielding to the event loop every
 * `yieldEvery` items so interruption signals can be delivered and honoured.
 * Items already mapped are reported as the partial result on cancellation.
 */
export async function mapCancellable<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => R,
  yieldEvery = 256,
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += 1) {
    if (i % yieldEvery === 0) await checkpoint(out.slice());
    out.push(fn(items[i], i));
  }
  return out;
}

/**
 * Run `fn`; if it fails because the user cancelled (whatever shape the
 * underlying client gave the error), rethrow a CancellationError carrying
 * `getPartial()` - the work that completed before the interruption.
 */
export async function collectingPartial<T>(
  getPartial: () => unknown,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (current.isCancelled) {
      const cancelled = isCancellationError(err)
        ? err
        : (current.reason ?? new CancellationError());
      cancelled.partial = getPartial();
      current.setPartial(cancelled.partial);
      throw cancelled;
    }
    throw err;
  }
}

export interface SignalInstallOptions {
  /** Called once, on the first interruption, after the signal has been aborted. */
  onFirstCancel?: (source: CancelSource) => void;
  /** Called for each repeated interruption (they never re-run cleanup). */
  onRepeat?: (source: CancelSource) => void;
  proc?: NodeJS.Process;
}

/**
 * Register interruption handlers: SIGINT and SIGTERM everywhere, SIGBREAK on
 * Windows, and an IPC `cancel` message when the process has a parent channel.
 * Windows cannot deliver SIGINT/SIGTERM between unrelated processes (Node's
 * kill() terminates abruptly), so the IPC message is the portable
 * programmatic way to request a graceful stop.
 */
export function installSignalHandlers(
  ctx: CancellationContext,
  opts: SignalInstallOptions = {},
): () => void {
  const proc = opts.proc ?? process;
  const handle = (source: CancelSource) => {
    if (ctx.cancel(source)) opts.onFirstCancel?.(source);
    else opts.onRepeat?.(source);
  };
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
  if (process.platform === 'win32') signals.push('SIGBREAK');

  const listeners = signals.map((sig) => {
    const l = () => handle(sig as CancelSource);
    proc.on(sig, l);
    return [sig, l] as const;
  });

  const onMessage = (msg: unknown) => {
    if (
      msg === IPC_CANCEL_MESSAGE ||
      (msg as { type?: string } | null)?.type === IPC_CANCEL_MESSAGE
    ) {
      handle('IPC');
    }
  };
  if (typeof proc.send === 'function') {
    proc.on('message', onMessage);
    // A listener refs the IPC channel; it must not keep a finished CLI alive.
    (proc as unknown as { channel?: { unref?: () => void } }).channel?.unref?.();
  }

  const uninstall = () => {
    listeners.forEach(([sig, l]) => proc.off(sig, l));
    proc.off('message', onMessage);
  };
  ctx.onUninstall(uninstall);
  return uninstall;
}

export { ExitCode };
