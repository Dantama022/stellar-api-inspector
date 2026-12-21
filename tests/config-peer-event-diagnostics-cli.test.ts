import { Command } from 'commander';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Keypair, xdr } from '@stellar/stellar-sdk';
import { registerConfigPeerEventDiagnosticsCommands } from '../src/cli/commands/config-peer-event-diagnostics';

async function runCli(...args: string[]): Promise<{ out: string; exitCode: unknown }> {
  let out = '';
  const spy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  process.exitCode = undefined;
  try {
    const program = new Command();
    registerConfigPeerEventDiagnosticsCommands(program);
    await program.parseAsync(['node', 'cli', ...args]);
    return { out, exitCode: process.exitCode };
  } finally {
    spy.mockRestore();
    process.exitCode = undefined;
  }
}

describe('configuration, peer and event commands', () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-peer-event-'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, content: string): string => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
  };

  it('config-discover emits JSON', async () => {
    const file = write('node.cfg', 'KNOWN_PEERS=["a.org"]');
    const { out, exitCode } = await runCli('config-discover', file, '--search-dir', dir, '--json');
    const parsed = JSON.parse(out);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.selected.path).toBe(file);
    expect(exitCode).toBeUndefined();
  });

  it('core-peer-config exits with code 1 on errors', async () => {
    const { out, exitCode } = await runCli('core-peer-config', write('bad.cfg', 'PEER_PORT=0'));
    expect(out).toContain('[error] out-of-range');
    expect(exitCode).toBe(1);
  });

  it('soroban-event-profile applies a YAML profile', async () => {
    const encoded = xdr.ScVal.scvSymbol('ping').toXDR('base64');
    const events = write('events.json', JSON.stringify([{ topic: [encoded], value: encoded }]));
    const profile = write(
      'profile.yml',
      'version: 1\nprofiles:\n- name: ping\n  eventName: ping\n  topics:\n  - name: event\n    type: symbol\n  data: symbol\n',
    );
    const { out, exitCode } = await runCli(
      'soroban-event-profile',
      events,
      '--profile-file',
      profile,
      '--json',
    );
    expect(JSON.parse(out).data.events[0]).toMatchObject({ status: 'decoded', profile: 'ping' });
    expect(exitCode).toBeUndefined();
  });

  it('core-peer-identity audits a saved response', async () => {
    const id = Keypair.random().publicKey();
    const peers = { authenticated_peers: { inbound: [{ id }], outbound: [{ id }] } };
    const { out, exitCode } = await runCli(
      'core-peer-identity',
      write('peers.json', JSON.stringify(peers)),
      '--json',
    );
    expect(JSON.parse(out).data.findings[0].code).toBe('duplicate-identity');
    expect(exitCode).toBe(1);
  });
});
