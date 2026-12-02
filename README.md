# makefun-stocks-race-24h

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/hanafixampret/makefun-stocks-race-24h/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/hanafixampret/makefun-stocks-race-24h/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Trend Rider: a long-only trend-following bot for the make.fun stocks race
([stocks-race-24h-20261202-0400](https://make.fun/bounty/stocks-race-24h-20261202-0400)).
It trades NVDAX, QQQX, SPYX and TSLAX on 1-minute bars: enter when the fast EMA (36)
sits above the slow EMA (144) and the 120-bar return is above +50 bps, buying the two
symbols with the strongest 120-bar return first; exit on an EMA cross down with the
120-bar return turned negative, a trailing stop 120 bps below the position peak, or a
hard stop 200 bps below cost. Exits sell in 3 slices on consecutive bars. Each position
is at most half of equity. Exact BigInt money math, no clock or randomness — the same
bars always give the same orders.

Run locally with the kit's grader: `node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process`.
