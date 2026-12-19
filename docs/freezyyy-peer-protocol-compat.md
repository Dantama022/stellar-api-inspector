# Peer Protocol Version Compatibility Report (ISSUE-316)

Command: `freezyyy-peer-compat <peers.json> --target <version> [--rules rules.json] [--peer id] [--status s] [--json]`

Input: JSON array of `{ id, version? }` supplied by the operator (for example from an `info`/`peers` export). Versions like `v21.1.0` and `stellar-core 21.1.0 (hash)` are parsed; anything else is `invalid_version`. Missing versions are `unknown` and counted as unavailable metadata.

Statuses `match`, `older`, `newer` describe software version only. `incompatible` is reported only when a documented rule from `--rules` (`{ id, peerMin?, peerMax?, targetMin?, targetMax?, reference }`) matches, and the rule id and reference appear in the evidence. No rules ship built in, so no capability is invented.

Limitations: offline only; it does not reuse the live peer inspection module (whose peer entries carry no software version string) and does not alter connections or configuration.
