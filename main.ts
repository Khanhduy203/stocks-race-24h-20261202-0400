// Slow-trend rider for tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX).
//
// Idea, in one paragraph: one-minute bars of these pools are mostly noise with
// a weak positive drift, and every round trip costs ~42 bps in fees, slippage
// and impact. So this bot trades rarely and only with the slow trend: it buys
// a quarter of equity when the 20-bar EMA sits above the 60-bar EMA and the
// 60-bar return clears +0.10%, adds a small 10% pyramid leg (max two) while
// the winner keeps climbing, and gets out on a 1.5% trailing stop from the
// peak close, a +5% take-profit, or the EMA cross back down. After any exit
// it sits out that asset for 240 bars, which is what keeps whipsaw losses
// from eating the drift. Everything flattens from bar 1400 so the window
// never ends mid-position. No clock, no randomness, no environment: every
// decision is pure arithmetic on the bars the harness sent.
//
// Tuned on the dev window with a local replay simulator, then checked on
// rolling sub-windows: the edge is thin (the second half of the dev window
// loses money for every trend variant tried), so the sizing stays modest and
// the stops stay wide — the bot is built to survive a down window, not to
// squeeze the dev window dry.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// --- tuned constants (see header) -----------------------------------------
const EMA_FAST = 20;
const EMA_SLOW = 60;
const MOM_BARS = 60;
const MOM_MIN = 0.001; // +0.10% over the last 60 bars to enter
const SIZE_FRAC = 0.25; // of equity per fresh entry
const PYR_FRAC = 0.1; // of equity per pyramid leg
const PYR_MAX = 2; // legs per position
const PYR_GAIN = 0.008; // +0.8% above entry before a pyramid leg
const PYR_CAP_FRAC = 0.48; // never let a position pass 48% of equity
const TRAIL = 0.015; // 1.5% trailing stop from the peak close
const TAKE_PROFIT = 0.05; // +5% from the fill price
const COOLDOWN = 240; // bars to sit out after an exit, per asset
const ENTRY_CUTOFF = 1300; // no fresh entries after this scored bar
const FLATTEN_AT = 1400; // sell everything from this scored bar on
const MAX_SLIP_BPS = 150; // 1.5%: far above any normal 1-minute move
const MIN_BUY_USDC = 5; // ignore dust-sized orders

interface AssetState {
  closes: number[];
  emaFast: number;
  emaSlow: number;
  peak: number; // highest close seen while holding (0 when flat)
  entryPx: number; // fill price of the opening buy (0 when flat)
  adds: number; // pyramid legs already taken on this position
  coolUntil: number; // scored-bar index before which re-entry is barred
}

const assets = new Map<string, AssetState>();

function assetState(sym: string): AssetState {
  let a = assets.get(sym);
  if (a === undefined) {
    a = { closes: [], emaFast: 0, emaSlow: 0, peak: 0, entryPx: 0, adds: 0, coolUntil: -1 };
    assets.set(sym, a);
  }
  return a;
}

function closeUsdc(state: BarsState, sym: string): number | null {
  const raw = state.close(sym);
  if (raw === null) return null;
  const meta = state.symbols.get(sym);
  const scale = meta === undefined ? 7 : meta.price_scale;
  return Number(raw) / 10 ** scale;
}

function microToUsdc(v: bigint): number {
  return Number(v) / 1_000_000;
}

