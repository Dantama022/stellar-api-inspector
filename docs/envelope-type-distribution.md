# Ledger transaction envelope type distribution (ISSUE-320)

`stellar-inspector ledger-envelope-types <files...> --network-passphrase <p> [--ledger n] [--envelope-type envelopeTypeTx] [--include-hashes] [--json]`

Counting rules: the denominator is the number of resolved ledger transactions. A fee-bump transaction counts once under its outer type (`envelopeTypeTxFeeBump`); its inner envelope type is reported separately in `inner` and is never counted as another ledger transaction. Types are XDR EnvelopeType names (`envelopeTypeTxV0`, `envelopeTypeTx`, `envelopeTypeTxFeeBump`), not operation types. Entries that cannot be decoded are listed as unresolved and given no classification. Decoding uses the installed `@stellar/stellar-sdk` XDR definitions.
