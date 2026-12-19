// Economic limit options: project default, oil and gas minimums, overhead out, first loss or last profit, stop date,
// and a lease limit that stops the lease's wells together.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCase } from "./engine/engine.ts";
import { addLease } from "./org.ts";
import { type Book, demoBook, evaluate, inputFor, type WellCase } from "./workbench.ts";

const book = demoBook();
const s = book.settings;
const wi = book.cases.find((c) => (c.interest ?? "wi") === "wi" && c.history.length > 0) as WellCase;

test("the project's limit reaches every well; a well's own wins field by field", () => {
  const ps = { ...s, econLimit: { mode: "rate" as const, minOilPerDay: 5 } };
  assert.deepEqual(inputFor(wi, ps).econLimit, { mode: "rate", minOilPerDay: 5 });
  const own = { ...wi, econ: { ...(wi.econ ?? {}), econLimit: { minOilPerDay: 9 } } };
  assert.deepEqual(inputFor(own, ps).econLimit, { mode: "rate", minOilPerDay: 9 });
  assert.equal(inputFor(wi, s).econLimit, null);
});

test("oil and gas minimum rates: the well stops when it misses every one set", () => {
  const i = inputFor(wi, s);
  const oilOnly = runCase({ ...i, econLimit: { mode: "rate", minOilPerDay: 10 } });
  const both = runCase({ ...i, econLimit: { mode: "rate", minOilPerDay: 10, minGasPerDay: 1 } });
  assert.match(oilOnly.limitReason ?? "", /10 bbl\/d oil/);
  assert.ok(both.lifeMonths >= oilOnly.lifeMonths);
});

test("a stop date ends the well that month with plugging", () => {
  const i = { ...inputFor(wi, s), aroUsd: 50_000 };
  const e = runCase({ ...i, econLimit: { stopMonth: "2029-06" } });
  assert.equal(e.rows.at(-1)?.month, "2029-06");
  assert.ok((e.rows.at(-1)?.aro ?? 0) > 0);
  assert.equal(e.limitReason, "stopped at 2029-06");
});

test("leaving overhead out of the test keeps a well on longer", () => {
  const i = { ...inputFor(wi, s), overheadPerMonth: 8000 };
  const withOh = runCase(i);
  const without = runCase({ ...i, econLimit: { excludeOverhead: true } });
  assert.ok(without.lifeMonths > withOh.lifeMonths);
});

test("cutting at the last month that makes money rides through a costly patch", () => {
  const i = { ...inputFor(wi, s), costSteps: [{ from: "2028-01", loeFixed: 200_000 }, { from: "2028-07", loeFixed: wi.loeFixed }] };
  const first = runCase(i);
  const last = runCase({ ...i, econLimit: { cut: "last" } });
  assert.ok(first.lifeMonths < 24, `first ${first.lifeMonths}`);
  assert.ok(last.lifeMonths > first.lifeMonths + 12, `last ${last.lifeMonths}`);
  assert.match(last.limitReason ?? "", /last month that clears/);
});

test("a lease limit stops the lease's wells together", () => {
  let b: Book = addLease(book, "Unit A");
  const lease = b.leases!.find((l) => l.name === "Unit A")!;
  const ids = b.cases.filter((c) => c.history.length > 0 && (c.interest ?? "wi") === "wi").slice(0, 2).map((c) => c.id);
  b = { ...b, cases: b.cases.map((c) => (ids.includes(c.id) ? { ...c, leaseId: lease.id, lease: "Unit A" } : c)) };
  const off = evaluate(b);
  b = { ...b, leases: b.leases!.map((l) => (l.id === lease.id ? { ...l, limit: { on: true, consecutiveMonths: 3, sharedFixedPerMonth: 40_000, aroUsd: 0 } } : l)) };
  const on = evaluate(b);
  const ends = ids.map((id) => on.runs.get(id)?.econ?.lastMonth);
  assert.equal(ends[0], ends[1]);
  assert.match(on.runs.get(ids[0]!)?.econ?.limitReason ?? "", /group limit/);
  assert.ok((on.runs.get(ids[0]!)?.econ?.pv["10"] ?? 0) < (off.runs.get(ids[0]!)?.econ?.pv["10"] ?? 0));
});
