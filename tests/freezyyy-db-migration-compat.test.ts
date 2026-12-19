import rules from './fixtures/freezyyy-db-migration/rules.json';
import { auditMigrationCompatibility, ReleaseMigrationRule } from '../src/services/freezyyy-db-migration-compat';

const r = rules as ReleaseMigrationRule[];

describe('freezyyy db migration compatibility', () => {
  it('reports compatible', () => {
    expect(auditMigrationCompatibility({ backend: 'postgres', schemaVersion: 12, appliedMigrations: [10, 11, 12] }, 'test-2', r).status).toBe('compatible');
  });
  it('reports pending migrations separately', () => {
    const a = auditMigrationCompatibility({ backend: 'sqlite', schemaVersion: 10 }, 'test-2', r);
    expect(a.status).toBe('pending');
    expect(a.pendingMigrations).toEqual([11, 12]);
  });
  it('reports incompatible for too-old and too-new schemas', () => {
    expect(auditMigrationCompatibility({ backend: 'postgres', schemaVersion: 5 }, 'test-2', r).status).toBe('incompatible');
    expect(auditMigrationCompatibility({ backend: 'postgres', schemaVersion: 13 }, 'test-2', r).status).toBe('incompatible');
  });
  it('is inconclusive for missing metadata, unknown version, bad backend, bad ordering', () => {
    expect(auditMigrationCompatibility({ backend: 'postgres' }, 'test-2', r).status).toBe('inconclusive');
    expect(auditMigrationCompatibility({ backend: 'postgres', schemaVersion: 12 }, 'nope', r).status).toBe('inconclusive');
    expect(auditMigrationCompatibility({ backend: 'mysql', schemaVersion: 12 }, 'test-2', r).status).toBe('inconclusive');
    expect(auditMigrationCompatibility({ backend: 'postgres', schemaVersion: 12, appliedMigrations: [12, 11] }, 'test-2', r).status).toBe('inconclusive');
  });
  it('is deterministic and read-only', () => {
    const s = { backend: 'sqlite', schemaVersion: 11 };
    const a = auditMigrationCompatibility(s, 'test-2', r);
    expect(JSON.stringify(a)).toBe(JSON.stringify(auditMigrationCompatibility(s, 'test-2', r)));
    expect(a.readOnly).toBe(true);
  });
});
