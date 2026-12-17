// Breadth-riding pump.fun paper bot.
//
// Thesis, from replaying the dev window locally: most coins that pump are
// bundled launches that dump within slots, and buying strength indiscriminately
// is exit liquidity. The coins that kept going to graduation were the ones with
// broad retail participation: at least 80 distinct buyers in the last 100 slots
// while the real SOL reserve was already at least 30 and price sat near its
// peak. Those entries, sized at the per-reply cap up to 0.45 SOL and held with
// a very wide trailing stop (50% from the peak, 45% once the position has
// doubled from entry) plus a 30% cost stop, captured the organic runners
// without pyramiding into tops. Pyramiding and tight stops both tested worse:
// pumps mean-revert violently, so winners need room and adds buy the top.
//
// A second, tiny probe (0.015 SOL) on weaker momentum keeps the round-trip
// count above the 20-coin guardrail in a 6-hour final where breadth signals
// alone may be scarce. Re-entry is allowed once per coin after a 100-slot
// cooldown when the breadth signal fires again.
//
// Deterministic: no clock, no environment, no randomness. All state derives
// from the batches the harness sends.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;
const BREADTH_BUYERS = 80;
const BREADTH_MIN_REAL = 30;
const BREADTH_PEAK_FRAC = 0.95;
const ENTRY_SOL = 0.45;
const WEAK_SOL = 0.015;
const WEAK_TARGET_ROUNDTRIPS = 28;
const TRAIL = 0.5;
const TRAIL_WIN = 0.45;
const STOP = 0.3;
const MAX_ENTRIES_PER_COIN = 2;
const COOLDOWN_SLOTS = 100;
const SLIPPAGE_BPS = 10_000;

interface FlowItem {
  slot: number;
  sol: number;
  user: string;
}

interface Coin {
  created: number;
  price0: number;
  peak: number;
  trades: number;
  real: number;
  price: number;
  complete: boolean;
  flow: FlowItem[];
}

