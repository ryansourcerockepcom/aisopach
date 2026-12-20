import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths } from "./engine/engine.ts";
import { BULK_FIELDS, BULK_GROUPS, bulkEdit, bulkEditMany, copyWell, newWell, sharedValue } from "./wells.ts";
import { demoBook, runOne, type WellCase } from "./workbench.ts";

const book = demoBook("2026-11");
const s = book.settings;
const pdp = book.cases.find((c) => c.id === "demo-1") as WellCase;
const pud = book.cases.find((c) => c.id === "demo-7") as WellCase;
const run = (c: WellCase) => {
  const r = runOne(c, s);
  assert.equal(r.error, null, r.error ?? "");
  assert.ok(r.econ);
  return r.econ;
};
const base = run(pdp);

test("gas as a ratio to oil follows the GOR exactly (scf/bbl)", () => {
  const e = run({ ...pdp, forecast: { gas: "ratio", ratios: { gor: [{ value: 5000 }] } } });
  for (const r of e.rows.slice(0, 24)) if (r.oil > 0) assert.ok(Math.abs(r.gas / r.oil - 5) < 1e-6);
});

test("segments: a flat period holds the rate, then the decline starts", () => {
  const e = run({
    ...pdp,
    forecast: { oil: "segments", segments: { oil: { segments: [{ kind: "flat", months: 12, qi: 300 }, { kind: "arps", di: 0.5, b: 0.9, dmin: 0.07 }] } } },
  });
  const first = e.rows.slice(0, 11).map((r) => r.oil / Number(r.month.slice(5) === "02" ? 28 : 30));
  assert.ok(Math.max(...first) / Math.min(...first) < 1.2);
  assert.ok((e.rows[30]?.oil ?? 0) < (e.rows[3]?.oil ?? 0));
});

test("an exponential fit and a later fit window change the forecast", () => {
  const ex = run({ ...pdp, forecast: { form: "exponential" } });
  assert.notEqual(Math.round(ex.eur.oil), Math.round(base.eur.oil));
  const late = run({ ...pdp, forecast: { fitFrom: addMonths(s.asOf, -9) } });
  assert.notEqual(Math.round(late.eur.oil), Math.round(base.eur.oil));
});

test("water set by hand is forecast and costs disposal", () => {
  const e = run({ ...pdp, forecast: { water: "manual", waterManual: { qi: 2000, di: 0.3, b: 0.5, dmin: 0.06 } } });
  assert.ok((e.rows[0]?.water ?? 0) > 50_000);
  assert.ok(e.waterCost > base.waterCost);
});

test("overhead and plugging lower value; no economic limit runs longer", () => {
  const oh = run({ ...pdp, econ: { overheadPerMonth: 1500, aroUsd: 120_000 } });
  assert.ok((oh.pv["10"] ?? 0) < (base.pv["10"] ?? 0));
  assert.ok(oh.aro > 0);
  const capped = run({ ...pdp, econ: { econLimit: { maxLifeMonths: 60 } } });
  assert.ok(capped.lifeMonths <= 60 && capped.lifeMonths < base.lifeMonths);
});

test("a well's own differential and state severance change its revenue", () => {
  const wide = run({ ...pdp, econ: { market: { oil_diff: -12 } } });
  assert.ok(wide.revenue < base.revenue);
  const nm = run({ ...pdp, econ: { severance: { state: "NM" } } });
  assert.notEqual(Math.round(nm.taxes), Math.round(base.taxes));
});

test("an interest that changes at payout lowers the net after payout", () => {
  const c = { ...pud, reversion: { trigger: "payout" as const, payoutMultiple: 1, wi: 0.25, nri: 0.1875 } };
  const e = run(c);
  const plain = run(pud);
  assert.ok(e.reversionMonth);
  assert.ok(e.net.boe < plain.net.boe);
});

test("income tax on a well gives an after-tax value below the before-tax one", () => {
  const e = run({ ...pud, econ: { tax: { enabled: true } } });
  assert.ok((e.atPv["10"] ?? 0) < (e.pv["10"] ?? 0));
});

