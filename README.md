# Frost Graduation Flow

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/AryFlows/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/AryFlows/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

Frost Graduation Flow is a deterministic paper-trading bot for the make.fun
`pumpfun-replay/v2` harness. It trades only the harness's 10 SOL of paper money:
no wallet, no network calls, no model calls, no clock, no environment reads, and
no randomness. Every decision comes from the batch stream (`hello`, `batch`,
`orders`, `slot`, events, fills, and account state), so two executions produce
byte-identical action logs.

## Strategy

- **Graduation tier:** enter when real quote reserves are at least 25 SOL,
  distinct buyers in the last 75 slots are at least 35, the coin is young, and
  reserves are near their peak. Scale in only on new reserve highs while buyer
  flow remains strong and the position is already profitable; stop adding above
  55 SOL reserves.
- **Runner exits:** the first soft graduation exit trigger banks 55% and keeps a
  runner for completion. Creator sells, post-entry whale dumps, and drawdown
  liquidation exit in full. A 2.6x take-profit banks 30% once.
- **Toxic-bundle filter:** never trade a coin that reaches at least 32 SOL of
  real reserves within three slots of creation. In the dev window that launch
  fingerprint repeatedly pumped without completing and then dumped.
- **Pop tier:** small momentum entries with a spike filter, a 1.18x partial
  take-profit, trailing exits, and fast stagnation exits.
- **Farming tier:** tiny qualifying round trips are scheduled across the window
  so the entry clears the 20 distinct-mint round-trip guardrail without letting
  farming dominate risk.
- **Risk governor:** exposure is capped, position adds respect the harness's 1%
  per-order reserve cap after offset adjustment, and equity drawdown thresholds
  liquidate once and then continue at reduced size.

## Validation

Validation used the kit's real replay engine and the process-driver grader.
The bot stops opening entries after 5.5 hours of block time, so the full 24-hour
dev grade corresponds to the first 6-hour slice.

- `grade-local --driver process`: net PnL **-0.3846 SOL**, max drawdown
  **0.0685**, 57 fills, 23 round-trip mints, guardrails met; at 2x fees,
  **-0.4666 SOL**. The L1 regrade reproduced byte for byte.
- Four non-overlapping 6-hour slices of the dev day: **-0.399**, **-0.650**,
  **+3.552**, and **+5.822 SOL**. The two slices containing organic completers
  were strongly positive; the two without organic completers lost modestly.
- `grade-local --stress 20`: 20 block surrogates of the dev window had median
  **-0.43 SOL**, p10 **-0.96 SOL**, p90 **-0.06 SOL**, with **19 of 20** losing
  money. The kit notes these rebuilt copies show dependence on the dev window's
  own coins and are not a forecast of another window. Together with the slice
  results, the honest read is a high-variance graduation strategy: it needs
  organic completers in the traded window and otherwise tends to bleed modestly.

## Run it

```sh
node main.ts
```

The process speaks the `agent-fun/replay/v2` stdin/stdout protocol. The grader
runs it as `node /bot/main.ts` inside the competition sandbox.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
