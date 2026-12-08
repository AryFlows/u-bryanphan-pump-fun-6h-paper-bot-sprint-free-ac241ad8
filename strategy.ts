// Graduation-Flow strategy for the pumpfun-replay harness.
//
// Evidence from the dev window: completion odds concentrate where reserves are
// already deep AND buyer velocity is extreme (at 40 SOL real reserves with 45+
// distinct buyers in 75 slots, ~43% of coins complete; at 60+ buyers, ~62%).
// A completer bought at 25 SOL reserves pays roughly 3.6x at the completion
// close before fees and impact, so the bot's main engine is: detect graduation
// flow, scale in only while reserves keep making new highs and the position is
// already profitable, bank a partial take-profit, and keep a runner through the
// shakeouts that precede many completions. The first soft exit trigger sells
// 55% and leaves a moonbag; creator sells, whale dumps, and drawdown liquidation
// still exit in full. Coins that reach at least 32 SOL of real reserves within
// three slots of creation are treated as toxic bundles and never traded: in the
// dev window that fingerprint repeatedly pumped to roughly 50-60 SOL and then
// dumped without completing. A secondary pop tier harvests mid-run momentum
// pops with fast take-profits. A farming tier banks the 20 round trips of at
// least 0.01 SOL the guardrails require. Exits are market orders (wide
// slippage): a rejected exit in a dump costs far more than the slippage it saves.
//
// Everything derives from the batch stream (slots, events, fills, account): no
// clock, no environment, no randomness, so two executions agree byte for byte.

import {
  type Batch,
  type BotState,
  type OrderInput,
  type Pubkey,
} from './vendor/makefun-bot.ts';

export interface Params {
  winSlots: number;
  // graduation tier
  gradRq: number;
  gradBuyers: number;
  gradProbeSol: number;
  gradAddSol: number;
  gradAddBuyers: number;
  gradAddCooldownSlots: number;
  gradCapSol: number;
  gradMaxAgeSlots: number;
  gradRqRoll: number;
  gradTrailArm: number;
  gradTrail: number;
  gradHardStop: number;
  gradTpMult: number;
  gradTpFrac: number;
  // pop tier
  popRq: number;
  popBuyers: number;
  popFlow: number;
  popRise: number;
  popProbeSol: number;
  popMaxAgeSlots: number;
  popTpMult: number;
  popTpFrac: number;
  popTrailArm: number;
  popTrail: number;
  popHardStop: number;
  popRqRoll: number;
  popEarlySlots: number;
  popEarlyMult: number;
  popStagnationSlots: number;
  // shared
  minAgeSlots: number;
  toxicRqEarly: number; // reserves reached within 3 slots of creation at/above this = toxic bundle, never trade
  maxTopBuyerShare: number;
  maxPriceMult: number;
  reentryCooldownSlots: number;
  whaleFrac: number;
  nearCompleteRq: number;
  nearCompleteTrail: number;
  maxHoldSlots: number;
  // risk governor
  exposureCapSol: number;
  ddSoft: number;
  ddHard: number;
  // window management
  stopEntriesSec: number;
  tripsNeeded: number;
  farmProbeSol: number;
  farmRq: number;
  farmBuyers: number;
  farmFlow: number;
  farmTakeProfit: number;
  farmStop: number;
  farmMaxHoldSlots: number;
  // slippage (bps)
  buySlip: number;
  tpSlip: number;
  exitSlip: number;
}

