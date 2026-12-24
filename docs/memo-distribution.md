# Ledger transaction memo distribution (ISSUE-319)

`stellar-inspector ledger-memo-distribution <files...> --network-passphrase <p> [--ledger n] [--memo-type text|id|hash|return|none] [--value-mode fingerprint|redacted|raw] [--top n] [--json]`

Privacy: by default memo values are reported only as stable SHA-256 fingerprints (`fp:` + 16 hex chars of `type:value`). `redacted` shows a masked preview with length. Raw values are printed only with `--value-mode raw`.

Rules: `none` (absent memo) is distinct from an empty text memo; fee-bump transactions use the inner transaction's memo and count once. Malformed or incomplete entries are listed as unresolved. This report does not validate memo formats, check reference uniqueness, or audit privacy exposure.
