import assert from "node:assert/strict";
import { test } from "node:test";
import { scaledRate, severanceFor } from "./engine/engine.ts";
import { STATE_SEVERANCE } from "./engine/severance.ts";
import { demoBook, runOne, stateTaxTable, type WellCase } from "./workbench.ts";

test("33 states ship, and a project's change to one sits on top", () => {
  assert.equal(Object.keys(STATE_SEVERANCE).length, 33);
  const t = stateTaxTable({ stateTaxes: { TX: { oil: 0.05 } } });
  assert.equal(t.TX!.base.oil, 0.05);
  assert.equal(t.TX!.base.gas, 0.075);
});

test("sliding scales take the tier's rate; tranches charge each slice", () => {
  const sl = { stream: "oil" as const, by: "price" as const, kind: "sliding" as const, tiers: [{ upTo: 50, rate: 0.03 }, { upTo: null, rate: 0.05 }] };
  assert.equal(scaledRate(sl, 40, 10), 0.03);
  assert.equal(scaledRate(sl, 70, 10), 0.05);
  const tr = { stream: "oil" as const, by: "rate" as const, kind: "tranche" as const, tiers: [{ upTo: 10, rate: 0.02 }, { upTo: null, rate: 0.06 }] };
  // 20 bbl/d: 10 at 2% and 10 at 6% → 4% on the whole.
  assert.ok(Math.abs(scaledRate(tr, 70, 20) - 0.04) < 1e-12);
});

test("a tax model's dollar rate, local tax and credit pool change the taxes", () => {
  const book = demoBook();
  const c = book.cases.find((x) => (x.interest ?? "wi") === "wi" && x.history.length > 0) as WellCase;
  const base = runOne({ ...c, econ: { ...(c.econ ?? {}), taxModelId: "m" } }, { ...book.settings, taxModels: [{ id: "m", name: "M", oil: 0.05, gas: 0.05 }] });
  const more = runOne(
    { ...c, econ: { ...(c.econ ?? {}), taxModelId: "m" } },
    { ...book.settings, taxModels: [{ id: "m", name: "M", oil: 0.05, gas: 0.05, oilPerBbl: 1, local: 0.01 }] },
  );
  assert.ok((more.econ?.taxes ?? 0) > (base.econ?.taxes ?? 0));
  const pool = runOne(
    { ...c, econ: { ...(c.econ ?? {}), taxModelId: "m" } },
    { ...book.settings, taxModels: [{ id: "m", name: "M", oil: 0.05, gas: 0.05, creditPool: 1000 }] },
  );
  assert.ok(Math.abs((base.econ?.taxes ?? 0) - (pool.econ?.taxes ?? 0) - 1000) < 1);
  const r = severanceFor({ source: "model", model: { oil: 0.1, gas: 0.2, name: "x" } }, { sev_tax_oil_pct: 0, sev_tax_gas_pct: 0 }, "2027-01");
  assert.equal(r.oil, 0.1);
  assert.equal(r.basis, "x");
});

test("streams settings move taxes and costs onto another interest", () => {
  const book = demoBook();
  const c0 = book.cases.find((x) => (x.interest ?? "wi") === "wi" && x.history.length > 0) as WellCase;
  const c = { ...c0, wi: 1, nri: 0.75, interest: "wi" as const, reversion: null };
  const base = runOne(c, book.settings).econ!;
  const gross = runOne({ ...c, econ: { ...(c.econ ?? {}), streams: { tax: "gross", adVal: "gross" } } }, book.settings).econ!;
  // Taxes on 8/8 instead of the 75% revenue interest: a third more each month (a little less in all, as the life is cut sooner).
  const r = gross.taxes / base.taxes;
  assert.ok(r > 1.3 && r <= 1 / 0.75 + 1e-9, `${r}`);
  const opNri = runOne(c, { ...book.settings, streams: { opex: "nri" } }).econ!;
  assert.ok(opNri.loe < base.loe);
});
