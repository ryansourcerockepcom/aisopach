import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMore, loanSchedule, MORE_REPORTS, waterfall, shares, capitalPlan, depletion } from "./morereports.ts";
import { applyProjection, projectionCsv, readProjectionCsv } from "./projcsv.ts";
import { caseListCsv } from "./caselist.ts";
import { demoPriorBooking, makeBooking } from "./banks.ts";
import { demoBook, evaluate } from "./workbench.ts";

const book = demoBook();
const { runs } = evaluate(book);

test("every report builds on the demo book", () => {
  for (const m of MORE_REPORTS) {
    const t = buildMore(m.id, book, runs);
    assert.ok(t.title.length > 0, m.id);
    assert.ok(Array.isArray(t.rows), m.id);
  }
});

test("waterfall ends at the book's PV10", () => {
  const t = waterfall(book, runs);
  const total = [...runs.values()].reduce((a, r) => a + (r.econ?.pv["10"] ?? 0), 0);
  const last = t.rows.filter((r) => !r._sub).at(-1)!;
  assert.ok(Math.abs(Number(last.running) - total) < 1, `${last.running} vs ${total}`);
});

test("shares add up to one", () => {
  const t = shares(book, runs, "category");
  const s = t.rows.reduce((a, r) => a + Number(r.boeShare), 0);
  assert.ok(Math.abs(s - 1) < 1e-9);
});

test("capital planning totals the WI capital in the runs", () => {
  const t = capitalPlan(book, runs, "year");
  const sum = t.rows.reduce((a, r) => a + Number(r.total), 0);
  const want = book.cases.reduce((a, c) => a + (runs.get(c.id)?.econ?.rows.reduce((x, r) => x + r.capex * r.wi, 0) ?? 0), 0);
  assert.ok(Math.abs(sum - want) < 1);
});

test("loan pays down from cash flow with monthly interest", () => {
  const cash = Array.from({ length: 24 }, (_, i) => ({ month: `2027-${String((i % 12) + 1).padStart(2, "0")}`.replace("2027", i < 12 ? "2027" : "2028"), cf: 10_000 }));
  const s = loanSchedule(cash, 100_000, 12, 1);
  assert.ok(s.paidOff, "paid off");
  const paid = [...s.years.values()].reduce((a, y) => a + y.paid, 0);
  const interest = [...s.years.values()].reduce((a, y) => a + y.interest, 0);
  assert.ok(Math.abs(paid - (100_000 + interest)) < 0.01);
});

test("cost depletion uses up the whole basis", () => {
  const t = depletion(book, runs, 1_000_000);
  const dep = t.rows.reduce((a, r) => a + Number(r.dep), 0);
  assert.ok(Math.abs(dep - 1_000_000) < 0.01);
});

test("variance and migration read a booking", () => {
  const b = { ...book, bookings: [makeBooking(book, "Prior", "2026-01-01", runs)] };
  const moved = { ...b, cases: b.cases.map((c, i) => (i === 0 ? { ...c, category: "PDNP" as const } : c)) };
  const t = buildMore("migration", moved, evaluate(moved).runs);
  assert.equal(t.rows.length, 1);
  assert.equal(t.rows[0]!.now, "PDNP");
  const old = { ...book, bookings: [demoPriorBooking(book)] };
  assert.ok(buildMore("variance", old, runs).rows.length > 0);
});

test("projection CSV round trip changes only edited rows", () => {
  const csv = projectionCsv(book.cases, runs, (c) => c.startMonth ?? "");
  const none = readProjectionCsv(csv, book.cases, runs);
  assert.equal(none.changes.length, 0, JSON.stringify(none.changes.slice(0, 2)));
  const lines = csv.trim().split("\n");
  const i = lines.findIndex((l, k) => k > 0 && l.includes(",oil,") && /,\d/.test(l.split(",oil,")[1]!));
  const cells = lines[i]!.split(",");
  const qiAt = 5;
  cells[qiAt] = String(Number(cells[qiAt]) * 2);
  lines[i] = cells.join(",");
  const r = readProjectionCsv(lines.join("\n"), book.cases, runs);
  assert.equal(r.changes.length, 1);
  const c = book.cases.find((x) => x.id === r.changes[0]!.id)!;
  const after = applyProjection(c, r.changes[0]!);
  assert.equal(after.forecast?.oil, "manual");
  assert.ok(Math.abs((after.oilOverride?.qi ?? 0) - Number(cells[qiAt])) < 1e-9);
});

test("case list CSV has a line per case", () => {
  const csv = caseListCsv(book.cases, runs);
  assert.equal(csv.trim().split("\n").length, book.cases.length + 1);
});
