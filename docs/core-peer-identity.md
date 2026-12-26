# Stellar Core Peer Identity Audit

`core-peer-identity [files...] [--url <url>] [--expected-network <network>] [--expected-overlay-version <n>] [--timeout <ms>] [--json]`

Lists the peers a Stellar Core node reports and checks how they are identified.

## Data sources

- **Files:** saved responses of Stellar Core's `peers` command. To include the node's network, add the `info` object from the `info` command to the same JSON object.
- **`--url`** (repeatable): the node's administrative HTTP endpoint, for example `http://127.0.0.1:11626`. Only `peers?fullkeys=true` and `info` are requested. Peers are never contacted.

Save the response with full keys:

```bash
curl 'http://127.0.0.1:11626/peers?fullkeys=true' > peers.json
```

Without `fullkeys=true`, Stellar Core shows only a short key or a configured name. These cannot be validated or checked for duplicates.

## Identity

| Status | Meaning |
|---|---|
| `public-key` | Valid Ed25519 public key |
| `abbreviated`, `alias` | Short key or configured name |
| `malformed` | Looks like a key but is not valid |
| `unsupported` | Another key type or value |
| `missing` | No ID, which is normal for pending peers |

Addresses, latency and versions are reported separately and never used as identity.

## Findings

- **warning:** a public key listed more than once by one node, a malformed or unsupported ID, or a network or overlay version that differs from the expected one.
- **info:** missing metadata, public keys that share an address, or sources that disagree about a peer.

Each finding lists the source, direction and position of the records involved. The command exits with code 1 if there are warnings.

`--expected-network` accepts a passphrase, or `public`, `testnet` or `futurenet`.

## Limitations

- The network is the one reported by the queried node. Stellar Core does not report a network for each peer.
- Identity information does not show whether a peer is trustworthy or malicious.
- Saved files do not record when they were created, so sources can be from different times.
