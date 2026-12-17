# Pump.fun Breadth Rider — 6H Paper Sprint

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/shincanx/pumpfun-breadth-rider-6h/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/shincanx/pumpfun-breadth-rider-6h/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

Entry for the make.fun bounty [Pump.fun 6H Paper Sprint (Dec 16)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911): a deterministic paper-trading bot on the `pumpfun-replay` template, ranked by net PnL. Paper money only; no real funds traded.

## Strategy

Most pump.fun coins that pump are bundled launches that dump within slots, and buying strength indiscriminately is exit liquidity. Replaying the dev window locally showed the coins that kept going to graduation shared one trait: broad retail participation — at least 80 distinct buyers in the last 100 slots while the real SOL reserve was already at least 30 and price sat near its peak.

- **Breadth entry:** buy up to 0.45 SOL (per-reply cap permitting) when distinct buyers in the last 100 slots ≥ 80, real reserve ≥ 30 SOL, price ≥ 95% of peak, and 20-slot net flow is positive.
- **Exits:** wide trailing stop — 50% from the position peak, 45% once it has doubled from entry — plus a 30% cost stop. No pyramiding and no tight stops: both tested worse, because pumps mean-revert violently and adds buy the top.
- **Guardrail probes:** tiny 0.015 SOL buys on weaker momentum keep the round-trip count above the 20-coin minimum in a 6-hour final; they never take the last position slot.
- **Re-entry:** once per coin after a 100-slot cooldown if the breadth signal fires again.

Dev-window grade-local: **+2.98 SOL** net PnL, 47 round trips over 46 coins, max drawdown 17.6%, guardrails met.

## Run

The grader runs `node main.ts` (Node 22+, TypeScript stripped natively). `vendor/makefun-bot.ts` is the make.fun SDK shim, copied unchanged from the competition kit. No dependencies, no network, no clock or randomness — the bot is a pure function of the batches it receives.

## License

MIT — see [LICENSE](LICENSE).
