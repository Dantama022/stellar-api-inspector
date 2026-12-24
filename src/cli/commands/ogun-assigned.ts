import { Command } from 'commander';
import fs from 'fs';
import { canonicalWasmComparison, compatibilityMatrix, exportSurface, wasmFootprint } from '../../services/ogun-assigned-wasm';

const load = (path: string): unknown => JSON.parse(fs.readFileSync(path, 'utf8'));
const emit = (value: unknown, raw?: boolean): void => process.stdout.write((raw ? JSON.stringify({ ok: true, data: value }, null, 2) : JSON.stringify(value, null, 2)) + '\n');

export function registerOgunAssignedCommands(program: Command): void {
  program.command('wasm-footprint <file>').option('-j, --json').action((file: string, options: { json?: boolean }) => emit(wasmFootprint(fs.readFileSync(file)), options.json));
  program.command('wasm-canonical-compare <first> <second>').option('-j, --json').action((first: string, second: string, options: { json?: boolean }) => emit(canonicalWasmComparison(fs.readFileSync(first), fs.readFileSync(second)), options.json));
  program.command('wasm-export-surface <file>').option('-j, --json').action((file: string, options: { json?: boolean }) => emit(exportSurface(load(file)), options.json));
  program.command('wasm-compatibility-matrix <files...>').option('-j, --json').action((files: string[], options: { json?: boolean }) => emit(compatibilityMatrix(files.map(load)), options.json));
}
