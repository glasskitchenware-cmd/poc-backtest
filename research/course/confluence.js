// The user's course (Telegram notes and charts, Nov 2026): wait where several things meet, then let price action
// trigger. Tested mechanically on the app's 12 coins. Research only.
//
// PROTOCOL — fixed 2026-12-01 before any run on market data; a change after the first run needs a new file.
//  Top-down: LONG only when the higher timeframe's last closed bar is above its EMA200 (SHORT mirrored). Higher timeframe:
//    4h for 15m and 1h entries, 1d for 4h entries.
//  Impulse: the last confirmed swing low (5 bars each side) to the highest high since, at least 3 ATR(14) tall (LONG).
//  Pullback: a bar whose low enters the 0.5-0.618 retracement of that impulse and that closes above its 0.786 level.
//  Volume: the point of control (POC) of the last 100 bars (volume spread evenly over each bar's range, 50 bins) lies
//    between the 0.5 level + 0.5 ATR and the 0.786 level - 0.5 ATR.
//  Trigger: that bar, or one of the next 3 while price stays above 0.786, is a bullish pin bar or engulfing bar
//    (definitions of research/pa/priceaction.js).
//  Trade: in at the next open; take profit at the 1.272 extension of the impulse; stop by variant: "s786" 0.1 ATR below
//    the 0.786 level, "slow" 0.1 ATR below the impulse's low; out at the close after 50 bars. Stop first when a bar
//    touches both; gaps fill at the open. One trade at a time per coin. Costs: 0.05% fee per side on each fill, 0.02%
//    slippage inside market fills, funding 0.01% per 8 hours always paid.
//  Variants: entry timeframe 15m / 1h / 4h x stop s786 / slow = 6. Selection on 12 coins 2020-01..2023-12: highest MAR at
//    0.25% risk per trade among variants with >= 200 trades. Holdout, looked at once for the chosen one (all reported):
//    2024-01 .. last full day.
//  Gate on the holdout: >= 200 trades; PF >= 1.15; 2024-01..2025-05 and 2025-06..end both profitable; >= 60% positive
//    months; max drawdown <= 8% at 0.25% risk; positive with 2x fee and slippage; forward paper UNKNOWN.
// Usage: node confluence.js COINS NOW_MS   (bars from ../evidence/bars/<COIN>_<tf>.json, tf 15m 1h 4h 1d)
"use strict";
const fs = require("fs"), path = require("path");
const COINS = process.argv[2].split(","), NOW = +process.argv[3] || Date.now();
const BARS = process.env.BARS || path.resolve(__dirname, "../evidence/bars");
const H = 3600000, DAY = 24 * H, Y = y => Date.UTC(y, 0, 1), RISK = 0.0025, SEL = [Y(2020), Y(2024)], HOLD = [Y(2024), NOW], SPLIT = Date.UTC(2025, 5, 1);
const HTF = { "15m": "4h", "1h": "4h", "4h": "1d" };
const load = (c, tf) => { const p = path.join(BARS, `${c}_${tf}.json`); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")).filter(r => r[6] < NOW).map(r => ({ time: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5], close_time: r[6] })) : null; };
function ema(xs, n) { const a = 2 / (n + 1); let y; return xs.map((x, i) => (y = i ? y + a * (x - y) : x)); }
function atr(b, n) { let a; return b.map((x, i) => { const tr = i ? Math.max(x.high - x.low, Math.abs(x.high - b[i - 1].close), Math.abs(x.low - b[i - 1].close)) : x.high - x.low; return (a = i < n ? (i ? (a * i + tr) / (i + 1) : tr) : a + (tr - a) / n); }); }
function pattern(b, i, d) {   // pin bar or engulfing in direction d on bar i (as research/pa/priceaction.js)
  const x = b[i], y = b[i - 1], body = Math.abs(x.close - x.open), range = x.high - x.low;
  if (range > 0) {
    const wick = d > 0 ? Math.min(x.open, x.close) - x.low : x.high - Math.max(x.open, x.close), pos = d > 0 ? (x.close - x.low) / range : (x.high - x.close) / range;
    if (wick >= 2 * body && wick >= 0.6 * range && pos >= 2 / 3) return true;
  }
  const up = k => b[k].close > b[k].open, down = k => b[k].close < b[k].open;
  return (d > 0 ? down(i - 1) && up(i) : up(i - 1) && down(i)) && Math.max(x.open, x.close) >= Math.max(y.open, y.close) && Math.min(x.open, x.close) <= Math.min(y.open, y.close);
}
function poc(b, i, n) {   // point of control of bars i-n+1..i
  let lo = Infinity, hi = -Infinity;
  for (let k = i - n + 1; k <= i; k++) { lo = Math.min(lo, b[k].low); hi = Math.max(hi, b[k].high); }
  if (!(hi > lo)) return null;
  const bins = new Array(50).fill(0), w = (hi - lo) / 50;
  for (let k = i - n + 1; k <= i; k++) {
    const a = Math.floor((b[k].low - lo) / w), z = Math.min(49, Math.floor((b[k].high - lo) / w)), share = b[k].volume / (z - a + 1);
    for (let j = Math.max(0, a); j <= z; j++) bins[j] += share;
  }
  let best = 0; bins.forEach((v, j) => { if (v > bins[best]) best = j; });
  return lo + (best + 0.5) * w;
}
// Higher-timeframe trend at time t from its last closed bar.
function htfTrend(hb) {
  const e = ema(hb.map(x => x.close), 200);
  return t => { let lo = 0, hi = hb.length - 1, k = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (hb[m].close_time < t) { k = m; lo = m + 1; } else hi = m - 1; } if (k < 210) return 0; return hb[k].close > e[k] ? 1 : hb[k].close < e[k] ? -1 : 0; };
}
function backtest(b, hb, stopKind, k) {
  const fee = 0.0005 * k, s = 0.0002 * k, A = atr(b, 14), trend = htfTrend(hb), out = [];
  // confirmed swing points (5 bars each side): known 5 bars after they form
  const isLow = i => { for (let j = i - 5; j <= i + 5; j++) if (j !== i && b[j].low <= b[i].low) return false; return true; };
  const isHigh = i => { for (let j = i - 5; j <= i + 5; j++) if (j !== i && b[j].high >= b[i].high) return false; return true; };
  let lastLow = null, lastHigh = null;
  for (let i = 220; i < b.length - 1; i++) {
    const c = i - 5; if (isLow(c)) lastLow = c; if (isHigh(c)) lastHigh = c;
    const d = trend(b[i].time + 1); if (!d) continue;
    const pivot = d > 0 ? lastLow : lastHigh; if (pivot === null) continue;
    let ext = pivot; for (let j = pivot; j < i; j++) if (d > 0 ? b[j].high > b[ext].high : b[j].low < b[ext].low) ext = j;   // impulse end before this bar
    if (ext === pivot) continue;
    const start = d > 0 ? b[pivot].low : b[pivot].high, end = d > 0 ? b[ext].high : b[ext].low, size = d * (end - start);
    if (!(size >= 3 * A[i])) continue;
    const lvl = r => end - d * r * size, L5 = lvl(0.5), L618 = lvl(0.618), L786 = lvl(0.786);
    const x = b[i], touch = d > 0 ? x.low <= L5 && x.close > L786 : x.high >= L5 && x.close < L786;
    if (!touch) continue;
    const p = poc(b, i, 100); if (p === null) continue;
    const zLo = Math.min(L5 + d * 0.5 * A[i], L786 - d * 0.5 * A[i]), zHi = Math.max(L5 + d * 0.5 * A[i], L786 - d * 0.5 * A[i]);
    if (!(p >= Math.min(L5, L786) - 0.5 * A[i] && p <= Math.max(L5, L786) + 0.5 * A[i])) continue;
    void zLo; void zHi;
    // trigger within this bar and the next 3 while price holds above 0.786
    let trig = -1;
    for (let j = i; j <= Math.min(i + 3, b.length - 2); j++) {
      if (d > 0 ? b[j].close <= L786 : b[j].close >= L786) break;
      if (pattern(b, j, d)) { trig = j; break; }
    }
    if (trig < 0) continue;
    const entry = b[trig + 1].open * (1 + d * s), tp = start + d * 1.272 * size;
    const stop = stopKind === "s786" ? L786 - d * 0.1 * A[i] : start - d * 0.1 * A[i], risk = d * (entry - stop);
    if (!(risk > 0) || risk / entry < 0.001 || d * (tp - entry) <= 0) continue;
    let px = null, at = null, j = trig + 1;
    for (; j < b.length && j <= trig + 50; j++) {
      const y = b[j];
      if (j > trig + 1 && (d > 0 ? y.open <= stop : y.open >= stop)) { px = y.open * (1 - d * s); at = j; break; }
      if (d > 0 ? y.low <= stop : y.high >= stop) { px = stop * (1 - d * s); at = j; break; }
      if (d > 0 ? y.high >= tp : y.low <= tp) { px = j > trig + 1 && (d > 0 ? y.open >= tp : y.open <= tp) ? y.open : tp; at = j; break; }
    }
    if (px === null) { if (j > trig + 50) { at = trig + 50; px = b[at].close * (1 - d * s); } else break; }
    const hours = (b[at].close_time - b[trig + 1].time) / H;
    const r = (d * (px - entry) - fee * entry - fee * px - 0.0001 * entry * hours / 8) / risk;
    out.push({ entry_time: b[trig + 1].time, exit_time: b[at].close_time, dir: d, r, rr: d * (tp - entry) / risk });
    i = at;
  }
  return out;
}
function summary(tr) {
  const n = tr.length; if (!n) return { n: 0 };
  const sum = tr.reduce((a, t) => a + t.r, 0), gp = tr.reduce((a, t) => a + Math.max(0, t.r), 0), gl = tr.reduce((a, t) => a - Math.min(0, t.r), 0);
  return { n, win: +(100 * tr.filter(t => t.r > 0).length / n).toFixed(1), avgR: +(sum / n).toFixed(4), sumR: +sum.toFixed(1), pf: gl ? +(gp / gl).toFixed(3) : null,
    avgPlannedRR: +(tr.reduce((a, t) => a + t.rr, 0) / n).toFixed(2) };
}
function port(tr, from, to) {
  const ev = [], stake = {}, months = {};
  tr.forEach((t, i) => { ev.push({ time: t.entry_time, k: 1, i }); ev.push({ time: t.exit_time, k: 0, i, r: t.r }); });
  ev.sort((a, b) => a.time - b.time || a.k - b.k);
  let eq = 1, peak = 1, dd = 0;
  for (const e of ev) { if (e.k) { stake[e.i] = eq * RISK; continue; } const g = stake[e.i] * e.r, m = new Date(e.time).toISOString().slice(0, 7); eq = Math.max(0.01, eq + g); months[m] = (months[m] || 0) + g; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); }
  const yrs = (Math.min(to, NOW) - from) / (365.25 * DAY), cagr = Math.pow(eq, 1 / yrs) - 1, mv = Object.values(months);
  return { cagrPct: +(100 * cagr).toFixed(2), maxDDPct: +(100 * dd).toFixed(2), mar: dd > 0 ? +(cagr / dd).toFixed(3) : null, months: mv.length, posMonthsPct: mv.length ? +(100 * mv.filter(v => v > 0).length / mv.length).toFixed(1) : null };
}
const cache = {};
const get = (c, tf) => { const key = c + tf; if (!(key in cache)) cache[key] = load(c, tf); return cache[key]; };
function trades(tf, stopKind, k, from, to) {
  const all = [];
  COINS.forEach(c => { const b = get(c, tf), hb = get(c, HTF[tf]); if (!b || !hb) return; backtest(b, hb, stopKind, k).filter(t => t.entry_time >= from && t.entry_time < to).forEach(t => all.push(t)); });
  return all;
}
const out = { generated: new Date().toISOString(), now: new Date(NOW).toISOString(), status: "RESEARCH ONLY", variants: {} };
for (const tf of ["15m", "1h", "4h"]) for (const st of ["s786", "slow"]) {
  const s = trades(tf, st, 1, SEL[0], SEL[1]), h = trades(tf, st, 1, HOLD[0], HOLD[1]);
  out.variants[tf + " " + st] = { selection: Object.assign(summary(s), port(s, SEL[0], SEL[1])), holdout: Object.assign(summary(h), port(h, HOLD[0], HOLD[1])) };
  console.log(tf, st, "sel", JSON.stringify(out.variants[tf + " " + st].selection), "hold", JSON.stringify(out.variants[tf + " " + st].holdout));
}
const pick = Object.entries(out.variants).filter(([, v]) => v.selection.n >= 200).sort((a, b) => (b[1].selection.mar || -9) - (a[1].selection.mar || -9))[0];
out.chosen = pick ? pick[0] : null;
if (pick) {
  const [tf, st] = pick[0].split(" "), h = trades(tf, st, 1, HOLD[0], HOLD[1]), x2 = trades(tf, st, 2, HOLD[0], HOLD[1]);
  const a = summary(h.filter(t => t.entry_time < SPLIT)), z = summary(h.filter(t => t.entry_time >= SPLIT)), hs = summary(h), hp = port(h, HOLD[0], HOLD[1]), xs = summary(x2);
  const P = ok => ok ? "PASS" : "FAIL";
  out.gate = { ">= 200 trades": P(hs.n >= 200) + " " + hs.n, "PF >= 1.15": P(hs.pf >= 1.15) + " " + hs.pf, "both halves profitable": P(a.sumR > 0 && z.sumR > 0) + " " + a.sumR + "R / " + z.sumR + "R",
    ">= 60% positive months": P(hp.posMonthsPct >= 60) + " " + hp.posMonthsPct + "%", "max DD <= 8% at 0.25%": P(hp.maxDDPct <= 8) + " " + hp.maxDDPct + "%",
    "positive at 2x costs": P(xs.sumR > 0) + " " + xs.avgR + "R/trade", "forward paper": "UNKNOWN" };
  out.passed = Object.values(out.gate).filter(v => v.startsWith("PASS")).length === 6;
}
fs.writeFileSync("confluence.json", JSON.stringify(out, null, 1) + "\n");
console.log("chosen", out.chosen, JSON.stringify(out.gate, null, 1), "passed", out.passed);
