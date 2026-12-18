# Transaction Set Phase Structure Inspection

`stellar-inspector inspect-tx-set-phases <file|-> [--json]` decodes base64 `TransactionSet` XDR and
prints its phase → component → transaction hierarchy. It is offline and read-only. It does not
verify hashes (use `rdj-inspect-tx-set` for that), analyse fees, or infer execution order.

## Supported formats

| Format | Version | Phases | Notes |
| --- | --- | --- | --- |
| Legacy `TransactionSet` | 0 (unversioned) | Presented as one implicit phase (`label: legacy`) with one component | Protocol < 20 sets. Transactions are listed in encoded order. |
| `GeneralizedTransactionSet` v1 | 1 | Every encoded phase, in order | Protocol 20+ sets. Each phase holds discounted-fee components, each with transactions. |

Format detection tries the generalized (v1) decoding first, then the legacy one. A candidate is
accepted only when re-encoding it reproduces the input byte-for-byte. That rejects trailing bytes
and non-canonical encodings.

## Phases and labels

The XDR format does not name phases. For v1 sets, the phase at index 0 is labelled `classic` and
index 1 is labelled `soroban`, following the protocol 20+ layout. Other indexes have no label. The
label is informational only.

Phases, components and transactions keep the encoded order. A transaction's `index` is its
position within its phase, counted across that phase's components. Its `componentIndex` gives the
component it sits in.

Empty phases and empty components are permitted by the schema. They are reported with `empty: true`
or `transactionCount: 0` and are not treated as errors.

## Unsupported and malformed input

- **Unsupported phase variant.** A phase whose union discriminant is not `0` (the only variant the
  bundled SDK defines for v1) is reported as `supported: false` with `transactionCount: null`. Its
  contents are not decoded. The report then has an entry in `issues` and the command exits with
  code 1.
- **Unknown phase types the SDK cannot decode.** If the SDK rejects a phase variant during decoding,
  the command fails with `Unable to decode TransactionSet XDR ...`. The message includes both
  decoder errors. This happens when the bundled `@stellar/stellar-sdk` predates the variant.
- **Malformed, truncated or trailing-byte input.** Reported as `Unable to decode TransactionSet XDR`
  with the generalized and legacy decoder errors. Invalid base64 and empty input produce their own
  messages.

## Protocol compatibility limits

- Format support depends on the bundled `@stellar/stellar-sdk`. Newer transaction set variants,
  such as protocol 23+ parallel Soroban phases, are unsupported until the SDK defines them.
- Validation is structural. It checks the XDR encoding, the phase variant, and that the set
  re-encodes exactly. It does not check protocol rules such as which transactions may appear in
  which phase.

## JSON output

`--json` prints `{ "ok": true, "data": ... }` with this shape:

```json
{
  "format": "generalized",
  "version": 1,
  "previousLedgerHash": "…",
  "phaseCount": 2,
  "transactionCount": 3,
  "phases": [
    {
      "index": 0,
      "label": "classic",
      "discriminant": 0,
      "supported": true,
      "empty": false,
      "transactionCount": 3,
      "components": [
        {
          "index": 0,
          "discountedBaseFee": "100",
          "transactionCount": 2,
          "transactions": [
            { "index": 0, "componentIndex": 0, "envelopeType": "envelopeTypeTx", "sourceAccount": "G…", "innerSourceAccount": null }
          ]
        }
      ]
    }
  ],
  "issues": []
}
```

Errors print `{ "ok": false, "error": { "message": "…" } }` and exit with code 1. A report with
non-empty `issues` also exits with code 1.
