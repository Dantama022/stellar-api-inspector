# Stellar Configuration Discovery

`config-discover [paths...] [--search-dir <dir>] [--validate [path]] [--json]`

Finds Stellar-related configuration files and shows basic, non-secret information about them. Files are only read, never changed.

## Search order

1. **Explicit:** files and directories given as arguments, in order. Directories are not searched recursively.
2. **Environment:** the variables below.
3. **Project:** fixed locations in the current directory, or in each `--search-dir` (repeatable).

The first recognized file is selected, and the report says why. All other candidates are still listed.

| Variable | Used by | Meaning |
|---|---|---|
| `SOROBAN_RPC_CONFIG_PATH` | Stellar RPC | Configuration file |
| `CAPTIVE_CORE_CONFIG_PATH` | Stellar RPC, Horizon | Captive Core configuration file |
| `STELLAR_CONFIG_HOME` | Stellar CLI | Configuration directory; `network/` is searched |
| `XDG_CONFIG_HOME` | Stellar CLI | `stellar/network/` inside it is searched |

Project locations:

- `stellar-core.cfg`, `captive-core.cfg`, `stellar-captive-core.cfg`
- `stellar-rpc.toml`, `soroban-rpc.toml`, `environments.toml`
- `stellar.toml`, `.well-known/stellar.toml`, `public/.well-known/stellar.toml`
- `config/` with `stellar-core.cfg`, `captive-core.cfg`, `stellar-rpc.toml` or `soroban-rpc.toml`
- `.stellar/network/` and `.soroban/network/`

## Results

Supported formats are TOML (`.toml`, `.cfg`) and JSON, up to 1 MiB. Recognized types are `stellar-core`, `stellar-rpc`, `stellar-toml` (SEP-1) and `network-config`.

A candidate is `recognized`, `unrecognized`, `malformed`, `inaccessible` or `missing`. Unrelated files in a directory are left out.

`--validate` runs the existing `core-config-compat` checks on the selected candidate, or on the given one. It is only available for Stellar Core configurations.

The command exits with code 1 if no configuration is selected.

## Secrets

Only network passphrases and endpoint origins are shown. URL credentials, paths and query strings are removed. For fields with sensitive names, only the name is listed. Stellar CLI identity files are not searched.

## Limitations

- A selected file is not necessarily used by a running service.
- Files are recognized by their setting names, so a very small configuration can be `unrecognized`.
- The TOML reader checks basic syntax and does not implement the full specification.
