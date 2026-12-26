/**
 * ISSUE-357: Execution time profiling for CLI commands.
 *
 * Nothing is instrumented until start() is called. Only names, counts, hosts, status codes and
 * durations are recorded; URLs, headers, payloads and arguments never are.
 */

import { subscribe, unsubscribe } from 'diagnostics_channel';
import { performance } from 'perf_hooks';

export type StageName = 'xdr-decoding' | 'report-generation';

export interface ProfiledRequest {
  host: string;
  method: string;
  status: number | null;
  outcome: 'completed' | 'failed' | 'incomplete';
  durationMs: number;
}

export interface ExecutionProfile {
  schemaVersion: 1;
  command: string;
  exitCode: number;
  /** From process start to exit. */
  totalMs: number;
  /** Loading the CLI and parsing arguments. */
  startupMs: number;
  /** Running the command, including external requests. */
  commandMs: number;
  /** Time with at least one external request in progress. */
  externalMs: number;
  /** commandMs minus externalMs. */
  localMs: number;
  stages: { name: StageName; count: number; durationMs: number }[];
  externalRequests: ProfiledRequest[];
}

const round = (ms: number): number => Math.round(ms * 1000) / 1000;

interface PendingRequest {
  record: ProfiledRequest;
  startedAt: number;
}

/** Request objects published by Node's http and undici diagnostics channels. */
interface HttpRequestLike {
  method?: string;
  host?: string;
  res?: { statusCode?: number } | null;
  once(event: 'close', listener: () => void): unknown;
}
interface UndiciRequestLike {
  method?: string;
  origin?: string | URL;
}

type FromXdr = (this: unknown, ...args: unknown[]) => unknown;

export class ExecutionProfiler {
  private command = '';
  private commandStartedAt: number | null = null;
  private stages = new Map<StageName, { count: number; durationMs: number }>();
  private activeStages = new Set<StageName>();
  private requests: ProfiledRequest[] = [];
  private pending = new Map<object, PendingRequest>();
  private externalMs = 0;
  private externalStartedAt = 0;
  private cleanups: (() => void)[] = [];

  get enabled(): boolean {
    return this.commandStartedAt !== null;
  }

  start(command: string): void {
    if (this.enabled) return;
    this.command = command;
    this.commandStartedAt = performance.now();
    this.observeRequests();
    this.observeXdrDecoding();
  }

  /** Measures a synchronous stage. Without profiling this only calls the function. */
  measure<T>(name: StageName, fn: () => T): T {
    // A nested call of the same stage is already covered by the outer one.
    if (!this.enabled || this.activeStages.has(name)) return fn();
    this.activeStages.add(name);
    const startedAt = performance.now();
    try {
      return fn();
    } finally {
      const stage = this.stages.get(name) ?? { count: 0, durationMs: 0 };
      stage.count += 1;
      stage.durationMs += performance.now() - startedAt;
      this.stages.set(name, stage);
      this.activeStages.delete(name);
    }
  }

  /** Stops instrumentation and returns the profile. */
  finish(exitCode: number): ExecutionProfile {
    const now = performance.now();
    for (const key of [...this.pending.keys()]) this.endRequest(key, 'incomplete', null);
    this.cleanups.forEach((cleanup) => cleanup());
    this.cleanups = [];
    const startedAt = this.commandStartedAt ?? now;
    this.commandStartedAt = null;
    const commandMs = now - startedAt;
    const externalMs = Math.min(this.externalMs, commandMs);
    return {
      schemaVersion: 1,
      command: this.command,
      exitCode,
      totalMs: round(now),
      startupMs: round(startedAt),
      commandMs: round(commandMs),
      externalMs: round(externalMs),
      localMs: round(commandMs - externalMs),
      stages: [...this.stages].map(([name, stage]) => ({
        name,
        count: stage.count,
        durationMs: round(stage.durationMs),
      })),
      externalRequests: this.requests,
    };
  }

  // -------------------------------------------------------------------------
  // External requests
  // -------------------------------------------------------------------------

  private beginRequest(key: object, host: string, method: string): void {
    const record: ProfiledRequest = {
      host,
      method,
      status: null,
      outcome: 'incomplete',
      durationMs: 0,
    };
    const startedAt = performance.now();
    if (this.pending.size === 0) this.externalStartedAt = startedAt;
    this.pending.set(key, { record, startedAt });
    this.requests.push(record);
  }