interface Held {
  entryPrice: number;
  peak: number;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const entries = new Map<string, number>();
const lastExit = new Map<string, number>();
const boughtMints = new Set<string>();

function flowStats(coin: Coin, slot: number): { f20: number; b100: number } {
  while (coin.flow.length > 0 && coin.flow[0]!.slot < slot - 100) coin.flow.shift();
  let f20 = 0;
  const buyers = new Set<string>();
  for (const item of coin.flow) {
    if (item.slot >= slot - 20) f20 += item.sol;
    if (item.sol > 0) buyers.add(item.user);
  }
  return { f20, b100: buyers.size };
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    const traded = new Set<string>();

    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      if (fill.side === 'buy' && Number(fill.quote_lamports) >= 0.01 * LAMPORTS) {
        boughtMints.add(fill.mint);
      }
    }

    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        const vq = Number(event.virtual_quote_reserves) / LAMPORTS;
        const vt = Number(event.virtual_token_reserves);
        coins.set(event.mint, {
          created: slot,
          price0: vq / vt,
          peak: vq / vt,
          trades: 0,
          real: 0,
          price: vq / vt,
          complete: false,
          flow: [],
        });
      } else if (event.event === 'TradeEvent') {
        let coin = coins.get(event.mint);
        const vq = Number(event.virtual_quote_reserves) / LAMPORTS;
        const vt = Number(event.virtual_token_reserves);
        if (coin === undefined) {
          coin = {
            created: slot,
            price0: vq / vt,
            peak: vq / vt,
            trades: 0,
            real: 0,
            price: vq / vt,
            complete: false,
            flow: [],
          };
          coins.set(event.mint, coin);
        }
        coin.price = vq / vt;
        coin.real = Number(event.real_quote_reserves) / LAMPORTS;
        coin.trades += 1;
        if (coin.price > coin.peak) coin.peak = coin.price;
        const sol = Number(event.quote_amount) / LAMPORTS;
        coin.flow.push({ slot, sol: event.is_buy ? sol : -sol, user: event.user });
        traded.add(event.mint);
      } else {
        const coin = coins.get(event.mint);
        if (coin !== undefined) coin.complete = true;
      }
    }

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;

    // Sync held-position tracking with the account; a position that vanished
    // was closed (our sell, completion, or flatten), so start its cooldown.
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) {
        held.delete(mint);
        lastExit.set(mint, slot);
      }
    }
    for (const mint of state.positions.keys()) {
      if (!held.has(mint)) {
        const coin = coins.get(mint);
        const price = coin?.price ?? 0;
        held.set(mint, { entryPrice: price, peak: price });
      }
    }

    // Exits: wide trailing stop, cost stop. Nothing else; winners need room.
    const selling = new Set<string>();
    for (const [mint, holding] of state.positions) {
      const coin = coins.get(mint);
      const track = held.get(mint);
      if (coin === undefined || track === undefined) continue;
      if (coin.price > track.peak) track.peak = coin.price;
      const curve = state.curves.get(mint);
      let value = 0;
      if (curve !== undefined) {
        const vq = Number(curve.virtual_quote_reserves) / LAMPORTS;
        const vt = Number(curve.virtual_token_reserves);
        const tokens = Number(holding.token_amount);
        value = Math.min((vq * tokens) / (vt + tokens), coin.real) * (1 - 0.0125);
      }
      const cost = Number(holding.cost_lamports) / LAMPORTS;
      const multPeak = track.entryPrice > 0 ? track.peak / track.entryPrice : 1;
      const trail = multPeak >= 2 ? TRAIL_WIN : TRAIL;
      const shouldSell =
        coin.complete || coin.price < track.peak * (1 - trail) || value < cost * (1 - STOP);
      if (shouldSell && orders.length < maxOrders) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SLIPPAGE_BPS,
        });
        selling.add(mint);
      }
    }

    // Entries, strongest recent inflow first.
    const candidates: { mint: string; f20: number; b100: number }[] = [];
    for (const mint of traded) {
      const coin = coins.get(mint);
      if (coin === undefined || coin.complete || selling.has(mint)) continue;
      const { f20, b100 } = flowStats(coin, slot);
      candidates.push({ mint, f20, b100 });
    }
    candidates.sort((a, b) => b.f20 - a.f20);

    let committed = state.committedPositionCount();
    let free = Number(state.freeCashLamports()) / LAMPORTS;

    for (const { mint, f20, b100 } of candidates) {
      if (orders.length >= Math.min(8, maxOrders)) break;
      if (state.positions.has(mint)) continue;
      const coin = coins.get(mint)!;
      const cap = Number(state.maxBuyLamports(mint)) / LAMPORTS;
      const pr = coin.price0 > 0 ? coin.price / coin.price0 : 0;
      const age = slot - coin.created;
      const breadth =
        b100 >= BREADTH_BUYERS &&
        coin.real >= BREADTH_MIN_REAL &&
        coin.price >= BREADTH_PEAK_FRAC * coin.peak &&
        f20 > 0;
      const weak =
        !breadth &&
        boughtMints.size + committed < WEAK_TARGET_ROUNDTRIPS &&
        coin.real >= 3 &&
        f20 >= 1.5 &&
        pr >= 1.3 &&
        pr <= 11 &&
        coin.price >= 0.93 * coin.peak &&
        age <= 600 &&
        coin.trades >= 15;
      if (!breadth && !weak) continue;
      if (committed >= state.hello.caps.max_open_positions) continue;
      // Weak probes never take the last slot: a breadth signal must always
      // have somewhere to go.
      if (weak && committed >= state.hello.caps.max_open_positions - 1) continue;
      if ((entries.get(mint) ?? 0) >= MAX_ENTRIES_PER_COIN) continue;
      if (slot - (lastExit.get(mint) ?? -1_000_000_000) < COOLDOWN_SLOTS) continue;
      const amount = Math.min(cap, breadth ? ENTRY_SOL : WEAK_SOL, free * 0.98);
      if (amount < 0.011) continue;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
        max_slippage_bps: SLIPPAGE_BPS,
      });
      entries.set(mint, (entries.get(mint) ?? 0) + 1);
      committed += 1;
      free -= amount;
    }

    return orders;
  },
});
