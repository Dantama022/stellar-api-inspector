# Liquidity pool strategy backtesting

`backtestLiquidityStrategy` simulates a versioned hypothetical strategy against
ordered constant-product pool observations. Supply reserve and total-share
snapshots, a starting deposit, and optional timestamped deposits or withdrawals.
Withdrawals specify pool-share units. Results include hypothetical ownership,
position value in asset B, a hold benchmark, and impermanent loss at every
observation.

Cumulative fee earnings per share are included only when present for every
observation; otherwise fee results are unavailable. The simulator does not
replay historical trades or modify the supplied observations, and it does not
represent actual account activity or investment advice.
