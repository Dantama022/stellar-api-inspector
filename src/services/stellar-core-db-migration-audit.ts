/**
 * Stellar Core Database Migration Compatibility Audit
 *
 * ISSUE-314: Add Stellar Core Database Migration Compatibility Audit
 *
 * Evaluates whether a Stellar Core database's recorded schema state is
 * compatible with a target Stellar Core software release using authoritative
 * schema and migration definitions from stellar/stellar-core
 * (`src/database/Database.h` and `src/database/Database.cpp`).
 *
 * Safety:
 * - Strictly read-only: never applies migrations, modifies records, or runs rollbacks.
 * - Never acquires unnecessary write permissions when inspecting local SQLite files.
 * - Never exposes database passwords or credentials in reports.
 */

import * as fs from 'fs';
import { createRequire } from 'module';
import * as path from 'path';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DbBackendType = 'postgresql' | 'sqlite-file' | 'sqlite-memory' | 'unknown';

export type MigrationCompatibilityStatus =
  | 'compatible'
  | 'pending-migration'
  | 'incompatible'
  | 'inconclusive';

export type AuditFindingSeverity = 'info' | 'warning' | 'error' | 'critical';

export type FindingCertainty = 'confirmed' | 'inconclusive' | 'unsupported';

export type MigrationTrack = 'main' | 'misc';

export interface MigrationDefinition {
  id: string;
  track: MigrationTrack;
  fromVersion: number;
  toVersion: number;
  introducedIn: string;
  backends: DbBackendType[];
  irreversible: boolean;
  summary: string;
  affectedObjects: string[];
}

export interface StellarCoreReleaseSchemaProfile {
  /** Major release line identifier (e.g. "v26"). */
  releaseLine: string;
  /** Canonical release version (e.g. "v26.0.0"). */
  canonicalVersion: string;
  /** Minimum supported main DB schema version (MIN_SCHEMA_VERSION). */
  minMainSchema: number;
  /** Target/current main DB schema version (SCHEMA_VERSION). */
  targetMainSchema: number;
  /** Whether on-disk SQLite uses a separate -misc.db database. */
  supportsMiscDb: boolean;
  /** Main schema version at which misc DB split begins (FIRST_MAIN_VERSION_WITH_MISC). */
  firstMainVersionWithMisc?: number;
  /** Minimum supported misc DB schema version (MIN_MISC_SCHEMA_VERSION). */
  minMiscSchema?: number;
  /** Target/current misc DB schema version (MISC_SCHEMA_VERSION). */
  targetMiscSchema?: number;
  /** Minimum SQLite engine version (major.minor). */
  minSqliteVersion: string;
  /** Minimum PostgreSQL server version (major.minor). */
  minPostgresVersion: string;
  /** Authoritative reference note. */
  sourceReference: string;
}

export interface MigrationHistoryEntry {
  migrationId?: string;
  track: MigrationTrack;
  fromVersion?: number;
  toVersion: number;
  appliedAt?: string;
  order?: number;
}

export interface DbSchemaMetadataSnapshot {
  backend?: DbBackendType;
  engineVersion?: string;
  /** Recorded main DB schema version (`storestate.databaseschema`). */
  mainSchemaVersion?: number | string | null;
  /** Recorded misc DB schema version (`storestate.miscdatabaseschema`, on-disk SQLite only). */
  miscSchemaVersion?: number | string | null;
  /** Whether companion misc DB exists (relevant for `sqlite-file`). */
  miscDatabaseExists?: boolean;
  /** Observed tables in the main database. */
  mainTables?: string[];
  /** Observed tables in the misc database (on-disk SQLite). */
  miscTables?: string[];
  /** Selected `storestate` keys observed in main DB (key -> present or value). */
  storeStateKeys?: Record<string, string | null>;
  /** Optional recorded migration history for ordering validation. */
  migrationHistory?: MigrationHistoryEntry[];
  /** Source label describing how metadata was gathered. */
  source?: string;
}

export interface SanitizedDbTarget {
  backend: DbBackendType;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  hasPassword: boolean;
  filePath?: string;
  miscFilePath?: string;
}

export interface DbMetadataInspectionResult {
  ok: boolean;
  metadata?: DbSchemaMetadataSnapshot;
  errorType?: 'connection-failure' | 'permission-denied' | 'driver-unavailable' | 'invalid-data';
  errorMessage?: string;
  readOnlyVerified: boolean;
}

export type DbMetadataProvider = (
  target: SanitizedDbTarget,
  options: { readOnly: true },
) => Promise<DbMetadataInspectionResult>;

export interface MigrationAuditFinding {
  id: string;
  code: string;
  severity: AuditFindingSeverity;
  certainty: FindingCertainty;
  title: string;
  description: string;
  migrationIds?: string[];
  versionReference?: string;
  evidence?: Record<string, unknown>;
}

export interface PendingMigrationStep {
  executionOrder: number;
  id: string;
  track: MigrationTrack;
  fromVersion: number;
  toVersion: number;
  introducedIn: string;
  appliesToBackend: boolean;
  irreversible: boolean;
  summary: string;
  affectedObjects: string[];
}

export interface DbMigrationAuditReport {
  generatedAt: string;
  readOnly: true;
  status: MigrationCompatibilityStatus;
  targetSoftware: {
    requestedVersion: string | null;
    normalizedVersion: string | null;
    versionSource: 'explicit' | 'core-info' | 'missing';
    supported: boolean;
    releaseProfile?: StellarCoreReleaseSchemaProfile;
  };
  database: {
    backend: DbBackendType;
    target?: SanitizedDbTarget;
    engineVersion: string | null;
    detectedMainSchemaVersion: number | null;
    detectedMiscSchemaVersion: number | null;
    miscDatabaseExpected: boolean;
    miscDatabaseExists: boolean | null;
    metadataSource: string;
  };
  pendingMigrations: PendingMigrationStep[];
  findings: MigrationAuditFinding[];
  summary: {
    status: MigrationCompatibilityStatus;
    pendingMigrationCount: number;
    confirmedFindingCount: number;
    inconclusiveFindingCount: number;
    unsupportedFindingCount: number;
    errorCount: number;
    warningCount: number;
  };
  scope: {
    readOnly: true;
    description: string;
    limitations: string[];
  };
}

export interface DbMigrationAuditOptions {
  /** Target Stellar Core version (e.g. "v26.0.0", "28.0.1", "v30.0.0"). */
  targetVersion?: string;
  /** Path to a Stellar Core `/info` JSON response file for version detection. */
  coreInfoFile?: string;
  /** Parsed Stellar Core `/info` object for version detection. */
  coreInfo?: Record<string, unknown>;
  /** Path to Stellar Core configuration file (`DATABASE=...`). */
  configFile?: string;
  /** Raw `DATABASE` connection string (overrides configFile). */
  connectionString?: string;
  /** Explicit database backend override. */
  backend?: DbBackendType;
  /** Path to a JSON metadata snapshot file. */
  metadataFile?: string;
  /** Direct metadata snapshot object. */
  metadata?: DbSchemaMetadataSnapshot;
  /** Optional custom read-only metadata provider (for PostgreSQL or tests). */
  metadataProvider?: DbMetadataProvider;
  /** Optional deterministic timestamp override for reproducible output. */
  generatedAt?: string;
}

// ---------------------------------------------------------------------------
// Authoritative Stellar Core Schema & Migration Catalog
// Source: stellar/stellar-core src/database/Database.h & Database.cpp
// ---------------------------------------------------------------------------

export const FIRST_MAIN_VERSION_WITH_MISC = 26;

export const MIN_SQLITE_ENGINE = { major: 3, minor: 45, label: '3.45' };
export const MIN_POSTGRESQL_ENGINE = { major: 9, minor: 5, label: '9.5' };

/** Tables moved from main DB to misc DB on on-disk SQLite at schema v26 / misc v1. */
export const STELLAR_CORE_MISC_TABLES: readonly string[] = [
  'peers',
  'ban',
  'quoruminfo',
  'scpquorums',
  'scphistory',
  'slotstate',
];