test("a type curve share scales the new well's volumes", () => {
  const half = run({ ...pud, typeCurveFactor: 0.5 });
  const full = run(pud);
  assert.ok(Math.abs(half.eur.oil / full.eur.oil - 0.5) < 0.02);
});

test("bulk edit sets one input across the chosen wells only", () => {
  const ids = ["demo-1", "demo-2"];
  const b = bulkEdit(book, ids, "loeFixed", 9000);
  assert.deepEqual(
    b.cases.filter((c) => ids.includes(c.id)).map((c) => c.loeFixed),
    [9000, 9000],
  );
  assert.equal(b.cases.find((c) => c.id === "demo-3")?.loeFixed, 6500);
  const d = bulkEdit(book, ["demo-7"], "delay", 6);
  assert.equal(d.cases.find((c) => c.id === "demo-7")?.startMonth, addMonths(pud.startMonth ?? "", 6));
  const o = bulkEdit(book, ids, "oil_diff", -5);
  assert.equal(o.cases[0]?.econ?.market?.oil_diff, -5);
  assert.ok(BULK_FIELDS.every((f) => f.label));
});

test("bulk edit sets many inputs across the chosen wells in one step", () => {
  const ids = ["demo-1", "demo-2"];
  const b = bulkEditMany(book, ids, { category: "PDNP", wi: 0.5, nri: 0.4, leaseEnd: "2030-06", oil_diff: -3, nonsense: 1 });
  for (const id of ids) {
    const c = b.cases.find((x) => x.id === id);
    assert.equal(c?.category, "PDNP");
    assert.equal(c?.wi, 0.5);
    assert.equal(c?.nri, 0.4);
    assert.equal(c?.leaseEnd, "2030-06");
    assert.equal(c?.econ?.market?.oil_diff, -3);
  }
  const other = book.cases.find((x) => x.id === "demo-3");
  assert.deepEqual(b.cases.find((x) => x.id === "demo-3"), other);
  assert.equal(bulkEditMany(book, ids, {}), book);
  // Every field sits in a group the panel shows, and the panel can say what the wells hold now.
  assert.ok(BULK_FIELDS.every((f) => BULK_GROUPS.includes(f.group)));
  const picked = b.cases.filter((x) => ids.includes(x.id));
  assert.deepEqual(sharedValue(picked, "wi"), { value: 0.5 });
  assert.equal(sharedValue([...picked, ...b.cases.filter((x) => x.id === "demo-3")], "category") === "mixed" || other?.category === "PDNP", true);
});

test("a well added by hand and a copy both run", () => {
  const n = newWell(book, "Offset 1");
  run(n);
  const c = copyWell(pdp);
  assert.notEqual(c.id, pdp.id);
  assert.equal(Math.round(run(c).pv["10"] ?? 0), Math.round(base.pv["10"] ?? 0));
});

test("a book from before phase 9 (override, no method) forecasts as it did", () => {
  const o = run({ ...pdp, oilOverride: { di: 0.4 } });
  assert.notEqual(Math.round(o.eur.oil), Math.round(base.eur.oil));
  const fit = run({ ...pdp, oilOverride: { di: 0.4 }, forecast: { oil: "fit" } });
  assert.equal(Math.round(fit.eur.oil), Math.round(base.eur.oil));
});

test("moving a new well's first production moves its investments with it", async () => {
  const { withStart } = await import("./wells.ts");
  const c = { startMonth: "2027-05", history: [], capex: [{ month: "2027-03", usd: 5e6 }, { month: "2027-05-01", usd: 1e5 }] } as unknown as Parameters<typeof withStart>[0];
  const p = withStart(c, "2027-09");
  assert.equal(p.startMonth, "2027-09");
  assert.deepEqual(p.capex?.map((x) => x.month), ["2027-07", "2027-09"]);
  const producing = { ...c, history: [{ month: "2026-01", oil: 10, gas: 0 }] } as typeof c;
  assert.equal(withStart(producing, "2027-09").capex, undefined);
});