  private endRequest(key: object, outcome: ProfiledRequest['outcome'], status: number | null): void {
    const request = this.pending.get(key);
    if (!request) return;
    const now = performance.now();
    request.record.outcome = outcome;
    request.record.status = status ?? request.record.status;
    request.record.durationMs = round(now - request.startedAt);
    this.pending.delete(key);
    // Overlapping requests count once towards the external total.
    if (this.pending.size === 0) this.externalMs += now - this.externalStartedAt;
  }

  private on(channel: string, listener: (message: Record<string, unknown>) => void): void {
    const handler = (message: unknown) => listener(message as Record<string, unknown>);
    subscribe(channel, handler);
    this.cleanups.push(() => unsubscribe(channel, handler));
  }

  private observeRequests(): void {
    this.on('http.client.request.start', ({ request }) => {
      const http = request as HttpRequestLike;
      this.beginRequest(http, http.host ?? 'unknown', http.method ?? 'GET');
      http.once('close', () => {
        const status = http.res?.statusCode ?? null;
        this.endRequest(http, status === null ? 'failed' : 'completed', status);
      });
    });
    // Used by fetch().
    this.on('undici:request:create', ({ request }) => {
      const { origin, method } = request as UndiciRequestLike;
      let host = 'unknown';
      try {
        host = new URL(String(origin)).hostname;
      } catch {
        // Keep "unknown".
      }
      this.beginRequest(request as object, host, method ?? 'GET');
    });
    this.on('undici:request:headers', ({ request, response }) => {
      const pending = this.pending.get(request as object);
      if (pending) pending.record.status = (response as { statusCode: number }).statusCode;
    });
    this.on('undici:request:trailers', ({ request }) =>
      this.endRequest(request as object, 'completed', null),
    );
    this.on('undici:request:error', ({ request }) =>
      this.endRequest(request as object, 'failed', null),
    );
  }

  // -------------------------------------------------------------------------
  // XDR decoding
  // -------------------------------------------------------------------------

  /** All generated XDR classes inherit one static fromXDR, which is wrapped while profiling. */
  private observeXdrDecoding(): void {
    // Loaded here so that shared formatting code can import the profiler without the SDK.
    const { xdr } = require('@stellar/stellar-sdk') as typeof import('@stellar/stellar-sdk');
    let holder: object | null = xdr.TransactionEnvelope;
    while (holder && !Object.prototype.hasOwnProperty.call(holder, 'fromXDR')) {
      holder = Object.getPrototypeOf(holder) as object | null;
    }
    if (!holder) return;
    const owner = holder as { fromXDR: FromXdr };
    const original = owner.fromXDR;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const profiler = this;
    owner.fromXDR = function profiledFromXdr(...args) {
      return profiler.measure('xdr-decoding', () => original.apply(this, args));
    };
    this.cleanups.push(() => {
      owner.fromXDR = original;
    });
  }
}

export const profiler = new ExecutionProfiler();

export function formatExecutionProfile(p: ExecutionProfile): string {
  const ms = (value: number) => `${value.toFixed(1)} ms`;
  const lines = [
    `Execution profile: ${p.command}`,
    `  Total:     ${ms(p.totalMs)}`,
    `  Startup:   ${ms(p.startupMs)}`,
    `  Command:   ${ms(p.commandMs)}`,
    `    External: ${ms(p.externalMs)}`,
    `    Local:    ${ms(p.localMs)}`,
  ];
  for (const s of p.stages) lines.push(`  ${s.name}: ${ms(s.durationMs)} (${s.count} calls)`);
  if (p.externalRequests.length > 0) lines.push('  External requests:');
  for (const r of p.externalRequests) {
    lines.push(`    ${r.method} ${r.host} ${r.status ?? r.outcome}: ${ms(r.durationMs)}`);
  }
  return lines.join('\n');
}

/**
 * Adds the profile to a JSON object as text, so the command's own output is not re-serialized.
 * Returns null when the output is not a JSON object.
 */
export function addProfileToJson(output: string, profile: ExecutionProfile): string | null {
  const text = output.trimEnd();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const separator = Object.keys(parsed).length > 0 ? ',' : '';
  const body = JSON.stringify(profile, null, 2).replace(/\n/g, '\n  ');
  return `${text.slice(0, -1).trimEnd()}${separator}\n  "profile": ${body}\n}\n`;
}
