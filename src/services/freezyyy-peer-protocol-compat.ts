export type PeerCompatStatus = 'match' | 'older' | 'newer' | 'unknown' | 'invalid_version' | 'incompatible';

export interface PeerMetadata {
  id: string;
  /** Software version string, e.g. "v21.1.0" or "stellar-core 21.1.0 (hash)". */
  version?: string | null;
}

/** Documented rule: peers matching `peerRange` cannot interoperate with target versions in `targetRange`. */
export interface IncompatibilityRule {
  id: string;
  /** Inclusive major.minor.patch bounds. */
  peerMin?: string;
  peerMax?: string;
  targetMin?: string;
  targetMax?: string;
  reference: string;
}

export interface PeerFinding {
  peerId: string;
  status: PeerCompatStatus;
  parsedVersion: string | null;
  evidence: string;
  ruleId: string | null;
}

export interface PeerCompatReport {
  target: string | null;
  peersEvaluated: number;
  unavailableMetadata: number;
  counts: Record<PeerCompatStatus, number>;
  findings: PeerFinding[];
  errors: string[];
  note: string;
}

export type Semver = [number, number, number];

export function parseVersion(raw: string): Semver | null {
  const m = /(?:^|[^0-9.])v?(\d+)\.(\d+)(?:\.(\d+))?(?![0-9.]*\.\d)/.exec(raw.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

export function compareVersions(a: Semver, b: Semver): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

function inRange(v: Semver, min?: string, max?: string): boolean {
  const lo = min ? parseVersion(min) : null;
  const hi = max ? parseVersion(max) : null;
  return (!lo || compareVersions(v, lo) >= 0) && (!hi || compareVersions(v, hi) <= 0);
}

export interface PeerCompatOptions {
  target: string;
  rules?: IncompatibilityRule[];
  peerId?: string;
  status?: PeerCompatStatus;
}

/** Offline classification; version differences alone are never reported as incompatibility. */
export function inspectPeerProtocolCompat(peers: PeerMetadata[], options: PeerCompatOptions): PeerCompatReport {
  const counts: Record<PeerCompatStatus, number> = { match: 0, older: 0, newer: 0, unknown: 0, invalid_version: 0, incompatible: 0 };
  const errors: string[] = [];
  const target = parseVersion(options.target);
  const base = { target: target ? target.join('.') : null, errors, note: 'Version differences are not protocol incompatibilities; "incompatible" requires a documented rule.' };
  if (!target) {
    errors.push(`Unrecognized target version "${options.target}".`);
    return { ...base, peersEvaluated: 0, unavailableMetadata: 0, counts, findings: [] };
  }
  let unavailable = 0;
  let findings: PeerFinding[] = peers.map((p) => {
    if (!p.version || !p.version.trim()) {
      unavailable++;
      counts.unknown++;
      return { peerId: p.id, status: 'unknown' as const, parsedVersion: null, evidence: 'No version metadata supplied; nothing inferred.', ruleId: null };
    }
    const v = parseVersion(p.version);
    if (!v) {
      counts.invalid_version++;
      errors.push(`Peer ${p.id}: unrecognized version format "${p.version}".`);
      return { peerId: p.id, status: 'invalid_version' as const, parsedVersion: null, evidence: `Cannot parse "${p.version}".`, ruleId: null };
    }
    const rule = (options.rules ?? []).find((r) => inRange(v, r.peerMin, r.peerMax) && inRange(target, r.targetMin, r.targetMax));
    if (rule) {
      counts.incompatible++;
      return { peerId: p.id, status: 'incompatible' as const, parsedVersion: v.join('.'), evidence: `Rule ${rule.id}: ${rule.reference}`, ruleId: rule.id };
    }
    const c = compareVersions(v, target);
    const status = c === 0 ? 'match' : c < 0 ? 'older' : 'newer';
    counts[status]++;
    return { peerId: p.id, status, parsedVersion: v.join('.'), evidence: `${v.join('.')} vs target ${target.join('.')}; no documented incompatibility rule applied.`, ruleId: null };
  });
  const evaluated = findings.length;
  if (options.peerId) findings = findings.filter((f) => f.peerId === options.peerId);
  if (options.status) findings = findings.filter((f) => f.status === options.status);
  return { ...base, peersEvaluated: evaluated, unavailableMetadata: unavailable, counts, findings };
}

export function formatPeerCompatText(r: PeerCompatReport): string {
  const c = r.counts;
  return [
    `Target ${r.target ?? 'invalid'}: ${r.peersEvaluated} peer(s) evaluated, ${r.unavailableMetadata} without metadata`,
    `match ${c.match}, older ${c.older}, newer ${c.newer}, unknown ${c.unknown}, invalid ${c.invalid_version}, incompatible ${c.incompatible}`,
    ...r.findings.map((f) => `- ${f.peerId}: ${f.status} (${f.evidence})`),
    ...r.errors.map((e) => `! ${e}`),
    r.note,
  ].join('\n');
}
