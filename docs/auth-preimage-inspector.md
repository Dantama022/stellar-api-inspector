# Authorization Preimage Inspector

`auth-preimage <envelopeXdr> --network-passphrase <passphrase> [--json]`

Reconstructs the signature payload via the Stellar SDK (`signatureBase()` / `hash()`): `sha256(networkPassphrase) || envelopeType || transaction XDR`. The hash of that preimage is what signers sign.

Fee-bump envelopes yield two sections: the outer fee-bump (`ENVELOPE_TYPE_TX_FEE_BUMP`) and the inner transaction (`ENVELOPE_TYPE_TX`); their hashes differ and must not be confused.

Limitations: read-only, never signs or accepts secrets. The passphrase must be supplied explicitly. Malformed XDR gives an error.
