import { Command } from 'commander';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Keypair, Operation, xdr } from '@stellar/stellar-sdk';
import { registerOperationLedgerEntryInspectorCommands } from '../src/cli/commands/operation-ledger-entry-inspectors';
import { SOURCE, envelopeOf, int32 } from './operation-ledger-entry-fixtures';

async function runCli(...args: string[]): Promise<{ out: string; exitCode: unknown }> {
  let out = '';
  const spy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  process.exitCode = undefined;
  try {
    const program = new Command();
    registerOperationLedgerEntryInspectorCommands(program);
    await program.parseAsync(['node', 'cli', ...args]);
    return { out, exitCode: process.exitCode };
  } finally {
    spy.mockRestore();
    process.exitCode = undefined;
  }
}

describe('operation and ledger entry inspector commands', () => {
  let dir: string;
  let envelopeFile: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'operation-ledger-entry-'));
    envelopeFile = path.join(dir, 'tx.xdr');
    fs.writeFileSync(envelopeFile, `${envelopeOf([Operation.bumpSequence({ bumpTo: '5' })])}\n`);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('tx-op-source-accounts emits JSON', async () => {
    const { out, exitCode } = await runCli('tx-op-source-accounts', envelopeFile, '--json');
    const parsed = JSON.parse(out);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.operations[0]).toMatchObject({
      resolution: 'inherited',
      effectiveSource: SOURCE,
    });
    expect(exitCode).toBeUndefined();
  });

  it('tx-op-extensions emits JSON', async () => {
    const { out } = await runCli('tx-op-extensions', envelopeFile, '--json');
    expect(JSON.parse(out).data.operations[0].extension.status).toBe('absent');
  });

  it('ledger-key-preimage accepts inline XDR', async () => {
    const key = xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(SOURCE).xdrAccountId() }),
    );
    const { out, exitCode } = await runCli('ledger-key-preimage', key.toXDR('base64'));
    expect(out).toContain(`accountId: ${SOURCE}`);
    expect(exitCode).toBeUndefined();
  });

  it('ledger-entry-sponsorship reports unsupported entries with exit code 1', async () => {
    const unsupported = int32(500, 42, 0).toString('base64');
    const { out, exitCode } = await runCli('ledger-entry-sponsorship', unsupported, '--json');
    expect(JSON.parse(out).data.summary.unsupported).toBe(1);
    expect(exitCode).toBe(1);
  });
});
