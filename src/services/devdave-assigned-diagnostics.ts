import { createHash } from 'crypto';

export interface QueueObservation {
  observedAt: string;
  node?: string;
  total: number;
  byType: Record<string, number>;
  fees: number[];
  malformed: number;
  source: 'local-node' | 'unknown';
  warnings: string[];
}

function record(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function inspectTransactionQueue(input: unknown, previous?: QueueObservation, threshold = 100): QueueObservation {
  const root = record(input);
  const entries = Array.isArray(root.entries) ? root.entries : Array.isArray(root.transactions) ? root.transactions : [];
  const byType: Record<string, number> = {};
  const fees: number[] = [];
  let malformed = 0;
  for (const item of entries) {
    const entry = record(item);
    const type = typeof entry.type === 'string' ? entry.type : typeof entry.classification === 'string' ? entry.classification : 'unknown';
    byType[type] = (byType[type] ?? 0) + 1;
    const fee = number(entry.fee ?? entry.feeRate);
    if (fee !== undefined) fees.push(fee);
    if (!entry.id && !entry.hash && !entry.account) malformed += 1;
  }
  const total = number(root.total ?? root.count) ?? entries.length;
  const warnings: string[] = [];
  if (total >= threshold) warnings.push(`Queue count ${total} meets or exceeds threshold ${threshold}.`);
  if (previous) {
    const delta = total - previous.total;
    if (delta > 0) warnings.push(`Queue grew by ${delta} since the previous observation.`);
    if (delta < 0) warnings.push(`Queue reduced by ${Math.abs(delta)} since the previous observation.`);
  }
  return { observedAt: new Date().toISOString(), node: typeof root.node === 'string' ? root.node : undefined, total, byType, fees, malformed, source: root.source === 'local-node' ? 'local-node' : 'unknown', warnings };
}

export function compareBucketSnapshots(first: unknown, second: unknown) {
  const left = record(first);
  const right = record(second);
  const entries = (value: Record<string, unknown>) => {
    const raw = Array.isArray(value.entries) ? value.entries : [];
    return new Map(raw.map((item) => { const row = record(item); const id = String(row.id ?? row.key ?? createHash('sha256').update(JSON.stringify(row)).digest('hex')); return [id, row]; }));
  };
  const a = entries(left); const b = entries(right);
  const added: string[] = []; const removed: string[] = []; const modified: string[] = [];
  for (const [id, value] of a) { if (!b.has(id)) removed.push(id); else if (JSON.stringify(value) !== JSON.stringify(b.get(id))) modified.push(id); }
  for (const id of b.keys()) if (!a.has(id)) added.push(id);
  return { compatible: left.network === undefined || right.network === undefined || left.network === right.network, firstLedger: left.ledger, secondLedger: right.ledger, added, removed, modified, complete: Array.isArray(left.entries) && Array.isArray(right.entries), readOnly: true };
}

export function inspectPeerLatency(input: unknown, percentile = 95) {
  const root = record(input);
  const peers = Array.isArray(root.peers) ? root.peers : [];
  const reports = peers.map((item) => {
    const peer = record(item);
    const samples = (Array.isArray(peer.latencies) ? peer.latencies : Array.isArray(peer.samples) ? peer.samples : []).map(number).filter((v): v is number => v !== undefined).sort((a, b) => a - b);
    const at = samples.length ? Math.min(samples.length - 1, Math.floor((percentile / 100) * samples.length)) : -1;
    return { id: typeof peer.id === 'string' ? peer.id : 'unknown', samples: samples.length, min: samples[0], max: samples.at(-1), average: samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : undefined, percentile, percentileValue: at >= 0 ? samples[at] : undefined, measured: samples.length > 0 };
  });
  return { observedAt: new Date().toISOString(), peers: reports, networkWide: false, redacted: true };
}

export function inspectDebugMapping(wasm: Buffer, mapping?: unknown) {
  const names = wasm.includes(Buffer.from('name'));
  const external = record(mapping);
  const files = Array.isArray(external.sources) ? external.sources.filter((value): value is string => typeof value === 'string') : [];
  return { wasmBytes: wasm.length, embeddedNameSection: names, sourceFiles: files, mappings: Array.isArray(external.mappings) ? external.mappings.length : 0, status: names || files.length ? 'partial' : 'unavailable', limitation: 'Mappings are reported only when supplied by the artifact or external input.' };
}
