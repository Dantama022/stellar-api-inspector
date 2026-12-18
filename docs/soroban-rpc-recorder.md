# soroban-rpc-recorder (rpc-record / rpc-replay)

**Record:**
`stellar-api-inspector rpc-record --exchanges-file <path> [--save <path>] [--redact] [--redact-field <dotpath>] [--json] [--output <path>]`

**Replay:**
`stellar-api-inspector rpc-replay --recording-file <path> [--methods <name>] [--json] [--output <path>]`

Captures Soroban JSON-RPC request/response exchanges from a supplied exchange log and builds a validated, optionally redacted recording. Developers can then replay the recording locally through a mock transport without making live network requests, enabling reproducible debugging and regression testing.

`rpc-record` reads a JSON array of raw exchange objects from `--exchanges-file`, validates structural completeness, optionally redacts sensitive fields (default paths: `params.auth`, `params.sourceAccount`, `result.secretKey`, `result.signers`), and writes a versioned recording JSON. Incomplete exchanges (request captured, no response) are flagged but retained.

`rpc-replay` reads a saved recording and runs each exchange through the mock transport, returning the stored responses in order. Replayed responses are always marked as historical data; they are not current ledger state. Incomplete exchanges are skipped rather than fabricated. Use `--methods` to replay only exchanges for specific method names.

**Limitations:** Replayed responses do not reflect current network or ledger state. Recording validation is structural only; response payloads are not verified against the Soroban RPC spec. Redaction covers only explicitly listed field paths.
