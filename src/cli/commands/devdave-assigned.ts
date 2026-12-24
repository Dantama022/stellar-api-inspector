import { Command } from 'commander';
import fs from 'fs';
import { compareBucketSnapshots, inspectDebugMapping, inspectPeerLatency, inspectTransactionQueue } from '../../services/devdave-assigned-diagnostics';

function read(path: string): unknown { return JSON.parse(fs.readFileSync(path, 'utf8')); }
function emit(data: unknown, json?: boolean): void { process.stdout.write(json ? JSON.stringify({ ok: true, data }, null, 2) + '\n' : JSON.stringify(data, null, 2) + '\n'); }

export function registerDevdaveAssignedCommands(program: Command): void {
  program.command('core-transaction-queue <snapshot>').option('--previous <path>').option('--threshold <n>', 'Queue warning threshold', '100').option('-j, --json').action((snapshot: string, options: { previous?: string; threshold: string; json?: boolean }) => emit(inspectTransactionQueue(read(snapshot), options.previous ? read(options.previous) as never : undefined, Number(options.threshold)), options.json));
  program.command('core-bucket-compare <first> <second>').option('-j, --json').action((first: string, second: string, options: { json?: boolean }) => emit(compareBucketSnapshots(read(first), read(second)), options.json));
  program.command('core-peer-latency <snapshot>').option('--percentile <n>', 'Percentile to report', '95').option('-j, --json').action((snapshot: string, options: { percentile: string; json?: boolean }) => emit(inspectPeerLatency(read(snapshot), Number(options.percentile)), options.json));
  program.command('soroban-debug-map <wasm>').option('--mapping <path>').option('-j, --json').action((wasm: string, options: { mapping?: string; json?: boolean }) => emit(inspectDebugMapping(fs.readFileSync(wasm), options.mapping ? read(options.mapping) : undefined), options.json));
}
