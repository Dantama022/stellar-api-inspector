# Stellar Core Database Migration Compatibility Audit (`core-db-migration-audit`)

Evaluates whether a Stellar Core database's recorded schema state is compatible with a target Stellar Core software release before an upgrade or restart.

All checks are **strictly read-only**: the audit never applies migrations, modifies records, alters files, or runs rollbacks, and never prints database passwords.

---

## Authoritative Schema & Migration Reference

Stellar Core does **not** increment its database schema version on every release. This audit uses the authoritative constants and upgrade sequences from `stellar/stellar-core` (`src/database/Database.h` and `src/database/Database.cpp`):

| Stellar Core Release Line | `MIN_SCHEMA_VERSION` | `SCHEMA_VERSION` (Main) | On-Disk SQLite Misc DB (`MIN..TARGET`) | Minimum Engine Version |
| ------------------------- | -------------------- | ----------------------- | -------------------------------------- | ---------------------- |
| `v23.x`                   | `21`                 | `24`                    | Not used                               | SQLite 3.45 / PG 9.5   |
| `v24.x`                   | `21`                 | `24`                    | Not used                               | SQLite 3.45 / PG 9.5   |
| `v25.x`                   | `21`                 | `25`                    | Not used                               | SQLite 3.45 / PG 9.5   |
| `v26.x`                   | `25`                 | `28`                    | `0..2` (`FIRST_MAIN_VERSION_WITH_MISC=26`) | SQLite 3.45 / PG 9.5 |
| `v27.x`                   | `25`                 | `28`                    | `0..2` (`FIRST_MAIN_VERSION_WITH_MISC=26`) | SQLite 3.45 / PG 9.5 |
| `v28.x`                   | `25`                 | `28`                    | `0..2` (`FIRST_MAIN_VERSION_WITH_MISC=26`) | SQLite 3.45 / PG 9.5 |
| `v29.x`                   | `25`                 | `28`                    | `0..2` (`FIRST_MAIN_VERSION_WITH_MISC=26`) | SQLite 3.45 / PG 9.5 |
| `v30.x`                   | `25`                 | `29`                    | `0..3` (`FIRST_MAIN_VERSION_WITH_MISC=26`) | SQLite 3.45 / PG 9.5 |

### Supported Database Backends

Schema layouts and migration tracks are **backend-specific** and are never treated as interchangeable:

1. **`postgresql`** — Single database (`canUseMiscDB() == false`). Applies `main-v22` through `main-v29` directly on the main database (including `main-v27` creating `bannedaccounts` and `main-v29` dropping it).
2. **`sqlite-file`** — On-disk SQLite (`sqlite3:///path/to/stellar.db`). Starting at `v26.x` (`main >= 26`), Stellar Core splits `peers`, `ban`, `quoruminfo`, `scpquorums`, `scphistory`, and `slotstate` into a companion `<name>-misc.<ext>` database. During `Database::upgradeToCurrentSchema()`, **misc DB migrations (`misc-v1`..`misc-v3`) run before main DB migrations (`main-v26`..`main-v29`)**.
3. **`sqlite-memory`** — In-memory SQLite (`sqlite3://:memory:`). Uses a single database without a misc split (`canUseMiscDB() == false`).

---

## CLI Usage

```bash
# Audit using a JSON metadata snapshot
stellar-api-inspector core-db-migration-audit --target-version v30.0.0 --metadata-file ./db-metadata.json

# Audit a live local SQLite Stellar Core database (strictly read-only, Node >= 22.5)
stellar-api-inspector core-db-migration-audit --target-version v26.0.0 --config-file /etc/stellar/stellar-core.cfg

# Detect target version from a Stellar Core /info JSON response
stellar-api-inspector core-db-migration-audit --core-info-file ./core-info.json --metadata-file ./db-metadata.json --json
```

### Options

| Flag                         | Description                                                                 |
| ---------------------------- | --------------------------------------------------------------------------- |
| `-t, --target-version <ver>` | Target Stellar Core version (e.g. `v26.0.0`, `v30.0.0`)                     |
| `--core-info-file <path>`    | Path to a Stellar Core `/info` JSON response for automatic version detection |
| `-c, --config-file <path>`   | Path to a Stellar Core `.cfg` file containing `DATABASE=...`                |
| `--connection-string <dsn>`  | Override `DATABASE` connection string directly                              |
| `--backend <type>`           | Explicit backend (`postgresql`, `sqlite-file`, `sqlite-memory`)             |
| `-m, --metadata-file <path>` | Path to a JSON database schema metadata snapshot                            |
| `--metadata <json>`          | Inline JSON database schema metadata snapshot                               |
| `-j, --json`                 | Emit deterministic machine-readable JSON output                             |
| `-o, --output <path>`        | Write output to a file                                                      |

---

## Compatibility Status Classifications

- **`compatible`**: Detected main (and, for `sqlite-file`, misc) schema version matches the target release with no pending migrations, engine violations, or structural inconsistencies.
- **`pending-migration`**: Detected schema is within the target release's supported upgrade window (`MIN_SCHEMA_VERSION <= detected < SCHEMA_VERSION`). The report lists the exact ordered pending migrations (misc track before main track on `sqlite-file`) and flags irreversible steps.
- **`incompatible`**: Confirmed incompatibility, such as:
  - Schema older than `MIN_SCHEMA_VERSION` (e.g. schema `v24` targeting `v26.0.0`, which requires upgrading through `v25.0.0` first or running `new-db`).
  - Schema newer than `SCHEMA_VERSION` or `MISC_SCHEMA_VERSION` (downgrades are unsupported).
  - Backend engine version below `MIN_SQLITE_VERSION` (`3.45`) or `MIN_POSTGRESQL_VERSION` (`9.5`).
  - Confirmed structural/history inconsistencies (e.g. missing companion `-misc.db` at `main >= 26`, `ledgerheaders` present at `main >= 28`, out-of-order migration history, or mismatched backend metadata).
- **`inconclusive`**: Compatibility cannot be reliably established due to missing `databaseschema`/`miscdatabaseschema`, missing or unsupported target Stellar Core release version, incomplete database permissions, connection failures, or an unavailable live backend driver.

---

## Known Limitations

- Covers official Stellar Core release lines `v23.x` through `v30.x` (main schema `v21`–`v29`, SQLite misc schema `v0`–`v3`). Releases outside this catalog are explicitly reported as `unsupported` / `inconclusive`.
- Minor/patch releases within a major release line are mapped to their major line's authoritative `Database.h` profile (with an explicit informational finding).
- Built-in direct read-only inspection supports on-disk SQLite files on Node >= 22.5 (via `node:sqlite` with `{ readOnly: true }` and `PRAGMA query_only = ON`). PostgreSQL databases are audited via metadata snapshots (`--metadata-file` / `--metadata`) or a custom programmatic `metadataProvider`.
- This tool does not run migrations, repair corrupted state, or replace database backups and staging upgrade rehearsals.
