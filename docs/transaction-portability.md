# Transaction portability assessment

The `transaction-portability` command evaluates an unchanged transaction
envelope against explicitly supplied source and target network passphrases.
It compares network-specific transaction hashes and signatures, checks the
sequence against an optional target account snapshot, and evaluates time bounds
when a target Unix time is supplied.

Changed hashes require reconstruction and re-signing. Missing account or time
context is reported as inconclusive. Soroban contract state and resource
availability are network-dependent and are not simulated. The command never
rewrites, signs, or submits the supplied envelope.