export const STELLAR_CORE_RELEASE_PROFILES: readonly StellarCoreReleaseSchemaProfile[] = [
  {
    releaseLine: 'v23',
    canonicalVersion: 'v23.0.0',
    minMainSchema: 21,
    targetMainSchema: 24,
    supportsMiscDb: false,
    minSqliteVersion: '3.45',
    minPostgresVersion: '9.5',
    sourceReference: 'stellar/stellar-core@v23.0.0 src/database/Database.h',
  },
  {
    releaseLine: 'v24',
    canonicalVersion: 'v24.0.0',
    minMainSchema: 21,
    targetMainSchema: 24,
    supportsMiscDb: false,
    minSqliteVersion: '3.45',
    minPostgresVersion: '9.5',
    sourceReference: 'stellar/stellar-core@v24.0.0 src/database/Database.h',
  },
  {
    releaseLine: 'v25',
    canonicalVersion: 'v25.0.0',
    minMainSchema: 21,
    targetMainSchema: 25,
    supportsMiscDb: false,
    minSqliteVersion: '3.45',
    minPostgresVersion: '9.5',
    sourceReference: 'stellar/stellar-core@v25.0.0 src/database/Database.h',
  },
  {
    releaseLine: 'v26',
    canonicalVersion: 'v26.0.0',
    minMainSchema: 25,
    targetMainSchema: 28,
    supportsMiscDb: true,
    firstMainVersionWithMisc: FIRST_MAIN_VERSION_WITH_MISC,
    minMiscSchema: 0,
    targetMiscSchema: 2,
    minSqliteVersion: '3.45',
    minPostgresVersion: '9.5',
    sourceReference: 'stellar/stellar-core@v26.0.0 src/database/Database.h',
  },
  {
    releaseLine: 'v27',
    canonicalVersion: 'v27.0.0',
    minMainSchema: 25,
    targetMainSchema: 28,
    supportsMiscDb: true,
    firstMainVersionWithMisc: FIRST_MAIN_VERSION_WITH_MISC,
    minMiscSchema: 0,
    targetMiscSchema: 2,
    minSqliteVersion: '3.45',
    minPostgresVersion: '9.5',
    sourceReference: 'stellar/stellar-core@v27.0.0 src/database/Database.h',
  },
  {
    releaseLine: 'v28',
    canonicalVersion: 'v28.0.0',
    minMainSchema: 25,
    targetMainSchema: 28,
    supportsMiscDb: true,
    firstMainVersionWithMisc: FIRST_MAIN_VERSION_WITH_MISC,
    minMiscSchema: 0,
    targetMiscSchema: 2,
    minSqliteVersion: '3.45',
    minPostgresVersion: '9.5',
    sourceReference: 'stellar/stellar-core@v28.0.0 src/database/Database.h',
  },
  {
    releaseLine: 'v29',
    canonicalVersion: 'v29.0.0',
    minMainSchema: 25,
    targetMainSchema: 28,
    supportsMiscDb: true,
    firstMainVersionWithMisc: FIRST_MAIN_VERSION_WITH_MISC,
    minMiscSchema: 0,
    targetMiscSchema: 2,
    minSqliteVersion: '3.45',
    minPostgresVersion: '9.5',
    sourceReference: 'stellar/stellar-core@v29.0.0 src/database/Database.h',
  },
  {
    releaseLine: 'v30',
    canonicalVersion: 'v30.0.0',
    minMainSchema: 25,
    targetMainSchema: 29,
    supportsMiscDb: true,
    firstMainVersionWithMisc: FIRST_MAIN_VERSION_WITH_MISC,
    minMiscSchema: 0,
    targetMiscSchema: 3,
    minSqliteVersion: '3.45',
    minPostgresVersion: '9.5',
    sourceReference: 'stellar/stellar-core@v30.0.0 src/database/Database.h',
  },
];

export const STELLAR_CORE_MAIN_MIGRATIONS: readonly MigrationDefinition[] = [
  {
    id: 'main-v22',
    track: 'main',
    fromVersion: 21,
    toVersion: 22,
    introducedIn: 'v23.0.0',
    backends: ['postgresql', 'sqlite-file', 'sqlite-memory'],
    irreversible: true,
    summary: 'Drop legacy transaction fee history table (txfeehistory).',
    affectedObjects: ['txfeehistory'],
  },
  {
    id: 'main-v23',
    track: 'main',
    fromVersion: 22,
    toVersion: 23,
    introducedIn: 'v23.0.0',
    backends: ['postgresql', 'sqlite-file', 'sqlite-memory'],
    irreversible: true,
    summary: 'Drop SQL-based history publish tables and upgrade history tables.',
    affectedObjects: ['upgradehistory'],
  },
  {
    id: 'main-v24',
    track: 'main',
    fromVersion: 23,
    toVersion: 24,
    introducedIn: 'v23.0.0',
    backends: ['postgresql', 'sqlite-file', 'sqlite-memory'],
    irreversible: true,
    summary: 'Drop deprecated pubsub table and migrate persistent state into slotstate table.',
    affectedObjects: ['pubsub', 'slotstate', 'storestate'],
  },
  {
    id: 'main-v25',
    track: 'main',
    fromVersion: 24,
    toVersion: 25,
    introducedIn: 'v25.0.0',
    backends: ['postgresql', 'sqlite-file', 'sqlite-memory'],
    irreversible: true,
    summary: "Delete deprecated 'dbbackend' entry from storestate table.",
    affectedObjects: ['storestate.dbbackend'],
  },
  {
    id: 'main-v26',
    track: 'main',
    fromVersion: 25,
    toVersion: 26,
    introducedIn: 'v26.0.0',
    backends: ['postgresql', 'sqlite-file', 'sqlite-memory'],
    irreversible: true,
    summary:
      'Drop deprecated publishqueue table; on on-disk SQLite also drop migrated misc tables from main DB after misc-v1 copy.',
    affectedObjects: ['publishqueue', ...STELLAR_CORE_MISC_TABLES],
  },
  {
    id: 'main-v27',
    track: 'main',
    fromVersion: 26,
    toVersion: 27,
    introducedIn: 'v26.0.0',
    backends: ['postgresql', 'sqlite-memory'],
    irreversible: false,
    summary:
      'Create bannedaccounts table in main DB (PostgreSQL and in-memory SQLite only; on-disk SQLite handles this in misc-v2).',
    affectedObjects: ['bannedaccounts'],
  },
  {
    id: 'main-v28',
    track: 'main',
    fromVersion: 27,
    toVersion: 28,
    introducedIn: 'v26.0.0',
    backends: ['postgresql', 'sqlite-file', 'sqlite-memory'],
    irreversible: true,
    summary:
      "Migrate last closed ledger header from ledgerheaders into storestate ('lastclosedledgerheader'), delete 'lastclosedledger', and drop ledgerheaders table.",
    affectedObjects: [
      'ledgerheaders',
      'storestate.lastclosedledger',
      'storestate.lastclosedledgerheader',
    ],
  },
  {
    id: 'main-v29',
    track: 'main',
    fromVersion: 28,
    toVersion: 29,
    introducedIn: 'v30.0.0',
    backends: ['postgresql', 'sqlite-file', 'sqlite-memory'],
    irreversible: true,
    summary: 'Drop deprecated bannedaccounts table from main DB after CAP-0077 activation.',
    affectedObjects: ['bannedaccounts'],
  },
];

export const STELLAR_CORE_MISC_MIGRATIONS: readonly MigrationDefinition[] = [
  {
    id: 'misc-v1',
    track: 'misc',
    fromVersion: 0,
    toVersion: 1,
    introducedIn: 'v26.0.0',
    backends: ['sqlite-file'],
    irreversible: false,
    summary:
      'Initialize companion SQLite misc database and copy peers, ban, quoruminfo, scpquorums, scphistory, and slotstate from main DB.',
    affectedObjects: [...STELLAR_CORE_MISC_TABLES, 'storestate.miscdatabaseschema'],
  },
  {
    id: 'misc-v2',
    track: 'misc',
    fromVersion: 1,
    toVersion: 2,
    introducedIn: 'v26.0.0',
    backends: ['sqlite-file'],
    irreversible: false,
    summary: 'Create bannedaccounts table in companion SQLite misc database.',
    affectedObjects: ['bannedaccounts'],
  },
  {
    id: 'misc-v3',
    track: 'misc',
    fromVersion: 2,
    toVersion: 3,
    introducedIn: 'v30.0.0',
    backends: ['sqlite-file'],
    irreversible: true,
    summary: 'Drop deprecated bannedaccounts table from companion SQLite misc database.',
    affectedObjects: ['bannedaccounts'],
  },
];

const RELEASE_BY_LINE = new Map<string, StellarCoreReleaseSchemaProfile>(
  STELLAR_CORE_RELEASE_PROFILES.map((p) => [p.releaseLine, p]),
);

// ---------------------------------------------------------------------------
// Helpers: Version & Connection String Parsing
// ---------------------------------------------------------------------------

export function getMiscDbPath(mainPath: string): string {
  const lastDot = mainPath.lastIndexOf('.');
  const lastSep = Math.max(
    mainPath.lastIndexOf('/'),
    mainPath.lastIndexOf(String.fromCharCode(92)),
  );
  if (lastDot <= lastSep) {
    return `${mainPath}-misc.db`;
  }
  return `${mainPath.slice(0, lastDot)}-misc${mainPath.slice(lastDot)}`;
}

