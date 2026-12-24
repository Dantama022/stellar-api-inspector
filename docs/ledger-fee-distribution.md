# Ledger transaction fee distribution (ISSUE-317)

`stellar-inspector ledger-fee-distribution <files...> --network-passphrase <p> [--ledger n] [--hash h] [--ranges 100,1000] [--outlier-threshold 25] [--json]`

Input artifacts: `{"ledger": N, "transactions": ["<envelopeXdr>" | {"envelope": "<xdr>", "feeCharged": 100}]}` (one object or an array).

Accounting rules:
- A fee-bump transaction is one transaction; the outer bid is used and the inner transaction is never counted separately.
- Charged fees are used only when every transaction supplies `feeCharged`; otherwise statistics use fee bids and the report says `basis: bid`. Missing charged fees are never treated as zero.
- Shares are percentages of the total for the selected basis in that ledger. Malformed envelopes are listed as unresolved and excluded.
