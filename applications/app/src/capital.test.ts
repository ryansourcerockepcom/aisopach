// Release 5: incremental projects on a well, the capital budget, and the drilling schedule.
import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetOf, incrementOf, projectLines } from "./incremental.ts";
import { applySchedule, defaultSchedule, planOf } from "./schedule.ts";
import { addsOf, newProject } from "./wellprojects.ts";
import { type Book, demoBook, inputFor, runOne, type WellCase } from "./workbench.ts";

const book = demoBook();
const s = book.settings;
const wi = book.cases.find((c) => (c.interest ?? "wi") === "wi" && c.history.length > 0) as WellCase;
const pv = (c: WellCase) => runOne(c, s).econ?.pv["10"] ?? 0;

test("a project left out of the well is valued but does not change the well", () => {
  const p = newProject("workover", s.asOf, "p1");
  const c = { ...wi, projects: [p] };
  assert.equal(inputFor(c, s).adds?.length, 0);
  assert.equal(pv(c), pv(wi));
  const inc = incrementOf(c, s, p);
  assert.equal(inc.error, null);
  assert.ok(inc.netBoe > 0);
  assert.ok(Math.abs(inc.netCapex - p.capexUsd * wi.wi) < 1e-6);
});

test("an included project runs inside the well and its increment is the difference", () => {
  const p = { ...newProject("refrac", s.asOf, "p2"), include: true };
  const c = { ...wi, projects: [p] };
  assert.equal(addsOf(c.projects).length, 1);
  const inc = incrementOf(c, s, p);
  assert.ok(Math.abs(pv(c) - pv(wi) - inc.pv10) < 1, `${pv(c) - pv(wi)} vs ${inc.pv10}`);
  // Risked below the value if it works, since the chance is under 1.
  assert.ok(inc.pv10 < inc.pv10IfWorks);
  // A dropped project never runs inside.
  assert.equal(addsOf([{ ...p, status: "dropped" }]).length, 0);
});

test("the budget funds projects in rank order until the capital runs out", () => {
  const a = { ...newProject("workover", s.asOf, "a"), capexUsd: 100_000 };
  const b = { ...newProject("refrac", s.asOf, "b"), capexUsd: 3_000_000 };
  const bk: Book = { ...book, cases: book.cases.map((c) => (c.id === wi.id ? { ...c, projects: [a, b] } : c)) };
  const lines = projectLines(bk);
  assert.equal(lines.length, 2);
  const tight = budgetOf(lines, a.capexUsd * wi.wi + 1, "pir");
  assert.equal(tight.rows.filter((r) => r.funded).length <= 1, true);
  const wide = budgetOf(lines, 1e12, "pv10");
  assert.equal(wide.rows.filter((r) => r.funded).length, wide.rows.filter((r) => r.pv10 > 0).length);
});

test("the schedule shares wells across rigs, and applying moves first production and capital", () => {
  const locs: WellCase[] = [1, 2, 3].map((i) => ({
    ...wi,
    id: `loc${i}`,
    name: `Loc ${i}`,
    history: [],
    startMonth: "2030-01",
    capex: [
      { month: "2029-10", usd: 5_000_000 },
      { month: "2029-11", usd: 2_000_000 },
    ],
  }));
  const bk: Book = { ...book, cases: [...book.cases.filter((c) => c.history.length > 0), ...locs] };
  const sch = { ...defaultSchedule(bk), rigs: 2, firstSpud: "2027-01-01", daysPerWell: 30, spudToFirstProdDays: 60 };
  assert.deepEqual(sch.order, ["loc1", "loc2", "loc3"]);
  const plan = planOf(bk, sch);
  assert.deepEqual(plan.wells.map((w) => [w.rig, w.spud]), [
    [1, "2027-01-01"],
    [2, "2027-01-01"],
    [1, "2027-01-31"],
  ]);
  assert.equal(plan.wells[2]?.firstProd, "2027-04");
  assert.equal(plan.capexByYear[0]?.year, "2027");
  assert.equal(plan.capexByYear[0]?.wells, 3);
  const out = applySchedule(bk, plan);
  const l3 = out.find((c) => c.id === "loc3")!;
  assert.equal(l3.startMonth, "2027-04");
  assert.deepEqual(l3.capex.map((k) => k.month), ["2027-01", "2027-02"]);
  // Producing wells are untouched.
  assert.equal(out.find((c) => c.id === wi.id), bk.cases.find((c) => c.id === wi.id));
});