export function parseStellarCoreVersion(
  raw: string,
): { normalized: string; major: number; minor: number; patch: number; releaseLine: string } | null {
  const trimmed = raw.trim();
  const match = trimmed.match(
    /(?:stellar-core\s+)?v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+][A-Za-z0-9.-]+)?/i,
  );
  if (!match) return null;
  const major = parseInt(match[1], 10);
  const minor = parseInt(match[2], 10);
  const patch = match[3] ? parseInt(match[3], 10) : 0;
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null;
  return {
    normalized: `v${major}.${minor}.${patch}`,
    major,
    minor,
    patch,
    releaseLine: `v${major}`,
  };
}

export function extractVersionFromCoreInfo(infoObj: Record<string, unknown>): string | null {
  const nested =
    typeof infoObj.info === 'object' && infoObj.info !== null
      ? (infoObj.info as Record<string, unknown>)
      : infoObj;
  const build = nested.build;
  if (typeof build === 'string' && build.trim().length > 0) {
    return build.trim();
  }
  const version = nested.version;
  if (typeof version === 'string' && version.trim().length > 0) {
    return version.trim();
  }
  return null;
}

function parseKvConfig(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of content.split(new RegExp('\\r?\\n'))) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed.startsWith('[')) {
      continue;
    }
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim().toUpperCase();
    const value = trimmed
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    map.set(key, value);
  }
  return map;
}

export function parseSanitizedDbTarget(raw: string): SanitizedDbTarget {
  const trimmed = raw.trim();

  // PostgreSQL URI: postgresql://user:pass@host:port/dbname
  const pgUri = trimmed.match(
    /^(postgresql|postgres):\/\/([^:@/]*)(?::([^@/]*))?@([^:/]+)(?::(\d+))?\/([^?\s]+)(?:\?.*)?$/i,
  );
  if (pgUri) {
    return {
      backend: 'postgresql',
      username: pgUri[2] || undefined,
      hasPassword: !!(pgUri[3] && pgUri[3].length > 0),
      host: pgUri[4],
      port: pgUri[5] ? parseInt(pgUri[5], 10) : 5432,
      database: pgUri[6],
    };
  }

  // PostgreSQL SOCI/libpq keyword string: postgresql:// dbname=... host=...
  const strippedPgPrefix = trimmed.replace(/^(postgresql|postgres):\/\/\s*/i, '');
  if (/\bhost\s*=/i.test(strippedPgPrefix) || /\bdbname\s*=/i.test(strippedPgPrefix)) {
    const hostM = strippedPgPrefix.match(/\bhost\s*=\s*(\S+)/i);
    const portM = strippedPgPrefix.match(/\bport\s*=\s*(\d+)/i);
    const userM = strippedPgPrefix.match(/\buser\s*=\s*(\S+)/i);
    const dbnameM = strippedPgPrefix.match(/\bdbname\s*=\s*(\S+)/i);
    const passM = strippedPgPrefix.match(/\bpassword\s*=\s*(\S+)/i);
    return {
      backend: 'postgresql',
      host: hostM?.[1],
      port: portM ? parseInt(portM[1], 10) : 5432,
      username: userM?.[1],
      hasPassword: !!passM?.[1],
      database: dbnameM?.[1],
    };
  }

  // SQLite in-memory
  if (/^sqlite3?:\/\/:memory:$/i.test(trimmed) || trimmed === ':memory:') {
    return {
      backend: 'sqlite-memory',
      hasPassword: false,
      filePath: ':memory:',
    };
  }

  // SQLite on-disk
  if (
    /^sqlite3?:\/\//i.test(trimmed) ||
    /\.db$/i.test(trimmed) ||
    /\.sqlite3?$/i.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    const filePath = trimmed.replace(/^sqlite3?:\/\//i, '');
    return {
      backend: 'sqlite-file',
      hasPassword: false,
      filePath,
      miscFilePath: getMiscDbPath(filePath),
    };
  }

  return { backend: 'unknown', hasPassword: false };
}

function parseEngineMajorMinor(versionStr: string): { major: number; minor: number } | null {
  const m = versionStr.trim().match(/(\d+)\.(\d+)/);
  if (!m) return null;
  const major = parseInt(m[1], 10);
  const minor = parseInt(m[2], 10);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return null;
  return { major, minor };
}

function isVersionAtLeast(
  actual: { major: number; minor: number },
  minimum: { major: number; minor: number },
): boolean {
  if (actual.major !== minimum.major) {
    return actual.major > minimum.major;
  }
  return actual.minor >= minimum.minor;
}

function parseSchemaInteger(raw: number | string | null | undefined): {
  present: boolean;
  valid: boolean;
  value: number | null;
} {
  if (raw === undefined || raw === null || raw === '') {
    return { present: false, valid: false, value: null };
  }
  if (typeof raw === 'number') {
    if (Number.isInteger(raw) && raw >= 0) {
      return { present: true, valid: true, value: raw };
    }
    return { present: true, valid: false, value: null };
  }
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) {
    return { present: true, valid: false, value: null };
  }
  const parsed = parseInt(trimmed, 10);
  return { present: true, valid: Number.isSafeInteger(parsed), value: parsed };
}

// ---------------------------------------------------------------------------
// Built-in Read-Only SQLite Inspector (uses Node's built-in node:sqlite when available)
// ---------------------------------------------------------------------------

interface NodeSqliteStatement {
  all(): Record<string, unknown>[];
  get(): Record<string, unknown> | undefined;
}

interface NodeSqliteDatabase {
  prepare(sql: string): NodeSqliteStatement;
  exec(sql: string): void;
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (
    location: string,
    options?: { readOnly?: boolean; open?: boolean },
  ) => NodeSqliteDatabase;
}

function loadNodeSqlite(): NodeSqliteModule | null {
  try {
    const dynamicRequire = createRequire(__filename);
    const mod = dynamicRequire('node:sqlite') as NodeSqliteModule;
    if (mod && typeof mod.DatabaseSync === 'function') {
      return mod;
    }
    return null;
  } catch {
    return null;
  }
}

function classifyFsOrDbError(err: unknown): 'permission-denied' | 'connection-failure' {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  const msg = err instanceof Error ? err.message : String(err);
  if (
    code === 'EACCES' ||
    code === 'EPERM' ||
    /permission denied|access denied|insufficient privilege|not readable|SQLITE_PERM/i.test(msg)
  ) {
    return 'permission-denied';
  }
  return 'connection-failure';
}

function inspectSingleSqliteFileReadOnly(
  sqlite: NodeSqliteModule,
  filePath: string,
): {
  engineVersion: string | null;
  tables: string[];
  storeState: Record<string, string | null>;
} {
  // Verify read-only file access explicitly without requesting write permissions.
  fs.accessSync(filePath, fs.constants.R_OK);

  const db = new sqlite.DatabaseSync(filePath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON;');
    const versionRow = db.prepare('SELECT sqlite_version() AS version').get();
    const engineVersion =
      versionRow && typeof versionRow.version === 'string' ? versionRow.version : null;

    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC")
      .all();
    const tables = tableRows
      .map((r) => (typeof r.name === 'string' ? r.name.toLowerCase() : ''))
      .filter((n) => n.length > 0 && !n.startsWith('sqlite_'));

    const storeState: Record<string, string | null> = {};
    if (tables.includes('storestate')) {
      const stateRows = db
        .prepare('SELECT statename, state FROM storestate ORDER BY statename ASC')
        .all();
      for (const row of stateRows) {
        if (typeof row.statename === 'string') {
          storeState[row.statename.toLowerCase()] =
            row.state === null || row.state === undefined ? null : String(row.state);
        }
      }
    }

    return { engineVersion, tables, storeState };
  } finally {
    db.close();
  }
}

export async function defaultReadOnlySqliteProvider(
  target: SanitizedDbTarget,
): Promise<DbMetadataInspectionResult> {
  if (target.backend !== 'sqlite-file' || !target.filePath) {
    return {
      ok: false,
      errorType: 'driver-unavailable',
      errorMessage: `Built-in read-only inspector supports on-disk SQLite files; supply --metadata-file or a metadataProvider for backend "${target.backend}".`,
      readOnlyVerified: true,
    };
  }

  const resolvedMainPath = path.resolve(target.filePath);
  if (!fs.existsSync(resolvedMainPath)) {
    return {
      ok: false,
      errorType: 'connection-failure',
      errorMessage: `SQLite database file not found: ${target.filePath}`,
      readOnlyVerified: true,
    };
  }

  const sqlite = loadNodeSqlite();
  if (!sqlite) {
    return {
      ok: false,
      errorType: 'driver-unavailable',
      errorMessage:
        'Node built-in node:sqlite is unavailable in this runtime (requires Node >= 22.5). Supply --metadata-file to inspect offline.',
      readOnlyVerified: true,
    };
  }

  try {
    const mainInfo = inspectSingleSqliteFileReadOnly(sqlite, resolvedMainPath);
    const miscPath = target.miscFilePath
      ? path.resolve(target.miscFilePath)
      : getMiscDbPath(resolvedMainPath);

    let miscDatabaseExists = false;
    let miscSchemaVersion: string | null = null;
    let miscTables: string[] | undefined;

    if (fs.existsSync(miscPath)) {
      miscDatabaseExists = true;
      const miscInfo = inspectSingleSqliteFileReadOnly(sqlite, miscPath);
      miscTables = miscInfo.tables;
      if ('miscdatabaseschema' in miscInfo.storeState) {
        miscSchemaVersion = miscInfo.storeState['miscdatabaseschema'];
      }
    }

    return {
      ok: true,
      readOnlyVerified: true,
      metadata: {
        backend: 'sqlite-file',
        engineVersion: mainInfo.engineVersion ?? undefined,
        mainSchemaVersion:
          'databaseschema' in mainInfo.storeState ? mainInfo.storeState['databaseschema'] : null,
        miscSchemaVersion,
        miscDatabaseExists,
        mainTables: mainInfo.tables,
        miscTables,
        storeStateKeys: mainInfo.storeState,
        source: 'sqlite-readonly-inspection',
      },
    };
  } catch (err) {
    const errorType = classifyFsOrDbError(err);
    return {
      ok: false,
      errorType,
      errorMessage: `Read-only SQLite inspection failed: ${err instanceof Error ? err.message : String(err)}`,
      readOnlyVerified: true,
    };
  }
}

