import * as crypto from 'crypto';
import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import {
  auditStellarCoreDbMigrationCompatibility,
  DbMetadataProvider,
  getMiscDbPath,
  parseSanitizedDbTarget,
  parseStellarCoreVersion,
} from '../src/services/stellar-core-db-migration-audit';
import { formatDbMigrationAuditReport } from '../src/output/stellar-core-db-migration-audit-report';
import { registerDbMigrationAuditCommands } from '../src/cli/commands/stellar-core-db-migration-audit';

const FIXTURES_DIR = path.join(__dirname, 'fixtures', 'stellar-core-db-migrations');
const FIXED_TIMESTAMP = '2026-12-18T12:00:00.000Z';

function fixturePath(name: string): string {
  return path.join(FIXTURES_DIR, name);
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

interface NodeSqliteSync {
  DatabaseSync: new (location: string) => {
    exec(sql: string): void;
    close(): void;
  };
}

function tryLoadNodeSqlite(): NodeSqliteSync | null {
  try {
    const dynamicRequire = createRequire(__filename);
    return dynamicRequire('node:sqlite') as NodeSqliteSync;
  } catch {
    return null;
  }
}

describe('Stellar Core Database Migration Compatibility Audit (ISSUE-314)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellar-core-db-mig-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  describe('authoritative version & DSN helpers', () => {
    it('computes companion SQLite misc DB paths matching Database::getMiscDBName()', () => {
      expect(getMiscDbPath('/var/lib/stellar/stellar.db')).toBe('/var/lib/stellar/stellar-misc.db');
      expect(getMiscDbPath('/var/lib/stellar/stellar')).toBe('/var/lib/stellar/stellar-misc.db');
      expect(getMiscDbPath('./data/core.sqlite3')).toBe('./data/core-misc.sqlite3');
    });

    it('parses Stellar Core release strings and /info build identifiers', () => {
      expect(parseStellarCoreVersion('v26.1.0')).toEqual({
        normalized: 'v26.1.0',
        major: 26,
        minor: 1,
        patch: 0,
        releaseLine: 'v26',
      });
      expect(parseStellarCoreVersion('stellar-core 30.0.0 (abc123)')).toEqual({
        normalized: 'v30.0.0',
        major: 30,
        minor: 0,
        patch: 0,
        releaseLine: 'v30',
      });
      expect(parseStellarCoreVersion('not-a-version')).toBeNull();
    });

    it('redacts passwords when parsing PostgreSQL DSNs', () => {
      const target = parseSanitizedDbTarget(
        'postgresql://stellar:SUPER_SECRET_PASS@db.internal:5432/core',
      );
      expect(target.backend).toBe('postgresql');
      expect(target.hasPassword).toBe(true);
      expect(target.host).toBe('db.internal');
      expect(JSON.stringify(target)).not.toContain('SUPER_SECRET_PASS');
    });

    it('distinguishes sqlite-file, sqlite-memory, and postgresql backends', () => {
      expect(parseSanitizedDbTarget('sqlite3://:memory:').backend).toBe('sqlite-memory');
      expect(parseSanitizedDbTarget('sqlite3:///var/lib/stellar/stellar.db').backend).toBe(
        'sqlite-file',
      );
      expect(parseSanitizedDbTarget('postgresql:// host=localhost dbname=core').backend).toBe(
        'postgresql',
      );
      expect(parseSanitizedDbTarget('unknown-dsn').backend).toBe('unknown');
    });
  });

  describe('compatible schema states (non-1:1 release-to-schema mapping)', () => {
    it('reports compatible for PostgreSQL schema v28 across v26, v27, v28, and v29 releases', async () => {
      for (const ver of ['v26.0.0', 'v27.1.0', 'v28.0.1', 'v29.0.0']) {
        const report = await auditStellarCoreDbMigrationCompatibility({
          targetVersion: ver,
          metadataFile: fixturePath('compatible-v26-postgres.json'),
          generatedAt: FIXED_TIMESTAMP,
        });

        expect(report.status).toBe('compatible');
        expect(report.readOnly).toBe(true);
        expect(report.pendingMigrations).toHaveLength(0);
        expect(report.database.backend).toBe('postgresql');
        expect(report.database.detectedMainSchemaVersion).toBe(28);
        expect(report.database.miscDatabaseExpected).toBe(false);
        expect(report.findings.some((f) => f.code === 'schema-compatible')).toBe(true);
      }
    });

    it('detects target version reliably from Stellar Core /info JSON file', async () => {
      const infoFile = path.join(tmpDir, 'core-info.json');
      fs.writeFileSync(
        infoFile,
        JSON.stringify({ info: { build: 'v28.0.1', state: 'Synced!' } }),
        'utf8',
      );

      const report = await auditStellarCoreDbMigrationCompatibility({
        coreInfoFile: infoFile,
        metadataFile: fixturePath('compatible-v26-postgres.json'),
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('compatible');
      expect(report.targetSoftware.versionSource).toBe('core-info');
      expect(report.targetSoftware.normalizedVersion).toBe('v28.0.1');
    });

    it('supports sqlite-memory backend without requiring a companion misc DB', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        connectionString: 'sqlite3://:memory:',
        metadata: {
          backend: 'sqlite-memory',
          engineVersion: '3.46.0',
          mainSchemaVersion: 28,
          mainTables: ['storestate', 'peers', 'bannedaccounts'],
          storeStateKeys: { databaseschema: '28', lastclosedledgerheader: 'AAAA' },
        },
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('compatible');
      expect(report.database.backend).toBe('sqlite-memory');
      expect(report.database.miscDatabaseExpected).toBe(false);
    });
  });

  describe('pending migrations and backend-specific execution order', () => {
    it('identifies ordered pending misc-first then main migrations for sqlite-file v25 -> v30.0.0', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v30.0.0',
        metadataFile: fixturePath('pending-v25-to-v30-sqlite-file.json'),
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('pending-migration');
      expect(report.database.miscDatabaseExpected).toBe(true);
      expect(report.pendingMigrations.map((m) => m.id)).toEqual([
        'misc-v1',
        'misc-v2',
        'misc-v3',
        'main-v26',
        'main-v27',
        'main-v28',
        'main-v29',
      ]);

      // main-v27 is a no-op on sqlite-file because misc-v2 creates bannedaccounts in misc DB
      const main27 = report.pendingMigrations.find((m) => m.id === 'main-v27');
      expect(main27?.appliesToBackend).toBe(false);
      expect(report.findings.some((f) => f.code === 'pending-migrations')).toBe(true);
    });

    it('identifies only main-track pending migrations for PostgreSQL v25 -> v30.0.0', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v30.0.0',
        metadata: {
          backend: 'postgresql',
          engineVersion: '16.4',
          mainSchemaVersion: 25,
          mainTables: ['storestate', 'ledgerheaders', 'publishqueue', 'peers'],
          storeStateKeys: { databaseschema: '25' },
        },
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('pending-migration');
      expect(report.pendingMigrations.map((m) => m.id)).toEqual([
        'main-v26',
        'main-v27',
        'main-v28',
        'main-v29',
      ]);
      const main27 = report.pendingMigrations.find((m) => m.id === 'main-v27');
      expect(main27?.appliesToBackend).toBe(true);
    });
  });

  describe('known incompatible schema and software-version combinations', () => {
    it('flags schema downgrade (v29 -> v25.0.0) as confirmed incompatible with irreversible refs', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v25.0.0',
        metadataFile: fixturePath('incompatible-downgrade-v30-to-v25-postgres.json'),
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('incompatible');
      const downgrade = report.findings.find((f) => f.code === 'incompatible-schema-downgrade');
      expect(downgrade).toBeDefined();
      expect(downgrade?.certainty).toBe('confirmed');
      expect(downgrade?.migrationIds).toContain('main-v28');
      expect(downgrade?.migrationIds).toContain('main-v29');
    });

    it('flags schema too old for direct upgrade (v24 -> v26.0.0) as confirmed incompatible', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        metadataFile: fixturePath('incompatible-skip-v24-to-v26-postgres.json'),
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('incompatible');
      const tooOld = report.findings.find((f) => f.code === 'incompatible-schema-too-old');
      expect(tooOld).toBeDefined();
      expect(tooOld?.certainty).toBe('confirmed');
      expect(tooOld?.description).toMatch(/v25\.0\.0/);
    });

    it('flags companion SQLite misc DB downgrade (misc v3 -> v26.0.0 expecting v2) as incompatible', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        metadata: {
          backend: 'sqlite-file',
          engineVersion: '3.46.0',
          mainSchemaVersion: 28,
          miscSchemaVersion: 3,
          miscDatabaseExists: true,
          mainTables: ['storestate'],
          miscTables: ['storestate', 'peers', 'slotstate'],
        },
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('incompatible');
      expect(report.findings.some((f) => f.id === 'misc-schema-too-new')).toBe(true);
    });

    it('flags backend engine version below Stellar Core minimums (SQLite < 3.45, PostgreSQL < 9.5)', async () => {
      const sqliteReport = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        metadata: {
          backend: 'sqlite-file',
          engineVersion: '3.40.1',
          mainSchemaVersion: 28,
          miscSchemaVersion: 2,
          miscDatabaseExists: true,
        },
        generatedAt: FIXED_TIMESTAMP,
      });
      expect(sqliteReport.status).toBe('incompatible');
      expect(sqliteReport.findings.some((f) => f.id === 'sqlite-engine-too-old')).toBe(true);

      const pgReport = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        metadata: {
          backend: 'postgresql',
          engineVersion: '9.4.26',
          mainSchemaVersion: 28,
        },
        generatedAt: FIXED_TIMESTAMP,
      });
      expect(pgReport.status).toBe('incompatible');
      expect(pgReport.findings.some((f) => f.id === 'postgres-engine-too-old')).toBe(true);
    });
  });

  describe('missing metadata, inconsistent history, and cross-backend anomalies', () => {
    it('reports inconclusive when databaseschema metadata is missing', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        metadataFile: fixturePath('missing-metadata-postgres.json'),
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('inconclusive');
      const finding = report.findings.find((f) => f.id === 'missing-main-schema-version');
      expect(finding).toBeDefined();
      expect(finding?.certainty).toBe('inconclusive');
    });

    it('detects inconsistent migration history, ordering violations, and leftover tables', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        metadataFile: fixturePath('inconsistent-history-sqlite-file.json'),
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('incompatible');
      expect(report.findings.some((f) => f.id === 'history-main-v26-before-misc-v1')).toBe(true);
      expect(report.findings.some((f) => f.code === 'migration-ordering-concern')).toBe(true);
      expect(report.findings.some((f) => f.id === 'inconsistent-v28-ledgerheaders')).toBe(true);
      expect(report.findings.some((f) => f.id === 'inconsistent-v28-lastclosedledger')).toBe(true);
      expect(report.findings.some((f) => f.id === 'inconsistent-v26-leftover-misc-tables')).toBe(
        true,
      );
    });

    it('flags missing companion misc DB on sqlite-file at main schema v26+', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        metadata: {
          backend: 'sqlite-file',
          engineVersion: '3.46.0',
          mainSchemaVersion: 28,
          miscDatabaseExists: false,
          mainTables: ['storestate'],
        },
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('incompatible');
      expect(report.findings.some((f) => f.id === 'missing-sqlite-misc-db')).toBe(true);
    });

    it('flags backend mismatch when PostgreSQL config is paired with SQLite metadata', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        connectionString: 'postgresql://stellar:secret@localhost:5432/core',
        metadata: {
          backend: 'sqlite-file',
          engineVersion: '3.46.0',
          mainSchemaVersion: 28,
          miscSchemaVersion: 2,
          miscDatabaseExists: true,
        },
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('incompatible');
      expect(report.findings.some((f) => f.code === 'backend-schema-mismatch')).toBe(true);
      expect(JSON.stringify(report)).not.toContain('secret');
    });

    it('warns when unexpected misc schema metadata appears on PostgreSQL', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        metadata: {
          backend: 'postgresql',
          engineVersion: '16.4',
          mainSchemaVersion: 28,
          miscSchemaVersion: 2,
          mainTables: ['storestate'],
        },
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(
        report.findings.some((f) => f.id === 'unexpected-misc-schema-on-single-db-backend'),
      ).toBe(true);
    });
  });

  describe('unsupported versions, permission failures, and connection failures', () => {
    it('reports inconclusive with unsupported certainty for unknown Stellar Core release versions', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v99.0.0',
        metadataFile: fixturePath('compatible-v26-postgres.json'),
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('inconclusive');
      expect(report.targetSoftware.supported).toBe(false);
      const finding = report.findings.find((f) => f.code === 'unsupported-software-version');
      expect(finding?.certainty).toBe('unsupported');
    });

    it('reports inconclusive when database permissions are incomplete (without modifying DB)', async () => {
      const permissionDeniedProvider: DbMetadataProvider = async (_target, opts) => {
        expect(opts.readOnly).toBe(true);
        return {
          ok: false,
          errorType: 'permission-denied',
          errorMessage: 'ERROR: permission denied for relation storestate',
          readOnlyVerified: true,
        };
      };

      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        connectionString: 'postgresql://readonly_user:pw123@db.local:5432/stellar',
        metadataProvider: permissionDeniedProvider,
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('inconclusive');
      expect(report.findings.some((f) => f.code === 'incomplete-database-permissions')).toBe(true);
      expect(JSON.stringify(report)).not.toContain('pw123');
    });

    it('reports inconclusive on database connection failures', async () => {
      const failingProvider: DbMetadataProvider = async (_target, opts) => {
        expect(opts.readOnly).toBe(true);
        return {
          ok: false,
          errorType: 'connection-failure',
          errorMessage: 'ECONNREFUSED 127.0.0.1:5432',
          readOnlyVerified: true,
        };
      };

      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        connectionString: 'postgresql://stellar@127.0.0.1:5432/stellar',
        metadataProvider: failingProvider,
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('inconclusive');
      expect(report.findings.some((f) => f.code === 'database-connection-failure')).toBe(true);
    });

    it('reports inconclusive when SQLite file does not exist', async () => {
      const report = await auditStellarCoreDbMigrationCompatibility({
        targetVersion: 'v26.0.0',
        connectionString: `sqlite3://${path.join(tmpDir, 'nonexistent.db')}`,
        generatedAt: FIXED_TIMESTAMP,
      });

      expect(report.status).toBe('inconclusive');
      expect(report.findings.some((f) => f.code === 'database-connection-failure')).toBe(true);
    });
  });

  describe('live read-only SQLite integration & non-modification guarantee', () => {
    const sqlite = tryLoadNodeSqlite();
    const runOrSkip = sqlite ? it : it.skip;

    runOrSkip(
      'inspects real on-disk SQLite main + misc databases strictly read-only without mutating files',
      async () => {
        const mainDbPath = path.join(tmpDir, 'stellar.db');
        const miscDbPath = getMiscDbPath(mainDbPath);

        // Create realistic Stellar Core v26/v28 main + misc SQLite files
        const mainDb = new sqlite!.DatabaseSync(mainDbPath);
        mainDb.exec(`
          CREATE TABLE storestate (statename CHARACTER(32) PRIMARY KEY, state TEXT);
          INSERT INTO storestate (statename, state) VALUES ('databaseschema', '28');
          INSERT INTO storestate (statename, state) VALUES ('lastclosedledgerheader', 'AAAA');
        `);
        mainDb.close();

        const miscDb = new sqlite!.DatabaseSync(miscDbPath);
        miscDb.exec(`
          CREATE TABLE storestate (statename CHARACTER(32) PRIMARY KEY, state TEXT);
          INSERT INTO storestate (statename, state) VALUES ('miscdatabaseschema', '2');
          CREATE TABLE peers (ip TEXT);
          CREATE TABLE ban (nodeid TEXT);
          CREATE TABLE quoruminfo (nodeid TEXT);
          CREATE TABLE scpquorums (qsethash TEXT);
          CREATE TABLE scphistory (nodeid TEXT);
          CREATE TABLE slotstate (statename TEXT);
          CREATE TABLE bannedaccounts (accountid TEXT);
        `);
        miscDb.close();

        // Make both files read-only (0444) to prove audit never requires write permissions
        fs.chmodSync(mainDbPath, 0o444);
        fs.chmodSync(miscDbPath, 0o444);

        const mainHashBefore = sha256File(mainDbPath);
        const miscHashBefore = sha256File(miscDbPath);

        const cfgPath = path.join(tmpDir, 'stellar-core.cfg');
        fs.writeFileSync(
          cfgPath,
          `DATABASE="sqlite3://${mainDbPath}"
`,
          'utf8',
        );

        const reportV26 = await auditStellarCoreDbMigrationCompatibility({
          targetVersion: 'v26.0.0',
          configFile: cfgPath,
          generatedAt: FIXED_TIMESTAMP,
        });

        expect(reportV26.status).toBe('compatible');
        expect(reportV26.database.backend).toBe('sqlite-file');
        expect(reportV26.database.detectedMainSchemaVersion).toBe(28);
        expect(reportV26.database.detectedMiscSchemaVersion).toBe(2);
        expect(reportV26.database.miscDatabaseExists).toBe(true);
        expect(reportV26.database.metadataSource).toBe('sqlite-readonly-inspection');

        const reportV30 = await auditStellarCoreDbMigrationCompatibility({
          targetVersion: 'v30.0.0',
          configFile: cfgPath,
          generatedAt: FIXED_TIMESTAMP,
        });

        expect(reportV30.status).toBe('pending-migration');
        expect(reportV30.pendingMigrations.map((m) => m.id)).toEqual(['misc-v3', 'main-v29']);

        // Confirm zero bytes modified on disk
        expect(sha256File(mainDbPath)).toBe(mainHashBefore);
        expect(sha256File(miscDbPath)).toBe(miscHashBefore);

        // Restore write bit so afterEach cleanup succeeds on all platforms
        fs.chmodSync(mainDbPath, 0o644);
        fs.chmodSync(miscDbPath, 0o644);
      },
    );
  });

  describe('deterministic reporting and CLI integration', () => {
    it('produces byte-identical JSON and human-readable reports for identical inputs', async () => {
      const opts = {
        targetVersion: 'v30.0.0',
        metadataFile: fixturePath('pending-v25-to-v30-sqlite-file.json'),
        generatedAt: FIXED_TIMESTAMP,
      };

      const r1 = await auditStellarCoreDbMigrationCompatibility(opts);
      const r2 = await auditStellarCoreDbMigrationCompatibility(opts);

      expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));

      const text1 = formatDbMigrationAuditReport(r1);
      const text2 = formatDbMigrationAuditReport(r2);
      expect(text1).toBe(text2);
      expect(text1).toContain('Stellar Core Database Migration Compatibility Audit');
      expect(text1).toContain('misc-v1');
      expect(text1).toContain('main-v29');
    });

    it('registers core-db-migration-audit CLI command and emits valid JSON output', async () => {
      const program = new Command();
      registerDbMigrationAuditCommands(program);

      const cmd = program.commands.find((c) => c.name() === 'core-db-migration-audit');
      expect(cmd).toBeDefined();

      const outFile = path.join(tmpDir, 'audit-out.json');
      const prevExitCode = process.exitCode;
      await program.parseAsync([
        'node',
        'stellar-api-inspector',
        'core-db-migration-audit',
        '--target-version',
        'v26.0.0',
        '--metadata-file',
        fixturePath('compatible-v26-postgres.json'),
        '--json',
        '--output',
        outFile,
      ]);

      expect(fs.existsSync(outFile)).toBe(true);
      const parsed = JSON.parse(fs.readFileSync(outFile, 'utf8')) as {
        ok: boolean;
        data: { status: string; readOnly: boolean };
      };
      expect(parsed.ok).toBe(true);
      expect(parsed.data.status).toBe('compatible');
      expect(parsed.data.readOnly).toBe(true);
      process.exitCode = prevExitCode;
    });
  });
});
