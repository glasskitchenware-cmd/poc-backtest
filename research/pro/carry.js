// Funding carry, as trading firms run it: buy the coin on spot and short the same amount of the USD-M perpetual, so the
// price cancels out and the position collects the funding the shorts are paid. Fixed before the run:
//  - Sleeves: capital split equally across the coins; a sleeve is either in the hedge or in cash (0%). Inside a sleeve
//    the short is at 3x, so 3/4 buys spot and 1/4 is the short's margin: the hedge is 75% of the sleeve.
//  - Daily decision at 00:00 UTC from the funding paid over the last L days, annualised: enter above T, leave below T/2.
//    Candidates: always on; L = 3 or 7 days x T = 10, 20 or 30% a year.
//  - P&L: funding received on the short (on its current value), plus the spot leg minus the perp leg from the daily closes
//    (the basis), minus costs on each entry and exit: spot 0.1% + perp 0.05% taker, 0.02% slippage per leg. When the
//    price has moved 25% since the last rebalance the hedge is rebalanced (the short's margin), paying one round of costs.
//  - Chosen on the 12 coins 2020-2022 by CAGR / max drawdown; adopted only if, after costs, it makes more than 3% a year
//    on 2023-2026 (12 coins) and on the unseen coins 2020-2026, with a max drawdown under 10% on both.
// Usage: node carry.js BASE_COINS UNSEEN_COINS   (bars/<SYM>_funding.json, <SYM>_1d.json, spot_<SYM>_1d.json in ../evidence)
const fs = require("fs");
const [BASE, UNSEEN] = process.argv.slice(2, 4).map(x => x.split(","));
const D = 86400000, Y = y => Date.UTC(y, 0, 1), END = Date.UTC(2026, 9, 1), HEDGE = 0.75;
const COST = 0.001 + 0.0005 + 2 * 0.0002;   // one side of both legs
const rd = p => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null;
function coin(c) {
  const f = rd(`../evidence/bars/${c}_funding.json`), fu = rd(`../evidence/bars/${c}_1d.json`), sp = rd(`../evidence/bars/spot_${c}_1d.json`);
  if (!f || !fu || !sp) return null;
  const spot = new Map(sp.map(r => [r[0], r[4]])), days = fu.map(r => ({ t: r[0], F: r[4], S: spot.get(r[0]) })).filter(d => d.S > 0);
  const fund = new Map(); f.forEach(([t, r]) => { const k = Math.floor(t / D) * D; fund.set(k, (fund.get(k) || 0) + r); });
  days.forEach(d => { d.fund = fund.get(d.t) || 0; });
  return days;
}
const CANDS = [{ id: "always", L: 0, T: -1e9 }];
[3, 7].forEach(L => [10, 20, 30].forEach(T => CANDS.push({ id: `L${L}T${T}`, L, T })));
// One sleeve: daily equity factor series between from and to.
function sleeve(days, C, from, to) {
  let on = false, eq = 1, last = null, ref = 0, inDays = 0, n = 0;
  const curve = [];
  for (let i = 1; i < days.length; i++) {
    const d = days[i], p = days[i - 1];
    if (d.t < from || d.t >= to) continue;
    n++;
    if (on) {   // the day just ended: funding on the short, basis on both legs
      const r = HEDGE * (d.fund * d.F / last.F + (d.S / last.S - 1) - (d.F / last.F - 1));
      eq *= 1 + r; inDays++;
      if (Math.abs(d.S / ref - 1) > 0.25) { eq *= 1 - HEDGE * 2 * COST; ref = d.S; }
      last = d;
    }
    let sig = 0;
    if (C.L) { let s = 0, k = 0; for (let j = i; j > i - C.L && j >= 0; j--) { s += days[j].fund; k++; } sig = 100 * s / k * 365; }
    if (!on && (C.L === 0 || sig > C.T)) { on = true; eq *= 1 - HEDGE * COST; last = d; ref = d.S; }
    else if (on && C.L && sig < C.T / 2) { on = false; eq *= 1 - HEDGE * COST; }
    curve.push([d.t, eq]);
  }
  return { curve, inPct: n ? 100 * inDays / n : 0 };
}
function portfolio(set, C, from, to) {
  const sl = set.map(days => sleeve(days, C, from, to)).filter(s => s.curve.length);
  if (!sl.length) return null;
  sl.forEach(s => { s.m = new Map(s.curve); });
  const times = [...new Set(sl.flatMap(s => s.curve.map(x => x[0])))].sort((a, b) => a - b);
  let peak = 1, dd = 0, eq = 1; const months = {};
  const lastEq = sl.map(() => 1);
  for (const t of times) {
    sl.forEach((s, k) => { if (s.m.has(t)) lastEq[k] = s.m.get(t); });
    eq = lastEq.reduce((a, v) => a + v, 0) / sl.length;
    peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak);
    months[new Date(t).toISOString().slice(0, 7)] = eq;
  }
  const yrs = (times[times.length - 1] - times[0]) / (365.25 * D), cagr = 100 * (Math.pow(eq, 1 / yrs) - 1);
  const mv = Object.values(months); let worst = 0; for (let i = 1; i < mv.length; i++) worst = Math.min(worst, mv[i] / mv[i - 1] - 1);
  return { coins: sl.length, cagr: +cagr.toFixed(2), maxDD: +(100 * dd).toFixed(2), worstMonth: +(100 * worst).toFixed(2),
    inMarket: +(sl.reduce((a, s) => a + s.inPct, 0) / sl.length).toFixed(1), mar: dd > 0 ? +(cagr / (100 * dd)).toFixed(2) : null };
}
const base = BASE.map(coin).filter(Boolean), unseen = UNSEEN.map(coin).filter(Boolean);
const SETS = { train: [base, Y(2020), Y(2023)], test: [base, Y(2023), END], unseen: [unseen, Y(2020), END], recent12m: [base, END - 365 * D, END] };
const out = { generated: new Date().toISOString().slice(0, 10), coins: { base: base.length, unseen: unseen.length }, candidates: CANDS, sets: {} };
for (const [k, [set, from, to]] of Object.entries(SETS)) {
  out.sets[k] = CANDS.map(C => ({ id: C.id, port: portfolio(set, C, from, to) }));
  console.log("== " + k); out.sets[k].forEach(x => console.log("  " + x.id.padEnd(8) + JSON.stringify(x.port)));
}
const pick = out.sets.train.slice().sort((a, b) => ((b.port || {}).mar || -1e9) - ((a.port || {}).mar || -1e9))[0], j = CANDS.findIndex(C => C.id === pick.id);
const ok = k => { const p = out.sets[k][j].port; return !!p && p.cagr > 3 && p.maxDD < 10; };
out.chosen = pick.id; out.checks = { test: ok("test"), unseen: ok("unseen") }; out.adopt = out.checks.test && out.checks.unseen;
console.log("chosen on 2020-2022:", pick.id, JSON.stringify(out.checks), "adopt", out.adopt);
fs.writeFileSync("carry.json", JSON.stringify(out, null, 1) + "\n");
