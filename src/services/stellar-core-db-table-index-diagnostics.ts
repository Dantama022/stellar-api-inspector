/**
 * Stellar Core Database Table and Index Health Diagnostics
 *
 * ISSUE-300: Add Stellar Core Database Table and Index Health Diagnostics
 *
 * Inspects health and performance characteristics of the database used by a
 * Stellar Core instance. Operates exclusively on externally supplied schema
 * snapshots or metadata exports; it never connects to a live database, never
 * executes DDL or DML, and never performs vacuum, repair, or migration
 * operations.
 *
 * Safety contract:
 * - All inputs are caller-supplied; no live database connections are opened.
 * - No schema changes, data modifications, or destructive operations of any kind.
 * - Credential values are never accepted or stored.
 */

// ---------------------------------------------------------------------------
// Schema reference — known Stellar Core table and index names by version range
// ---------------------------------------------------------------------------

/**
 * A minimal schema reference entry for one Stellar Core version.
 * "tables" and "indexes" are sets of expected object names.  The service
 * uses these only to flag *unexpected* additions or *missing* objects; it
 * deliberately refrains from assuming identical internals across versions or
 * database backends.
 */
export interface SchemaReference {
  /** Semver range string this reference applies to, e.g. "19.x". */
  versionLabel: string;
  /** Expected table names. */
  tables: string[];
  /** Expected index names. */
  indexes: string[];
}

/** Built-in references for the two most common active release lines. */
export const BUILTIN_SCHEMA_REFERENCES: SchemaReference[] = [
  {
    versionLabel: '19.x',
    tables: [
      'accounts',
      'accountdata',
      'claimablebalance',
      'contractcode',
      'contractdata',
      'configsettings',
      'ledgerheaders',
      'offers',
      'peers',
      'publishqueue',
      'pubsub',
      'quoruminfo',
      'scphistory',
      'scpquorums',
      'signers',
      'storestate',
      'trustlines',
      'ttl',
      'txfeehistory',
      'txhistory',
      'upgradehistory',
    ],
    indexes: [
      'accountbalances',
      'accountdata_idx',
      'bestoffers',
      'claimablebalanceissuers',
      'contractcodeidx',
      'contractdataidx',
      'feepaymentstxidx',
      'histfeebyseq',
      'histbyseq',
      'ledgersbyseq',
      'offersbyaccount',
      'offersbysequence',
      'peersbyip',
      'prefetchlast',
      'scphistbyseq',
      'signersaccount',
      'ttlidx',
      'trustlines_account',
      'trustlinesasset',
    ],
  },
  {
    versionLabel: '18.x',
    tables: [
      'accounts',
      'accountdata',
      'claimablebalance',
      'contractcode',
      'contractdata',
      'configsettings',
      'ledgerheaders',
      'offers',
      'peers',
      'publishqueue',
      'pubsub',
      'quoruminfo',
      'scphistory',
      'scpquorums',
      'signers',
      'storestate',
      'trustlines',
      'txfeehistory',
      'txhistory',
      'upgradehistory',
    ],
    indexes: [
      'accountbalances',
      'accountdata_idx',
      'bestoffers',
      'claimablebalanceissuers',
      'contractcodeidx',
      'contractdataidx',
      'feepaymentstxidx',
      'histfeebyseq',
      'histbyseq',
      'ledgersbyseq',
      'offersbyaccount',
      'offersbysequence',
      'peersbyip',
      'prefetchlast',
      'scphistbyseq',
      'signersaccount',
      'trustlines_account',
      'trustlinesasset',
    ],
  },
];

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

export type DbBackendType = 'postgresql' | 'sqlite' | 'unknown';

/**
 * A single table's metadata snapshot, as exported by the caller from the
 * database using read-only inspection queries (e.g. information_schema,
 * sqlite_master, pg_stat_user_tables).
 */
export interface TableMetadataSnapshot {
  /** Table name in lowercase. */
  name: string;
  /** Approximate row count, if available. */
  estimatedRowCount?: number;
  /** Table size in bytes, if available. */
  sizeBytes?: number;
  /** Whether the table was accessible during export. */
  accessible: boolean;
  /** Any access error message. */
  accessError?: string;
}

/**
 * A single index's metadata snapshot.
 */
export interface IndexMetadataSnapshot {
  /** Index name in lowercase. */
  name: string;
  /** Table the index belongs to. */
  tableName: string;
  /** Column list, if available. */
  columns?: string[];
  /** Whether the index is unique. */
  unique?: boolean;
  /** Index size in bytes, if available. */
  sizeBytes?: number;
  /** Whether the index was accessible during export. */
  accessible: boolean;
  /** Any access error message. */
  accessError?: string;
  /**
   * Database-specific health status.  For PostgreSQL this may reflect
   * pg_stat_user_indexes.idx_scan counts (zero = possibly unused).
   */
  scanCount?: number;
}

