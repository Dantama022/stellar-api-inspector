export type DbBackend = 'postgres' | 'sqlite';
export type MigrationStatus = 'compatible' | 'pending' | 'incompatible' | 'inconclusive';

/** Read-only snapshot of schema metadata exported from a Stellar Core database. */
export interface DbSchemaSnapshot {
  backend?: string;
  schemaVersion?: number | null;
  /** Ordered migration identifiers applied, if available. */
  appliedMigrations?: number[] | null;
}

/** Operator-supplied (from Stellar Core's migration definitions) release rules. */
export interface ReleaseMigrationRule {
  coreVersion: string;
  backends?: DbBackend[];
  /** Schema version this release expects. */
  expectedSchemaVersion: number;
  /** Lowest schema version this release can migrate forward from. */
  minUpgradableSchemaVersion: number;
  reference?: string;
}

export interface MigrationFinding {
  severity: 'info' | 'warning' | 'error';
  kind: MigrationStatus | 'metadata' | 'ordering';
  message: string;
  migrationIds: number[];
  evidence: string;
}

export interface MigrationAudit {
  targetCoreVersion: string;
  backend: string | null;
  detectedSchemaVersion: number | null;
  status: MigrationStatus;
  pendingMigrations: number[];
  findings: MigrationFinding[];
  readOnly: true;
}

function unusable(version: string, backend: string | null, message: string, evidence: string): MigrationAudit {
  return {
    targetCoreVersion: version,
    backend,
    detectedSchemaVersion: null,
    status: 'inconclusive',
    pendingMigrations: [],
    findings: [{ severity: 'warning', kind: 'inconclusive', message, migrationIds: [], evidence }],
    readOnly: true,
  };
}

/** Pure classification over supplied metadata; performs no database access. */
export function auditMigrationCompatibility(
  snapshot: DbSchemaSnapshot,
  targetCoreVersion: string,
  rules: ReleaseMigrationRule[],
): MigrationAudit {
  const backend = snapshot.backend ?? null;
  if (!targetCoreVersion) return unusable('', backend, 'Target Stellar Core version is required.', 'no version supplied');
  if (backend !== 'postgres' && backend !== 'sqlite') {
    return unusable(targetCoreVersion, backend, 'Unsupported or missing database backend.', `backend=${String(backend)}`);
  }
  const rule = rules.find((r) => r.coreVersion === targetCoreVersion && (!r.backends || r.backends.includes(backend)));
  if (!rule) {
    return unusable(targetCoreVersion, backend, `No migration rule for Core ${targetCoreVersion} on ${backend}; compatibility cannot be evaluated.`, `${rules.length} rule(s) supplied`);
  }
  const version = snapshot.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    return unusable(targetCoreVersion, backend, 'Schema version metadata is missing; no state is assumed.', 'schemaVersion absent');
  }
  const findings: MigrationFinding[] = [];
  const ref = rule.reference ?? `rule for Core ${rule.coreVersion}`;
  const applied = snapshot.appliedMigrations;
  if (applied) {
    for (let i = 1; i < applied.length; i++) {
      if (applied[i] <= applied[i - 1]) {
        findings.push({ severity: 'warning', kind: 'ordering', message: 'Migration history is not strictly ascending.', migrationIds: [applied[i - 1], applied[i]], evidence: 'appliedMigrations order' });
      }
    }
    if (Math.max(...applied, 0) !== version) {
      findings.push({ severity: 'warning', kind: 'metadata', message: 'Highest applied migration differs from recorded schema version.', migrationIds: [Math.max(...applied, 0)], evidence: `schemaVersion=${version}` });
    }
  }
  let status: MigrationStatus;
  let pending: number[] = [];
  if (findings.length) {
    status = 'inconclusive';
  } else if (version === rule.expectedSchemaVersion) {
    status = 'compatible';
    findings.push({ severity: 'info', kind: 'compatible', message: 'Schema matches the expected version.', migrationIds: [version], evidence: ref });
  } else if (version > rule.expectedSchemaVersion) {
    status = 'incompatible';
    findings.push({ severity: 'error', kind: 'incompatible', message: 'Schema is newer than this release expects; downgrade is not supported by this audit.', migrationIds: [version], evidence: ref });
  } else if (version >= rule.minUpgradableSchemaVersion) {
    status = 'pending';
    for (let v = version + 1; v <= rule.expectedSchemaVersion; v++) pending.push(v);
    findings.push({ severity: 'warning', kind: 'pending', message: 'Migrations would run on startup.', migrationIds: pending, evidence: ref });
  } else {
    status = 'incompatible';
    findings.push({ severity: 'error', kind: 'incompatible', message: `Schema ${version} is below the minimum upgradable version ${rule.minUpgradableSchemaVersion}.`, migrationIds: [version], evidence: ref });
  }
  return { targetCoreVersion, backend, detectedSchemaVersion: version, status, pendingMigrations: pending, findings, readOnly: true };
}

export function formatMigrationAuditText(a: MigrationAudit): string {
  const lines = [
    `Core ${a.targetCoreVersion} / ${a.backend ?? 'unknown backend'} / schema ${a.detectedSchemaVersion ?? 'unknown'}: ${a.status.toUpperCase()}`,
    ...a.findings.map((f) => `- [${f.severity}] ${f.message} (migrations: ${f.migrationIds.join(',') || 'n/a'}; evidence: ${f.evidence})`),
    'Read-only audit: no migration or rollback was performed.',
  ];
  return lines.join('\n');
}
