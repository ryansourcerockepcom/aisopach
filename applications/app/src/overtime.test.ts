// Release 2 in the book: a well's changes over time reach the engine, and change its figures.
import assert from "node:assert/strict";
import { test } from "node:test";
import { demoBook, inputFor, runOne, type WellCase } from "./workbench.ts";

const book = demoBook();
const wi = book.cases.find((c) => (c.interest ?? "wi") === "wi" && c.history.length > 0) as WellCase;
const s = book.settings;

test("a well with nothing over time sends the engine nothing new", () => {
  const i = inputFor(wi, s);
  for (const k of ["costSteps", "marketSteps", "priceSteps", "npi", "capexEscPct", "escStart", "loeOilBbl", "loeGasMcf"] as const)
    assert.equal(i[k], undefined, k);
});

test("reversions on a return hurdle or a volume, and gas and NGL interests, become ownership steps", () => {
  const c: WellCase = { ...wi, nriGas: 0.3, reversion: { trigger: "irr", irrHurdle: 0.2, wi: 0.4, nri: 0.32, nriGas: 0.25 } };
  const steps = inputFor(c, s).ownership?.steps ?? [];
  assert.equal(steps[0]?.nriGas, 0.3);
  assert.equal(steps[1]?.trigger, "irr");
  assert.equal(steps[1]?.irrHurdle, 0.2);
  assert.equal(steps[1]?.nriGas, 0.25);
  const v = inputFor({ ...wi, reversion: { trigger: "volume", cumBoe: 5000, wi: 0.4, nri: 0.32 } }, s).ownership?.steps ?? [];
  assert.equal(v[1]?.trigger, "volume");
  assert.equal(v[1]?.cumBoe, 5000);
});

test("project escalation settings reach every well; the well's own win", () => {
  const ps = { ...s, capexEscPct: 0.04, escStart: "2027-06" };
  assert.equal(inputFor(wi, ps).capexEscPct, 0.04);
  assert.equal(inputFor(wi, ps).escStart, "2027-06");
  assert.equal(inputFor({ ...wi, econ: { ...(wi.econ ?? {}), capexEscPct: 0.07 } }, ps).capexEscPct, 0.07);
});

test("a cost-free interest takes fixed prices but never costs or an NPI", () => {
  const roy: WellCase = { ...wi, interest: "royalty", econ: { priceSteps: [{ from: "2027-01", oil: 90 }], costSteps: [{ from: "2027-01", loeFixed: 1 }], npi: { pct: 0.5 } } };
  const i = inputFor(roy, s);
  assert.ok(i.priceSteps?.length);
  assert.equal(i.costSteps, undefined);
  assert.equal(i.npi, undefined);
});

test("an NPI and higher dated costs lower the well's value", () => {
  const base = runOne(wi, s).econ;
  const npi = runOne({ ...wi, econ: { ...(wi.econ ?? {}), npi: { pct: 0.3 } } }, s).econ;
  const costly = runOne({ ...wi, econ: { ...(wi.econ ?? {}), costSteps: [{ from: "2027-06", loeFixed: wi.loeFixed * 2 + 1000 }] } }, s).econ;
  assert.ok(base && npi && costly);
  assert.ok(npi.netCf < base.netCf);
  assert.ok(costly.netCf < base.netCf);
});
