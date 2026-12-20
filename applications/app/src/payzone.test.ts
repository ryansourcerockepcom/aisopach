import assert from "node:assert/strict";
import { test } from "node:test";
import { arps, buildModel, evaluate, K2_EXAMPLE, problems, roundSig, trailingOf } from "./payzone.ts";

// The K2 model (Lot 169085, Dec 17 2026) printed these; PayZone must reproduce them to the dollar.
const near = (a: number, b: number, tol = 0.5) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test("K2 PV ladder matches the reference model", () => {
  const ev = evaluate(K2_EXAMPLE);
  const [lo, base, hi] = ev.scenarios;
  near(base.pv[0.1], 7051.29);
  near(lo.pv[0.1], 5362.68);
  near(hi.pv[0.1], 8742.55);
  near(base.pv[0], 11631.27);
  near(base.pv[0.15], 5937.26);
  near(base.pv[0.25], 4596.07);
  near(lo.pv[0.4], 3006.39);
  assert.equal(lo.lifeMonths, 165);
  assert.equal(base.lifeMonths, 242);
  near(lo.yr1, 1740.24);
});

test("K2 sensitivity grids match the reference model", () => {
  const ev = evaluate(K2_EXAMPLE);
  near(ev.priceGrid[0.1][0][0], 4272.98); // oil -30%, gas -30%
  near(ev.priceGrid[0.1][3][3], 7051.29);
  near(ev.priceGrid[0.15][0][0], 3666.25);
  near(ev.flatGrid[0][0], 4611.01); // WTI $50, HH $2.50
  near(ev.volGrid[0][0], 2782.38);
  near(ev.scenPrice.Low[0.1][0], 3156.39);
  near(ev.mixYr1.gas, 171.33);
  near(ev.mixYr1.ngl, 407.33);
  near(ev.mixYr1.oil, 1315.64);
  const up = ev.upside.find((u) => u.scenario === "Low" && u.name === "Gas deductions recovered")!;
  near(up.pv10, 5976.92);
  near(up.yr1, 1908.02);
});

test("arps turns terminal and keeps declining", () => {
  const v = arps({ qi: 1000, de: 0.5, b: 1.5, dmin: 0.08 }, 600);
  assert.equal(v.length, 600);
  for (let i = 1; i < v.length; i++) assert.ok(v[i] < v[i - 1]);
  assert.deepEqual(arps({ qi: 0, de: 0.3, b: 1, dmin: 0.1 }, 3), [0, 0, 0]);
});

test("bid range defaults and helpers", () => {
  const ev = evaluate({ ...K2_EXAMPLE, bid: undefined });
  assert.equal(ev.bid.low, 4500);
  assert.equal(ev.bid.high, 5900);
  assert.equal(ev.bid.walkAway, 7100);
  assert.equal(roundSig(23812, "down"), 23000);
  near(trailingOf(K2_EXAMPLE.checks)!, 2741.43, 0.01);
  assert.deepEqual(problems(K2_EXAMPLE), []);
  assert.ok(problems({ ...K2_EXAMPLE, decimal: 2 }).length > 0);
  // A flat deck with no strip runs.
  const m = buildModel({ ...K2_EXAMPLE, strip: [], tail: { hh: 3, wti: 60 } });
  assert.ok(m.pv() > 0);
});
