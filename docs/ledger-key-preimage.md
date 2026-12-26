# Ledger Entry Key Preimage

`ledger-key-preimage <input> [--json]`

Explains which ledger entry a `LedgerKey` identifies, offline. The input is a file, `-` for stdin, or inline XDR, in base64 or hexadecimal.

## Supported key types

| Type | Identifying fields |
|---|---|
| `account` | Account |
| `trustline` | Account and asset, or liquidity pool ID for pool shares |
| `offer` | Seller and offer ID |
| `data` | Account and data name |
| `claimableBalance` | Balance ID, as hexadecimal XDR |
| `liquidityPool` | Pool ID |
| `contractData` | Contract, durability, key type and key XDR |
| `contractCode` | Wasm hash |
| `configSetting` | Setting ID |
| `ttl` | Hash of the key whose lifetime is tracked |

Contract data keys are kept as XDR so that no information is lost. Data names are also shown in hexadecimal; `dataName` is null if the bytes are not valid UTF-8.

## Canonical form and fingerprint

`canonical` is the key re-encoded by the Stellar SDK, and `fingerprint` is the SHA-256 hash of those bytes. For contract data and contract code keys, this is the hash used by the matching `ttl` key.

## Unsupported keys

If the installed SDK does not support the key type or one of its components, the status is `unsupported`. The input is preserved in `inputXdr`, no fields or fingerprint are reported, and the command exits with code 1.

## Key identity and entry contents

A key only identifies an entry. Decoding it does not show that the entry exists and says nothing about its contents.
