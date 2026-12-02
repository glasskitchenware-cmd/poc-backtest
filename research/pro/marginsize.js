// "I put 10% of my capital as margin on every trade": what that sizing does with the app's Trend 4H trades, as a real
// account would see it. Fixed before the run; this measures, it chooses nothing and changes nothing in the app:
//  - Trades: the app's own (Trend.run, scale-out ladder, costs), 12 coins, only trades the app sends (leverage >= 5).
//  - Sizing A (margin share): margin = m% of the equity at entry, leverage = min(10, liquidation-safe), so the stake at
//    the SL = m% x leverage x the stop distance. m = 2, 5, 10, 20.
//  - Sizing B (risk share, as the app): stake at the SL = r% of the equity. r = 0.25, 0.5, 1.
//  - Per period (2020-2022, 2023-2026, all): final equity per 10,000 baht, CAGR, max drawdown, the worst run of
//    losing trades, the largest single-trade loss as % of equity, and whether equity ever fell below 10% (ruin).
//  - Overlapping trades share the equity (each stake set from the equity at its entry), as pyramid.js.
// Usage: node marginsize.js COINS   (4h bars from ../evidence/bars)
const fs = require("fs");
const Trend = require("../../web/trend.js");
const COINS = process.argv[2].split(",");
const H = 3600000, MMR_SAFE = 0.01, Y = y => Date.UTC(y, 0, 1), END = Date.UTC(2026, 9, 1);
const LADDER = JSON.parse(fs.readFileSync("evidence_trend_20261023.json", "utf8")).ladder.tps;
const levLiq = t => Math.max(1, Math.floor(1 / (1.5 * t.risk / t.entry + MMR_SAFE)));
const load = name => { const p = `../evidence/bars/${name}.json`; return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")).map(r => ({ time: r[0], open: r[1], high: r[2], low: r[3], close: r[4] })) : null; };
const all = [];
COINS.forEach(c => { const b = load(c + "_4h"); if (!b) return; Trend.run(b, { tps: LADDER }).trades.filter(t => levLiq(t) >= 5).forEach(t => all.push({ coin: c, entry_time: t.entry_time, exit_time: t.exit_time, r: t.r, stop: t.risk / t.entry, lev: Math.min(10, levLiq(t)) })); });
const SIZES = [["margin", 2], ["margin", 5], ["margin", 10], ["margin", 20], ["risk", 0.25], ["risk", 0.5], ["risk", 1]];
function sim(tr, kind, v, from, to) {
  const ev = [], stake = {};
  tr.forEach((t, i) => { ev.push({ time: t.entry_time, k: 1, i }); ev.push({ time: Math.max(t.exit_time, t.entry_time + 1), k: 0, i }); });
  ev.sort((a, b) => a.time - b.time || a.k - b.k);
  let eq = 1, peak = 1, dd = 0, ruin = false, worst = 0, run = 0, maxRun = 0, sumRisk = 0;
  for (const e of ev) {
    const t = tr[e.i];
    if (e.k === 1) { const f = kind === "margin" ? v / 100 * t.lev * t.stop : v / 100; stake[e.i] = eq * f; sumRisk += 100 * f; continue; }
    const pnl = stake[e.i] * t.r, before = eq;
    eq = Math.max(0, eq + pnl); peak = Math.max(peak, eq); dd = Math.max(dd, peak > 0 ? 1 - eq / peak : 1);
    if (pnl < 0) { worst = Math.max(worst, -pnl / before); run++; maxRun = Math.max(maxRun, run); } else run = 0;
    if (eq < 0.1) ruin = true;
  }
  const yrs = (to - from) / (365.25 * 24 * H), cagr = eq > 0 ? 100 * (Math.pow(eq, 1 / yrs) - 1) : -100;
  return { size: kind + " " + v + "%", end10k: Math.round(10000 * eq), cagr: +cagr.toFixed(1), maxDD: +(100 * dd).toFixed(1), worstTradePct: +(100 * worst).toFixed(1),
    losingRun: maxRun, avgRiskPct: +(sumRisk / tr.length).toFixed(2), ruin };
}
const out = { generated: new Date().toISOString().slice(0, 10), coins: COINS, trades: all.length,
  stopPct: (() => { const s = all.map(t => 100 * t.stop).sort((a, b) => a - b); return { p25: +s[Math.floor(s.length / 4)].toFixed(2), median: +s[Math.floor(s.length / 2)].toFixed(2), p75: +s[Math.floor(3 * s.length / 4)].toFixed(2) }; })(),
  periods: {} };
for (const [k, from, to] of [["2020-2022", Y(2020), Y(2023)], ["2023-2026", Y(2023), END], ["2020-2026", Y(2020), END]]) {
  const tr = all.filter(t => t.entry_time >= from && t.entry_time < to);
  out.periods[k] = { n: tr.length, rows: SIZES.map(([kind, v]) => sim(tr, kind, v, from, to)) };
  console.log(`== ${k} (${tr.length} trades)`); out.periods[k].rows.forEach(r => console.log("  " + JSON.stringify(r)));
}
console.log("stop distance %", JSON.stringify(out.stopPct));
fs.writeFileSync("marginsize.json", JSON.stringify(out, null, 1) + "\n");