await runBars({
  onBatch(state, batch: Batch): OrderInput[] {
    const scored = state.seq - state.warmupBars; // 0-based index in the scored window
    const orders: OrderInput[] = [];

    // Fold the fills of the previous batch's orders into per-asset trade state.
    // State changes only on a confirmed fill: an order that was rejected
    // leaves the position (and its stop, peak and pyramid count) untouched,
    // so the next batch re-evaluates the exit and re-sends the sell instead
    // of holding a stateless position that only an EMA cross could exit.
    // A buy's fill price becomes the entry price (and the peak seed) when it
    // opens the position; a later buy fill is a pyramid leg. A sell that
    // emptied the position leaves the asset flat and starts its cooldown.
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      const a = assetState(f.symbol);
      const meta = state.symbols.get(f.symbol);
      const scale = meta === undefined ? 7 : meta.price_scale;
      if (f.side === 'buy') {
        const px = Number(BigInt(f.price)) / 10 ** scale;
        if (a.entryPx === 0) {
          a.entryPx = px;
          a.peak = px;
          a.adds = 0;
        } else {
          a.adds += 1;
        }
      } else {
        const held = state.positions.get(f.symbol);
        if (held === undefined || held.qty === 0n) {
          a.entryPx = 0;
          a.peak = 0;
          a.adds = 0;
          // Fills land one batch after the exit decision, so measure the
          // cooldown from that decision bar, not the fill bar: minus one
          // keeps the re-entry timing byte-identical to deciding it at
          // order time, while still only starting it on a confirmed fill.
          a.coolUntil = scored + COOLDOWN - 1;
        }
      }
    }

    // Fold this batch's bars into closes and EMAs (also during warm-up, so
    // the signals are warm when trading opens).
    for (const bar of batch.bars) {
      const a = assetState(bar.symbol);
      const px = closeUsdc(state, bar.symbol);
      if (px === null || !(px > 0)) continue;
      a.closes.push(px);
      if (a.closes.length === 1) {
        a.emaFast = px;
        a.emaSlow = px;
      } else {
        const af = 2 / (EMA_FAST + 1);
        const as = 2 / (EMA_SLOW + 1);
        a.emaFast = px * af + a.emaFast * (1 - af);
        a.emaSlow = px * as + a.emaSlow * (1 - as);
      }
      // Track the peak close while holding (entry price already seeds it).
      const held = state.positions.get(bar.symbol);
      if (held !== undefined && held.qty > 0n && a.peak > 0 && px > a.peak) a.peak = px;
    }

    // Warm-up bars: build history, never trade.
    if (state.warmingUp) return [];

    const equity = microToUsdc(state.equity);
    let cashLeft = microToUsdc(state.cash);

    // Forced flatten: sell every position, then stay flat to the end.
    // No fresh entry can follow: the entry cutoff (1300) is already past,
    // and the confirmed sell fill starts the cooldown. State is left alone
    // here so a rejected flatten sell is simply re-sent on the next bar.
    if (scored >= FLATTEN_AT) {
      for (const [sym, pos] of state.positions) {
        if (pos.qty > 0n) {
          orders.push({ side: 'sell', symbol: sym, qty: pos.qty, max_slippage_bps: MAX_SLIP_BPS });
        }
      }
      return orders;
    }

    for (const sym of state.symbols.keys()) {
      const a = assetState(sym);
      const px = closeUsdc(state, sym);
      if (px === null || a.closes.length <= MOM_BARS) continue;
      const held = state.positions.get(sym);
      const holding = held !== undefined && held.qty > 0n;

      if (holding) {
        const posValue = microToUsdc(state.value(sym, held.qty));
        // --- exits: trailing stop, take-profit, or trend gone ---
        const stopHit = a.peak > 0 && px < a.peak * (1 - TRAIL);
        const tpHit = a.entryPx > 0 && px > a.entryPx * (1 + TAKE_PROFIT);
        const crossDown = a.emaFast < a.emaSlow;
        if (stopHit || tpHit || crossDown) {
          orders.push({ side: 'sell', symbol: sym, qty: held.qty, max_slippage_bps: MAX_SLIP_BPS });
          // The fills fold clears the position state and starts the
          // cooldown once this sell actually fills; until then the stop,
          // peak and entry price stay live so a rejected sell is retried.
          continue;
        }
        // --- pyramid: winner still climbing, room under the cap ---
        if (
          a.entryPx > 0 &&
          a.adds < PYR_MAX &&
          px >= a.entryPx * (1 + PYR_GAIN) &&
          a.emaFast > a.emaSlow
        ) {
          const room = PYR_CAP_FRAC * equity - posValue;
          const add = Math.min(PYR_FRAC * equity, room, cashLeft);
          if (add >= MIN_BUY_USDC) {
            orders.push({
              side: 'buy',
              symbol: sym,
              notional_quote_units: BigInt(Math.floor(add * 1_000_000)),
              max_slippage_bps: MAX_SLIP_BPS,
            });
            cashLeft -= add;
            // The fills fold counts this leg once it actually fills, so a
            // rejected pyramid buy does not consume one of the two legs.
          }
        }
      } else {
        // --- entries: slow trend up, 60-bar momentum positive, cooled down ---
        if (scored >= ENTRY_CUTOFF || scored < a.coolUntil) continue;
        if (a.emaFast <= a.emaSlow) continue;
        const mom = a.closes[a.closes.length - 1] / a.closes[a.closes.length - 1 - MOM_BARS] - 1;
        if (!(mom > MOM_MIN)) continue;
        const room = microToUsdc(state.weightRoom(sym));
        const size = Math.min(SIZE_FRAC * equity, room, cashLeft);
        if (size >= MIN_BUY_USDC) {
          orders.push({
            side: 'buy',
            symbol: sym,
            notional_quote_units: BigInt(Math.floor(size * 1_000_000)),
            max_slippage_bps: MAX_SLIP_BPS,
          });
          cashLeft -= size;
        }
      }
    }
    return orders;
  },
});