export const DEFAULT_PARAMS: Params = {
  winSlots: 75,
  gradRq: 25,
  gradBuyers: 35,
  gradProbeSol: 0.35,
  gradAddSol: 0.45,
  gradAddBuyers: 25,
  gradAddCooldownSlots: 5,
  gradCapSol: 2.8,
  gradMaxAgeSlots: 2500,
  gradRqRoll: 0.6,
  gradTrailArm: 1.4,
  gradTrail: 0.6,
  gradHardStop: 0.55,
  gradTpMult: 2.6,
  gradTpFrac: 0.3,
  popRq: 8,
  popBuyers: 18,
  popFlow: 0.8,
  popRise: 1.05,
  popProbeSol: 0.1,
  popMaxAgeSlots: 6000,
  popTpMult: 1.18,
  popTpFrac: 0.5,
  popTrailArm: 1.15,
  popTrail: 0.75,
  popHardStop: 0.78,
  popRqRoll: 0.7,
  popEarlySlots: 90,
  popEarlyMult: 0.94,
  popStagnationSlots: 900,
  minAgeSlots: 15,
  toxicRqEarly: 32,
  maxTopBuyerShare: 0.45,
  maxPriceMult: 40,
  reentryCooldownSlots: 400,
  whaleFrac: 0.3,
  nearCompleteRq: 76,
  nearCompleteTrail: 0.82,
  maxHoldSlots: 4500,
  exposureCapSol: 4.5,
  ddSoft: 0.8,
  ddHard: 0.68,
  stopEntriesSec: 19800,
  tripsNeeded: 20,
  farmProbeSol: 0.03,
  farmRq: 1.5,
  farmBuyers: 5,
  farmFlow: 0.05,
  farmTakeProfit: 1.07,
  farmStop: 0.88,
  farmMaxHoldSlots: 300,
  buySlip: 2500,
  tpSlip: 1500,
  exitSlip: 9000,
};

const SOL = 1e9;

type Tier = 'grad' | 'pop' | 'farm';

interface WinTrade {
  slot: number;
  user: string;
  buy: boolean;
  q: number;
}

interface CoinStat {
  mint: Pubkey;
  createdSlot: number;
  creator: string;
  firstPrice: number;
  trades: number;
  lastTradeSlot: number;
  creatorSold: boolean;
  whaleSellSlot: number;
  whaleSellQ: number;
  win: WinTrade[];
  winHead: number;
  buyers: Map<string, number>;
  buyerSol: Map<string, number>;
  winNet: number;
  winBuySol: number;
  rqHist: { slot: number; rq: number }[];
  priceHist: { slot: number; price: number }[];
  peakRq: number;
  rqEarly: number;
  peakBuyers: number;
  netIn: number;
  lastExitSlot: number;
}

interface Pos {
  mint: Pubkey;
  tier: Tier;
  entrySlot: number;
  entryRq: number;
  peakRqHeld: number;
  peakMult: number;
  tpDone: boolean;
  runner: boolean; // graduation position reduced to a moonbag after first exit trigger
  lastAddSlot: number;
  sellFrac: number;
}

