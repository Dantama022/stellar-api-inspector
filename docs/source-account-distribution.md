# Ledger transaction source account activity (ISSUE-318)

`stellar-inspector ledger-source-activity <files...> --network-passphrase <p> [--ledger n] [--account G...] [--top n] [--json]`

Counting rules:
- Transaction counts use the transaction's own source account (for fee-bump, the inner source). Percentages use resolved transactions in the ledger as the denominator.
- Fee-bump fee payers appear only as `feeBumpFeePayerCount`, never as a source.
- Operation-level counts (effective operation source) are reported separately from transaction counts.
- Malformed or incomplete entries are listed as unresolved and excluded from totals. Multi-ledger input yields per-account changes between consecutive ledgers.
