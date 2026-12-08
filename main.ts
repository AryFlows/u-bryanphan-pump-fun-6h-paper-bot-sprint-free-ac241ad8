// Frost Graduation Flow: a deterministic pump.fun paper-trading bot for the make.fun
// pumpfun-replay harness (agent-fun/replay/v2). The grader runs `node /bot/main.ts`;
// the strategy lives in strategy.ts and the protocol shim is the kit SDK vendored
// byte for byte in vendor/makefun-bot.ts.
//
// The bot trades 10 SOL of paper money on a 6-hour forward replay of pump.fun
// bonding-curve events. It looks for graduation flow — deep reserves plus extreme
// distinct-buyer velocity — scales in only while reserves keep making new highs,
// banks partial profits, keeps a runner through shakeouts, and exits when the
// creator sells, a whale dumps, or reserves roll over. It never trades toxic
// bundle launches that reach deep reserves in the first three slots. No clock, no
// environment, no randomness: every decision derives from the batch stream, so two
// executions produce byte-identical action logs.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
