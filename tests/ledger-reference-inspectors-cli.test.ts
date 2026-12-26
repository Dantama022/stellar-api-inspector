import { Command } from 'commander';
import fs from 'fs';
import nock from 'nock';
import os from 'os';
import path from 'path';
import { Account, Keypair, Networks, Operation, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { registerLedgerReferenceInspectorCommands } from '../src/cli/commands/ledger-reference-inspectors';
import { LEDGER_A, LEDGER_B } from './ledger-reference-fixtures';

const HORIZON = 'https://horizon.example.com';

async function runCli(...args: string[]): Promise<{ out: string; exitCode: unknown }> {
  let out = '';
  const spy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  process.exitCode = undefined;
  try {
    const program = new Command();
    registerLedgerReferenceInspectorCommands(program);
    await program.parseAsync(['node', 'cli', ...args]);
    return { out, exitCode: process.exitCode };
  } finally {
    spy.mockRestore();
    process.exitCode = undefined;
  }
}

describe('ledger reference inspector commands', () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-reference-'));
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    nock.cleanAll();
  });
  const write = (name: string, content: string): string => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
  };

  it('ledger-hash-chain emits JSON for exported records', async () => {
    const file = write('ledgers.json', JSON.stringify([LEDGER_B, LEDGER_A]));
    const { out, exitCode } = await runCli('ledger-hash-chain', file, '--json');
    const parsed = JSON.parse(out);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.status).toBe('verified');
    expect(parsed.data.headers[0].inputReference).toBe(`${file}#1`);
    expect(exitCode).toBeUndefined();
  });

  it('ledger-previous-hash exits with code 1 on a mismatch', async () => {
    const { out, exitCode } = await runCli(
      'ledger-previous-hash',
      LEDGER_A.header_xdr,
      '--expected-hash',
      'ab'.repeat(32),
    );
    expect(out).toContain('Comparison: mismatch');
    expect(exitCode).toBe(1);
  });

  it('tx-set-previous-ledger emits JSON', async () => {
    const file = write('set.xdr', Buffer.alloc(36, 0).toString('base64'));
    const { out } = await runCli('tx-set-previous-ledger', file, '--json');
    expect(JSON.parse(out).data).toMatchObject({
      format: 'legacy',
      previousLedgerHash: '00'.repeat(32),
    });
  });

  it('tx-extra-signers gives the same result online and offline', async () => {
    const source = Keypair.random().publicKey();
    const key = StrKey.encodeSha256Hash(Buffer.alloc(32, 9));
    const envelope = new TransactionBuilder(new Account(source, '1'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.bumpSequence({ bumpTo: '5' }))
      .setTimeout(0)
      .setExtraSigners([key])
      .build()
      .toEnvelope()
      .toXDR('base64');
    const response = {
      id: source,
      account_id: source,
      sequence: '1',
      balances: [],
      signers: [{ key, type: 'sha256_hash', weight: 1 }],
      _links: {},
    };
    nock(HORIZON).get(`/accounts/${source}`).reply(200, response);

    const tx = write('tx.xdr', envelope);
    const accountFile = write('account.json', JSON.stringify(response));
    const offline = await runCli('tx-extra-signers', tx, '--account-file', accountFile, '--json');
    const online = await runCli('tx-extra-signers', tx, '--horizon-url', HORIZON, '--json');
    expect(JSON.parse(offline.out).data.summary.matched).toBe(1);
    expect(JSON.parse(online.out)).toEqual(JSON.parse(offline.out));
  });
});
