/**
 * Tests for ISSUE-300: Stellar Core Database Table and Index Health Diagnostics
 */

import {
  runDbTableIndexDiagnostics,
  BUILTIN_SCHEMA_REFERENCES,
  type TableMetadataSnapshot,
  type IndexMetadataSnapshot,
  type SchemaReference,
} from '../src/services/stellar-core-db-table-index-diagnostics';

const BASIC_TABLE: TableMetadataSnapshot = {
  name: 'accounts',
  accessible: true,
  estimatedRowCount: 1000,
  sizeBytes: 1_048_576,
};

const INACCESSIBLE_TABLE: TableMetadataSnapshot = {
  name: 'ledgerheaders',
  accessible: false,
  accessError: 'permission denied',
};

const BASIC_INDEX: IndexMetadataSnapshot = {
  name: 'accountbalances',
  tableName: 'accounts',
  accessible: true,
  scanCount: 50,
};

const UNUSED_INDEX: IndexMetadataSnapshot = {
  name: 'peersbyip',
  tableName: 'peers',
  accessible: true,
  scanCount: 0,
};

describe('runDbTableIndexDiagnostics (ISSUE-300)', () => {
  it('returns a valid report when no data is supplied', () => {
    const report = runDbTableIndexDiagnostics({});
    expect(report.generatedAt).toBeTruthy();
    expect(report.findings.some((f) => f.category === 'note')).toBe(true);
    expect(report.summary.tablesInspected).toBe(0);
    expect(report.summary.indexesInspected).toBe(0);
    expect(report.summary.schemaComparisonPerformed).toBe(false);
  });

  it('reports scope disclaimer', () => {
    const report = runDbTableIndexDiagnostics({});
    expect(report.scope.description).toMatch(/never connects/i);
    expect(report.scope.description).toMatch(/destructive/i);
  });

  it('records accessible table in summary', () => {
    const report = runDbTableIndexDiagnostics({ tables: [BASIC_TABLE] });
    expect(report.summary.tablesInspected).toBe(1);
    expect(report.tables[0].name).toBe('accounts');
    expect(report.tables[0].accessible).toBe(true);
    expect(report.tables[0].estimatedRowCount).toBe(1000);
  });

  it('reports inaccessible table as error finding', () => {
    const report = runDbTableIndexDiagnostics({ tables: [INACCESSIBLE_TABLE] });
    const f = report.findings.find((f) => f.category === 'inaccessible-object' && f.objectType === 'table');
    expect(f).toBeDefined();
    expect(f!.severity).toBe('error');
    expect(f!.objectName).toBe('ledgerheaders');
  });

  it('reports large table by row count', () => {
    const bigTable: TableMetadataSnapshot = {
      name: 'txhistory',
      accessible: true,
      estimatedRowCount: 20_000_000,
    };
    const report = runDbTableIndexDiagnostics({
      tables: [bigTable],
      largeTableRowThreshold: 10_000_000,
    });
    const f = report.findings.find((f) => f.category === 'large-table');
    expect(f).toBeDefined();
    expect(f!.severity).toBe('warning');
  });

  it('reports large table by size', () => {
    const bigTable: TableMetadataSnapshot = {
      name: 'txhistory',
      accessible: true,
      sizeBytes: 20 * 1_073_741_824,
    };
    const report = runDbTableIndexDiagnostics({
      tables: [bigTable],
      largeTableSizeThreshold: 10 * 1_073_741_824,
    });
    expect(report.findings.some((f) => f.category === 'large-table')).toBe(true);
  });

  it('records accessible index in summary', () => {
    const report = runDbTableIndexDiagnostics({ indexes: [BASIC_INDEX] });
    expect(report.summary.indexesInspected).toBe(1);
    expect(report.indexes[0].scanCount).toBe(50);
  });

  it('reports unused index as info finding', () => {
    const report = runDbTableIndexDiagnostics({ indexes: [UNUSED_INDEX] });
    const f = report.findings.find((f) => f.category === 'unused-index');
    expect(f).toBeDefined();
    expect(f!.severity).toBe('info');
  });

  it('does not flag inaccessible index as unused', () => {
    const inaccessible: IndexMetadataSnapshot = {
      name: 'someidx',
      tableName: 'accounts',
      accessible: false,
      accessError: 'timeout',
    };
    const report = runDbTableIndexDiagnostics({ indexes: [inaccessible] });
    expect(report.findings.some((f) => f.category === 'unused-index')).toBe(false);
    expect(report.findings.some((f) => f.category === 'inaccessible-object')).toBe(true);
  });

  it('performs schema comparison when coreVersion is supplied', () => {
    const tables = BUILTIN_SCHEMA_REFERENCES[0].tables
      .slice(0, 5)
      .map((name) => ({ name, accessible: true }));
    const report = runDbTableIndexDiagnostics({
      tables,
      coreVersion: '19.11.0',
    });
    expect(report.summary.schemaComparisonPerformed).toBe(true);
    expect(report.schemaReference).toBeDefined();
    expect(report.schemaReference!.referenceVersionLabel).toBe('19.x');
    // Some tables are missing because we only supplied 5 of them
    expect(report.schemaReference!.missingTables.length).toBeGreaterThan(0);
    expect(report.findings.some((f) => f.category === 'missing-table')).toBe(true);
  });

  it('detects unexpected tables', () => {
    const tables: TableMetadataSnapshot[] = [
      { name: 'custom_extension_table', accessible: true },
      ...BUILTIN_SCHEMA_REFERENCES[0].tables.map((name) => ({ name, accessible: true })),
    ];
    const report = runDbTableIndexDiagnostics({
      tables,
      coreVersion: '19.11.0',
    });
    expect(report.schemaReference!.unexpectedTables).toContain('custom_extension_table');
    expect(report.findings.some((f) => f.category === 'unexpected-table')).toBe(true);
  });

  it('uses a custom schema reference when supplied', () => {
    const customRef: SchemaReference = {
      versionLabel: 'custom-1.0',
      tables: ['accounts', 'ledgerheaders'],
      indexes: ['accountbalances'],
    };
    const report = runDbTableIndexDiagnostics({
      tables: [{ name: 'accounts', accessible: true }],
      indexes: [],
      customSchemaReference: customRef,
    });
    expect(report.schemaReference!.referenceVersionLabel).toBe('custom-1.0');
    expect(report.schemaReference!.missingTables).toContain('ledgerheaders');
    expect(report.schemaReference!.missingIndexes).toContain('accountbalances');
  });

  it('notes when no schema reference is available for the version', () => {
    const report = runDbTableIndexDiagnostics({
      tables: [BASIC_TABLE],
      coreVersion: '99.0.0',
    });
    expect(report.findings.some((f) => f.category === 'no-schema-reference')).toBe(true);
    expect(report.summary.schemaComparisonPerformed).toBe(false);
  });

  it('notes when no version is supplied', () => {
    const report = runDbTableIndexDiagnostics({ tables: [BASIC_TABLE] });
    expect(report.findings.some((f) => f.category === 'no-schema-reference')).toBe(true);
  });

  it('reports correct backend type', () => {
    const report = runDbTableIndexDiagnostics({ backendType: 'postgresql', tables: [BASIC_TABLE] });
    expect(report.backendType).toBe('postgresql');
  });

  it('never includes credential data', () => {
    const report = runDbTableIndexDiagnostics({
      tables: [BASIC_TABLE],
      coreVersion: '19.0.0',
    });
    const json = JSON.stringify(report);
    expect(json).not.toMatch(/password/i);
    expect(json).not.toMatch(/secret/i);
  });

  it('counting works correctly', () => {
    const tables: TableMetadataSnapshot[] = [
      { name: 'accounts', accessible: true },
      { name: 'ledgerheaders', accessible: false, accessError: 'denied' },
    ];
    const report = runDbTableIndexDiagnostics({ tables });
    expect(report.summary.tablesInspected).toBe(2);
    expect(report.summary.errorCount).toBeGreaterThanOrEqual(1);
  });
});
