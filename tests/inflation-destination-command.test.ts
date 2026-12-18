/**
 * CLI tests for the inflation-destination command (ISSUE-339).
 * Offline fixtures only; no network access.
 */

import { Command } from 'commander';
import { Keypair } from '@stellar/stellar-sdk';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { registerIssue339Commands } from '../src/cli/commands/issue-339';

const ACCOUNT_ID = Keypair.random().publicKey();
const DESTINATION = Keypair.random().publicKey();

async function runCommand(args: string[]): Promise<{ stdout: string; exited: boolean }> {
  const program = new Command();
  program.exitOverride();
  registerIssue339Commands(program);
  let stdout = '';
  let exited = false;
  const writeSpy = jest
    .spyOn(process.stdout, 'write')
    .mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => {
    exited = true;
    throw new Error('process.exit called');
  }) as never);
  try {
    await program.parseAsync(['node', 'stellar-api-inspector', ...args]);
  } catch {
    // process.exit is mocked to throw on error paths.
  } finally {
    writeSpy.mockRestore();
    exitSpy.mockRestore();
  }
  return { stdout, exited };
}

describe('inflation-destination CLI command (ISSUE-339)', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'issue-339-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function writeFixture(name: string, content: unknown): string {
    const path = join(dir, name);
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
    return path;
  }

  it('emits structured JSON for a historical fixture with a valid destination', async () => {
    const path = writeFixture('historical.json', {
      id: ACCOUNT_ID,
      inflation_destination: DESTINATION,
    });
    const { stdout } = await runCommand(['inflation-destination', '--file', path, '--json']);
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.fieldPresent).toBe(true);
    expect(parsed.data.originalValue).toBe(DESTINATION);
    expect(parsed.data.validation.status).toBe('valid');
    expect(parsed.data.validation.valid).toBe(true);
    expect(parsed.data.legacyStatus.active).toBe(false);
    expect(parsed.data.legacyStatus.explanation).toMatch(/protocol version 12/);
  });

  it('reports a modern fixture without the field as absent in JSON output', async () => {
    const path = writeFixture('modern.json', { id: ACCOUNT_ID, sequence: '1' });
    const { stdout } = await runCommand(['inflation-destination', '--file', path, '--json']);
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.validation.status).toBe('absent');
    expect(parsed.data.fieldPresent).toBe(false);
  });

  it('prints human-readable output labelling the mechanism as inactive', async () => {
    const path = writeFixture('historical.json', {
      id: ACCOUNT_ID,
      inflation_destination: DESTINATION,
    });
    const { stdout } = await runCommand(['inflation-destination', '--file', path]);
    expect(stdout).toContain('Legacy Inflation Destination');
    expect(stdout).toContain('VALID');
    expect(stdout).toContain('INACTIVE');
    expect(stdout).toContain(DESTINATION);
  });

  it('reports malformed destinations with diagnostics in JSON output', async () => {
    const path = writeFixture('malformed.json', {
      id: ACCOUNT_ID,
      inflation_destination: 'GBROKEN',
    });
    const { stdout } = await runCommand(['inflation-destination', '--file', path, '--json']);
    const parsed = JSON.parse(stdout);
    expect(parsed.data.validation.status).toBe('malformed');
    expect(parsed.data.validation.diagnostic).toMatch(/expected 56/);
    expect(parsed.data.originalValue).toBe('GBROKEN');
  });

  it('emits a JSON error when the fixture is not valid JSON', async () => {
    const path = writeFixture('broken.json', '{ not json');
    const { stdout, exited } = await runCommand(['inflation-destination', '--file', path, '--json']);
    expect(exited).toBe(true);
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toMatch(/Unable to read fixture/);
  });

  it('rejects supplying both an account ID and a file', async () => {
    const path = writeFixture('historical.json', { id: ACCOUNT_ID });
    const { stdout, exited } = await runCommand([
      'inflation-destination',
      ACCOUNT_ID,
      '--file',
      path,
      '--json',
    ]);
    expect(exited).toBe(true);
    expect(JSON.parse(stdout).error).toMatch(/exactly one/);
  });

  it('rejects an invalid account ID before contacting Horizon', async () => {
    const { stdout, exited } = await runCommand(['inflation-destination', 'GBAD', '--json']);
    expect(exited).toBe(true);
    expect(JSON.parse(stdout).error).toMatch(/Invalid Stellar account ID/);
  });
});
