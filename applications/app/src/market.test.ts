import assert from "node:assert/strict";
import { test } from "node:test";
import { areaFor, demoBook, inputFor, type MarketArea, runOne, type WellCase } from "./workbench.ts";

const book = demoBook("2026-11");
const s = book.settings;
const well = book.cases.find((c) => c.category === "PDP" && c.history.length) as WellCase;
const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

test("shrink cuts sales gas but not the NGL taken from the wellhead gas; fees and POP cut the prices", () => {
  const withNgl = { ...s, market: { ...s.market, ngl_yield_bbl_per_mmcf: 80 } };
  const a = runOne(well, withNgl).econ;
  const b = runOne(well, { ...withNgl, market: { ...withNgl.market, shrink_pct: 0.15 } }).econ;
  assert.ok(a && b);
  const [ra, rb] = [a.rows[0], b.rows[0]];
  assert.ok(ra && rb && close(rb.gas, ra.gas * 0.85) && close(rb.ngl, ra.ngl));
  const f = runOne(well, { ...withNgl, market: { ...withNgl.market, processing_per_mcf: 0.4, pop_pct: 0.8, ngl_tf_per_bbl: 5 } }).econ;
  const rf = f?.rows[0];
  const m = withNgl.market;
  assert.ok(rf && close(rf.gasPrice, Math.max(0, (rf.hh + m.gas_diff) * m.btu_factor * 0.8 - m.gathering_per_mcf - 0.4)));
  assert.ok(rf && close(rf.nglPrice, Math.max(0, rf.wti * m.ngl_pct_wti * 0.8 - 5)));
});

test("a well takes the first matching area's terms, its own over them, or none when told", () => {
  const permian: MarketArea = { id: "a1", name: "Midland", match: { basin: well.basin ?? "" }, market: { gas_diff: -2.5, shrink_pct: 0.1 } };
  const other: MarketArea = { id: "a2", name: "Other", match: { basin: "Nowhere" }, market: { gas_diff: 0.5 } };
  const set = { ...s, areas: [other, permian] };
  assert.equal(areaFor(well, set)?.id, "a1");
  assert.equal(inputFor(well, set).market.gas_diff, -2.5);
  assert.equal(inputFor(well, set).market.oil_diff, s.market.oil_diff);
  const own = { ...well, econ: { ...(well.econ ?? {}), market: { gas_diff: -1 } } };
  assert.equal(inputFor(own, set).market.gas_diff, -1);
  assert.equal(inputFor({ ...well, econ: { ...(well.econ ?? {}), areaId: "none" } }, set).market.gas_diff, s.market.gas_diff);
  assert.equal(inputFor({ ...well, econ: { ...(well.econ ?? {}), areaId: "a2" } }, set).market.gas_diff, 0.5);
  // An area with nothing to match only takes wells set to it.
  assert.equal(areaFor(well, { ...s, areas: [{ id: "x", name: "Empty", match: {}, market: {} }] }), null);
});