export interface DbTableIndexDiagnosticsOptions {
  /** Database backend type, if known. */
  backendType?: DbBackendType;
  /**
   * Detected Stellar Core version label (e.g. "19.11.0").  Used to select
   * the appropriate built-in schema reference when no custom reference is
   * supplied.  When omitted, schema-object comparison is skipped.
   */
  coreVersion?: string;
  /** Caller-supplied table metadata snapshots. */
  tables?: TableMetadataSnapshot[];
  /** Caller-supplied index metadata snapshots. */
  indexes?: IndexMetadataSnapshot[];
  /**
   * Optional custom schema reference.  When supplied, overrides the built-in
   * reference selected by coreVersion.
   */
  customSchemaReference?: SchemaReference;
  /**
   * Row-count threshold above which a table is flagged as unusually large.
   * Default: 10_000_000.
   */
  largeTableRowThreshold?: number;
  /**
   * Size threshold (bytes) above which a table is flagged as unusually large.
   * Default: 10 GB (10_737_418_240).
   */
  largeTableSizeThreshold?: number;
  /**
   * Index scan-count threshold below which an index is noted as potentially
   * unused.  Only applied when scanCount is available.  Default: 0.
   */
  unusedIndexScanThreshold?: number;
}

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

export type DiagnosticSeverity = 'info' | 'warning' | 'error' | 'critical';

export interface DbTableIndexFinding {
  id: string;
  severity: DiagnosticSeverity;
  category:
    | 'missing-table'
    | 'unexpected-table'
    | 'missing-index'
    | 'unexpected-index'
    | 'inaccessible-object'
    | 'large-table'
    | 'unused-index'
    | 'schema-version-mismatch'
    | 'no-schema-reference'
    | 'size-unavailable'
    | 'note';
  objectType: 'table' | 'index' | 'schema' | 'general';
  objectName?: string;
  title: string;
  description: string;
}

export interface TableHealthSummary {
  name: string;
  accessible: boolean;
  estimatedRowCount?: number;
  sizeBytes?: number;
  findings: string[];
}

export interface IndexHealthSummary {
  name: string;
  tableName: string;
  accessible: boolean;
  scanCount?: number;
  sizeBytes?: number;
  findings: string[];
}

export interface SchemaComparisonResult {
  referenceVersionLabel: string;
  missingTables: string[];
  unexpectedTables: string[];
  missingIndexes: string[];
  unexpectedIndexes: string[];
}

export interface DbTableIndexDiagnosticsReport {
  generatedAt: string;
  backendType: DbBackendType;
  coreVersion?: string;
  schemaReference?: SchemaComparisonResult;
  tables: TableHealthSummary[];
  indexes: IndexHealthSummary[];
  findings: DbTableIndexFinding[];
  summary: {
    tablesInspected: number;
    indexesInspected: number;
    criticalCount: number;
    errorCount: number;
    warningCount: number;
    infoCount: number;
    schemaComparisonPerformed: boolean;
  };
  scope: {
    description: string;
  };
}

// ---------------------------------------------------------------------------
// Version matching helper
// ---------------------------------------------------------------------------

function matchSchemaReference(coreVersion: string): SchemaReference | undefined {
  const major = coreVersion.match(/^(\d+)\./)?.[1];
  if (!major) return undefined;
  return BUILTIN_SCHEMA_REFERENCES.find((r) => r.versionLabel.startsWith(major + '.'));
}

// ---------------------------------------------------------------------------
// Core analysis
// ---------------------------------------------------------------------------