// ---------------------------------------------------------------------------
// Consistency & Ordering Checks
// ---------------------------------------------------------------------------

function auditMigrationHistoryOrdering(
  history: MigrationHistoryEntry[],
  backend: DbBackendType,
  findings: MigrationAuditFinding[],
): { hasInconsistency: boolean } {
  let hasInconsistency = false;
  const seen = new Set<string>();
  let lastMainTo: number | null = null;
  let lastMiscTo: number | null = null;
  let miscV1Index = -1;
  let mainV26Index = -1;

  for (let i = 0; i < history.length; i++) {
    const entry = history[i];
    const key = `${entry.track}:${entry.toVersion}`;

    if (seen.has(key)) {
      hasInconsistency = true;
      findings.push({
        id: `history-duplicate-${entry.track}-v${entry.toVersion}`,
        code: 'migration-history-duplicate',
        severity: 'error',
        certainty: 'confirmed',
        title: `Duplicate migration entry for ${entry.track} v${entry.toVersion}`,
        description: `Migration history contains duplicate application record for ${entry.track} schema version ${entry.toVersion}.`,
        migrationIds: [entry.migrationId ?? `${entry.track}-v${entry.toVersion}`],
        evidence: { index: i, entry },
      });
    }
    seen.add(key);

    if (entry.fromVersion !== undefined && entry.toVersion !== entry.fromVersion + 1) {
      hasInconsistency = true;
      findings.push({
        id: `history-step-gap-${entry.track}-v${entry.toVersion}`,
        code: 'migration-ordering-concern',
        severity: 'error',
        certainty: 'confirmed',
        title: `Non-sequential migration step (${entry.track}: ${entry.fromVersion} -> ${entry.toVersion})`,
        description: `Stellar Core applies schema migrations incrementally (+1 per step). Recorded step ${entry.fromVersion} -> ${entry.toVersion} indicates skipped or reversed migration history.`,
        migrationIds: [entry.migrationId ?? `${entry.track}-v${entry.toVersion}`],
        evidence: { index: i, fromVersion: entry.fromVersion, toVersion: entry.toVersion },
      });
    }

    if (entry.track === 'main') {
      if (entry.toVersion === FIRST_MAIN_VERSION_WITH_MISC && mainV26Index === -1) {
        mainV26Index = i;
      }
      if (lastMainTo !== null && entry.toVersion <= lastMainTo) {
        hasInconsistency = true;
        findings.push({
          id: `history-out-of-order-main-${i}`,
          code: 'migration-ordering-concern',
          severity: 'error',
          certainty: 'confirmed',
          title: `Out-of-order main DB migration history (v${entry.toVersion} after v${lastMainTo})`,
          description: `Main DB migration to version ${entry.toVersion} was recorded after version ${lastMainTo}.`,
          migrationIds: [entry.migrationId ?? `main-v${entry.toVersion}`],
          evidence: { index: i, previousVersion: lastMainTo, currentVersion: entry.toVersion },
        });
      } else if (lastMainTo !== null && entry.toVersion > lastMainTo + 1) {
        hasInconsistency = true;
        findings.push({
          id: `history-skipped-main-${i}`,
          code: 'migration-ordering-concern',
          severity: 'error',
          certainty: 'confirmed',
          title: `Skipped main DB migration step (v${lastMainTo} -> v${entry.toVersion})`,
          description: `Expected main DB version ${lastMainTo + 1} after v${lastMainTo}, but found v${entry.toVersion}.`,
          migrationIds: [entry.migrationId ?? `main-v${entry.toVersion}`],
          evidence: { index: i, previousVersion: lastMainTo, currentVersion: entry.toVersion },
        });
      }
      lastMainTo = entry.toVersion;
    } else if (entry.track === 'misc') {
      if (entry.toVersion === 1 && miscV1Index === -1) {
        miscV1Index = i;
      }
      if (backend !== 'sqlite-file' && backend !== 'unknown') {
        hasInconsistency = true;
        findings.push({
          id: `history-misc-wrong-backend-${i}`,
          code: 'backend-schema-mismatch',
          severity: 'error',
          certainty: 'confirmed',
          title: `Misc DB migration recorded on non-SQLite-file backend (${backend})`,
          description: `Stellar Core only uses a companion misc database on on-disk SQLite backends; finding misc-v${entry.toVersion} on "${backend}" indicates mismatched or cross-backend metadata.`,
          migrationIds: [entry.migrationId ?? `misc-v${entry.toVersion}`],
          evidence: { backend, entry },
        });
      }
      if (lastMiscTo !== null && entry.toVersion <= lastMiscTo) {
        hasInconsistency = true;
        findings.push({
          id: `history-out-of-order-misc-${i}`,
          code: 'migration-ordering-concern',
          severity: 'error',
          certainty: 'confirmed',
          title: `Out-of-order misc DB migration history (v${entry.toVersion} after v${lastMiscTo})`,
          description: `Misc DB migration to version ${entry.toVersion} was recorded after version ${lastMiscTo}.`,
          migrationIds: [entry.migrationId ?? `misc-v${entry.toVersion}`],
          evidence: { index: i, previousVersion: lastMiscTo, currentVersion: entry.toVersion },
        });
      }
      lastMiscTo = entry.toVersion;
    }
  }

  // On on-disk SQLite, Database::upgradeToCurrentSchema() MUST run misc-v1 BEFORE main-v26
  // because main-v26 drops kMiscTables from main DB after misc-v1 copies them.
  if (
    backend === 'sqlite-file' &&
    mainV26Index !== -1 &&
    miscV1Index !== -1 &&
    mainV26Index < miscV1Index
  ) {
    hasInconsistency = true;
    findings.push({
      id: 'history-main-v26-before-misc-v1',
      code: 'migration-ordering-concern',
      severity: 'critical',
      certainty: 'confirmed',
      title: 'main-v26 recorded before misc-v1 on on-disk SQLite',
      description:
        'In Stellar Core Database::upgradeToCurrentSchema(), misc-v1 must copy peers/ban/quoruminfo/scpquorums/scphistory/slotstate from main DB before main-v26 drops them from main DB.',
      migrationIds: ['misc-v1', 'main-v26'],
      evidence: { mainV26Index, miscV1Index },
    });
  }

  return { hasInconsistency };
}

