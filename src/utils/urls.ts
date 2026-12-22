/**
 * Validates that a string is a well-formed HTTP(S) Horizon endpoint URL.
 */
export function validateHorizonUrl(url: string): { valid: boolean; error?: string } {
  if (!url || typeof url !== 'string' || url.trim().length === 0) {
    return { valid: false, error: 'Horizon URL is required' };
  }

  const trimmed = url.trim();

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        valid: false,
        error: `Invalid protocol "${parsed.protocol}". Horizon URLs must use http or https`,
      };
    }
    if (!parsed.hostname) {
      return { valid: false, error: 'Horizon URL must include a hostname' };
    }
    return { valid: true };
  } catch {
    return { valid: false, error: `Invalid Horizon URL: "${trimmed}"` };
  }
}

/**
 * Normalizes a Horizon base URL by trimming whitespace and trailing slashes.
 */
export function normalizeHorizonUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/**
 * Canonicalizes an endpoint URL for deterministic comparison and grouping.
 *
 * Rules:
 * - Trims surrounding whitespace.
 * - Lowercases scheme and hostname.
 * - Removes default ports (80 for http, 443 for https).
 * - Removes trailing slashes from the path (root path becomes empty).
 * - Drops fragment identifiers (never sent to servers).
 * - Preserves path case (paths are case-sensitive) and query string as-is.
 *
 * Falls back to a trimmed, slash-normalized string when the input cannot be
 * parsed as a URL, so callers always receive a deterministic value.
 */
export function canonicalizeEndpointUrl(url: string): string {
  if (!url || typeof url !== 'string') {
    return '';
  }

  const trimmed = url.trim();
  if (trimmed.length === 0) {
    return '';
  }

  try {
    const parsed = new URL(trimmed);

    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();

    let port = parsed.port;
    if (
      (protocol === 'http:' && port === '80') ||
      (protocol === 'https:' && port === '443')
    ) {
      port = '';
    }

    const path = parsed.pathname.replace(/\/+$/, '');
    const query = parsed.search; // includes leading '?' when present

    const authority = port ? `${hostname}:${port}` : hostname;
    return `${protocol}//${authority}${path}${query}`;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

/**
 * Normalizes a query string (or URLSearchParams) into a deterministic,
 * sorted representation.
 *
 * - Parameter names and values are percent-decoded then re-encoded
 *   consistently via URLSearchParams.
 * - Parameters are sorted by name, then by value, so ordering differences
 *   between callers do not produce distinct identities.
 * - Duplicate parameter names are preserved (they are semantically meaningful
 *   for many Stellar endpoints).
 *
 * Returns a string without a leading '?'.
 */
export function normalizeQueryParams(
  input: string | URLSearchParams | Record<string, string | number | boolean | undefined | null>
): string {
  const params = new URLSearchParams();

  if (typeof input === 'string') {
    const raw = input.startsWith('?') ? input.slice(1) : input;
    const parsed = new URLSearchParams(raw);
    parsed.forEach((value, key) => {
      params.append(key, value);
    });
  } else if (input instanceof URLSearchParams) {
    input.forEach((value, key) => {
      params.append(key, value);
    });
  } else if (input && typeof input === 'object') {
    for (const [key, value] of Object.entries(input)) {
      if (value === undefined || value === null) {
        continue;
      }
      params.append(key, String(value));
    }
  }

  const entries: Array<[string, string]> = [];
  params.forEach((value, key) => {
    entries.push([key, value]);
  });

  entries.sort((a, b) => {
    if (a[0] !== b[0]) {
      return a[0] < b[0] ? -1 : 1;
    }
    if (a[1] !== b[1]) {
      return a[1] < b[1] ? -1 : 1;
    }
    return 0;
  });

  const sorted = new URLSearchParams();
  for (const [key, value] of entries) {
    sorted.append(key, value);
  }

  return sorted.toString();
}

/**
 * Builds a canonical request URL from a base endpoint and a relative path,
 * with normalized query parameters.
 *
 * The resulting URL is suitable for use in deterministic request identities
 * (deduplication keys) and for endpoint matching during failover.
 */
export function canonicalizeRequestUrl(
  baseUrl: string,
  path: string,
  query?: string | URLSearchParams | Record<string, string | number | boolean | undefined | null>
): string {
  const canonicalBase = canonicalizeEndpointUrl(baseUrl);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const normalizedQuery = query ? normalizeQueryParams(query) : '';

  const baseWithoutQuery = canonicalBase.split('?')[0];
  const joined = `${baseWithoutQuery}${normalizedPath}`;

  return normalizedQuery ? `${joined}?${normalizedQuery}` : joined;
}

/**
 * Extracts the origin (scheme + host + non-default port) of an endpoint URL
 * in canonical form. Useful for grouping endpoints by host.
 */
export function getEndpointOrigin(url: string): string {
  const canonical = canonicalizeEndpointUrl(url);
  if (!canonical) {
    return '';
  }

  try {
    const parsed = new URL(canonical);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

/**
 * Compares two endpoint URLs for equivalence using canonicalization.
 */
export function areEndpointsEquivalent(a: string, b: string): boolean {
  return canonicalizeEndpointUrl(a) === canonicalizeEndpointUrl(b);
}

/**
 * True when the hostname refers to this machine (`localhost`, 127.0.0.0/8 or
 * `::1`). Expects a hostname as produced by `new URL()`, which canonicalizes
 * alternative IPv4 spellings; IPv6 brackets are optional.
 */
export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * Options for `new Horizon.Server(url, ...)`. The SDK refuses plain HTTP unless
 * told otherwise; only loopback endpoints (a local network) are exempted, so
 * remote endpoints still require HTTPS.
 */
export function horizonServerOptions(url: string): { allowHttp: boolean } {
  try {
    const parsed = new URL(url);
    return { allowHttp: parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname) };
  } catch {
    return { allowHttp: false };
  }
}
