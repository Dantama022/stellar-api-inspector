# Configuration Profiles

Profiles save endpoints and preferences under a name, so that you do not have to repeat them. Without a selected or requested profile, the CLI behaves as before.

```bash
stellar-api-inspector config-profile create test --template testnet
stellar-api-inspector config-profile create prod --template mainnet --rpc-url https://rpc.example.com
stellar-api-inspector config-profile use test
stellar-api-inspector config-profile list
```

## Commands

| Command | Purpose |
|---|---|
| `config-profile create <name>` | Create a profile, optionally with `--template` |
| `config-profile list` | List profiles; `*` marks the selected one |
| `config-profile show [name]` | Show a profile, or the selected one |
| `config-profile use <name>` | Select a profile; `none` clears the selection |
| `config-profile update <name>` | Change settings, or remove them with `--unset <settings...>` |
| `config-profile delete <name>` | Delete a profile |

All of them support `--json`. Creating a profile does not select it. Deleting the selected profile clears the selection.

## Settings

| Setting | Option | Applies to |
|---|---|---|
| `horizonUrl` | `--horizon-url` | `--horizon` |
| `rpcUrl` | `--rpc-url` | `--rpc` |
| `networkPassphrase` | `--network-passphrase` | `--network-passphrase` |
| `outputFormat` | `--output-format text\|json` | `--json` |
| `failOn` | `--fail-on warning\|error\|never` | `--fail-on` |

Templates are `testnet`, `mainnet`, `futurenet` and `local`. The `mainnet` template has no RPC URL, because there is no public SDF endpoint. The `local` template uses `http://localhost:8000`; commands that use the Stellar SDK's Horizon client only accept `https`, so they reject it.

## Using a profile once

```bash
stellar-api-inspector ledger 50000000 --config-profile prod
stellar-api-inspector ledger 50000000 --config-profile none
```

This does not change the selected profile. A name that does not exist is an error; the CLI never uses another profile instead.

## Precedence

1. Command-line options
2. Environment variables: `HORIZON_URL`, `SOROBAN_RPC_URL`, `STELLAR_NETWORK_PASSPHRASE`
3. The profile from `--config-profile`, or else the selected profile
4. Built-in defaults

These environment variables are only applied to commands when a profile is active, so that existing behavior does not change.

When a profile affects a command, a line on stderr shows which profile was used and what it set.

A profile does not apply to:

- URLs given as arguments, such as `horizon <url>`
- endpoint options without a default, because setting them would turn an offline command into a live one
- required options, which must still be given on the command line

## Storage

Profiles are stored in `profiles.json` in the first of these directories that applies:

1. `STELLAR_API_INSPECTOR_CONFIG_DIR`
2. Windows: `%APPDATA%\stellar-api-inspector`
3. `$XDG_CONFIG_HOME/stellar-api-inspector`
4. `~/.config/stellar-api-inspector`

On Linux and macOS, the directory is created with mode 0700 and the file with mode 0600. On Windows, the permissions of the user's profile directory apply.

Changes are made under a lock and replace the file in one step, so concurrent commands do not corrupt it. If a file is malformed or has an unsupported `version`, commands report the problem and leave the file unchanged. To run other commands in the meantime, use `--config-profile none`.

## Credentials

Profiles cannot hold credentials. Secret seeds, unknown fields, and URLs with user names, passwords, query parameters or long key-like path segments are rejected, and the error does not repeat the value. Keep using the existing options and environment variables for API keys.
