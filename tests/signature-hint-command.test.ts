import { Command } from 'commander';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { registerIssue338Commands } from '../src/cli/commands/issue-338';

function signedEnvelopeXdr(signers: Keypair[]): string {
  const tx = new TransactionBuilder(new Account(signers[0].publicKey(), '3'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: '10' }))
    .setTimeout(60)
    .build();
  for (const signer of signers) tx.sign(signer);
  return tx.toEnvelope().toXDR('base64');
}

async function runCommand(args: string[]): Promise<{ stdout: string }> {
  const program = new Command();
  program.exitOverride();
  registerIssue338Commands(program);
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

describe('signature-hints CLI command (ISSUE-338)', () => {
  it('emits structured JSON with indexes, hints, signature lengths, and comparison findings', async () => {
    const signer = Keypair.random();
    const other = Keypair.random();
    const { stdout } = await runCommand([
      'signature-hints',
      signedEnvelopeXdr([signer]),
      '--signer',
      signer.publicKey(),
      '--signer',
      other.publicKey(),
      '--json',
    ]);
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.envelopeType).toBe('transaction');
    expect(parsed.data.signatureVerification).toBe('not_performed');
    expect(parsed.data.inner.signatures[0]).toEqual({
      index: 0,
      hint: signer.rawPublicKey().subarray(-4).toString('hex'),
      signatureBytes: 64,
      comparison: {
        status: 'matched',
        candidateSigners: [signer.publicKey()],
        duplicateInCollection: false,
      },
    });
    expect(parsed.data.comparison.matchedCount).toBe(1);
    expect(parsed.data.comparison.suppliedSignerCount).toBe(2);
  });

  it('emits null comparison in JSON when no signers are supplied', async () => {
    const { stdout } = await runCommand([
      'signature-hints',
      signedEnvelopeXdr([Keypair.random()]),
      '--json',
    ]);
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.comparison).toBeNull();
    expect(parsed.data.inner.signatures[0].comparison).toBeNull();
  });

  it('prints human-readable output that states hint matching is not signature verification', async () => {
    const signer = Keypair.random();
    const { stdout } = await runCommand([
      'signature-hints',
      signedEnvelopeXdr([signer]),
      '-s',
      signer.publicKey(),
    ]);
    expect(stdout).toMatch(/Signature Hints/);
    expect(stdout).toMatch(/NOT PERFORMED/);
    expect(stdout).toMatch(/Hint matching is not cryptographic signature verification/);
    expect(stdout).toMatch(/matched/);
    expect(stdout).toMatch(signer.rawPublicKey().subarray(-4).toString('hex'));
  });

  it('returns a JSON error envelope for malformed XDR', async () => {
    const { stdout } = await runCommand(['signature-hints', 'AAAA', '--json']);
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toMatch(/Malformed or truncated transaction envelope XDR/);
    expect(parsed.code).toBe(2);
  });

  it('returns a JSON error envelope for an invalid signer key', async () => {
    const { stdout } = await runCommand([
      'signature-hints',
      signedEnvelopeXdr([Keypair.random()]),
      '--signer',
      'not-a-key',
      '--json',
    ]);
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toMatch(/Invalid signer public key at position 1/);
  });
});
