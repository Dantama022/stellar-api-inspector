import fs from 'fs';
import { Command } from 'commander';
import {
  createSigningPackage,
  formatSigningPackageText,
  importSignedEnvelope,
  validateSigningPackage,
} from '../../services/freezyyy-offline-signing-package';
import { ExitCode, exitCodeForError } from '../exit-codes';

function fail(message: string, exitCode: number = ExitCode.INVALID_INPUT): never {
  process.stderr.write(`Error: ${message}\n`);
  process.exit(exitCode);
}

/** Offline-only commands: no network access, no secret keys, no submission. */
export function registerFreezyyyOfflineSigningCommands(program: Command): void {
  program
    .command('freezyyy-signing-package <envelopeXdr>')
    .description('Create an offline signing package from an unsigned transaction envelope XDR')
    .option('-n, --network <network>', 'Network alias or passphrase', 'testnet')
    .option('-o, --out <file>', 'Write the package JSON to a file')
    .option('-j, --json', 'Output the package as JSON')
    .action((envelopeXdr: string, options: { network?: string; out?: string; json?: boolean }) => {
      const result = createSigningPackage(envelopeXdr, options.network);
      if (!result.ok) fail(result.error);
      const json = `${JSON.stringify(result.value, null, 2)}\n`;
      if (options.out) fs.writeFileSync(options.out, json);
      process.stdout.write(options.json ? json : `${formatSigningPackageText(result.value)}\n`);
    });

  program
    .command('freezyyy-signing-import <packageFile> <signedEnvelopeXdr>')
    .description('Verify a signed envelope against an offline signing package (never submits)')
    .option('-j, --json', 'Output JSON')
    .action((packageFile: string, signedXdr: string, options: { json?: boolean }) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
      } catch (err) {
        fail(`Cannot read package: ${err instanceof Error ? err.message : String(err)}`, exitCodeForError(err));
      }
      const result = importSignedEnvelope(parsed, signedXdr);
      if (!result.ok) fail(result.error);
      const r = result.value;
      process.stdout.write(
        options.json
          ? `${JSON.stringify(r, null, 2)}\n`
          : `Hash: ${r.transactionHash}\nValid: ${r.validSignatures} Invalid: ${r.invalidSignatures} Unknown signer: ${r.unknownSignerSignatures}\nMissing signers: ${r.missingSigners.join(', ') || 'none'}\nVerified: ${r.verified}\n${r.problems.map((p) => `- ${p}`).join('\n')}\nNot submitted.\n`,
      );
    });

  program
    .command('freezyyy-signing-verify <packageFile>')
    .description('Check the integrity checksum and version of a signing package')
    .action((packageFile: string) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
      } catch (err) {
        fail(`Cannot read package: ${err instanceof Error ? err.message : String(err)}`, exitCodeForError(err));
      }
      const result = validateSigningPackage(parsed);
      if (!result.ok) fail(result.error);
      process.stdout.write('Package integrity OK.\n');
    });
}
