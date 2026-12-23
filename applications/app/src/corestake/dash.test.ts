import assert from "node:assert/strict";
import { test } from "node:test";
import { bridge, claimsAhead, dilutedParts, largest, overTime, payouts, propertyMonths, raisedByYear, saleCurve, seriesOf, vestingAhead } from "./dash.ts";
import { demoBook } from "./demo.ts";
import { capTable, replay } from "./ledger.ts";
import { newBook, newClass } from "./model.ts";
import { nav } from "./modeling.ts";
import { REPORTS, runReport } from "./reports.ts";

const ON = "2026-12-22";
const b = demoBook(ON);
const st = replay(b, ON);
const ss = seriesOf(b);
const sum = (x: number[]) => x.reduce((p, q) => p + q, 0);
const near = (x: number, y: number, by = 0.05) => assert.ok(Math.abs(x - y) <= by, `${x} is not ${y}`);

test("the ownership charts add up to the cap table, today and on every day drawn", () => {
  near(sum(dilutedParts(b, st, ss)), capTable(b, st).full);
  near(sum(largest(b, st, 5).map((x) => x.percent)) + (100 * capTable(b, st).pool) / capTable(b, st).full, 100, 1e-6);
  const t = overTime(b, ON, ss);
  assert.equal(t.at(-1)!.label, ON);
  for (const r of t) near(sum(r.parts), capTable(b, replay(b, r.label)).full);
});

test("a long ledger is drawn at no more than about 60 days, first and last kept", () => {
  const e = b.entries[0]!;
  const day = (i: number) => new Date(Date.UTC(2010, 0, 1 + i * 7)).toISOString().slice(0, 10);
  const t = overTime({ ...b, entries: Array.from({ length: 400 }, (_, i) => ({ ...e, id: `x${i}`, seq: i + 1, date: day(i), ...(e.type === "issue" ? { sec: { ...e.sec, secId: `s${i}`, no: `Z-${i}` } } : {}) })) }, ON, ss);
  assert.ok(t.length > 50 && t.length <= 61);
  assert.equal(t[0]!.label, day(0));
});

test("money raised by year adds up to every issue, note and exercise", () => {
  const all = st.applied.reduce((a, e) => a + (e.type === "issue" ? e.qty * e.price : e.type === "note" ? e.amount : e.type === "exercise" ? e.paid : 0), 0);
  near(sum(raisedByYear(st, ss).map((r) => sum(r.parts))), all, 1);
});

test("a sale is shared out to the last dollar at every price, and nobody gets less at a higher one", () => {
  const c = saleCurve(b, st, ON, ss, 57_000_000);
  assert.equal(c[0]!.value, 0);
  c.forEach((p, i) => {
    near(sum(p.parts), p.value, 1);
    if (i) p.parts.forEach((x, j) => assert.ok(x >= c[i - 1]!.parts[j]! - 1));
  });
});

test("what is paid before common matches the capital stack report", () => {
  const t = runReport(REPORTS.find((r) => r.id === "stack")!, b, { asOf: ON, from: ON, year: 2026, projects: [] });
  near(sum(claimsAhead(b, st, ON).map((x) => x.amount)), sum(t.rows.map((r) => Number(r[3] ?? 0))));
});

test("the value steps end at the net", () => {
  const v = nav(b, st, [], ON);
  const s = bridge(v);
  assert.equal(s.at(-1)!.to, v.net);
  near(sum(s.slice(0, -1).map((x) => x.to - x.from)), v.net);
});

test("vesting, wells and payout read from the record", () => {
  const v = vestingAhead(st, ON);
  assert.equal(v[0]!.label, "2026 Q4");
  assert.ok(sum(v.map((r) => r.parts[0]!)) > 0);
  assert.ok(propertyMonths(b).every((m, i, a) => !i || a[i - 1]!.label < m.label));
  for (const p of payouts(b)) assert.ok(p.percent >= 0 && p.percent <= 100);
});

test("an empty company, or one with many classes, draws without fault", () => {
  const e = newBook("Empty, Inc.", "corporation", "2026-01-01T00:00:00.000Z");
  const s0 = replay(e, ON);
  assert.deepEqual([overTime(e, ON, seriesOf(e)), raisedByYear(s0, seriesOf(e)), saleCurve(e, s0, ON, seriesOf(e), 0), largest(e, s0), vestingAhead(s0, ON)], [[], [], [], [], []]);
  const many = seriesOf({ ...e, classes: Array.from({ length: 7 }, (_, i) => newClass(`Series ${i}`, `S${i}`, "preferred")) });
  assert.equal(Math.max(...many.map((s) => s.slot)), 6);
  assert.equal(many.find((s) => s.key === "rest")!.ids.length, 4);
});
