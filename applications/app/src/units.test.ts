import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths } from "./engine/engine.ts";
import { compileUnit, groupIncomeTax, leftOutOfTotals, newUnit, sumHistory, unitStatus, waterfloodVolumes } from "./units.ts";
import { demoBook, evaluate, type Book } from "./workbench.ts";

const book = (): Book => demoBook();

test("sum history adds members month by month", () => {
  const b = book();
  const [a, c] = b.cases.filter((x) => x.history.length).slice(0, 2);
  const h = sumHistory([a!, c!]);
  const m = a!.history[0]!.month;
  const want = a!.history[0]!.oil + (c!.history.find((x) => x.month === m)?.oil ?? 0);
  assert.equal(h.find((x) => x.month === m)?.oil, want);
});

test("aggregate unit: compiled forecast equals the members' to the end of their forecasts; members leave the totals", () => {
  const b0 = book();
  const ids = b0.cases.filter((x) => x.history.length).slice(0, 2).map((x) => x.id);
  let u = newUnit(b0, "nonGel", ids, "Battery A");
  let b: Book = { ...b0, cases: [...b0.cases, u] };
  assert.equal(unitStatus(b, u), "never");
  const ev0 = evaluate(b);
  u = { ...u, ...compileUnit(b, u, ev0.runs) };
  b = { ...b, cases: b.cases.map((x) => (x.id === u.id ? u : x)) };
  assert.equal(unitStatus(b, u), "compiled");
  const ev = evaluate(b);
  const ue = ev.runs.get(u.id)?.econ;
  assert.ok(ue, ev.runs.get(u.id)?.error ?? "no run");
  // Non-GEL: the group's gross oil is the members' own gross oil (each to its own limit), within a barrel a month.
  const membersOil = ids.reduce((a, id) => a + (ev0.runs.get(id)?.econ?.gross.oil ?? 0), 0);
  assert.ok(Math.abs(ue!.gross.oil - membersOil) / membersOil < 0.02, `${ue!.gross.oil} vs ${membersOil}`);
  assert.ok(leftOutOfTotals(b).has(ids[0]!));
  // A member changes: the group is Unresolved until compiled again.
  const changed = { ...b, cases: b.cases.map((x) => (x.id === ids[0] ? { ...x, loeFixed: x.loeFixed + 1 } : x)) };
  assert.equal(unitStatus(changed, u), "unresolved");
});

test("GEL unit: members stop together", () => {
  const b0 = book();
  const ids = b0.cases.filter((x) => x.history.length).slice(0, 3).map((x) => x.id);
  const u = newUnit(b0, "gel", ids, "GEL");
  const b: Book = { ...b0, cases: [...b0.cases, u] };
  const ev = evaluate(b);
  const ends = ids.map((id) => ev.runs.get(id)?.econ?.lastMonth);
  assert.ok(ends.every((x) => x === ends[0]), JSON.stringify(ends));
  assert.equal(ev.runs.get(u.id)?.econ, null);
});

test("waterflood: oil is total fluid over WOR + 1", () => {
  const v = waterfloodVolumes({ fluidPerWell: { qi: 100, di: 0.0001, b: 0, dmin: 0 }, wells: [{ month: "2027-01", count: 2 }], wor: [{ value: 4 }], gorScf: 1000 }, "2027-01", 3);
  const days = 31;
  assert.ok(Math.abs(v.oil[0]! - (200 * days) / 5) < 1);
  assert.ok(Math.abs(v.water[0]! - v.oil[0]! * 4) < 1e-6);
  assert.ok(Math.abs(v.gas[0]! - v.oil[0]!) < 1e-6);
  void addMonths;
});

test("income tax group: combined return", () => {
  const b0 = book();
  const ids = b0.cases.filter((x) => x.history.length).slice(0, 2).map((x) => x.id);
  const u = newUnit(b0, "incomeTax", ids, "Tax");
  const b: Book = { ...b0, cases: [...b0.cases, u] };
  const ev = evaluate(b);
  const t = groupIncomeTax(b, u, ev.runs);
  assert.ok(t.total > 0);
  assert.ok(t.atCf < t.netCf);
});
