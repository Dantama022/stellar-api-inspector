# Core DB Migration Compatibility Audit (ISSUE-314)

Command: `freezyyy-db-migration-audit <snapshot.json> --core-version <v> --rules <rules.json> [--json]`

Snapshot: `{ backend: "postgres"|"sqlite", schemaVersion, appliedMigrations? }` exported by the operator. Rules: array of `{ coreVersion, backends?, expectedSchemaVersion, minUpgradableSchemaVersion, reference }` taken from Stellar Core's own migration definitions.

Statuses: `compatible`, `pending` (lists migration ids), `incompatible`, `inconclusive` (missing metadata, unknown release/backend, inconsistent history).

Limitations: this tool ships no built-in release table, so it does not invent schema data; without a matching rule the result is inconclusive. It never connects to a database, migrates, or rolls back. The schema is not assumed to be interchangeable across backends. Note: PR #451 implements an overlapping `core-db-migration-audit`; this one is independent.
