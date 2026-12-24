import { createHash } from 'crypto';

function object(value: unknown): Record<string, unknown> { return value && typeof value === 'object' ? value as Record<string, unknown> : {}; }
function files(input: unknown): string[] { return Array.isArray(input) ? input.filter((v): v is string => typeof v === 'string') : []; }

export function wasmDependencyManifest(input: unknown) {
  const root = object(input); const imports = Array.isArray(root.imports) ? root.imports.map(object) : []; const exports = Array.isArray(root.exports) ? root.exports.map(object) : [];
  const provided = new Set(exports.map((row) => String(row.name ?? row.field ?? '')));
  const dependencies = imports.map((row) => ({ module: String(row.module ?? 'unknown'), name: String(row.name ?? 'unknown'), kind: String(row.kind ?? 'unknown'), satisfied: provided.has(String(row.name ?? '')) }));
  return { module: root.module ?? 'unknown', imports: dependencies, exports: exports.map((row) => ({ name: row.name ?? row.field, kind: row.kind ?? row.type })), unresolved: dependencies.filter((item) => !item.satisfied), deterministic: true };
}

export function wasmImportExportTrace(input: unknown) {
  const root = object(input); const imports = Array.isArray(root.imports) ? root.imports.map(object) : []; const exports = Array.isArray(root.exports) ? root.exports.map(object) : [];
  return { traces: imports.map((row) => ({ import: `${row.module ?? 'unknown'}.${row.name ?? 'unknown'}`, reachableExports: exports.filter((item) => String(item.kind ?? item.type) === String(row.kind ?? row.type)).map((item) => item.name ?? item.field) })), unresolvedImports: imports.filter((row) => !row.module || !row.name).length, limitation: 'Trace edges are reported from explicit module metadata; indirect runtime calls remain unresolved.' };
}

export function quorumSafety(input: unknown) {
  const sets = Array.isArray(input) ? input.map(object) : []; const names = sets.map((row) => String(row.node ?? row.id ?? 'unknown')); const unique = new Set(names);
  return { validators: [...unique], duplicateValidators: names.filter((name, index) => names.indexOf(name) !== index), quorum: sets.length ? Math.floor(sets.length / 2) + 1 : 0, intersection: unique.size > 0, networkWide: false, warning: unique.size < 3 ? 'Small validator sample; this is not a network-wide safety conclusion.' : undefined };
}

export function transactionLifecycle(input: unknown) {
  const root = object(input); const attempts = Array.isArray(root.attempts) ? root.attempts.map(object) : []; const states = attempts.map((row) => String(row.status ?? row.state ?? 'unknown'));
  const terminal = new Set(['SUCCESS', 'FAILED', 'ERROR', 'NOT_FOUND']); const last = states.at(-1) ?? 'unknown';
  return { hash: root.hash, attempts: states, lastState: last, terminal: terminal.has(last.toUpperCase()), elapsedMs: typeof root.elapsedMs === 'number' ? root.elapsedMs : undefined, transitions: states.slice(1).filter((state, index) => state !== states[index]).length, readOnly: true };
}

export function hashArtifact(bytes: Buffer): string { return createHash('sha256').update(bytes).digest('hex'); }
export function sourceList(input: unknown): string[] { return files(input); }