function auditSchemaStateConsistency(
  metadata: DbSchemaMetadataSnapshot,
  backend: DbBackendType,
  mainVersion: number,
  miscVersion: number | null,
  findings: MigrationAuditFinding[],
): { hasBlockingInconsistency: boolean } {
  let hasBlockingInconsistency = false;
  const mainTables = new Set((metadata.mainTables ?? []).map((t) => t.toLowerCase()));
  const miscTables = new Set((metadata.miscTables ?? []).map((t) => t.toLowerCase()));
  const storeState = metadata.storeStateKeys ?? {};
  const storeStateKeysLower = new Set(Object.keys(storeState).map((k) => k.toLowerCase()));

  // main-v25 deletes 'dbbackend' from storestate
  if (mainVersion >= 25 && storeStateKeysLower.has('dbbackend')) {
    hasBlockingInconsistency = true;
    findings.push({
      id: 'inconsistent-v25-dbbackend',
      code: 'inconsistent-migration-metadata',
      severity: 'error',
      certainty: 'confirmed',
      title: "Deprecated 'dbbackend' key still present at main schema v25+",
      description: `Database reports main schema version ${mainVersion}, but storestate still contains 'dbbackend', which main-v25 deletes.`,
      migrationIds: ['main-v25'],
      versionReference: `main-v${mainVersion}`,
      evidence: { mainSchemaVersion: mainVersion, storeStateKey: 'dbbackend' },
    });
  }

  // main-v26 drops publishqueue
  if (mainVersion >= 26 && mainTables.has('publishqueue')) {
    hasBlockingInconsistency = true;
    findings.push({
      id: 'inconsistent-v26-publishqueue',
      code: 'inconsistent-migration-metadata',
      severity: 'error',
      certainty: 'confirmed',
      title: "Deprecated 'publishqueue' table still present at main schema v26+",
      description: `Database reports main schema version ${mainVersion}, but 'publishqueue' still exists in main DB despite main-v26 dropping it.`,
      migrationIds: ['main-v26'],
      versionReference: `main-v${mainVersion}`,
      evidence: { mainSchemaVersion: mainVersion, unexpectedTable: 'publishqueue' },
    });
  }

  // On on-disk SQLite at main >= 26, misc DB must exist and migrated misc tables must be dropped from main
  if (backend === 'sqlite-file' && mainVersion >= FIRST_MAIN_VERSION_WITH_MISC) {
    if (metadata.miscDatabaseExists === false) {
      hasBlockingInconsistency = true;
      findings.push({
        id: 'missing-sqlite-misc-db',
        code: 'inconsistent-migration-metadata',
        severity: 'critical',
        certainty: 'confirmed',
        title: 'Companion SQLite misc database missing for main schema v26+',
        description: `On-disk SQLite database reports main schema version ${mainVersion} (>= ${FIRST_MAIN_VERSION_WITH_MISC}), which requires a companion -misc.db database, but no misc database was found.`,
        migrationIds: ['misc-v1', 'main-v26'],
        versionReference: `main-v${mainVersion}`,
        evidence: { backend, mainSchemaVersion: mainVersion, miscDatabaseExists: false },
      });
    } else if (miscVersion !== null && miscVersion < 1) {
      hasBlockingInconsistency = true;
      findings.push({
        id: 'inconsistent-sqlite-misc-version-zero',
        code: 'inconsistent-migration-metadata',
        severity: 'critical',
        certainty: 'confirmed',
        title: 'Companion SQLite misc database uninitialized for main schema v26+',
        description: `Main schema is v${mainVersion}, which assumes misc-v1 already ran, but misc schema version is ${miscVersion}.`,
        migrationIds: ['misc-v1', 'main-v26'],
        versionReference: `main-v${mainVersion} / misc-v${miscVersion}`,
        evidence: { mainSchemaVersion: mainVersion, miscSchemaVersion: miscVersion },
      });
    }

    const leftoverMiscTables = STELLAR_CORE_MISC_TABLES.filter((t) => mainTables.has(t));
    if (leftoverMiscTables.length > 0) {
      hasBlockingInconsistency = true;
      findings.push({
        id: 'inconsistent-v26-leftover-misc-tables',
        code: 'inconsistent-migration-metadata',
        severity: 'error',
        certainty: 'confirmed',
        title: 'Migrated misc tables still present in SQLite main DB at schema v26+',
        description: `Main DB reports schema v${mainVersion} on sqlite-file, but still contains tables that main-v26 drops after misc-v1 migration: ${leftoverMiscTables.join(', ')}.`,
        migrationIds: ['misc-v1', 'main-v26'],
        versionReference: `main-v${mainVersion}`,
        evidence: { leftoverMiscTables },
      });
    }
  }

  // Non-sqlite-file backends should never report a misc schema version
  if (
    (backend === 'postgresql' || backend === 'sqlite-memory') &&
    metadata.miscSchemaVersion !== undefined &&
    metadata.miscSchemaVersion !== null
  ) {
    findings.push({
      id: 'unexpected-misc-schema-on-single-db-backend',
      code: 'backend-schema-mismatch',
      severity: 'warning',
      certainty: 'confirmed',
      title: `Unexpected misc schema metadata on ${backend} backend`,
      description: `Backend "${backend}" uses a single database (canUseMiscDB() is false in Stellar Core). Schema versions and layouts are not interchangeable across backends.`,
      migrationIds: ['misc-v1'],
      evidence: { backend, miscSchemaVersion: metadata.miscSchemaVersion },
    });
  }

  // main-v28 drops ledgerheaders and removes storestate.lastclosedledger
  if (mainVersion >= 28) {
    if (mainTables.has('ledgerheaders')) {
      hasBlockingInconsistency = true;
      findings.push({
        id: 'inconsistent-v28-ledgerheaders',
        code: 'inconsistent-migration-metadata',
        severity: 'error',
        certainty: 'confirmed',
        title: "Deprecated 'ledgerheaders' table still present at main schema v28+",
        description: `Main DB reports schema v${mainVersion}, but 'ledgerheaders' still exists despite main-v28 migrating it into storestate ('lastclosedledgerheader') and dropping the table.`,
        migrationIds: ['main-v28'],
        versionReference: `main-v${mainVersion}`,
        evidence: { mainSchemaVersion: mainVersion, unexpectedTable: 'ledgerheaders' },
      });
    }
    if (storeStateKeysLower.has('lastclosedledger')) {
      hasBlockingInconsistency = true;
      findings.push({
        id: 'inconsistent-v28-lastclosedledger',
        code: 'inconsistent-migration-metadata',
        severity: 'error',
        certainty: 'confirmed',
        title: "Legacy 'lastclosedledger' storestate key still present at main schema v28+",
        description: `Main DB reports schema v${mainVersion}, but storestate still contains 'lastclosedledger', which main-v28 replaces with 'lastclosedledgerheader'.`,
        migrationIds: ['main-v28'],
        versionReference: `main-v${mainVersion}`,
        evidence: { mainSchemaVersion: mainVersion, storeStateKey: 'lastclosedledger' },
      });
    }
  }

  // main-v29 / misc-v3 drops bannedaccounts
  if (backend !== 'sqlite-file' && mainVersion >= 29 && mainTables.has('bannedaccounts')) {
    hasBlockingInconsistency = true;
    findings.push({
      id: 'inconsistent-v29-bannedaccounts',
      code: 'inconsistent-migration-metadata',
      severity: 'error',
      certainty: 'confirmed',
      title: "Deprecated 'bannedaccounts' table still present at main schema v29+",
      description: `Main DB reports schema v${mainVersion} on ${backend}, but 'bannedaccounts' still exists despite main-v29 dropping it.`,
      migrationIds: ['main-v29'],
      versionReference: `main-v${mainVersion}`,
      evidence: { mainSchemaVersion: mainVersion, unexpectedTable: 'bannedaccounts' },
    });
  }
  if (
    backend === 'sqlite-file' &&
    miscVersion !== null &&
    miscVersion >= 3 &&
    miscTables.has('bannedaccounts')
  ) {
    hasBlockingInconsistency = true;
    findings.push({
      id: 'inconsistent-misc-v3-bannedaccounts',
      code: 'inconsistent-migration-metadata',
      severity: 'error',
      certainty: 'confirmed',
      title: "Deprecated 'bannedaccounts' table still present in misc DB at misc schema v3+",
      description: `Misc DB reports schema v${miscVersion}, but 'bannedaccounts' still exists despite misc-v3 dropping it.`,
      migrationIds: ['misc-v3'],
      versionReference: `misc-v${miscVersion}`,
      evidence: { miscSchemaVersion: miscVersion, unexpectedTable: 'bannedaccounts' },
    });
  }

  return { hasBlockingInconsistency };
}

// ---------------------------------------------------------------------------
// Public Audit Entrypoint
// ---------------------------------------------------------------------------

