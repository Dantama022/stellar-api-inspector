/** Small HTTP helpers for the local integration environment (ISSUE-397). */

export interface HttpResult {
  status: number;
  body: any;
}

/** Fetch without following redirects; non-JSON bodies are returned as text. */
export async function request(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<HttpResult> {
  const response = await fetch(url, {
    ...init,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    return { status: response.status, body: text };
  }
}

export async function rpcCall(
  url: string,
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number,
): Promise<any> {
  const { status, body } = await request(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    },
    timeoutMs,
  );
  if (status !== 200) throw new Error(`${method} returned HTTP ${status}`);
  if (body?.error) throw new Error(`${method} failed: ${body.error.message}`);
  if (body?.result === undefined) throw new Error(`${method} returned no result`);
  return body.result;
}

/** Unwrap fetch's generic "fetch failed" into the underlying reason. */
export function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause;
  if (cause instanceof Error) {
    return cause.message || (cause as NodeJS.ErrnoException).code || err.message;
  }
  return err.message || (err as NodeJS.ErrnoException).code || err.name;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });
}
