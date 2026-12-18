import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';

function object(value: unknown): Record<string, unknown> { return value && typeof value === 'object' ? value as Record<string, unknown> : {}; }
function number(value: unknown): number | undefined { return typeof value === 'number' && Number.isFinite(value) ? value : undefined; }

export function ledgerFreshness(input: unknown, reference?: number, maxAgeSeconds = 60) {
  const root = object(input); const sequence = number(root.sequence ?? root.ledger) ?? 0; const closeTime = number(root.closeTime ?? root.closedAt); const ageSeconds = closeTime ? Math.max(0, Date.now() / 1000 - closeTime) : undefined; const lag = reference === undefined ? undefined : reference - sequence;
  return { sequence, closeTime, ageSeconds, referenceSequence: reference, lag, available: sequence > 0, fresh: ageSeconds === undefined ? undefined : ageSeconds <= maxAgeSeconds, progressing: root.progressing !== false, warning: lag !== undefined && lag > 0 ? `Endpoint is ${lag} ledger(s) behind the supplied reference.` : undefined };
}

export function bucketHashAudit(input: unknown) {
  const root = object(input); const levels = Array.isArray(root.levels) ? root.levels.map(object) : []; const findings: Array<{ level: number; status: string; hash?: string }> = [];
  levels.forEach((level, index) => { const current = typeof level.current === 'string' ? level.current : undefined; const snapshot = typeof level.snapshot === 'string' ? level.snapshot : undefined; if (!current && !snapshot) findings.push({ level: index, status: 'missing-reference' }); else findings.push({ level: index, status: current && snapshot ? 'verified-reference' : 'partial', hash: createHash('sha256').update(`${current ?? ''}:${snapshot ?? ''}`).digest('hex') }); });
  return { levels: findings, verified: findings.filter((finding) => finding.status === 'verified-reference').length, inconclusive: findings.filter((finding) => finding.status !== 'verified-reference').length, readOnly: true };
}

export function reconcileLedgerEntries(input: unknown) {
  const root = object(input); const requested = Array.isArray(root.requested) ? root.requested.map(String) : []; const returned = Array.isArray(root.entries) ? root.entries.map(object) : []; const ids = returned.map((entry) => String(entry.key ?? entry.id ?? '')); const matched = requested.filter((key) => ids.includes(key)); const missing = requested.filter((key) => !ids.includes(key));
  return { ledger: root.ledger, requested, matched, missing, unexpected: ids.filter((id) => id && !requested.includes(id)), partial: matched.length !== requested.length, interpretation: missing.length ? 'Missing response entries are not proof of nonexistence.' : 'All requested keys were reconciled.' };
}

function bucketFiles(directory: string): Array<{ file: string; bytes: number; level?: string }> {
  const result: Array<{ file: string; bytes: number; level?: string }> = [];
  for (const name of fs.readdirSync(directory)) { const file = path.join(directory, name); const stat = fs.statSync(file); if (stat.isFile() && /^(bucket|bucketlist|\.bucket)/i.test(name)) result.push({ file: name, bytes: stat.size, level: name.match(/level[-_ ]?(\d+)/i)?.[1] }); }
  return result;
}

export function bucketGrowth(directory: string, previous?: unknown) {
  const files = bucketFiles(directory); const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0); const prior = number(object(previous).totalBytes); const delta = prior === undefined ? undefined : totalBytes - prior;
  return { directory, files, totalBytes, previousBytes: prior, deltaBytes: delta, growthPercent: prior && prior > 0 && delta !== undefined ? (delta / prior) * 100 : undefined, complete: true, excludedUnrelatedFiles: true, readOnly: true };
}
