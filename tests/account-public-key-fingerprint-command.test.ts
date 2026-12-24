/**
 * Command-level tests for the public key fingerprint command (ISSUE-337).
 */

import { Command } from 'commander';
import { Keypair } from '@stellar/stellar-sdk';
import { registerIssue337Commands } from '../src/cli/commands/issue-337';

async function runCommand(args: string[]): Promise<{ stdout: string; exitCode: number | undefined }> {
  const program = new Command();
  program.exitOverride();
  registerIssue337Commands(program);
  let stdout = '';
  jest.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  });
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => {
    throw new Error('process.exit called');
  }) as never);
  try {
    await program.parseAsync(['node', 'test', ...args]);
  } catch (err: unknown) {
    if (!(err instanceof Error) || !/process\.exit called|commander/i.test(err.message)) {
      throw err;
    }
  } finally {
    jest.restoreAllMocks();
    exitSpy.mockRestore();
  }
  const exitCode = process.exitCode;
  process.exitCode = undefined;
  return { stdout, exitCode };
}

afterEach(() => {
  process.exitCode = undefined;
});

describe('public-key-fingerprint command', () => {
  it('emits valid JSON with the algorithm identifier, normalized ID, and fingerprint', async () => {
    const key = Keypair.random().publicKey();
    const { stdout, exitCode } = await runCommand(['public-key-fingerprint', key, '--json']);
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.fingerprintAlgorithm).toBe('sha256');
    expect(parsed.data.entries[0].identifier).toBe(key);
    expect(parsed.data.entries[0].normalizedAccountId).toBe(key);
    expect(parsed.data.entries[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(exitCode).toBeUndefined();
  });

  it('lists duplicate identities in batch JSON output', async () => {
    const key = Keypair.random().publicKey();
    const { stdout } = await runCommand([
      'public-key-fingerprint',
      key,
      key.toLowerCase(),
      '--json',
    ]);
    const parsed = JSON.parse(stdout);
    expect(parsed.data.summary.duplicateGroupCount).toBe(1);
    expect(parsed.data.duplicateGroups[0].matchKind).toBe('equivalent_encoding');
    expect(parsed.data.duplicateGroups[0].indexes).toEqual([1, 2]);
  });

  it('sets a non-zero exit code for mixed batches while still reporting every entry', async () => {
    const key = Keypair.random().publicKey();
    const { stdout, exitCode } = await runCommand([
      'public-key-fingerprint',
      key,
      'GNOTVALID',
      '--json',
    ]);
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.summary.valid).toBe(1);
    expect(parsed.data.summary.invalid).toBe(1);
    expect(parsed.data.entries[1].valid).toBe(false);
    expect(exitCode).toBe(1);
  });

  it('never prints a secret seed in JSON or text output', async () => {
    const seed = Keypair.random().secret();
    const json = await runCommand(['public-key-fingerprint', seed, '--json']);
    expect(json.stdout).not.toContain(seed);
    expect(json.stdout).not.toContain(seed.slice(1));
    expect(JSON.parse(json.stdout).data.entries[0].identifier).toBe('S[REDACTED]');
    expect(json.exitCode).toBe(1);

    const text = await runCommand(['public-key-fingerprint', seed]);
    expect(text.stdout).not.toContain(seed);
    expect(text.stdout).not.toContain(seed.slice(1));
    expect(text.stdout).toMatch(/secret seed/);
  });

  it('prints human-readable output that distinguishes encoding matches from equivalent keys', async () => {
    const key = Keypair.random().publicKey();
    const { stdout } = await runCommand(['public-key-fingerprint', key, key]);
    expect(stdout).toMatch(/Account Public Key Fingerprints/);
    expect(stdout).toMatch(/exact encoded-string match/);
    expect(stdout).toMatch(/SHA-256|sha256/);
  });
});
