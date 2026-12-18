import assert from "node:assert/strict";
import { test } from "node:test";
import { bidAt, bidMetrics, byYear, dataRoomProfile, impliedReturn, packageValue } from "./buyers.ts";
import { demoBook, evaluate, type WellCase } from "./workbench.ts";

const minerals = ["demo-14", "demo-15", "demo-16"];

test("a royalty or ORRI bears no operating cost or capital, and a lease free of deductions earns more", () => {
  const book = demoBook();
  const ev = evaluate(book);
  for (const id of minerals) {
    const e = ev.runs.get(id)?.econ;
    assert.ok(e, id);
    assert.equal(e.loe, 0);
    assert.equal(e.capex, 0);
    assert.ok(e.revenue > 0);
  }
  const smith = book.cases.find((c) => c.id === "demo-14") as WellCase;
  const bears = { ...book, cases: book.cases.map((c) => (c.id === smith.id ? { ...c, deductions: "bears" as const } : c)) };
  const free = ev.runs.get(smith.id)?.econ?.revenue ?? 0;
  const net = evaluate(bears).runs.get(smith.id)?.econ?.revenue ?? 0;
  assert.ok(free > net);
  // The ORRI stops at its lease end.
  const orri = ev.runs.get("demo-16")?.econ;
  const leaseEnd = book.cases.find((c) => c.id === "demo-16")?.leaseEnd ?? "";
  assert.ok(leaseEnd);
  assert.ok((orri?.rows.filter((r) => r.netCf > 0).at(-1)?.month ?? "9999") < leaseEnd);
});

test("a package's value at 10% is the sum of its cases' PV10, and the bid falls as the target return rises", () => {
  const book = demoBook();
  const ev = evaluate(book);
  const p = packageValue(book, ev.runs, minerals, "pdp", true);
  assert.equal(p.cases.length, 3);
  const sum = minerals.reduce((a, id) => a + (ev.runs.get(id)?.econ?.pv["10"] ?? 0), 0);
  assert.ok(Math.abs(bidAt(p, 0.1) - sum) < 1, `${bidAt(p, 0.1)} vs ${sum}`);
  assert.ok(bidAt(p, 0.1) > bidAt(p, 0.15) && bidAt(p, 0.15) > bidAt(p, 0.2));
  const m = bidMetrics(p, bidAt(p, 0.15));
  assert.ok((m.perFlowingBoed ?? 0) > 0);
  assert.ok((m.perPdpBoe ?? 0) > 0);
  assert.ok(Math.abs((m.perNetAcre ?? 0) - m.price / 96) < 1e-6);
  assert.ok((m.paybackMonths ?? 0) > 12);
  assert.ok((m.cashFlowMultiple ?? 0) > 1);
  // Paying the 15% bid earns 15%.
  assert.ok(Math.abs((impliedReturn(p, m.price) ?? 0) - 0.15) < 1e-6);
});

test("risking undeveloped cases lowers the bid, producing wells are never risked", () => {
  const book = demoBook();
  const ev = evaluate(book);
  const ids = book.cases.map((c) => c.id);
  const unrisked = packageValue(book, ev.runs, ids, "1p", false);
  const risked = packageValue(book, ev.runs, ids, "1p", true);
  assert.ok(bidAt(risked, 0.1) < bidAt(unrisked, 0.1));
  assert.ok(risked.cases.filter((c) => c.category === "PDP").every((c) => c.weight === 1));
  assert.ok(risked.cases.filter((c) => c.category === "PUD").every((c) => c.weight === 0.75));
  // Years add up to the months.
  const years = byYear(risked.months);
  assert.ok(Math.abs(years.reduce((a, y) => a + y.netCf, 0) - risked.cf.reduce((a, x) => a + x, 0)) < 1e-3);
});

test("the data room profile joins history and forecast for the chosen wells", () => {
  const book = demoBook();
  const ev = evaluate(book);
  const d = dataRoomProfile(book, ev.runs, minerals);
  assert.ok(d.history.length >= 36);
  assert.ok(d.forecast.length > 12);
  assert.ok((d.history.at(-1)?.month ?? "") < (d.forecast[0]?.month ?? ""));
});
