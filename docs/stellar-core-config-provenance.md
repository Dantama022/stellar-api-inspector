# stellar-core-config-provenance

`stellar-api-inspector core-provenance [configs...] [--env-file <path>] [--cli-arg <arg>]... [--section <name>] [--key <name>] [--show-values] [--json] [--output <path>]`

Reports where each Stellar Core setting in the explicitly supplied inputs comes from: a configuration file, an env-file, or a `--conf` argument. For every setting it lists each definition with its source file and line, and states whether the effective source is known.

## Supported sources

| Source | How to supply it | Notes |
| --- | --- | --- |
| Configuration file | Positional `[configs...]` | Parsed with the Stellar Core parser used by `core-config-compat`. |
| Environment file | `--env-file <path>` | Dotenv-style `KEY=VALUE` lines. Only this file is read. The process environment is never read. |
| Command-line argument | `--cli-arg <arg>` (repeatable) | Only `--conf <file>` and `--conf=<file>` are inspected. The file is treated as a configuration source. Other arguments are ignored. |

At least one configuration file (positional or `--conf`) is required. An env-file alone is not enough.

Included configuration files: no include directive is recognized, so no included files are followed. `includedFiles` in the report is always empty.

## Precedence limitations

A setting is attributed to an effective source only when a verified precedence rule applies. The rule table is `VERIFIED_PRECEDENCE_RULES` in `src/services/stellar-core-config-provenance.ts`. It is currently **empty**, so:

- A setting defined once is `single-source`, and its source is reported.
- A setting defined in more than one place is `unresolved`. Its effective source is reported as "cannot be determined", and no override is claimed.
- Environment-file values are not assumed to override file values.
- Duplicate definitions within one file are `unresolved`.

Repeated `[[TABLE]]` entries share a setting name, so they are reported as multiple definitions of that setting.

## Output

- **Overview:** counts of single-source, verified-override, and unresolved settings, plus active filters.
- **Sources:** each input in the order supplied, with its parsed entry count and malformed lines.
- **Settings:** each setting, its status, effective source, and definitions.
- **Verified Overrides:** shown only when a verified rule applied.
- **Notes:** limitations for this run.

JSON output (`--json`) carries the same data as the human-readable report. The report contains no timestamp, so identical inputs produce identical output.

## Filtering

- `--section <name>` limits results to one TOML table (case-insensitive).
- `--key <name>` limits results to one setting, matched by key (e.g. `HTTP_PORT`) or full name (e.g. `QUORUM_SET.THRESHOLD_PERCENT`), case-insensitive.

## Security behavior

- Sensitive values are always redacted. A value is redacted when its key is recognized as sensitive, or when it contains credential material: a URL with embedded credentials, a `password=` assignment, or a Stellar secret seed (`S...`).
- Non-sensitive values are hidden by default. `--show-values` displays them. Sensitive values are never displayed, in any format.
- Malformed lines are reported with their values removed.
- Error messages name file paths only and never include file contents.
- The command is read-only. It never modifies configuration files, environment files, or a running node.

**Limitations:** This report traces where settings come from. It does not validate configuration, check compatibility, or detect drift. It cannot determine the effective value of a setting that is defined in several places.
