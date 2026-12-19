import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildConfigProvenanceReport,
  extractConfigArgPaths,
  resolvePrecedence,
  SettingDefinition,
} from '../src/services/stellar-core-config-provenance';
import { formatConfigProvenanceReport } from '../src/output/stellar-core-config-provenance-report';

const SEED = 'SCZANGBA5RLMQ4DKJVFHNQKCDUFZEGKTEALHA74BWFAFABKJYL3252RU';
const DB_PASSWORD = 'hunter2supersecret';

describe('buildConfigProvenanceReport (ISSUE-312)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellar-provenance-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeFile(name: string, content: string): string {
    const p = path.join(tmpDir, name);
    fs.writeFileSync(p, content, 'utf8');
    return p;
  }

  it('attributes every setting in a single-source configuration to that file', () => {
    const p = writeFile('core.cfg', 'NETWORK_PASSPHRASE="Test SDF Network ; September 2015"\nHTTP_PORT=11626\n');
    const report = buildConfigProvenanceReport({ configPaths: [p] });

    expect(report.summary.totalSettings).toBe(2);
    expect(report.summary.singleSourceSettings).toBe(2);
    expect(report.summary.unresolvedSettings).toBe(0);
    for (const setting of report.settings) {
      expect(setting.status).toBe('single-source');
      expect(setting.effectiveSource?.path).toBe(p);
      expect(setting.effectiveSource?.kind).toBe('config-file');
      expect(setting.definitions).toHaveLength(1);
    }
  });

  it('reports settings defined in multiple files as unresolved without claiming an override', () => {
    const a = writeFile('a.cfg', 'HTTP_PORT=11626\n');
    const b = writeFile('b.cfg', 'HTTP_PORT=11700\n');
    const report = buildConfigProvenanceReport({ configPaths: [a, b] });

    const setting = report.settings.find((s) => s.name === 'HTTP_PORT');
    expect(setting?.status).toBe('unresolved');
    expect(setting?.effectiveSource).toBeNull();
    expect(setting?.overriddenSources).toEqual([]);
    expect(setting?.definitions.map((d) => d.source.path)).toEqual([a, b]);
    expect(report.summary.unresolvedSettings).toBe(1);
  });

  it('identifies duplicate definitions within one file as unresolved', () => {
    const p = writeFile('dup.cfg', 'HTTP_PORT=11626\nHTTP_PORT=11700\n');
    const report = buildConfigProvenanceReport({ configPaths: [p] });
    const setting = report.settings.find((s) => s.name === 'HTTP_PORT');
    expect(setting?.status).toBe('unresolved');
    expect(setting?.definitions.map((d) => d.line)).toEqual([1, 2]);
  });

  it('does not treat environment-file values as overriding file values without a verified rule', () => {
    const file = writeFile('core.cfg', 'HTTP_PORT=11626\n');
    const env = writeFile('core.env', 'HTTP_PORT=11700\n');
    const report = buildConfigProvenanceReport({ configPaths: [file], envFilePath: env });

    const setting = report.settings.find((s) => s.name === 'HTTP_PORT');
    expect(setting?.status).toBe('unresolved');
    expect(setting?.effectiveSource).toBeNull();
    expect(report.summary.verifiedOverrideSettings).toBe(0);
  });

  it('never reads the process environment', () => {
    process.env.HTTP_PORT_PROVENANCE_PROBE = 'from-process-env';
    try {
      const p = writeFile('core.cfg', 'HTTP_PORT=11626\n');
      const report = buildConfigProvenanceReport({ configPaths: [p] });
      expect(report.settings.map((s) => s.name)).not.toContain('HTTP_PORT_PROVENANCE_PROBE');
      expect(JSON.stringify(report)).not.toContain('from-process-env');
    } finally {
      delete process.env.HTTP_PORT_PROVENANCE_PROBE;
    }
  });

  it('reads optional environment input from an explicit env-file only', () => {
    const file = writeFile('core.cfg', 'HTTP_PORT=11626\n');
    const env = writeFile('core.env', 'PEER_PORT=11625\n');
    const report = buildConfigProvenanceReport({ configPaths: [file], envFilePath: env });

    const peer = report.settings.find((s) => s.name === 'PEER_PORT');
    expect(peer?.status).toBe('single-source');
    expect(peer?.effectiveSource?.kind).toBe('env-file');
    expect(report.envFilePath).toBe(env);
    expect(report.sources.map((s) => s.kind)).toEqual(['config-file', 'env-file']);
  });

  it('inspects --conf command-line arguments and ignores other arguments', () => {
    const p = writeFile('cli.cfg', 'HTTP_PORT=11626\n');
    expect(extractConfigArgPaths(['--ll', 'debug', '--conf', p, `--conf=${p}`])).toEqual([p, p]);

    const report = buildConfigProvenanceReport({ cliArgs: ['--ll', 'debug', '--conf', p] });
    expect(report.cliConfigPaths).toEqual([p]);
    expect(report.settings[0].effectiveSource?.kind).toBe('cli-argument');
  });

  it('rejects --conf without a path', () => {
    expect(() => extractConfigArgPaths(['--conf'])).toThrow('--conf requires a configuration file path.');
    expect(() => extractConfigArgPaths(['--conf', '--ll'])).toThrow('--conf requires a configuration file path.');
    expect(() => extractConfigArgPaths(['--conf='])).toThrow('--conf requires a configuration file path.');
  });

  it('requires at least one configuration file', () => {
    expect(() => buildConfigProvenanceReport({})).toThrow('Provide at least one Stellar Core configuration file');
    const env = writeFile('only.env', 'HTTP_PORT=11626\n');
    expect(() => buildConfigProvenanceReport({ envFilePath: env })).toThrow(
      'Provide at least one Stellar Core configuration file',
    );
  });

  it('records settings inside TOML tables with their section', () => {
    const p = writeFile(
      'core.cfg',
      'HTTP_PORT=11626\n[QUORUM_SET]\nTHRESHOLD_PERCENT=67\n[[VALIDATORS]]\nNAME="v1"\n',
    );
    const report = buildConfigProvenanceReport({ configPaths: [p] });
    const names = report.settings.map((s) => s.name);
    expect(names).toEqual(['HTTP_PORT', 'QUORUM_SET.THRESHOLD_PERCENT', 'VALIDATORS.NAME']);
    expect(report.settings.find((s) => s.name === 'QUORUM_SET.THRESHOLD_PERCENT')?.section).toBe('QUORUM_SET');
    expect(report.includedFiles).toEqual([]);
    expect(report.notes.join('\n')).toContain('no include directive is recognized');
  });

  it('redacts secrets by default and never includes them in JSON or human output', () => {
    const p = writeFile(
      'core.cfg',
      `NODE_SEED=${SEED}\nDB_PASSWORD=${DB_PASSWORD}\nDATABASE="postgresql://u:${DB_PASSWORD}@db/stellar"\nHTTP_PORT=11626\n`,
    );
    const report = buildConfigProvenanceReport({ configPaths: [p], showValues: true });
    const json = JSON.stringify(report);
    const text = formatConfigProvenanceReport(report);

    expect(json).not.toContain(SEED);
    expect(json).not.toContain(DB_PASSWORD);
    expect(text).not.toContain(SEED);
    expect(text).not.toContain(DB_PASSWORD);
    expect(report.summary.redactedDefinitions).toBe(3);
  });

  it('redacts credential-bearing values under non-sensitive key names', () => {
    const p = writeFile('core.cfg', `SOME_URL=postgresql://admin:${DB_PASSWORD}@db.example.com/x\n`);
    const report = buildConfigProvenanceReport({ configPaths: [p], showValues: true });
    expect(JSON.stringify(report)).not.toContain(DB_PASSWORD);
    expect(report.settings[0].definitions[0].redacted).toBe(true);
  });

  it('hides non-sensitive values by default and shows them only with showValues', () => {
    const p = writeFile('core.cfg', 'HTTP_PORT=11626\n');
    const hidden = buildConfigProvenanceReport({ configPaths: [p] });
    expect(hidden.settings[0].definitions[0].value).toBeUndefined();
    expect(JSON.stringify(hidden)).not.toContain('11626');

    const shown = buildConfigProvenanceReport({ configPaths: [p], showValues: true });
    expect(shown.settings[0].definitions[0].value).toBe('11626');
    expect(shown.filter.showValues).toBe(true);
  });

  it('filters by section and by setting name, case-insensitively', () => {
    const p = writeFile(
      'core.cfg',
      'HTTP_PORT=11626\n[QUORUM_SET]\nTHRESHOLD_PERCENT=67\nTHRESHOLD_COUNT=2\n',
    );

    const bySection = buildConfigProvenanceReport({ configPaths: [p], section: 'quorum_set' });
    expect(bySection.settings.map((s) => s.name)).toEqual([
      'QUORUM_SET.THRESHOLD_COUNT',
      'QUORUM_SET.THRESHOLD_PERCENT',
    ]);

    const byKey = buildConfigProvenanceReport({ configPaths: [p], key: 'http_port' });
    expect(byKey.settings.map((s) => s.name)).toEqual(['HTTP_PORT']);

    const byFullName = buildConfigProvenanceReport({ configPaths: [p], key: 'QUORUM_SET.THRESHOLD_PERCENT' });
    expect(byFullName.settings.map((s) => s.name)).toEqual(['QUORUM_SET.THRESHOLD_PERCENT']);
  });

  it('throws a clear error for a missing configuration file without exposing contents', () => {
    const missing = path.join(tmpDir, 'missing.cfg');
    expect(() => buildConfigProvenanceReport({ configPaths: [missing] })).toThrow(
      `Configuration file not found: ${missing}`,
    );
  });

  it('throws a clear error when a configuration path is a directory', () => {
    expect(() => buildConfigProvenanceReport({ configPaths: [tmpDir] })).toThrow('is not a regular file');
  });

  it('reports malformed lines without echoing their values', () => {
    const p = writeFile('bad.cfg', `HTTP_PORT=11626\nthis line has no equals ${DB_PASSWORD}\nBAD KEY=${DB_PASSWORD}\n`);
    const report = buildConfigProvenanceReport({ configPaths: [p], showValues: true });

    expect(report.sources[0].malformedLines).toHaveLength(2);
    expect(JSON.stringify(report)).not.toContain(DB_PASSWORD);
    expect(report.summary.totalSettings).toBe(1);
  });

  it('produces deterministic reports for identical inputs', () => {
    const a = writeFile('a.cfg', 'HTTP_PORT=11626\nPEER_PORT=11625\n');
    const b = writeFile('b.cfg', 'HTTP_PORT=11700\n');
    const first = buildConfigProvenanceReport({ configPaths: [a, b], showValues: true });
    const second = buildConfigProvenanceReport({ configPaths: [a, b], showValues: true });
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(formatConfigProvenanceReport(first)).toBe(formatConfigProvenanceReport(second));
  });

  it('keeps human-readable output consistent with the JSON provenance data', () => {
    const a = writeFile('a.cfg', 'HTTP_PORT=11626\n');
    const b = writeFile('b.cfg', 'HTTP_PORT=11700\n');
    const report = buildConfigProvenanceReport({ configPaths: [a, b] });
    const text = formatConfigProvenanceReport(report);
    expect(text).toContain('HTTP_PORT');
    expect(text).toContain('unresolved');
    expect(text).toContain(a);
    expect(text).toContain(b);
  });
});