function analyzeTable(
  t: TableMetadataSnapshot,
  largeRowThreshold: number,
  largeSizeThreshold: number,
): { summary: TableHealthSummary; findings: DbTableIndexFinding[] } {
  const findings: DbTableIndexFinding[] = [];
  const summaryFindings: string[] = [];

  if (!t.accessible) {
    const f: DbTableIndexFinding = {
      id: `inaccessible-table-${t.name}`,
      severity: 'error',
      category: 'inaccessible-object',
      objectType: 'table',
      objectName: t.name,
      title: `Table "${t.name}" is inaccessible`,
      description: t.accessError
        ? `The table could not be read: ${t.accessError}`
        : `The table "${t.name}" could not be accessed during the metadata snapshot.`,
    };
    findings.push(f);
    summaryFindings.push(f.id);
  }

  if (
    t.accessible &&
    t.estimatedRowCount !== undefined &&
    t.estimatedRowCount > largeRowThreshold
  ) {
    const f: DbTableIndexFinding = {
      id: `large-table-rows-${t.name}`,
      severity: 'warning',
      category: 'large-table',
      objectType: 'table',
      objectName: t.name,
      title: `Table "${t.name}" has unusually high row count`,
      description: `Estimated row count is ${t.estimatedRowCount.toLocaleString()}, which exceeds the threshold of ${largeRowThreshold.toLocaleString()}. Consider reviewing retention or archival policies.`,
    };
    findings.push(f);
    summaryFindings.push(f.id);
  }

  if (
    t.accessible &&
    t.sizeBytes !== undefined &&
    t.sizeBytes > largeSizeThreshold
  ) {
    const f: DbTableIndexFinding = {
      id: `large-table-size-${t.name}`,
      severity: 'warning',
      category: 'large-table',
      objectType: 'table',
      objectName: t.name,
      title: `Table "${t.name}" has unusually large size`,
      description: `Reported size is ${(t.sizeBytes / 1_073_741_824).toFixed(2)} GB, which exceeds the threshold of ${(largeSizeThreshold / 1_073_741_824).toFixed(2)} GB.`,
    };
    findings.push(f);
    summaryFindings.push(f.id);
  }

  return {
    summary: {
      name: t.name,
      accessible: t.accessible,
      estimatedRowCount: t.estimatedRowCount,
      sizeBytes: t.sizeBytes,
      findings: summaryFindings,
    },
    findings,
  };
}

function analyzeIndex(
  idx: IndexMetadataSnapshot,
  unusedScanThreshold: number,
): { summary: IndexHealthSummary; findings: DbTableIndexFinding[] } {
  const findings: DbTableIndexFinding[] = [];
  const summaryFindings: string[] = [];

  if (!idx.accessible) {
    const f: DbTableIndexFinding = {
      id: `inaccessible-index-${idx.name}`,
      severity: 'error',
      category: 'inaccessible-object',
      objectType: 'index',
      objectName: idx.name,
      title: `Index "${idx.name}" is inaccessible`,
      description: idx.accessError
        ? `The index metadata could not be read: ${idx.accessError}`
        : `The index "${idx.name}" could not be accessed during the metadata snapshot.`,
    };
    findings.push(f);
    summaryFindings.push(f.id);
  }

  if (idx.accessible && idx.scanCount !== undefined && idx.scanCount <= unusedScanThreshold) {
    const f: DbTableIndexFinding = {
      id: `unused-index-${idx.name}`,
      severity: 'info',
      category: 'unused-index',
      objectType: 'index',
      objectName: idx.name,
      title: `Index "${idx.name}" has zero recorded scans`,
      description: `The index on table "${idx.tableName}" has a reported scan count of ${idx.scanCount}. This may indicate it has not been used since statistics were last reset, or it is genuinely unused.`,
    };
    findings.push(f);
    summaryFindings.push(f.id);
  }

  return {
    summary: {
      name: idx.name,
      tableName: idx.tableName,
      accessible: idx.accessible,
      scanCount: idx.scanCount,
      sizeBytes: idx.sizeBytes,
      findings: summaryFindings,
    },
    findings,
  };
}

