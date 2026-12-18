# StrKey Inspector

`strkey-inspect <values...> [--json]` validates one or more StrKey values offline using the Stellar SDK decoders.

Supported: account (G), muxed account (M), pre-auth tx (T), sha256 hash (X), signed payload (P), contract (C), claimable balance (B), liquidity pool (L).

Each value is reported independently with validity, type, version prefix, payload length and payload hex.

Security: secret seeds (S...) are detected by prefix only. They are never decoded, and the input is replaced with `[REDACTED]` in all output.
