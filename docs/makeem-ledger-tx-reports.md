# Ledger transaction reports (ISSUE-322..325)

Commands read a **JSON ledger artifact** defined by this project (not native Stellar Core meta / XDR streams):

```json
{ "ledgers": [ { "sequence": 1, "closeTime": 1700000000, "protocolVersion": 21, "maxOperationsPerTx": 100,
  "transactions": [ { "hash": "..", "envelopeType": "tx|tx_v0|fee_bump", "operationCount": 2,
    "feeBid": "200", "feeCharged": "200", "resultCode": "txSUCCESS", "operationResultCodes": ["opINNER"] } ] } ] }
```

## ledger-tx-result-code-distribution (ISSUE-322)
`stellar-api-inspector ledger-tx-result-code-distribution <file> [--code a,b] [--ledger 1,2] [--hashes] [--json]`

Success codes: `txSUCCESS`, `txFEE_BUMP_INNER_SUCCESS`. Other codes in the XDR `TransactionResultCode` enum are failures; anything else is reported as `unknown` with no description. Transactions lacking `resultCode` are listed as incomplete. Operation results are never mixed into transaction totals; a separate count shows transactions that succeeded while an operation result was not a success. Result codes are taken as supplied strings; this module does not decode raw XDR.