function compareSchema(
  tables: TableMetadataSnapshot[],
  indexes: IndexMetadataSnapshot[],
  reference: SchemaReference,
): SchemaComparisonResult {
  const presentTableNames = new Set(tables.map((t) => t.name.toLowerCase()));
  const presentIndexNames = new Set(indexes.map((i) => i.name.toLowerCase()));
  const refTableNames = new Set(reference.tables.map((n) => n.toLowerCase()));
  const refIndexNames = new Set(reference.indexes.map((n) => n.toLowerCase()));

  return {
    referenceVersionLabel: reference.versionLabel,
    missingTables: reference.tables.filter((n) => !presentTableNames.has(n.toLowerCase())),
    unexpectedTables: tables
      .map((t) => t.name)
      .filter((n) => !refTableNames.has(n.toLowerCase())),
    missingIndexes: reference.indexes.filter((n) => !presentIndexNames.has(n.toLowerCase())),
    unexpectedIndexes: indexes
      .map((i) => i.name)
      .filter((n) => !refIndexNames.has(n.toLowerCase())),
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function runDbTableIndexDiagnostics(
  options: DbTableIndexDiagnosticsOptions,
): DbTableIndexDiagnosticsReport {
  const findings: DbTableIndexFinding[] = [];
  const largeRowThreshold = options.largeTableRowThreshold ?? 10_000_000;
  const largeSizeThreshold = options.largeTableSizeThreshold ?? 10_737_418_240;
  const unusedScanThreshold = options.unusedIndexScanThreshold ?? 0;

  const tables = options.tables ?? [];
  const indexes = options.indexes ?? [];
  const backendType = options.backendType ?? 'unknown';

  // Analyze individual tables
  const tableSummaries: TableHealthSummary[] = [];
  for (const t of tables) {
    const { summary, findings: tf } = analyzeTable(t, largeRowThreshold, largeSizeThreshold);
    tableSummaries.push(summary);
    findings.push(...tf);
  }

  // Analyze individual indexes
  const indexSummaries: IndexHealthSummary[] = [];
  for (const idx of indexes) {
    const { summary, findings: idxf } = analyzeIndex(idx, unusedScanThreshold);
    indexSummaries.push(summary);
    findings.push(...idxf);
  }

  // Schema comparison
  let schemaComparison: SchemaComparisonResult | undefined;
  let schemaComparisonPerformed = false;

  const reference: SchemaReference | undefined =
    options.customSchemaReference ??
    (options.coreVersion ? matchSchemaReference(options.coreVersion) : undefined);

  if (reference && (tables.length > 0 || indexes.length > 0)) {
    schemaComparison = compareSchema(tables, indexes, reference);
    schemaComparisonPerformed = true;

    for (const name of schemaComparison.missingTables) {
      findings.push({
        id: `missing-table-${name}`,
        severity: 'warning',
        category: 'missing-table',
        objectType: 'table',
        objectName: name,
        title: `Expected table "${name}" not found in snapshot`,
        description: `The schema reference for version "${reference.versionLabel}" expects a table named "${name}", but it was not present in the supplied metadata snapshot. This may indicate a schema migration has not been applied, the table was dropped, or the snapshot is incomplete.`,
      });
    }

    for (const name of schemaComparison.unexpectedTables) {
      findings.push({
        id: `unexpected-table-${name}`,
        severity: 'info',
        category: 'unexpected-table',
        objectType: 'table',
        objectName: name,
        title: `Unexpected table "${name}" found in snapshot`,
        description: `The table "${name}" is not listed in the schema reference for version "${reference.versionLabel}". It may be a temporary table, a local extension, or the reference may be incomplete.`,
      });
    }

    for (const name of schemaComparison.missingIndexes) {
      findings.push({
        id: `missing-index-${name}`,
        severity: 'warning',
        category: 'missing-index',
        objectType: 'index',
        objectName: name,
        title: `Expected index "${name}" not found in snapshot`,
        description: `The schema reference for version "${reference.versionLabel}" expects an index named "${name}", but it was absent from the metadata snapshot. Missing indexes can degrade query performance.`,
      });
    }

    for (const name of schemaComparison.unexpectedIndexes) {
      findings.push({
        id: `unexpected-index-${name}`,
        severity: 'info',
        category: 'unexpected-index',
        objectType: 'index',
        objectName: name,
        title: `Unexpected index "${name}" found in snapshot`,
        description: `The index "${name}" is not listed in the schema reference for version "${reference.versionLabel}". It may have been created by a DBA for performance tuning or by a migration not yet reflected in the reference.`,
      });
    }
  } else if (options.coreVersion && !reference) {
    findings.push({
      id: 'no-schema-reference',
      severity: 'info',
      category: 'no-schema-reference',
      objectType: 'schema',
      title: 'No built-in schema reference for the detected version',
      description: `No built-in schema reference is available for Stellar Core version "${options.coreVersion}". Schema-object comparison was skipped. Supply a custom schema reference to enable this check.`,
    });
  } else if (!options.coreVersion && !options.customSchemaReference) {
    findings.push({
      id: 'no-schema-reference',
      severity: 'info',
      category: 'no-schema-reference',
      objectType: 'schema',
      title: 'Schema comparison skipped: no version or reference supplied',
      description:
        'Provide a coreVersion or customSchemaReference option to enable schema-object comparison.',
    });
  }

  if (tables.length === 0 && indexes.length === 0) {
    findings.push({
      id: 'no-metadata-supplied',
      severity: 'info',
      category: 'note',
      objectType: 'general',
      title: 'No table or index metadata supplied',
      description:
        'No table or index snapshots were provided. Export metadata from the database using supported read-only inspection methods and supply it via the tables and indexes options.',
    });
  }

  const criticalCount = findings.filter((f) => f.severity === 'critical').length;
  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;
  const infoCount = findings.filter((f) => f.severity === 'info').length;

  return {
    generatedAt: new Date().toISOString(),
    backendType,
    coreVersion: options.coreVersion,
    schemaReference: schemaComparison,
    tables: tableSummaries,
    indexes: indexSummaries,
    findings,
    summary: {
      tablesInspected: tables.length,
      indexesInspected: indexes.length,
      criticalCount,
      errorCount,
      warningCount,
      infoCount,
      schemaComparisonPerformed,
    },
    scope: {
      description:
        'This diagnostic operates exclusively on caller-supplied metadata snapshots. It never connects to a live database, never executes DDL or DML, and never performs vacuum, repair, migration, or any other destructive operation. Schema comparisons are advisory and require a reliable schema reference for the detected Stellar Core version.',
    },
  };
}