describe('resolvePrecedence (ISSUE-312)', () => {
  const file: SettingDefinition = {
    source: { kind: 'config-file', path: 'core.cfg', order: 0 },
    line: 1,
    redacted: false,
  };
  const env: SettingDefinition = {
    source: { kind: 'env-file', path: 'core.env', order: 1 },
    line: 1,
    redacted: false,
  };

  it('never claims an override when no precedence rule is verified', () => {
    const result = resolvePrecedence([file, env]);
    expect(result.status).toBe('unresolved');
    expect(result.effectiveSource).toBeNull();
    expect(result.overriddenSources).toEqual([]);
  });

  it('reports a verified override only when a matching rule is supplied', () => {
    const result = resolvePrecedence([file, env], [
      { winner: 'env-file', loser: 'config-file', verifiedAgainst: 'test fixture' },
    ]);
    expect(result.status).toBe('verified-override');
    expect(result.effectiveSource).toEqual(env.source);
    expect(result.overriddenSources).toEqual([file.source]);
  });

  it('does not apply a verified rule when a third source kind is involved', () => {
    const cli: SettingDefinition = {
      source: { kind: 'cli-argument', path: 'other.cfg', order: 2 },
      line: 1,
      redacted: false,
    };
    const result = resolvePrecedence([file, env, cli], [
      { winner: 'env-file', loser: 'config-file', verifiedAgainst: 'test fixture' },
    ]);
    expect(result.status).toBe('unresolved');
  });

  it('treats a single definition as single-source', () => {
    const result = resolvePrecedence([file]);
    expect(result.status).toBe('single-source');
    expect(result.effectiveSource).toEqual(file.source);
  });
});
