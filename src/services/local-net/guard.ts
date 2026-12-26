/**
 * Socket-level network guard (ISSUE-397).
 *
 * While installed, this process can only open TCP connections to the configured
 * local endpoints. Every HTTP client used here (fetch, axios inside the Stellar
 * SDK, TLS sockets) connects through `net.Socket.prototype.connect`, so a
 * redirect, a hard-coded default URL or an HTTP proxy cannot reach a public
 * network: the socket is destroyed before any DNS lookup or packet is sent.
 */

import net from 'net';

export interface NetworkGuard {
  /** Every distinct `host:port` refused so far. */
  readonly blocked: string[];
  uninstall(): void;
}

function portOf(url: URL): string {
  return url.port || (url.protocol === 'https:' ? '443' : '80');
}

/** Extract `host:port` from the argument shapes Socket.connect accepts. */
function connectTarget(args: unknown[]): string | null {
  // net.connect() passes its already-normalized arguments as a single array.
  const [first, second] = (Array.isArray(args[0]) ? args[0] : args) as unknown[];
  if (typeof first === 'object' && first !== null) {
    const options = first as { path?: string; host?: string; port?: number | string };
    // An IPC path is only used when there is no port; TLS/HTTP options may carry both.
    if (options.port === undefined && options.path) return null;
    return `${options.host || 'localhost'}:${options.port}`;
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null; // IPC path
  return `${typeof second === 'string' ? second : 'localhost'}:${first}`;
}

export function installNetworkGuard(allowedUrls: string[]): NetworkGuard {
  const allowed = new Set(
    allowedUrls.map((value) => {
      const url = new URL(value);
      return `${url.hostname.replace(/^\[|\]$/g, '')}:${portOf(url)}`.toLowerCase();
    }),
  );
  const blocked: string[] = [];
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const original = net.Socket.prototype.connect;

  const guarded = function (this: net.Socket, ...args: unknown[]): net.Socket {
    const target = connectTarget(args);
    if (target === null || allowed.has(target.toLowerCase())) {
      return (original as (...a: unknown[]) => net.Socket).apply(this, args);
    }
    if (!blocked.includes(target)) blocked.push(target);
    const error = new Error(
      `Blocked connection to ${target}: only the configured local endpoints may be contacted`,
    );
    process.nextTick(() => this.destroy(error));
    return this;
  };
  net.Socket.prototype.connect = guarded as typeof original;

  return {
    blocked,
    uninstall: () => {
      if (net.Socket.prototype.connect === (guarded as typeof original)) {
        net.Socket.prototype.connect = original;
      }
    },
  };
}
