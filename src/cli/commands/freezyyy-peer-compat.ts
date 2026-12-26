import fs from 'fs';
import { Command } from 'commander';
import { formatPeerCompatText, inspectPeerProtocolCompat, PeerCompatStatus } from '../../services/freezyyy-peer-protocol-compat';
import { exitCodeForError } from '../exit-codes';

/** Offline: reads supplied peer metadata JSON; never alters peer connections. */
export function registerFreezyyyPeerCompatCommands(program: Command): void {
  program
    .command('freezyyy-peer-compat <peersFile>')
    .description('Report peer software version / protocol compatibility against a target Core version')
    .requiredOption('--target <version>', 'Target Stellar Core version')
    .option('--rules <file>', 'JSON array of documented incompatibility rules')
    .option('--peer <id>', 'Filter by peer id')
    .option('--status <status>', 'Filter by status (match|older|newer|unknown|invalid_version|incompatible)')
    .option('-j, --json', 'Output JSON')
    .action((peersFile: string, options: { target: string; rules?: string; peer?: string; status?: string; json?: boolean }) => {
      try {
        const peers = JSON.parse(fs.readFileSync(peersFile, 'utf8'));
        if (!Array.isArray(peers)) throw new Error('peers file must be a JSON array of { id, version? }');
        const rules = options.rules ? JSON.parse(fs.readFileSync(options.rules, 'utf8')) : [];
        const report = inspectPeerProtocolCompat(peers, { target: options.target, rules, peerId: options.peer, status: options.status as PeerCompatStatus | undefined });
        process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatPeerCompatText(report)}\n`);
      } catch (err) {
        process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exit(exitCodeForError(err));
      }
    });
}
