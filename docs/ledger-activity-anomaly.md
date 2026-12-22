# Ledger activity anomaly analysis

`analyzeLedgerActivityAnomalies` compares the latest normalized ledger activity
observation with a configurable historical baseline. It measures transaction
volume, per-operation type share, and transaction failure rate with a
configurable z-score sensitivity threshold. Provide complete observations from a
supported historical data source; missing ledger sequences are reported.

Results are statistical signals only, not confirmed network incidents. The
baseline and observed values are included so that findings can be independently
reviewed.