export async function auditStellarCoreDbMigrationCompatibility(
  options: DbMigrationAuditOptions,
): Promise<DbMigrationAuditReport> {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const findings: MigrationAuditFinding[] = [];
  const pendingMigrations: PendingMigrationStep[] = [];

  // 1. Resolve target Stellar Core software version
  let requestedVersion: string | null = options.targetVersion?.trim() || null;
  let versionSource: 'explicit' | 'core-info' | 'missing' = requestedVersion
    ? 'explicit'
    : 'missing';

  if (!requestedVersion && options.coreInfo) {
    const detected = extractVersionFromCoreInfo(options.coreInfo);
    if (detected) {
      requestedVersion = detected;
      versionSource = 'core-info';
    }
  } else if (!requestedVersion && options.coreInfoFile) {
    try {
      const content = fs.readFileSync(options.coreInfoFile, 'utf8');
      const parsed = JSON.parse(content) as Record<string, unknown>;
      const detected = extractVersionFromCoreInfo(parsed);
      if (detected) {
        requestedVersion = detected;
        versionSource = 'core-info';
      } else {
        findings.push({
          id: 'core-info-missing-version',
          code: 'missing-target-version',
          severity: 'warning',
          certainty: 'inconclusive',
          title: 'Could not detect Stellar Core version from core info file',
          description: `File "${options.coreInfoFile}" did not contain an info.build or version field.`,
          evidence: { coreInfoFile: options.coreInfoFile },
        });
      }
    } catch (err) {
      findings.push({
        id: 'core-info-read-error',
        code: 'missing-target-version',
        severity: 'error',
        certainty: 'inconclusive',
        title: 'Unable to read Stellar Core info file',
        description: `Failed to read/parse "${options.coreInfoFile}": ${err instanceof Error ? err.message : String(err)}`,
        evidence: { coreInfoFile: options.coreInfoFile },
      });
    }
  }

  let normalizedVersion: string | null = null;
  let releaseProfile: StellarCoreReleaseSchemaProfile | undefined;

  if (!requestedVersion) {
    findings.push({
      id: 'missing-target-version',
      code: 'missing-target-version',
      severity: 'warning',
      certainty: 'inconclusive',
      title: 'Target Stellar Core software version not provided',
      description:
        'Supply --target-version (e.g. v26.0.0) or --core-info-file so schema compatibility can be evaluated against an authoritative release profile.',
    });
  } else {
    const parsedVer = parseStellarCoreVersion(requestedVersion);
    if (!parsedVer) {
      findings.push({
        id: 'invalid-target-version',
        code: 'unsupported-software-version',
        severity: 'error',
        certainty: 'unsupported',
        title: `Unrecognized Stellar Core version format: "${requestedVersion}"`,
        description:
          'Unable to parse a semantic release version from the supplied target version string.',
        versionReference: requestedVersion,
      });
    } else {
      normalizedVersion = parsedVer.normalized;
      releaseProfile = RELEASE_BY_LINE.get(parsedVer.releaseLine);
      if (!releaseProfile) {
        findings.push({
          id: 'unsupported-software-version',
          code: 'unsupported-software-version',
          severity: 'warning',
          certainty: 'unsupported',
          title: `Unsupported Stellar Core release version: ${normalizedVersion}`,
          description: `Release ${normalizedVersion} is outside the authoritative catalog (${STELLAR_CORE_RELEASE_PROFILES.map((p) => `${p.releaseLine}.x`).join(', ')}). Compatibility cannot be confirmed without verified Database.h schema definitions.`,
          versionReference: normalizedVersion,
          evidence: {
            supportedReleaseLines: STELLAR_CORE_RELEASE_PROFILES.map((p) => p.releaseLine),
          },
        });
      } else if (parsedVer.normalized !== releaseProfile.canonicalVersion) {
        findings.push({
          id: 'release-line-mapping',
          code: 'release-line-mapping',
          severity: 'info',
          certainty: 'confirmed',
          title: `Mapped ${normalizedVersion} to ${releaseProfile.releaseLine}.x schema profile`,
          description: `Evaluated ${normalizedVersion} using the authoritative ${releaseProfile.canonicalVersion} schema profile (${releaseProfile.sourceReference}).`,
          versionReference: `${normalizedVersion} -> ${releaseProfile.canonicalVersion}`,
        });
      }
    }
  }

  // 2. Resolve database target (configFile / connectionString) without leaking passwords
  let sanitizedTarget: SanitizedDbTarget | undefined;
  let rawConnectionString = options.connectionString;

  if (!rawConnectionString && options.configFile) {
    try {
      const cfgContent = fs.readFileSync(options.configFile, 'utf8');
      const kv = parseKvConfig(cfgContent);
      rawConnectionString = kv.get('DATABASE');
      if (!rawConnectionString) {
        findings.push({
          id: 'config-missing-database',
          code: 'missing-database-config',
          severity: 'warning',
          certainty: 'inconclusive',
          title: 'DATABASE key not found in Stellar Core configuration file',
          description: `Configuration file "${options.configFile}" does not define a DATABASE entry.`,
          evidence: { configFile: options.configFile },
        });
      }
    } catch (err) {
      findings.push({
        id: 'config-read-error',
        code: 'connection-failure',
        severity: 'error',
        certainty: 'inconclusive',
        title: 'Unable to read Stellar Core configuration file',
        description: `Failed to read "${options.configFile}": ${err instanceof Error ? err.message : String(err)}`,
        evidence: { configFile: options.configFile },
      });
    }
  }

  if (rawConnectionString) {
    sanitizedTarget = parseSanitizedDbTarget(rawConnectionString);
  }

  // 3. Acquire database schema metadata (read-only)
  let metadata: DbSchemaMetadataSnapshot | undefined = options.metadata;
  let metadataSource = metadata?.source ?? 'inline-metadata';
  let metadataLoadFailed = false;

  if (!metadata && options.metadataFile) {
    try {
      const content = fs.readFileSync(options.metadataFile, 'utf8');
      metadata = JSON.parse(content) as DbSchemaMetadataSnapshot;
      metadataSource = metadata.source ?? `metadata-file:${path.basename(options.metadataFile)}`;
    } catch (err) {
      metadataLoadFailed = true;
      const errType = classifyFsOrDbError(err);
      findings.push({
        id: 'metadata-file-error',
        code: errType === 'permission-denied' ? 'incomplete-permissions' : 'metadata-read-error',
        severity: 'error',
        certainty: 'inconclusive',
        title: 'Unable to read database metadata snapshot file',
        description: `Failed to read/parse "${options.metadataFile}": ${err instanceof Error ? err.message : String(err)}`,
        evidence: { metadataFile: options.metadataFile },
      });
    }
  }

  if (!metadata && !metadataLoadFailed && sanitizedTarget) {
    const provider = options.metadataProvider ?? defaultReadOnlySqliteProvider;
    const inspection = await provider(sanitizedTarget, { readOnly: true });
    if (!inspection.ok || !inspection.metadata) {
      metadataLoadFailed = true;
      const codeMap: Record<NonNullable<DbMetadataInspectionResult['errorType']>, string> = {
        'connection-failure': 'database-connection-failure',
        'permission-denied': 'incomplete-database-permissions',
        'driver-unavailable': 'backend-inspection-unavailable',
        'invalid-data': 'invalid-migration-metadata',
      };
      const errType = inspection.errorType ?? 'connection-failure';
      findings.push({
        id: `inspection-${errType}`,
        code: codeMap[errType],
        severity: errType === 'driver-unavailable' ? 'warning' : 'error',
        certainty: errType === 'driver-unavailable' ? 'unsupported' : 'inconclusive',
        title:
          errType === 'permission-denied'
            ? 'Incomplete database permissions for read-only schema inspection'
            : errType === 'connection-failure'
              ? 'Database connection failed during read-only inspection'
              : 'Database metadata inspection unavailable',
        description:
          inspection.errorMessage ??
          'Unable to collect schema metadata from the configured database target.',
        evidence: {
          backend: sanitizedTarget.backend,
          readOnlyVerified: inspection.readOnlyVerified,
          errorType: errType,
        },
      });
    } else {
      metadata = inspection.metadata;
      metadataSource = inspection.metadata.source ?? 'live-readonly-inspection';
    }
  } else if (!metadata && !metadataLoadFailed && !sanitizedTarget) {
    metadataSource = 'none';
    findings.push({
      id: 'missing-metadata-source',
      code: 'missing-migration-metadata',
      severity: 'warning',
      certainty: 'inconclusive',
      title: 'No database connection or metadata snapshot supplied',
      description:
        'Provide --metadata-file, --metadata, --config-file, or --connection-string to inspect schema state.',
    });
  }

  // Determine effective backend
  const backend: DbBackendType =
    options.backend ?? metadata?.backend ?? sanitizedTarget?.backend ?? 'unknown';

  if (backend === 'unknown') {
    findings.push({
      id: 'unknown-database-backend',
      code: 'unsupported-database-backend',
      severity: 'warning',
      certainty: 'unsupported',
      title: 'Database backend could not be determined',
      description:
        'Specify a recognized backend (postgresql, sqlite-file, or sqlite-memory). Schema compatibility and misc DB rules differ across backends and cannot be assumed interchangeable.',
    });
  } else if (
    sanitizedTarget &&
    metadata?.backend &&
    sanitizedTarget.backend !== 'unknown' &&
    sanitizedTarget.backend !== metadata.backend
  ) {
    findings.push({
      id: 'backend-config-vs-metadata-mismatch',
      code: 'backend-schema-mismatch',
      severity: 'error',
      certainty: 'confirmed',
      title: `Database backend mismatch: config specifies "${sanitizedTarget.backend}" but metadata is "${metadata.backend}"`,
      description:
        'Stellar Core schema layouts and migration paths are backend-specific (for example, on-disk SQLite splits misc tables at v26+ while PostgreSQL does not). Do not reuse schema metadata across different backends.',
      evidence: { configBackend: sanitizedTarget.backend, metadataBackend: metadata.backend },
    });
  }

  // 4. Parse detected schema versions
  const parsedMain = parseSchemaInteger(metadata?.mainSchemaVersion);
  const parsedMisc = parseSchemaInteger(metadata?.miscSchemaVersion);

  const detectedMainVersion = parsedMain.valid ? parsedMain.value : null;
  const detectedMiscVersion = parsedMisc.valid ? parsedMisc.value : null;

  if (metadata && !parsedMain.present) {
    findings.push({
      id: 'missing-main-schema-version',
      code: 'missing-migration-metadata',
      severity: 'warning',
      certainty: 'inconclusive',
      title: "Missing main database schema version ('databaseschema')",
      description:
        "No 'databaseschema' entry was found in storestate. Compatibility cannot be evaluated without an authoritative recorded schema version.",
      evidence: { metadataSource },
    });
  } else if (metadata && parsedMain.present && !parsedMain.valid) {
    findings.push({
      id: 'invalid-main-schema-version',
      code: 'inconsistent-migration-metadata',
      severity: 'error',
      certainty: 'confirmed',
      title: `Invalid main database schema version: "${String(metadata.mainSchemaVersion)}"`,
      description:
        "Recorded 'databaseschema' value is not a valid non-negative integer; schema metadata appears corrupted.",
      evidence: { rawMainSchemaVersion: metadata.mainSchemaVersion },
    });
  }

  if (metadata && parsedMisc.present && !parsedMisc.valid) {
    findings.push({
      id: 'invalid-misc-schema-version',
      code: 'inconsistent-migration-metadata',
      severity: 'error',
      certainty: 'confirmed',
      title: `Invalid misc database schema version: "${String(metadata.miscSchemaVersion)}"`,
      description:
        "Recorded 'miscdatabaseschema' value is not a valid non-negative integer; misc schema metadata appears corrupted.",
      evidence: { rawMiscSchemaVersion: metadata.miscSchemaVersion },
    });
  }

  // 5. Evaluate backend engine version minimums (from Database.cpp)
  let engineIncompatible = false;
  const engineVersion = metadata?.engineVersion ?? null;
  if (engineVersion && (backend === 'sqlite-file' || backend === 'sqlite-memory')) {
    const parsedEngine = parseEngineMajorMinor(engineVersion);
    if (parsedEngine && !isVersionAtLeast(parsedEngine, MIN_SQLITE_ENGINE)) {
      engineIncompatible = true;
      findings.push({
        id: 'sqlite-engine-too-old',
        code: 'unsupported-backend-engine-version',
        severity: 'critical',
        certainty: 'confirmed',
        title: `SQLite version ${engineVersion} is below minimum required ${MIN_SQLITE_ENGINE.label}`,
        description: `Stellar Core requires SQLite >= ${MIN_SQLITE_ENGINE.label} (MIN_SQLITE_VERSION in Database.cpp).`,
        versionReference: `sqlite-${engineVersion}`,
        evidence: {
          detectedEngineVersion: engineVersion,
          requiredMinVersion: MIN_SQLITE_ENGINE.label,
        },
      });
    }
  } else if (engineVersion && backend === 'postgresql') {
    const parsedEngine = parseEngineMajorMinor(engineVersion);
    if (parsedEngine && !isVersionAtLeast(parsedEngine, MIN_POSTGRESQL_ENGINE)) {
      engineIncompatible = true;
      findings.push({
        id: 'postgres-engine-too-old',
        code: 'unsupported-backend-engine-version',
        severity: 'critical',
        certainty: 'confirmed',
        title: `PostgreSQL version ${engineVersion} is below minimum required ${MIN_POSTGRESQL_ENGINE.label}`,
        description: `Stellar Core requires PostgreSQL >= ${MIN_POSTGRESQL_ENGINE.label} (MIN_POSTGRESQL_VERSION in Database.cpp).`,
        versionReference: `postgresql-${engineVersion}`,
        evidence: {
          detectedEngineVersion: engineVersion,
          requiredMinVersion: MIN_POSTGRESQL_ENGINE.label,
        },
      });
    }
  }

  // 6. Structural consistency & migration history ordering audits
  let hasBlockingInconsistency = false;
  if (metadata && detectedMainVersion !== null) {
    const consistency = auditSchemaStateConsistency(
      metadata,
      backend,
      detectedMainVersion,
      detectedMiscVersion,
      findings,
    );
    if (consistency.hasBlockingInconsistency) {
      hasBlockingInconsistency = true;
    }
  }

  if (metadata?.migrationHistory && metadata.migrationHistory.length > 0) {
    const historyCheck = auditMigrationHistoryOrdering(
      metadata.migrationHistory,
      backend,
      findings,
    );
    if (historyCheck.hasInconsistency) {
      hasBlockingInconsistency = true;
    }
  }

  // 7. Determine misc DB expectation for target release + backend
  const miscDatabaseExpected = backend === 'sqlite-file' && !!releaseProfile?.supportsMiscDb;

  // 8. Core compatibility comparison
  let status: MigrationCompatibilityStatus = 'inconclusive';

  const hasBackendMismatch = findings.some((f) => f.id === 'backend-config-vs-metadata-mismatch');
  const hasInvalidSchemaValue =
    (parsedMain.present && !parsedMain.valid) || (parsedMisc.present && !parsedMisc.valid);

  if (
    engineIncompatible ||
    hasBlockingInconsistency ||
    hasBackendMismatch ||
    hasInvalidSchemaValue
  ) {
    status = 'incompatible';
  }

  const canEvaluateRelease =
    !!releaseProfile &&
    detectedMainVersion !== null &&
    backend !== 'unknown' &&
    !metadataLoadFailed;

  if (canEvaluateRelease && releaseProfile) {
    let confirmedIncompatible = status === 'incompatible';
    let needsInconclusive = false;

    // 8a. Main schema range check against MIN_SCHEMA_VERSION .. SCHEMA_VERSION
    if (detectedMainVersion < releaseProfile.minMainSchema) {
      confirmedIncompatible = true;
      const intermediateHint =
        detectedMainVersion >= 21 && releaseProfile.minMainSchema === 25
          ? ' Upgrade through Stellar Core v25.0.0 first to reach schema v25, or re-initialize via stellar-core new-db.'
          : ' Direct in-place upgrade is not supported; re-initialize via stellar-core new-db or upgrade through an intermediate release.';
      findings.push({
        id: 'main-schema-too-old',
        code: 'incompatible-schema-too-old',
        severity: 'critical',
        certainty: 'confirmed',
        title: `Main DB schema v${detectedMainVersion} is older than ${releaseProfile.canonicalVersion} minimum (v${releaseProfile.minMainSchema})`,
        description: `Stellar Core ${releaseProfile.canonicalVersion} rejects DB schema versions older than MIN_SCHEMA_VERSION=${releaseProfile.minMainSchema}.${intermediateHint}`,
        migrationIds: STELLAR_CORE_MAIN_MIGRATIONS.filter(
          (m) =>
            m.toVersion > detectedMainVersion && m.toVersion <= releaseProfile.targetMainSchema,
        ).map((m) => m.id),
        versionReference: `main-v${detectedMainVersion} < min-v${releaseProfile.minMainSchema} (${releaseProfile.canonicalVersion})`,
        evidence: {
          detectedMainSchemaVersion: detectedMainVersion,
          minSupportedMainSchema: releaseProfile.minMainSchema,
          targetMainSchema: releaseProfile.targetMainSchema,
        },
      });
    } else if (detectedMainVersion > releaseProfile.targetMainSchema) {
      confirmedIncompatible = true;
      const newerMigrations = STELLAR_CORE_MAIN_MIGRATIONS.filter(
        (m) => m.toVersion > releaseProfile.targetMainSchema && m.toVersion <= detectedMainVersion,
      );
      const irreversibleIds = newerMigrations.filter((m) => m.irreversible).map((m) => m.id);
      findings.push({
        id: 'main-schema-too-new',
        code: 'incompatible-schema-downgrade',
        severity: 'critical',
        certainty: 'confirmed',
        title: `Main DB schema v${detectedMainVersion} is newer than ${releaseProfile.canonicalVersion} application schema (v${releaseProfile.targetMainSchema})`,
        description: `Downgrading to ${releaseProfile.canonicalVersion} is unsupported: Stellar Core refuses schemas newer than SCHEMA_VERSION=${releaseProfile.targetMainSchema}.${irreversibleIds.length > 0 ? ` Irreversible forward migrations already applied: ${irreversibleIds.join(', ')}.` : ''}`,
        migrationIds: newerMigrations.map((m) => m.id),
        versionReference: `main-v${detectedMainVersion} > target-v${releaseProfile.targetMainSchema} (${releaseProfile.canonicalVersion})`,
        evidence: {
          detectedMainSchemaVersion: detectedMainVersion,
          targetMainSchema: releaseProfile.targetMainSchema,
          irreversibleMigrations: irreversibleIds,
        },
      });
    }

    // 8b. Companion SQLite misc DB check (when backend === 'sqlite-file' && releaseProfile.supportsMiscDb)
    let effectiveMiscStart: number | null = null;
    const targetMisc = releaseProfile.targetMiscSchema ?? 0;

    if (miscDatabaseExpected) {
      if (detectedMainVersion >= FIRST_MAIN_VERSION_WITH_MISC) {
        // Stellar Core expects misc DB to already exist and have miscdatabaseschema
        if (detectedMiscVersion === null) {
          if (metadata?.miscDatabaseExists !== false) {
            needsInconclusive = true;
            findings.push({
              id: 'missing-misc-schema-version',
              code: 'missing-migration-metadata',
              severity: 'warning',
              certainty: 'inconclusive',
              title: "Missing misc database schema version ('miscdatabaseschema')",
              description: `Main DB is at schema v${detectedMainVersion} on sqlite-file, so a companion misc database version is required to verify compatibility with ${releaseProfile.canonicalVersion}.`,
              migrationIds: ['misc-v1'],
              versionReference: `main-v${detectedMainVersion} (${releaseProfile.canonicalVersion})`,
            });
          }
        } else if (detectedMiscVersion > targetMisc) {
          confirmedIncompatible = true;
          const newerMisc = STELLAR_CORE_MISC_MIGRATIONS.filter(
            (m) => m.toVersion > targetMisc && m.toVersion <= detectedMiscVersion,
          );
          findings.push({
            id: 'misc-schema-too-new',
            code: 'incompatible-schema-downgrade',
            severity: 'critical',
            certainty: 'confirmed',
            title: `Misc DB schema v${detectedMiscVersion} is newer than ${releaseProfile.canonicalVersion} application misc schema (v${targetMisc})`,
            description: `Downgrading companion SQLite misc DB from v${detectedMiscVersion} to v${targetMisc} is not supported.`,
            migrationIds: newerMisc.map((m) => m.id),
            versionReference: `misc-v${detectedMiscVersion} > target-misc-v${targetMisc}`,
            evidence: {
              detectedMiscSchemaVersion: detectedMiscVersion,
              targetMiscSchema: targetMisc,
            },
          });
        } else {
          effectiveMiscStart = detectedMiscVersion;
        }
      } else {
        // Main schema < 26 (e.g., v25 upgrading to v26+): Database::upgradeToCurrentSchema() starts miscVers at 0
        // and creates/populates misc DB starting with misc-v1 before upgrading main DB to v26+.
        effectiveMiscStart = detectedMiscVersion ?? 0;
        if (effectiveMiscStart > targetMisc) {
          confirmedIncompatible = true;
          findings.push({
            id: 'misc-schema-too-new',
            code: 'incompatible-schema-downgrade',
            severity: 'critical',
            certainty: 'confirmed',
            title: `Misc DB schema v${effectiveMiscStart} is newer than ${releaseProfile.canonicalVersion} application misc schema (v${targetMisc})`,
            description: `Companion SQLite misc DB schema v${effectiveMiscStart} exceeds target release misc schema v${targetMisc}.`,
            versionReference: `misc-v${effectiveMiscStart} > target-misc-v${targetMisc}`,
          });
        }
      }
    }

    // 8c. Compute ordered pending migrations (misc DB FIRST, then main DB — matching Database::upgradeToCurrentSchema)
    if (!confirmedIncompatible && !needsInconclusive) {
      let orderCounter = 1;

      if (miscDatabaseExpected && effectiveMiscStart !== null && effectiveMiscStart < targetMisc) {
        for (let v = effectiveMiscStart + 1; v <= targetMisc; v++) {
          const def = STELLAR_CORE_MISC_MIGRATIONS.find((m) => m.toVersion === v);
          if (def) {
            pendingMigrations.push({
              executionOrder: orderCounter++,
              id: def.id,
              track: 'misc',
              fromVersion: def.fromVersion,
              toVersion: def.toVersion,
              introducedIn: def.introducedIn,
              appliesToBackend: def.backends.includes(backend),
              irreversible: def.irreversible,
              summary: def.summary,
              affectedObjects: def.affectedObjects,
            });
          }
        }
      }

      if (detectedMainVersion < releaseProfile.targetMainSchema) {
        for (let v = detectedMainVersion + 1; v <= releaseProfile.targetMainSchema; v++) {
          const def = STELLAR_CORE_MAIN_MIGRATIONS.find((m) => m.toVersion === v);
          if (def) {
            pendingMigrations.push({
              executionOrder: orderCounter++,
              id: def.id,
              track: 'main',
              fromVersion: def.fromVersion,
              toVersion: def.toVersion,
              introducedIn: def.introducedIn,
              appliesToBackend: def.backends.includes(backend),
              irreversible: def.irreversible,
              summary: def.summary,
              affectedObjects: def.affectedObjects,
            });
          }
        }
      }

      if (pendingMigrations.length > 0) {
        status = 'pending-migration';
        const irreversiblePending = pendingMigrations.filter((m) => m.irreversible);
        findings.push({
          id: 'pending-migrations-required',
          code: 'pending-migrations',
          severity: 'warning',
          certainty: 'confirmed',
          title: `${pendingMigrations.length} pending database migration${pendingMigrations.length === 1 ? '' : 's'} required for ${releaseProfile.canonicalVersion}`,
          description: `Starting Stellar Core ${releaseProfile.canonicalVersion} on this ${backend} database will execute ${pendingMigrations.map((m) => m.id).join(' -> ')} in order.${irreversiblePending.length > 0 ? ` Note: ${irreversiblePending.map((m) => m.id).join(', ')} are irreversible (back up before upgrading).` : ''}`,
          migrationIds: pendingMigrations.map((m) => m.id),
          versionReference: `main-v${detectedMainVersion} -> main-v${releaseProfile.targetMainSchema}${miscDatabaseExpected ? ` (misc-v${effectiveMiscStart ?? 0} -> misc-v${targetMisc})` : ''}`,
          evidence: {
            backend,
            orderedMigrationIds: pendingMigrations.map((m) => m.id),
            irreversibleMigrationIds: irreversiblePending.map((m) => m.id),
          },
        });
      } else {
        status = 'compatible';
        findings.push({
          id: 'schema-compatible',
          code: 'schema-compatible',
          severity: 'info',
          certainty: 'confirmed',
          title: `Database schema is compatible with Stellar Core ${releaseProfile.canonicalVersion}`,
          description: `Detected ${backend} main schema v${detectedMainVersion}${miscDatabaseExpected && effectiveMiscStart !== null ? ` and misc schema v${effectiveMiscStart}` : ''} match ${releaseProfile.canonicalVersion} with no pending migrations.`,
          versionReference: `main-v${detectedMainVersion} (${releaseProfile.canonicalVersion})`,
          evidence: {
            backend,
            detectedMainSchemaVersion: detectedMainVersion,
            detectedMiscSchemaVersion: effectiveMiscStart,
          },
        });
      }
    } else if (confirmedIncompatible) {
      status = 'incompatible';
    } else {
      status = 'inconclusive';
    }
  }

  return {
    generatedAt,
    readOnly: true,
    status,
    targetSoftware: {
      requestedVersion,
      normalizedVersion,
      versionSource,
      supported: !!releaseProfile,
      releaseProfile,
    },
    database: {
      backend,
      target: sanitizedTarget,
      engineVersion,
      detectedMainSchemaVersion: detectedMainVersion,
      detectedMiscSchemaVersion: detectedMiscVersion,
      miscDatabaseExpected,
      miscDatabaseExists: metadata?.miscDatabaseExists ?? null,
      metadataSource,
    },
    pendingMigrations,
    findings,
    summary: {
      status,
      pendingMigrationCount: pendingMigrations.length,
      confirmedFindingCount: findings.filter((f) => f.certainty === 'confirmed').length,
      inconclusiveFindingCount: findings.filter((f) => f.certainty === 'inconclusive').length,
      unsupportedFindingCount: findings.filter((f) => f.certainty === 'unsupported').length,
      errorCount: findings.filter((f) => f.severity === 'error' || f.severity === 'critical')
        .length,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
    },
    scope: {
      readOnly: true,
      description:
        'Read-only schema compatibility audit based on authoritative stellar/stellar-core Database.h and Database.cpp migration definitions. Performs no schema migrations, data modifications, or rollbacks, and never outputs database credentials.',
      limitations: [
        'Covers official Stellar Core release lines v23.x through v30.x (main schema v21–v29, SQLite misc schema v0–v3).',
        'Patch/minor releases within a major line are evaluated using their major release schema profile unless otherwise specified.',
        'Direct live inspection is built-in for on-disk SQLite files on Node >= 22.5 (read-only mode); PostgreSQL databases are inspected via metadata snapshots (--metadata-file) or a custom read-only metadataProvider.',
        'Static/metadata compatibility checks do not substitute for full database backups and staging upgrade rehearsals.',
      ],
    },
  };
}
