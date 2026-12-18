import { createHash } from 'crypto';
import { parseWasmSections } from './wasm-binary-analysis';

function object(value: unknown): Record<string, unknown> { return value && typeof value === 'object' ? value as Record<string, unknown> : {}; }
function list(value: unknown): Record<string, unknown>[] { return Array.isArray(value) ? value.map(object) : []; }

export function wasmFootprint(bytes: Buffer) {
  const parsed = parseWasmSections(bytes); const sections = parsed.sections.map((section) => ({ name: section.name, kind: section.kind, bytes: section.payload.length, start: section.start, end: section.end }));
  return { bytes: bytes.length, validHeader: parsed.validHeader, diagnostics: parsed.diagnostics, sections, largest: sections.slice().sort((a, b) => b.bytes - a.bytes).slice(0, 5) };
}

export function canonicalWasmComparison(first: Buffer, second: Buffer) {
  const normalize = (bytes: Buffer) => Buffer.concat(parseWasmSections(bytes).sections.filter((section) => section.name !== 'producers').map((section) => bytes.subarray(section.start, section.end)));
  const a = normalize(first); const b = normalize(second); return { firstHash: createHash('sha256').update(a).digest('hex'), secondHash: createHash('sha256').update(b).digest('hex'), equal: a.equals(b), firstBytes: a.length, secondBytes: b.length, ignoredSections: ['producers'] };
}

export function exportSurface(input: unknown) {
  const exports = list(object(input).exports); const functions = exports.filter((row) => String(row.kind ?? row.type) === 'function' || String(row.kind ?? row.type) === 'func');
  return { total: exports.length, functions: functions.map((row) => ({ name: row.name ?? row.field, index: row.index })), nonFunctions: exports.filter((row) => !functions.includes(row)).map((row) => ({ name: row.name ?? row.field, kind: row.kind ?? row.type })), publicSurface: functions.map((row) => row.name ?? row.field).filter(Boolean) };
}

export function compatibilityMatrix(inputs: unknown[]) {
  const rows = inputs.map((input) => { const row = object(input); const features = Array.isArray(row.features) ? row.features.map(String) : []; return { artifact: row.name ?? row.artifact ?? 'unknown', version: row.version ?? 'unknown', features }; });
  const featureSet = [...new Set(rows.flatMap((row) => row.features))]; return { artifacts: rows, features: featureSet.map((feature) => ({ feature, supportedBy: rows.filter((row) => row.features.includes(feature)).map((row) => row.artifact) })), comparable: rows.length > 1 };
}
