// Trend Rider: long-only trend following on 1-minute closes of tokenized US stocks.
// Entry: fast EMA (36) above slow EMA (144) AND the 120-bar return above +50 bps, on the
// two symbols with the strongest 120-bar return (ranked each bar). Exit: the trend itself
// is gone (EMA crossed down AND the 120-bar return turned negative), a trailing stop
// 120 bps below the position's peak value, or a hard stop 200 bps below cost. Exits sell
// in 3 slices on consecutive bars, so one round trip is 4 filled orders and the entry
// clears the 20-trade guardrail. Each position is at most half of equity. A slice that
// would fall under the $1 min-notional is sold as the whole remaining position instead,
// and buys under $5 are skipped, so no exit is ever rejected for below_min_notional.
// All money math in BigInt (exact); EMAs in float64, deterministic run after run. No clock,
// no randomness, no environment: the only inputs are the bars the harness sends.

import { BPS, runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const FAST_BARS = 36;
const SLOW_BARS = 144;
const FILTER_BARS = 120;
const FILTER_BPS = 50n;
const TRAIL_BPS = 120n;
const STOP_BPS = 200n;
const MAX_SLIPPAGE_BPS = 100;
const SLOTS = 2;
const SELL_SLICES = 3;

interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

interface Series {
  fast: Ema;
  slow: Ema;
  /** Last FILTER_BARS + 1 closes, oldest first (bigint, price_scale units). */
  closes: bigint[];
  /** Peak value of the held position since entry, quote units; 0 while flat. Never
   * rescaled after a partial sell, so a sold slice keeps the trailing stop live. */
  peak: bigint;
  /** Exit slices already filled for the current position (counted from batch.fills). */
  sold: number;
  /** Batch seq of the last exit slice decided. */
  sellBar: number;
}

const series = new Map<string, Series>();
let buySeq = 0;
let sellSeq = 0;

function step(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (close - e.value);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) e.value = e.warm.reduce((a, x) => a + x, 0) / e.span;
}

function push(bar: Bar): Series {
  let s = series.get(bar.symbol);
  if (s === undefined) {
    s = {
      fast: { span: FAST_BARS, warm: [], value: null },
      slow: { span: SLOW_BARS, warm: [], value: null },
      closes: [],
      peak: 0n,
      sold: 0,
      sellBar: -1,
    };
    series.set(bar.symbol, s);
  }
  const c = Number(bar.c);
  step(s.fast, c);
  step(s.slow, c);
  s.closes.push(BigInt(bar.c));
  if (s.closes.length > FILTER_BARS + 1) s.closes.shift();
  return s;
}

/** The 120-bar return in bps x 10000 (integer, exact), or null before enough bars. */
function return120(s: Series): bigint | null {
  if (s.closes.length <= FILTER_BARS) return null;
  return (s.closes[s.closes.length - 1] * 10_000n) / s.closes[0];
}

/** The 120-bar return is above +FILTER_BPS: the trend is real, not a one-bar wiggle. */
function trendUp(s: Series): boolean {
  const r = return120(s);
  return r !== null && r > 10_000n + FILTER_BPS;
}

/** Whether a held position exits on this close: the trend itself is gone (EMA crossed down
 * AND the 120-bar return turned negative), a trailing stop, or a hard stop. A bare EMA
 * cross during an intact uptrend is noise on 1-minute bars, not an exit. */
function exits(state: BarsState, symbol: string, held: { qty: bigint; cost: bigint }, s: Series): boolean {
  if (s.fast.value !== null && s.slow.value !== null && s.fast.value < s.slow.value && !trendUp(s)) return true;
  const value = state.value(symbol, held.qty);
  if (s.peak === 0n) s.peak = value;
  else if (value > s.peak) s.peak = value;
  if (value * 10_000n <= s.peak * (10_000n - TRAIL_BPS)) return true;
  if (value * 10_000n <= held.cost * (10_000n - STOP_BPS)) return true;
  return false;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) push(bar);
    // Count this position's filled exit slices from the fills this batch reports, so a
    // rejected sell is retried instead of counted.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled' || fill.side !== 'sell') continue;
      if (!fill.client_id.startsWith('x')) continue;
      const s = series.get(fill.symbol);
      if (s !== undefined) s.sold += 1;
    }
    if (state.warmingUp) return [];
    const fresh = new Set(batch.bars.map((b) => b.symbol));
    const { caps, fees } = state.hello;
    const sells: SellInput[] = [];
    const entries: string[] = [];
    for (const { symbol } of state.hello.symbols) {
      if (!fresh.has(symbol)) continue;
      const s = series.get(symbol)!;
      const held = state.positions.get(symbol);
      if (held !== undefined) {
        if (exits(state, symbol, held, s) && s.sold < SELL_SLICES && (s.sold === 0 || state.seq - s.sellBar >= 1)) {
          const last = s.sold >= SELL_SLICES - 1;
          let qty = last ? held.qty : held.qty / BigInt(SELL_SLICES);
          if (qty === 0n) qty = held.qty;
          // A partial sell under the $1 min-notional is rejected unless it empties the
          // position, and a rejected sell is retried every bar (it never counts toward
          // `sold`); sell everything instead so the exit always fills.
          if (qty < held.qty && state.value(symbol, qty) < BigInt(fees.min_notional_quote_units)) qty = held.qty;
          sells.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `x${++sellSeq}` });
          s.sellBar = state.seq;
        }
        if (held.qty === 0n) {
          s.peak = 0n;
          s.sold = 0;
        }
        continue;
      }
      s.peak = 0n;
      s.sold = 0;
      if (
        s.fast.value !== null && s.slow.value !== null &&
        s.fast.value > s.slow.value && trendUp(s)
      ) {
        entries.push(symbol);
      }
    }

    // Buy the strongest trends first (highest 120-bar return); Array.sort is stable, so
    // ties keep universe order.
    entries.sort((a, b) => {
      const ra = return120(series.get(a)!);
      const rb = return120(series.get(b)!);
      if (ra === null || rb === null) return 0;
      return ra > rb ? -1 : ra < rb ? 1 : 0;
    });

    const orders: (SellInput | BuyInput)[] = sells.slice(0, caps.max_orders_per_bar);
    const stake = state.equity / BigInt(SLOTS);
    const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
    let room = Math.min(state.hello.symbols.length, caps.max_open_positions) - state.positions.size;
    let cash = state.cash;
    for (const symbol of entries) {
      const isNew = !state.positions.has(symbol);
      if (orders.length >= caps.max_orders_per_bar) break;
      if (isNew && room <= 0) break;
      let slice = stake < byWeight ? stake : byWeight;
      if (cash < slice) slice = cash;
      // Skip dust buys: a position under $5 cannot be exited in $1+ slices, and its
      // leftover cash is worth more than the trade it would buy.
      if (slice === 0n || slice < 5_000_000n) break;
      orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `b${++buySeq}` });
      cash -= slice;
      if (isNew) room--;
    }
    return orders;
  },
});
