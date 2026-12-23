/**
 * Minimal semver helpers (x.y.z only) — enough for compatibility ranges such
 * as ">=1.0.0 <2.0.0", "^1.2.0", "~1.2.0", "1.x" or "*".
 */

export type Version = [number, number, number];

export function parseVersion(v: string): Version | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function cmp(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

type Comparator = (v: Version) => boolean;

function parseComparator(token: string): Comparator | null {
  if (token === '*') return () => true;

  const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(token);
  if (caret) {
    const lo: Version = [Number(caret[1]), Number(caret[2]), Number(caret[3])];
    // ^1.2.3 := >=1.2.3 <2.0.0 ; ^0.2.3 := >=0.2.3 <0.3.0 ; ^0.0.3 := =0.0.3
    const hi: Version =
      lo[0] > 0 ? [lo[0] + 1, 0, 0] : lo[1] > 0 ? [0, lo[1] + 1, 0] : [0, 0, lo[2] + 1];
    return (v) => cmp(v, lo) >= 0 && cmp(v, hi) < 0;
  }

  const tilde = /^~(\d+)\.(\d+)\.(\d+)$/.exec(token);
  if (tilde) {
    const lo: Version = [Number(tilde[1]), Number(tilde[2]), Number(tilde[3])];
    const hi: Version = [lo[0], lo[1] + 1, 0];
    return (v) => cmp(v, lo) >= 0 && cmp(v, hi) < 0;
  }

  const wild = /^(\d+)(?:\.(\d+))?\.[xX*]$/.exec(token);
  if (wild) {
    const major = Number(wild[1]);
    if (wild[2] === undefined) return (v) => v[0] === major;
    const minor = Number(wild[2]);
    return (v) => v[0] === major && v[1] === minor;
  }

  const op = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+)$/.exec(token);
  if (op) {
    const target = parseVersion(op[2]);
    if (!target) return null;
    switch (op[1] ?? '=') {
      case '>=':
        return (v) => cmp(v, target) >= 0;
      case '<=':
        return (v) => cmp(v, target) <= 0;
      case '>':
        return (v) => cmp(v, target) > 0;
      case '<':
        return (v) => cmp(v, target) < 0;
      default:
        return (v) => cmp(v, target) === 0;
    }
  }
  return null;
}

function parseRange(range: string): Comparator[] | null {
  const tokens = range.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  const comparators: Comparator[] = [];
  for (const t of tokens) {
    const c = parseComparator(t);
    if (!c) return null;
    comparators.push(c);
  }
  return comparators;
}

export function isValidRange(range: string): boolean {
  return typeof range === 'string' && parseRange(range) !== null;
}

export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version);
  const comparators = parseRange(range);
  if (!v || !comparators) return false;
  return comparators.every((c) => c(v));
}
