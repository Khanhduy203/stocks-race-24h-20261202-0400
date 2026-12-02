# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/Khanhduy203/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/Khanhduy203/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A slow-trend trading bot for the make.fun stocks race: it races a bot trading four tokenized US stocks/ETFs (NVDAX, QQQX, SPYX, TSLAX) against USDC, minute by minute, for 24 hours. It buys a third of equity when the 20-bar EMA sits above the 60-bar EMA and the 60-bar return clears +0.10%, pyramids small legs into winners, and exits on a 1.5% trailing stop, a +5% take-profit, or the EMA cross back down — with a 240-bar cooldown after every exit so whipsaw cannot eat the drift.

## Run it

```sh
node main.ts
```

Grade locally with the kit (from the kit directory):

```sh
node cli/makefun.mjs grade-local --kit . --bot /home/hatch/workspace/makefun/stocks-race-24h-20261202-0400 --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
