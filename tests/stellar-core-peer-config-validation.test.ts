import fs from 'fs';
import os from 'os';
import path from 'path';
import { Keypair } from '@stellar/stellar-sdk';
import {
  formatPeerConfigReport,
  parsePeerAddress,
  validatePeerConfig,
  validatePeerConfigFile,
} from '../src/services/stellar-core-peer-config-validation';

const validate = (...lines: string[]) => validatePeerConfig(lines.join('\n'), 'core.cfg');
const codes = (...lines: string[]) =>
  validate(...lines).findings.map((f) => [f.severity, f.code, f.field, f.line]);
const KEY = Keypair.random().publicKey();

describe('peer configuration validation', () => {
  it('accepts a valid configuration with multi-line lists', () => {
    const r = validate(
      'PEER_PORT=11625 # default',
      'TARGET_PEER_CONNECTIONS=8',
      'MAX_ADDITIONAL_PEER_CONNECTIONS=-1',
      'KNOWN_PEERS=[',
      '"core-testnet1.stellar.org",',
      '"127.0.0.1:7000"]',
      `PREFERRED_PEER_KEYS=["${KEY} name"]`,
      'PREFERRED_PEERS_ONLY=false',
    );
    expect(r.findings).toEqual([]);
    expect(r.status).toBe('valid');
    expect(r.settings.find((s) => s.field === 'KNOWN_PEERS')).toMatchObject({
      line: 4,
      itemCount: 2,
    });
  });

  it('does not require optional settings', () => {
    expect(validate('NETWORK_PASSPHRASE="x"')).toMatchObject({ status: 'valid', settings: [] });
  });

  it.each([
    ['127.0.0.1:7000', '127.0.0.1:7000'],
    ['Core.Example.org', 'core.example.org:11625'],
  ])('normalizes %s', (address, normalized) => {
    expect(parsePeerAddress(address)).toEqual({ normalized });
  });

  it.each(['', 'host:0', 'host:65536', 'host:abc', '999.1.1.1', 'a b', '[::1]:11625', 'u:p@host'])(
    'rejects the address "%s"',
    (address) => {
      expect(parsePeerAddress(address)).toHaveProperty('problem');
      expect(codes(`KNOWN_PEERS=["${address}"]`)).toEqual([
        ['error', 'malformed-address', 'KNOWN_PEERS', 1],
      ]);
    },
  );

  it('detects duplicates by normalized address only', () => {
    expect(codes('KNOWN_PEERS=["a.org", "A.org:11625", "a.org:11626"]')).toEqual([
      ['warning', 'duplicate-peer', 'KNOWN_PEERS', 1],
    ]);
    expect(codes('KNOWN_PEERS=["a.org"]', 'PREFERRED_PEERS=["a.org"]')).toEqual([
      ['info', 'peer-in-multiple-settings', 'PREFERRED_PEERS', 2],
    ]);
  });

  it('checks validator addresses', () => {
    expect(codes('[[VALIDATORS]]', 'NAME="v"', 'ADDRESS="bad address"')).toEqual([
      ['error', 'malformed-address', 'VALIDATORS.ADDRESS', 3],
    ]);
  });

  it.each([
    ['PEER_PORT=0', 'out-of-range'],
    ['PEER_PORT=65536', 'out-of-range'],
    ['PEER_PORT="11625"', 'invalid-type'],
    ['TARGET_PEER_CONNECTIONS=0', 'out-of-range'],
    ['MAX_ADDITIONAL_PEER_CONNECTIONS=-2', 'out-of-range'],
    ['MAX_PENDING_CONNECTIONS=70000', 'out-of-range'],
    ['PREFERRED_PEERS_ONLY=1', 'invalid-type'],
    ['KNOWN_PEERS="a.org"', 'invalid-type'],
  ])('rejects %s', (line, code) => {
    const r = validate(line);
    expect(r.status).toBe('invalid');
    expect(r.findings.map((f) => f.code)).toEqual([code]);
  });

  it('reports conflicting settings', () => {
    const found = (...lines: string[]) => validate(...lines).findings.map((f) => f.code);
    expect(found('PREFERRED_PEERS_ONLY=true', 'KNOWN_PEERS=["a.org"]')).toEqual([
      'no-preferred-peers',
      'known-peers-ignored',
    ]);
    expect(found('TARGET_PEER_CONNECTIONS=20', 'MAX_ADDITIONAL_PEER_CONNECTIONS=30')).toEqual([
      'target-will-be-reduced',
    ]);
    expect(found('HTTP_PORT=11625')).toEqual(['port-conflict']);
    expect(found('PEER_FLOOD_READING_CAPACITY=10')).toEqual(['flow-control-conflict']);
    expect(found('RUN_STANDALONE=true', 'KNOWN_PEERS=["a.org"]')).toEqual([
      'standalone-with-peers',
    ]);
  });

  it('reports malformed, duplicate, misplaced and unknown settings', () => {
    expect(codes('not a setting')).toEqual([['error', 'malformed-config', null, 1]]);
    expect(codes('KNOWN_PEERS=["a.org"')).toContainEqual(['error', 'malformed-config', null, 1]);
    expect(codes('PEER_PORT=1', 'PEER_PORT=2')).toEqual([
      ['error', 'duplicate-setting', 'PEER_PORT', 2],
    ]);
    expect(codes('[QUORUM_SET]', 'PEER_PORT=1')).toEqual([
      ['warning', 'misplaced-setting', 'PEER_PORT', 2],
    ]);
    expect(codes('NEW_PEER_OPTION=1')).toEqual([
      ['info', 'unsupported-setting', 'NEW_PEER_OPTION', 1],
    ]);
  });

  it('checks preferred peer keys and names', () => {
    expect(
      codes('NODE_NAMES=["GABC eliza"]', 'PREFERRED_PEER_KEYS=["$eliza", "$bob", "GABC"]'),
    ).toEqual([
      ['warning', 'unresolved-name', 'PREFERRED_PEER_KEYS', 2],
      ['error', 'invalid-peer-key', 'PREFERRED_PEER_KEYS', 2],
    ]);
  });

  it('never exposes sensitive values', () => {
    const seed = Keypair.random().secret();
    const r = validate(
      `NODE_SEED="${seed} self"`,
      'DATABASE="postgresql://dbname=core password=hunter2"',
      `PREFERRED_PEER_KEYS=["${seed}"]`,
      'KNOWN_PEERS=["user:hunter2@host"]',
      `${seed}`,
    );
    const output = JSON.stringify(r) + formatPeerConfigReport(r);
    expect(output).not.toContain(seed);
    expect(output).not.toContain('hunter2');
  });

  it('does not modify the file, and formats the same findings', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-config-'));
    try {
      const file = path.join(dir, 'core.cfg');
      fs.writeFileSync(file, 'PEER_PORT=0\n');
      const r = validatePeerConfigFile(file);
      expect(fs.readFileSync(file, 'utf8')).toBe('PEER_PORT=0\n');
      const text = formatPeerConfigReport(r);
      expect(text).toContain('Status: invalid (1 errors');
      expect(text).toContain('[error] out-of-range (PEER_PORT, line 1)');
      expect(text).toContain('Whether peers are reachable');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