export function createStrategy(p: Params) {
  const coins = new Map<Pubkey, CoinStat>();
  const active = new Set<Pubkey>();
  const held = new Map<Pubkey, Pos>();
  const tripBuySol = new Map<Pubkey, number>();
  let trips = 0;
  let firstBlockTime = -1;
  let maxBlockTime = -1;
  let peakEquity = 0;
  let sizeScale = 1;
  let farmOnly = false;

  function stat(mint: Pubkey, slot: number): CoinStat {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint,
        createdSlot: slot,
        creator: '',
        firstPrice: 0,
        trades: 0,
        lastTradeSlot: slot,
        creatorSold: false,
        whaleSellSlot: -1,
        whaleSellQ: 0,
        win: [],
        winHead: 0,
        buyers: new Map(),
        buyerSol: new Map(),
        winNet: 0,
        winBuySol: 0,
        rqHist: [],
        priceHist: [],
        peakRq: 0,
        rqEarly: 0,
        peakBuyers: 0,
        netIn: 0,
        lastExitSlot: -1,
      };
      coins.set(mint, c);
    }
    return c;
  }

  function evict(c: CoinStat, slot: number): void {
    const cut = slot - p.winSlots;
    while (c.winHead < c.win.length && c.win[c.winHead].slot <= cut) {
      const w = c.win[c.winHead++];
      c.winNet += w.buy ? -w.q : w.q;
      if (w.buy) {
        c.winBuySol -= w.q;
        const n = (c.buyers.get(w.user) ?? 1) - 1;
        if (n <= 0) c.buyers.delete(w.user);
        else c.buyers.set(w.user, n);
        const s = (c.buyerSol.get(w.user) ?? w.q) - w.q;
        if (s <= 1e-12) c.buyerSol.delete(w.user);
        else c.buyerSol.set(w.user, s);
      }
    }
    if (c.winHead > 512) {
      c.win.splice(0, c.winHead);
      c.winHead = 0;
    }
  }

  function rqAgo(c: CoinStat, slot: number): number {
    const target = slot - p.winSlots;
    let v = 0;
    for (let i = c.rqHist.length - 1; i >= 0; i--) {
      v = c.rqHist[i].rq;
      if (c.rqHist[i].slot <= target) break;
    }
    return v;
  }

  function priceAgo(c: CoinStat, slot: number, back: number): number {
    const target = slot - back;
    let v = 0;
    for (let i = c.priceHist.length - 1; i >= 0; i--) {
      v = c.priceHist[i].price;
      if (c.priceHist[i].slot <= target) break;
    }
    return v;
  }

  function topBuyerShare(c: CoinStat): number {
    if (c.winBuySol <= 0) return 1;
    let top = 0;
    for (const s of c.buyerSol.values()) if (s > top) top = s;
    return top / c.winBuySol;
  }

  function pendingSide(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const pend of state.pending.values()) {
      if (pend.order.mint === mint && pend.order.side === side) return true;
    }
    return false;
  }

  function ingest(state: BotState, batch: Batch): void {
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstBlockTime < 0) firstBlockTime = e.block_time;
        if (e.block_time > maxBlockTime) maxBlockTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        const c = stat(e.mint, e.slot);
        c.createdSlot = e.slot;
        c.creator = e.creator;
      } else if (e.event === 'TradeEvent') {
        const c = stat(e.mint, e.slot);
        const vq = Number(BigInt(e.virtual_quote_reserves));
        const vt = Number(BigInt(e.virtual_token_reserves));
        const rq = Number(BigInt(e.real_quote_reserves)) / SOL;
        const q = Number(BigInt(e.quote_amount)) / SOL;
        if (c.trades === 0) c.firstPrice = vt > 0 ? vq / vt : 0;
        c.trades++;
        c.lastTradeSlot = e.slot;
        if (rq > c.peakRq) c.peakRq = rq;
        if (e.slot - c.createdSlot <= 2) c.rqEarly = rq;
        const lastHist = c.rqHist[c.rqHist.length - 1];
        if (lastHist === undefined || e.slot - lastHist.slot >= 10) c.rqHist.push({ slot: e.slot, rq });
        else lastHist.rq = rq;
        const px = vt > 0 ? vq / vt : 0;
        const lastPx = c.priceHist[c.priceHist.length - 1];
        if (lastPx === undefined || e.slot - lastPx.slot >= 5) c.priceHist.push({ slot: e.slot, price: px });
        else lastPx.price = px;
        evict(c, e.slot);
        c.win.push({ slot: e.slot, user: e.user, buy: e.is_buy, q });
        c.winNet += e.is_buy ? q : -q;
        if (e.is_buy && c.buyers.size + (c.buyers.has(e.user) ? 0 : 1) > c.peakBuyers) {
          c.peakBuyers = c.buyers.size + (c.buyers.has(e.user) ? 0 : 1);
        }
        if (e.is_buy) {
          c.winBuySol += q;
          c.buyers.set(e.user, (c.buyers.get(e.user) ?? 0) + 1);
          c.buyerSol.set(e.user, (c.buyerSol.get(e.user) ?? 0) + q);
        } else {
          if (c.creator !== '' && e.user === c.creator) c.creatorSold = true;
          if (rq > 0 && q >= p.whaleFrac * rq) {
            c.whaleSellSlot = e.slot;
            c.whaleSellQ = q;
          }
        }
        active.add(e.mint);
      }
    }
    for (const f of batch.fills) {
      const c = coins.get(f.mint);
      if (f.status === 'filled') {
        const quote = Number(BigInt(f.quote_lamports)) / SOL;
        const fee = Number(BigInt(f.fee_lamports)) / SOL;
        if (c !== undefined) c.netIn += f.side === 'buy' ? quote - fee : -(quote + fee);
        if (f.side === 'buy' && !f.client_id.startsWith('_')) {
          tripBuySol.set(f.mint, (tripBuySol.get(f.mint) ?? 0) + quote);
        }
      }
      if (f.status === 'rejected' && f.reason === 'max_order_size' && f.side === 'sell') {
        const pos = held.get(f.mint);
        if (pos !== undefined) pos.sellFrac = Math.max(0.1, pos.sellFrac / 2);
      }
    }
    for (const [mint, bought] of tripBuySol) {
      if (!state.positions.has(mint) && !pendingSide(state, mint, 'buy')) {
        if (bought >= 0.01) trips++;
        const c = coins.get(mint);
        if (c !== undefined) c.lastExitSlot = batch.slot;
        tripBuySol.delete(mint);
      }
    }
    for (const mint of held.keys()) {
      if (!state.positions.has(mint) && !pendingSide(state, mint, 'buy')) held.delete(mint);
    }
  }

  function valueSol(state: BotState, mint: Pubkey): number {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (pos === undefined || curve === undefined) return 0;
    const t = pos.token_amount;
    const q = (t * curve.virtual_quote_reserves) / (curve.virtual_token_reserves + t);
    const feeBps = BigInt(state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback);
    const proceeds = q - (q * feeBps) / 10000n;
    return Number(proceeds) / SOL;
  }

  function equitySol(state: BotState): number {
    let eq = Number(state.cash) / SOL;
    for (const mint of state.positions.keys()) eq += valueSol(state, mint);
    return eq;
  }

  function exposureSol(state: BotState): number {
    let x = 0;
    for (const h of state.positions.values()) x += Number(h.cost_lamports) / SOL;
    return x;
  }

  function sellOrder(state: BotState, mint: Pubkey, frac: number, slip: number): OrderInput | null {
    const pos = state.positions.get(mint);
    if (pos === undefined || pos.token_amount === 0n) return null;
    let t: bigint;
    if (frac >= 1) t = pos.token_amount;
    else t = (pos.token_amount * BigInt(Math.max(1, Math.round(frac * 1000)))) / 1000n;
    if (t === 0n) t = pos.token_amount;
    return { side: 'sell', mint, token_amount: t, max_slippage_bps: slip };
  }

  function buyOrder(state: BotState, mint: Pubkey, sol: number): OrderInput | null {
    const curve = state.curves.get(mint);
    const c = coins.get(mint);
    if (curve === undefined || curve.complete) return null;
    const rqRec = Number(curve.real_quote_reserves) / SOL;
    let netIn = c?.netIn ?? 0;
    const pos = state.positions.get(mint);
    const rtRec = Number(curve.real_token_reserves);
    if (pos !== undefined && rtRec > 0 && Number(pos.token_amount) > rtRec) {
      netIn *= rtRec / Number(pos.token_amount);
    }
    const effRq = Math.max(0, rqRec + netIn);
    const cap = BigInt(Math.floor(effRq * 0.01 * SOL * 0.98));
    if (cap === 0n) return null;
    let want = BigInt(Math.floor(sol * SOL));
    if (want > cap) want = cap;
    const tx = state.txFeeLamports();
    const free = state.freeCashLamports();
    if (want + tx > free) want = free - tx;
    if (want < 2_000_000n) return null;
    return { side: 'buy', mint, quote_lamports: want, max_slippage_bps: p.buySlip };
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    ingest(state, batch);
    const slot = batch.slot;
    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const elapsed = firstBlockTime >= 0 && maxBlockTime >= firstBlockTime ? maxBlockTime - firstBlockTime : 0;

    const equity = equitySol(state);
    if (peakEquity === 0) peakEquity = equity;
    if (equity > peakEquity) peakEquity = equity;
    // edge-triggered liquidation: close everything once when a threshold is first
    // crossed, then keep trading at reduced size (a level-triggered close would
    // freeze equity below the threshold forever, since recovery needs trades)
    let closeAll = false;
    if (equity <= peakEquity * p.ddHard) {
      if (!farmOnly) closeAll = true;
      farmOnly = true;
      sizeScale = 0.25;
    } else if (equity <= peakEquity * p.ddSoft) {
      if (sizeScale > 0.5) closeAll = true;
      sizeScale = 0.5;
    } else if (!farmOnly) {
      sizeScale = 1;
    }
    const exposureCap = Math.min(p.exposureCapSol, peakEquity * 0.45) * sizeScale;
    let exposure = exposureSol(state);

    // exits and take-profits
    for (const [mint, pos] of held) {
      const holding = state.positions.get(mint);
      const curve = state.curves.get(mint);
      const c = coins.get(mint);
      if (holding === undefined || curve === undefined || c === undefined) continue;
      if (pendingSide(state, mint, 'sell')) continue;
      const cost = Number(holding.cost_lamports) / SOL;
      const value = valueSol(state, mint);
      const mult = cost > 0 ? value / cost : 0;
      if (mult > pos.peakMult) pos.peakMult = mult;
      const rq = Number(curve.real_quote_reserves) / SOL;
      if (rq > pos.peakRqHeld) pos.peakRqHeld = rq;
      const heldSlots = slot - pos.entrySlot;
      let exit = closeAll;
      let hardExit = closeAll;
      if (c.creatorSold) {
        exit = true;
        hardExit = true;
      }
      if (c.whaleSellSlot > pos.entrySlot && slot - c.whaleSellSlot <= 30 && (c.whaleSellQ >= 6 || rq >= 25)) {
        exit = true;
        hardExit = true;
      }
      if (heldSlots >= p.maxHoldSlots && mult < 1.6) exit = true;
      if (pos.tier === 'farm') {
        if (mult >= p.farmTakeProfit || mult <= p.farmStop || heldSlots >= p.farmMaxHoldSlots) exit = true;
      } else if (pos.tier === 'grad') {
        if (pos.runner) {
          if (pos.peakRqHeld > 0 && rq <= pos.peakRqHeld * 0.55) exit = true;
          if (mult <= 0.4) exit = true;
          if (pos.peakMult >= 1.8 && mult <= pos.peakMult * 0.5) exit = true;
        } else {
          if (pos.peakRqHeld > 0 && rq <= pos.peakRqHeld * p.gradRqRoll) exit = true;
          if (mult <= p.gradHardStop) exit = true;
          if (heldSlots >= 1500 && mult < 1.15) exit = true; // graduation runs are fast; slow = dying
          evict(c, slot);
          if (c.peakBuyers >= 20 && c.buyers.size < c.peakBuyers * 0.25 && rq < pos.peakRqHeld * 0.9 && mult < 1.1) exit = true;
          const trail = rq >= p.nearCompleteRq ? p.nearCompleteTrail : p.gradTrail;
          if (pos.peakMult >= p.gradTrailArm && mult <= pos.peakMult * trail) exit = true;
        }
      } else {
        if (pos.peakRqHeld > 0 && rq <= pos.peakRqHeld * p.popRqRoll) exit = true;
        if (mult <= p.popHardStop) exit = true;
        if (pos.peakMult >= p.popTrailArm && mult <= pos.peakMult * p.popTrail) exit = true;
        if (heldSlots >= p.popEarlySlots && mult < p.popEarlyMult && rq < pos.entryRq) exit = true;
        if (heldSlots >= p.popStagnationSlots && mult < 1.05) exit = true;
      }
      if (exit) {
        if (pos.tier === 'grad' && !pos.runner && !hardExit) {
          // first soft trigger: bank most of the position, keep a moonbag runner
          const o = sellOrder(state, mint, 0.55, p.exitSlip);
          if (o !== null && orders.length < maxOrders) {
            orders.push(o);
            pos.runner = true;
          }
        } else {
          const o = sellOrder(state, mint, pos.sellFrac, p.exitSlip);
          if (o !== null && orders.length < maxOrders) orders.push(o);
        }
        continue;
      }
      const tpMult = pos.tier === 'grad' ? p.gradTpMult : pos.tier === 'pop' ? p.popTpMult : 0;
      const tpFrac = pos.tier === 'grad' ? p.gradTpFrac : p.popTpFrac;
      if (!pos.tpDone && tpMult > 0 && mult >= tpMult) {
        const o = sellOrder(state, mint, tpFrac, p.tpSlip);
        if (o !== null && orders.length < maxOrders) {
          orders.push(o);
          pos.tpDone = true;
        }
      }
    }

    const entriesOpen = elapsed < p.stopEntriesSec;
    const requiredTrips = Math.floor((p.tripsNeeded + 4) * Math.min(1, elapsed / p.stopEntriesSec));
    const farming = trips < requiredTrips;

    // graduation scaling: keep buying while reserves rise and buyers keep coming
    if (entriesOpen && !closeAll && !farmOnly) {
      for (const [mint, pos] of held) {
        if (orders.length >= maxOrders) break;
        if (pos.tier === 'farm' || pos.runner) continue;
        const holding = state.positions.get(mint);
        const c = coins.get(mint);
        const curve = state.curves.get(mint);
        if (holding === undefined || c === undefined || curve === undefined) continue;
        if (pendingSide(state, mint, 'buy') || pendingSide(state, mint, 'sell')) continue;
        const cost = Number(holding.cost_lamports) / SOL;
        const rq = Number(curve.real_quote_reserves) / SOL;
        evict(c, slot);
        const value = valueSol(state, mint);
        const mult = cost > 0 ? value / cost : 0;
        const gradNow = rq >= p.gradRq && c.buyers.size >= p.gradAddBuyers && rq >= c.peakRq * 0.995;
        if (pos.tier === 'pop' && gradNow) pos.tier = 'grad'; // promote
        if (pos.tier !== 'grad') continue;
        if (cost >= p.gradCapSol) continue;
        if (!gradNow) continue;
        if (slot - pos.lastAddSlot < p.gradAddCooldownSlots) continue;
        if (rq > 55) continue; // late-stage adds buy near-completion tops
        if (mult < (cost < 0.75 ? 1.05 : 1.2)) continue; // adds only into strength that is already paying
        if (exposure + p.gradAddSol > exposureCap) continue;
        const o = buyOrder(state, mint, Math.min(p.gradAddSol, p.gradCapSol - cost));
        if (o !== null) {
          orders.push(o);
          pos.lastAddSlot = slot;
          exposure += p.gradAddSol;
        }
      }
    }

    // entries: graduation first, then pop, then farm
    if (entriesOpen && !closeAll && state.committedPositionCount() < state.hello.caps.max_open_positions) {
      const cands: { mint: Pubkey; tier: Tier; score: number }[] = [];
      for (const mint of active) {
        const c = coins.get(mint);
        const curve = state.curves.get(mint);
        if (c === undefined || curve === undefined || curve.complete) continue;
        if (held.has(mint) || state.positions.has(mint)) continue;
        if (slot - c.lastTradeSlot > 200) continue;
        const age = slot - c.createdSlot;
        if (age < p.minAgeSlots) continue;
        if (c.creatorSold) continue;
        if (c.rqEarly >= p.toxicRqEarly) continue; // toxic bundle launch: never trade
        const rq = Number(curve.real_quote_reserves) / SOL;
        evict(c, slot);
        const ago = rqAgo(c, slot);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const reentry = c.lastExitSlot >= 0;
        const isGrad = rq >= p.gradRq && c.buyers.size >= p.gradBuyers && age <= p.gradMaxAgeSlots && rq >= c.peakRq * 0.92;
        if (reentry && slot - c.lastExitSlot < p.reentryCooldownSlots && !(isGrad && rq >= c.peakRq * 0.98)) continue;
        if (!isGrad && c.firstPrice > 0 && price > c.firstPrice * p.maxPriceMult) continue;
        if (isGrad && !farmOnly) {
          cands.push({ mint, tier: 'grad', score: 1000 + c.buyers.size * (1 + Math.max(0, c.winNet)) });
          continue;
        }
        if (reentry && !farming) continue;
        const pxAgo = priceAgo(c, slot, 25);
        const isPop =
          rq >= p.popRq &&
          c.buyers.size >= p.popBuyers &&
          c.winNet >= p.popFlow &&
          age <= p.popMaxAgeSlots &&
          (ago <= 0 || rq >= ago * p.popRise) &&
          (pxAgo <= 0 || price <= pxAgo * 1.5) &&
          topBuyerShare(c) <= p.maxTopBuyerShare;
        if (isPop && !farmOnly) {
          cands.push({ mint, tier: 'pop', score: 100 + c.buyers.size * (1 + Math.max(0, c.winNet)) });
          continue;
        }
        if (farming && rq >= p.farmRq && c.buyers.size >= p.farmBuyers && c.winNet >= p.farmFlow) {
          cands.push({ mint, tier: 'farm', score: c.buyers.size });
        }
      }
      cands.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
      let room = state.hello.caps.max_open_positions - state.committedPositionCount();
      // a graduation candidate preempts the weakest pop/farm slot
      if (room <= 0 && cands.some((cand) => cand.tier === 'grad') && orders.length < maxOrders) {
        let weakest: { mint: Pubkey; mult: number } | null = null;
        for (const [mint, pos] of held) {
          if (pos.tier === 'grad') continue;
          const holding = state.positions.get(mint);
          if (holding === undefined || pendingSide(state, mint, 'sell')) continue;
          const cost = Number(holding.cost_lamports) / SOL;
          const mult = cost > 0 ? valueSol(state, mint) / cost : 0;
          if (mult < 1.2 && (weakest === null || mult < weakest.mult)) weakest = { mint, mult };
        }
        if (weakest !== null) {
          const o = sellOrder(state, weakest.mint, 1, p.exitSlip);
          if (o !== null) orders.push(o);
        }
      }
      let nonFarm = 0;
      for (const pos of held.values()) if (pos.tier !== 'farm') nonFarm++;
      for (const cand of cands) {
        if (room <= 0 || orders.length >= maxOrders) break;
        if (farming && cand.tier === 'pop' && nonFarm >= 3) continue; // reserve slots for trip farming
        if (cand.tier !== 'farm') nonFarm++;
        const size = (cand.tier === 'grad' ? p.gradProbeSol : cand.tier === 'pop' ? p.popProbeSol : p.farmProbeSol) * sizeScale;
        if (exposure + size > exposureCap + size) break;
        const o = buyOrder(state, cand.mint, size);
        if (o === null) continue;
        orders.push(o);
        const entryCurve = state.curves.get(cand.mint);
        held.set(cand.mint, {
          mint: cand.mint,
          tier: cand.tier,
          entrySlot: slot,
          entryRq: entryCurve !== undefined ? Number(entryCurve.real_quote_reserves) / SOL : 0,
          peakRqHeld: entryCurve !== undefined ? Number(entryCurve.real_quote_reserves) / SOL : 0,
          peakMult: 0,
          tpDone: false,
          runner: false,
          lastAddSlot: slot,
          sellFrac: 1,
        });
        exposure += size;
        room--;
      }
    }

    return orders;
  }

  return { onBatch };
}
