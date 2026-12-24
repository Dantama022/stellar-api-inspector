import { Command } from 'commander';
import { Account, Keypair, Networks, Operation, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { registerIssue340Commands } from '../src/cli/commands/issue-340';

function signedEnvelopeXdr(count: number): string {
  const source = Keypair.random();
  const tx = new TransactionBuilder(new Account(source.publicKey(), '3'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: '10' }))
    .setTimeout(60)
    .build();
  const envelope = tx.toEnvelope();
  envelope.v1().signatures(
    Array.from(
      { length: count },
      (_, i) =>
        new xdr.DecoratedSignature({ hint: Buffer.alloc(4, i), signature: Buffer.alloc(64, 1) }),
    ),
  );
  return envelope.toXDR('base64');
}

async function runCommand(args: string[]): Promise<{ stdout: string }> {
  const program = new Command();
  program.exitOverride();
  registerIssue340Commands(program);
  let stdout = '';
  const writeSpy = jest
    .spyOn(process.stdout, 'write')
    .mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => {
    throw new Error('process.exit called');
  }) as never);
  try {
    await program.parseAsync(['node', 'stellar-api-inspector', ...args]);
  } catch {
    // process.exit is mocked to throw for error paths.
  } finally {
    writeSpy.mockRestore();
    exitSpy.mockRestore();
  }
  return { stdout };
}

describe('envelope-signatures CLI command (ISSUE-340)', () => {
  it('emits valid structured JSON with envelope type and signature inventory', async () => {
    const { stdout } = await runCommand(['envelope-signatures', signedEnvelopeXdr(2), '--json']);
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.envelopeType).toBe('transaction');
    expect(parsed.data.outer).toBeNull();
    expect(parsed.data.inner.signatureCount).toBe(2);
    expect(parsed.data.totalSignatureCount).toBe(2);
    expect(parsed.data.inner.signatures[1]).toEqual({
      index: 1,
      signatureBytes: 64,
      base64Length: Buffer.alloc(64).toString('base64').length,
    });
  });

  it('renders human-readable output that states the structural boundary', async () => {
    const { stdout } = await runCommand(['envelope-signatures', signedEnvelopeXdr(1)]);
    expect(stdout).toMatch(/Transaction Envelope Signature Inventory/);
    expect(stdout).toMatch(/Total signatures/);
    expect(stdout).toMatch(/structural inventory only/);
    expect(stdout).toMatch(/not cryptographically verified/);
  });

  it('returns a JSON error envelope for malformed input', async () => {
    const { stdout } = await runCommand(['envelope-signatures', 'not-valid!!', '--json']);
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toMatch(/not valid base64/);
  });
});
