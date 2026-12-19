# Offline Signing Package (ISSUE-313)

Commands: `freezyyy-signing-package`, `freezyyy-signing-import`, `freezyyy-signing-verify`.

Workflow: generate a package from an unsigned envelope XDR, move it to the offline signer, sign externally, then import the signed envelope XDR to verify signatures against the package hash.

Package format `stellar-offline-signing-package` version 1 (JSON): `networkPassphrase`, `envelopeType`, `envelopeXdr`, `transactionHash`, `sourceAccount`, `feeSource`, `fee`, `sequence`, `timeBounds`, `operationCount`, `requiredSignerCandidates`, `existingSignatureCount`, `readyForSubmission` (always false), `notes`, and a SHA-256 `checksum` over the canonical (sorted-key) body.

Security limits: the tool never accepts, derives, or stores secret keys (secret-looking input is refused), never touches the network, and never submits. Signer candidates come from source accounts only; real thresholds need on-chain data. The checksum detects accidental or naive tampering, not a malicious actor who recomputes it.
