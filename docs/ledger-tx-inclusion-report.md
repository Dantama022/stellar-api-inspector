# ledger-tx-inclusion-report

`stellar-api-inspector ledger-tx-inclusion-report --tx-set-file <path> [--results-file <path>] [--ledger-sequence <n>] [--json] [--output <path>]`

Attributes transactions in a supplied ledger transaction set to their available processing result metadata. The command correlates entries by transaction hash, reports whether each transaction has a corresponding result record, and flags anomalies such as results without matching set entries, duplicate hashes, or transactions included while their operations failed.

Supply a JSON file of transaction set records (`TxRecord[]`) via `--tx-set-file` and optionally a JSON file of result records (`TxResultRecord[]`) via `--results-file`. When results are omitted, all transactions are reported as missing result evidence.

**Limitations:** Transaction inclusion does not imply operation success. XDR payloads are not decoded or validated. On-chain hash uniqueness is not verified against the network; only the supplied artifacts are examined.
