# Transaction Construction Preflight Validator (ISSUE-401)

`tx-preflight` inspects a locally constructed transaction **before it is signed or
submitted** and reports construction mistakes that can be detected without the
network.

The command is read-only: it decodes the envelope into a new SDK object and never
signs, submits, or re-encodes the input.

## Usage

```bash
# Base64 XDR argument
stellar-api-inspector tx-preflight AAAAAgAAAAA...

# From a file: raw base64 XDR, or JSON with an "xdr" or "envelope_xdr" field
stellar-api-inspector tx-preflight --file tx.json --network testnet

# Opt in to read-only Horizon checks
stellar-api-inspector tx-preflight --file tx.xdr --horizon https://horizon-testnet.stellar.org

# Structured output
stellar-api-inspector tx-preflight --file tx.xdr --json
```

The exit code is `1` when any `error` finding is present, otherwise `0`.

## Finding severities

| Severity       | Meaning                                                                      |
| -------------- | ---------------------------------------------------------------------------- |
| `error`        | The transaction will fail or can never be valid as constructed.             |
| `warning`      | Valid, but likely unintended (e.g. no expiry, master key disabled).         |
| `info`         | Observation (e.g. trustline removal, unsupported operation type).           |
| `inconclusive` | Depends on ledger state and was not (or could not be) checked.              |

Every finding names the affected `component` (`envelope`, `fee-bump`, or
`operation[<index>]`), the `operationType` for operation findings, and a
`suggestion` where a correction can be identified confidently.

JSON output uses the project envelope: `{ "ok": true, "data": <report> }`.

## Offline coverage

**Envelope:** decodability (v0/v1/fee-bump), empty or >100 operations, fee below
100 stroops per operation, non-positive sequence, missing / zero / expired /
inverted time bounds, Soroban operations combined with other operations, and
Soroban transactions without `SorobanTransactionData`.

**Fee-bump:** outer fee below the minimum and fee rate not higher than the inner
transaction's rate.

**Operations:**

| Operation                                   | Checks                                                           |
| ------------------------------------------- | ---------------------------------------------------------------- |
| `payment`                                   | destination encoding (G/M), positive amount                      |
| `createAccount`                             | destination encoding, not the source, starting balance ≥ 1 XLM  |
| `pathPaymentStrictSend` / `StrictReceive`   | destination encoding, positive amounts                           |
| `changeTrust`                               | no native trustline, issuer cannot trust own asset, removal note |
| `manageSellOffer` / `manageBuyOffer` / `createPassiveSellOffer` | same-asset offers, delete without offerId, positive price |
| `accountMerge`                              | destination encoding, not the source                             |
| `setOptions`                                | master key disabled, inflation destination encoding              |
| `manageData`                                | data entry removal note                                          |
| `bumpSequence`, `invokeHostFunction`        | ledger-state / simulation requirements marked inconclusive       |

Other operation types are reported as `UNSUPPORTED_OPERATION` (info) and only
receive envelope checks; they never fail the inspection.

## Network-backed checks (`--horizon`)

Only read-only `GET /accounts/{id}` requests are made:

- source account exists and the transaction sequence is the next one;
- payment destinations exist;
- issued-asset payment destinations hold a trustline (or are the issuer).

These replace the matching `inconclusive` findings. If a lookup fails, the finding
stays `inconclusive` (`NETWORK_CHECK_FAILED`).

## Limitations

- Balances, reserves, liabilities, signer weights, authorization flags and path
  liquidity are not evaluated.
- The network passphrase cannot be verified offline; it only affects the hash.
- Soroban footprint, resources and results require simulation and are reported
  as `inconclusive`.
- Limits that XDR itself enforces (e.g. path length, data name length) are
  reported as `MALFORMED_ENVELOPE` because such envelopes cannot be decoded.
