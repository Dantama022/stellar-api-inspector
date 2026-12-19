# Transaction Preconditions Inspector

`tx-preconditions <envelopeXdr> [--reference-timestamp <unix>] [--reference-ledger <n>] [--json]`

Decodes `PRECOND_NONE`, `PRECOND_TIME` and `PRECOND_V2` (time bounds, ledger bounds, min sequence number/age/ledger gap, extra signers). For fee-bump envelopes the inner transaction is inspected.

- Structural findings are derived only from the XDR (e.g. minTime > maxTime, more than 2 extra signers).
- Reference-dependent findings are only produced when `--reference-*` values are supplied, are labelled estimates, and are snapshot checks, not guarantees. No live ledger data is ever assumed.
- The command is read-only and never submits or modifies the transaction.
