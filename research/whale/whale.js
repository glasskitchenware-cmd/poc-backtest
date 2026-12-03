// "Trade like the big player": two ideas traders attribute to whales and market makers, tested mechanically on the
// app's coins. Research only: nothing goes into the app unless the chosen variant passes the gate below.
//
// PROTOCOL — fixed 2026-12-03 before any run on market data; a change after the first run needs a new file.
//  sweep   Stop hunt / liquidity sweep: the closed bar's low goes below the lowest low of the previous 20 bars, then the
//          bar closes back above that level and in the top half of its range -> LONG at the next bar's open (SHORT
//          mirrored: above the 20-bar high, closes back below it, in the bottom half).
//  crowd   Crowded side faded: funding over the last 3 days, annualised, above +30% (longs pay a lot) and the bar closes
//          at a 20-bar high -> SHORT at the next open; below -10% and a 20-bar low close -> LONG.
//  both    a sweep whose direction agrees with the crowd fade (funding above +30% for a SHORT sweep, below -10% for a LONG).
//  Trade: stop 0.1 ATR(14) beyond the signal bar's extreme (crowd: 2 ATR from the entry); stop distance between 0.2% of
//  the price and 4 ATR, else skipped; take profit 2R (limit); out at the close after 20 bars. Stop first when a bar
//  touches both; a gap through either fills at the open. One trade per coin at a time.
//  Costs: 0.05% fee per side, 0.02% slippage on market fills (entry, stop, time exit), funding from the real history
//  (a short receives positive funding, a long pays it).
//  Variants: 3 ideas x 2 timeframes (1h, 4h) = 6. Selection on the 12 coins 2020-01..2022-12: highest MAR at 0.25% risk
//  per trade (compounded) among variants with >= 200 trades. Reported for all, looked at once: 2023-01..2026-09 on the
//  12 coins, and the 25 unseen coins 2020-01..2026-09.
//  Gate (chosen variant): on 2023-2026 >= 200 trades, PF >= 1.15, average R > 0 with the 95% interval above 0, and
//  positive with 2x fee and slippage; on the unseen coins average R > 0 and PF >= 1.1.
// Usage: node whale.js BASE_COINS UNSEEN_COINS   (bars from ../evidence/bars: <COIN>_<tf>.json, <COIN>_funding.json)
"use strict";
const fs = require("fs"), path = require("path");
const [BASE, UNSEEN] = process.argv.slice(2, 4).map(x => x.split(","));
const BARS = path.resolve(__dirname, "../evidence/bars"), H = 3600000, D = 86400000, Y = y => Date.UTC(y, 0, 1), END = Date.UTC(2026, 9, 1);
const RISK = 0.0025, FEE = 0.0005, SLIP = 0.0002, TFS = ["1h", "4h"], IDEAS = ["sweep", "crowd", "both"];
const rd = f => { const p = path.join(BARS, f); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null; };
function load(c, tf) {
  const b = rd(`${c}_${tf}.json`), f = rd(`${c}_funding.json`);
  if (!b || !f) return null;
  const bars = b.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] }));
  // ATR(14), Wilder
  let atr = 0; bars.forEach((x, i) => { const tr = i ? Math.max(x.h - x.l, Math.abs(x.h - bars[i - 1].c), Math.abs(x.l - bars[i - 1].c)) : x.h - x.l; atr = i < 14 ? (atr * i + tr) / (i + 1) : (atr * 13 + tr) / 14; x.atr = atr; });
  // funding: cumulative sum for the 3-day window and per-bar funding paid
  let k = 0, sum = 0; const win = [];
  bars.forEach(x => {
    const end = x.t + (tf === "1h" ? H : 4 * H);
    x.fund = 0;
    while (k < f.length && f[k][0] < end) { win.push(f[k]); sum += f[k][1]; if (f[k][0] >= x.t) x.fund += f[k][1]; k++; }
    while (win.length && win[0][0] < end - 3 * D) sum -= win.shift()[1];
    x.fAnn = 100 * sum / 3 * 365;
  });
  return bars;
}
function signals(b, i, idea) {
  if (i < 21) return 0;
  const x = b[i]; let lo = Infinity, hi = -Infinity, clo = Infinity, chi = -Infinity;
  for (let j = i - 20; j < i; j++) { lo = Math.min(lo, b[j].l); hi = Math.max(hi, b[j].h); clo = Math.min(clo, b[j].c); chi = Math.max(chi, b[j].c); }
  const mid = (x.h + x.l) / 2;
  const sw = x.l < lo && x.c > lo && x.c > mid ? 1 : x.h > hi && x.c < hi && x.c < mid ? -1 : 0;
  const cr = x.fAnn > 30 && x.c >= chi ? -1 : x.fAnn < -10 && x.c <= clo ? 1 : 0;
  if (idea === "sweep") return sw;
  if (idea === "crowd") return cr;
  return sw && ((sw < 0 && x.fAnn > 30) || (sw > 0 && x.fAnn < -10)) ? sw : 0;
}
function trades(b, idea, from, to, k) {
  const out = []; let i = 21;
  while (i < b.length - 1) {
    const x = b[i], dir = x.t >= from && x.t < to ? signals(b, i, idea) : 0;
    if (!dir) { i++; continue; }
    const e = b[i + 1].o * (1 + dir * SLIP * k);
    const stop = idea === "crowd" ? e - dir * 2 * x.atr : (dir > 0 ? x.l - 0.1 * x.atr : x.h + 0.1 * x.atr);
    const risk = Math.abs(e - stop);
    if (risk < 0.002 * e || risk > 4 * x.atr || dir * (e - stop) <= 0) { i++; continue; }
    const tp = e + dir * 2 * risk; let exit = null, j = i + 1, fund = 0;
    for (; j < b.length && j <= i + 20; j++) {
      const y = b[j]; fund += y.fund;
      const hitS = dir > 0 ? y.l <= stop : y.h >= stop, hitT = dir > 0 ? y.h >= tp : y.l <= tp;
      if (hitS) { exit = (dir > 0 ? Math.min(y.o, stop) : Math.max(y.o, stop)) * (1 - dir * SLIP * k); break; }
      if (hitT) { exit = dir > 0 ? Math.max(y.o, tp) : Math.min(y.o, tp); break; }
    }
    if (exit === null) { j = Math.min(i + 20, b.length - 1); exit = b[j].c * (1 - dir * SLIP * k); }
    const pnl = dir * (exit - e) - FEE * k * (e + exit) + dir * fund * e;   // a short receives positive funding
    out.push({ t: b[i + 1].t, x: b[j].t, r: pnl / risk });
    i = j + 1;
  }
  return out;
}
function stats(tr) {
  const n = tr.length; if (!n) return { n: 0 };
  const rs = tr.map(t => t.r), m = rs.reduce((a, v) => a + v, 0) / n, sd = Math.sqrt(rs.reduce((a, v) => a + (v - m) ** 2, 0) / Math.max(1, n - 1)), se = sd / Math.sqrt(n);
  const gp = rs.filter(v => v > 0).reduce((a, v) => a + v, 0), gl = -rs.filter(v => v < 0).reduce((a, v) => a + v, 0);
  const ev = tr.slice().sort((a, b) => a.x - b.x); let eq = 1, peak = 1, dd = 0;
  ev.forEach(t => { eq *= 1 + RISK * t.r; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); });
  const yrs = Math.max(0.25, (ev[ev.length - 1].x - ev[0].t) / (365.25 * D)), cagr = 100 * (Math.pow(eq, 1 / yrs) - 1);
  return { n, win: +(100 * rs.filter(v => v > 0).length / n).toFixed(1), avgR: +m.toFixed(3), ci: [+(m - 1.96 * se).toFixed(3), +(m + 1.96 * se).toFixed(3)],
    pf: gl ? +(gp / gl).toFixed(2) : null, cagr: +cagr.toFixed(2), maxDD: +(100 * dd).toFixed(2), mar: dd ? +(cagr / (100 * dd)).toFixed(2) : null };
}
const cache = {};
const run = (coins, tf, idea, from, to, k) => coins.flatMap(c => { const key = c + tf; if (!(key in cache)) cache[key] = load(c, tf); return cache[key] ? trades(cache[key], idea, from, to, k) : []; });
const out = { generated: new Date().toISOString().slice(0, 10), variants: {} };
for (const tf of TFS) for (const idea of IDEAS) {
  const id = idea + "_" + tf;
  out.variants[id] = { select: stats(run(BASE, tf, idea, Y(2020), Y(2023), 1)), holdout: stats(run(BASE, tf, idea, Y(2023), END, 1)),
    holdout2x: stats(run(BASE, tf, idea, Y(2023), END, 2)), unseen: stats(run(UNSEEN, tf, idea, Y(2020), END, 1)) };
  console.log(id, JSON.stringify(out.variants[id]));
}
const ok = Object.entries(out.variants).filter(([, v]) => v.select.n >= 200).sort((a, b) => (b[1].select.mar || -1e9) - (a[1].select.mar || -1e9));
const [cid, c] = ok[0] || [null, null];
out.chosen = cid;
out.gate = c ? { trades: c.holdout.n >= 200, pf: (c.holdout.pf || 0) >= 1.15, avgR: c.holdout.ci && c.holdout.ci[0] > 0, cost2x: (c.holdout2x.avgR || 0) > 0,
  unseen: (c.unseen.avgR || 0) > 0 && (c.unseen.pf || 0) >= 1.1 } : null;
out.pass = !!out.gate && Object.values(out.gate).every(Boolean);
console.log("chosen on 2020-2022:", cid, JSON.stringify(out.gate), "PASS", out.pass);
fs.writeFileSync(path.join(__dirname, "whale.json"), JSON.stringify(out, null, 1) + "\n");
