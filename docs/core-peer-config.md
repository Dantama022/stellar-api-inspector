# Stellar Core Peer Configuration Validation

`core-peer-config <config> [--json]`

Checks the peer settings in a Stellar Core configuration file. The file is not changed, and no connections or DNS lookups are made.

## Supported settings

The limits are those enforced by Stellar Core v22.

| Setting | Allowed values |
|---|---|
| `PEER_PORT` | 1 to 65535 |
| `TARGET_PEER_CONNECTIONS`, `MAX_PENDING_CONNECTIONS` | 1 to 65535 |
| `MAX_ADDITIONAL_PEER_CONNECTIONS` | -1 (automatic) to 65535 |
| `PEER_AUTHENTICATION_TIMEOUT`, `PEER_TIMEOUT`, `PEER_STRAGGLER_TIMEOUT` | 1 to 65535 |
| `PEER_READING_CAPACITY`, `PEER_FLOOD_READING_CAPACITY`, `PEER_FLOOD_READING_CAPACITY_BYTES` | 1 to 4294967295 |
| `FLOW_CONTROL_SEND_MORE_BATCH_SIZE`, `FLOW_CONTROL_SEND_MORE_BATCH_SIZE_BYTES` | 1 to 4294967295 |
| `KNOWN_PEERS`, `PREFERRED_PEERS`, `ADDRESS` in `[[VALIDATORS]]` | IPv4 address or host name, with an optional port (default 11625) |
| `PREFERRED_PEER_KEYS` | Public keys (`G...`) or `$name` |
| `PREFERRED_PEERS_ONLY` | `true` or `false` |

`HTTP_PORT` and `RUN_STANDALONE` are read only to find conflicts.

## Severity

- **error:** Stellar Core rejects the value, or the file is malformed.
- **warning:** the settings are accepted but probably do not do what was intended, such as duplicate peers, a port conflict, or a connection target that Stellar Core will reduce.
- **info:** worth knowing, such as a peer listed in two settings or an unknown peer setting.

Missing settings are optional and are not reported. The command exits with code 1 if there are errors.

Malformed addresses and keys are identified by position and not repeated, because they could contain credentials.

## Checks that need a running node

- Whether peers are reachable, trustworthy, or on the expected network
- Whether host names resolve, or resolve to an address that is also listed
- Whether ports are free, and how operating system limits affect the connection limits

Validators written as inline tables are not inspected.
