import assert from "node:assert/strict";
import { test } from "node:test";
import { borrowingBase, DEFAULT_BANK } from "./banks.ts";
import { checkBook } from "./checks.ts";
import { addMonths } from "./engine/engine.ts";
import { bookCases } from "./operators.ts";
import { demoBook, evaluate, type WellCase } from "./workbench.ts";
import { addZone, removeZone, wellOf, zoneReady, zonesBelow } from "./zones.ts";

const base = demoBook("2026-11");
const ev0 = evaluate(base);
const well = base.cases.find((c) => c.category === "PDP" && c.interest !== "royalty" && ev0.runs.get(c.id)?.econ?.economicLimitHit) as WellCase;

test("a behind-pipe zone starts the month after the zone above stops, plus the delay, and pays the recompletion then", () => {
  assert.ok(well);
  const { book, zone } = addZone(base, well, ev0.runs, { delayMonths: 2, recompleteUsd: 300_000 });
  assert.equal(zone.category, "PDNP");
  const { runs, starts } = zoneReady(book);
  const above = runs.get(well.id)?.econ;
  const z = runs.get(zone.id)?.econ;
  assert.ok(above?.lastMonth && z);
  const stop = addMonths(above.lastMonth, 1);
  assert.equal(starts.get(zone.id)?.start, addMonths(stop, 2));
  assert.equal(z.rows.find((r) => r.capex > 0)?.month, stop);
  assert.ok(Math.abs(z.capex - 300_000 * well.wi) < 1e-6);
  const firstOil = z.rows.find((r) => r.oil + r.gas > 0)?.month;
  assert.equal(firstOil, addMonths(stop, 2));
  assert.ok(z.net.boe > 0);
});

test("the well is plugged once, after its last zone", () => {
  const withAro: WellCase = { ...well, econ: { ...(well.econ ?? {}), aroUsd: 80_000 } };
  const b0 = { ...base, cases: base.cases.map((c) => (c.id === well.id ? withAro : c)) };
  // A short-lived first zone, so the second one gets its turn within the forecast.
  const steep = { qi: 40, di: 0.9, b: 0.5, dmin: 0.4 };
  const a = addZone(b0, withAro, ev0.runs, { oil: steep, gas: { ...steep, qi: 120 } });
  const tiny = { qi: 8, di: 0.95, b: 0, dmin: 0.9 };
  const b = addZone(a.book, withAro, ev0.runs, { oil: tiny, gas: { ...tiny, qi: 20 } });
  assert.deepEqual(zonesBelow(b.book, well.id).map((z) => z.id), [a.zone.id, b.zone.id]);
  assert.equal(wellOf(b.book, b.zone).id, well.id);
  const { runs } = zoneReady(b.book);
  assert.equal(runs.get(well.id)?.econ?.aro, 0);
  assert.equal(runs.get(a.zone.id)?.econ?.aro, 0);
  assert.ok((runs.get(b.zone.id)?.econ?.aro ?? 0) > 0);
  // Removing the middle zone hands the last one up to the producing zone.
  const r = removeZone(b.book, a.zone.id);
  assert.equal(r.cases.find((c) => c.id === b.zone.id)?.zone?.parentId, well.id);
});

test("the zone books separately and every screen sees the same start", () => {
  const { book, zone } = addZone(base, well, ev0.runs);
  const ev = evaluate(book);
  assert.ok(ev.runs.get(zone.id)?.econ?.net.boe);
  const bc = bookCases(book, "1P").cases.find((c) => c.id === zone.id);
  assert.equal(bc?.input.forecast.firstProdMonth, zoneReady(book).starts.get(zone.id)?.start);
  assert.ok(borrowingBase(book, DEFAULT_BANK).byCase.some((x) => x.id === zone.id));
  assert.deepEqual(checkBook(book, ev.runs).filter((i) => i.caseId === zone.id && i.severity === "error"), []);
});

test("a zone under a zone that never stops waits, and books nothing", () => {
  const forever = base.cases.find((c) => !ev0.runs.get(c.id)?.econ?.economicLimitHit && c.history.length) as WellCase;
  assert.ok(forever);
  const { book, zone } = addZone(base, forever, ev0.runs);
  const r = zoneReady(book);
  assert.equal(r.starts.get(zone.id)?.start, null);
  assert.equal(r.runs.get(zone.id)?.econ?.net.boe ?? 0, 0);
});
