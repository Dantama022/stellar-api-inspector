import { Command } from 'commander';
import fs from 'fs';
import { sourceList, transactionLifecycle, wasmDependencyManifest, wasmImportExportTrace, quorumSafety } from '../../services/francis-assigned-inspections';

const json = (path: string): unknown => JSON.parse(fs.readFileSync(path, 'utf8'));
const emit = (value: unknown, raw?: boolean): void => process.stdout.write((raw ? JSON.stringify({ ok: true, data: value }, null, 2) : JSON.stringify(value, null, 2)) + '\n');

export function registerFrancisAssignedCommands(program: Command): void {
  program.command('wasm-dependency-manifest <file>').option('-j, --json').action((file: string, options: { json?: boolean }) => emit(wasmDependencyManifest(json(file)), options.json));
  program.command('wasm-import-export-trace <file>').option('-j, --json').action((file: string, options: { json?: boolean }) => emit(wasmImportExportTrace(json(file)), options.json));
  program.command('core-quorum-safety <file>').option('-j, --json').action((file: string, options: { json?: boolean }) => emit(quorumSafety(json(file)), options.json));
  program.command('soroban-tx-lifecycle <file>').option('-j, --json').action((file: string, options: { json?: boolean }) => emit(transactionLifecycle(json(file)), options.json));
  void sourceList;
}
