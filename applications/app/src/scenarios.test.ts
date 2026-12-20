import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeScenario,
  DEFAULT_SCENARIO_ID,
  dropScenario,
  inScenario,
  multiScenario,
  newScenario,
  putScenario,
  scenarioBook,
  scenarioCaseIds,
  scenarioSettings,
  scenariosOf,
} from "./scenarios.ts";
import { demoBook, evaluate } from "./workbench.ts";

const book = demoBook();

test("the Default scenario holds every case and the project's settings", () => {
  const d = activeScenario(book);
  assert.equal(d.id, DEFAULT_SCENARIO_ID);
  assert.equal(scenarioCaseIds(book, d), null);
  assert.deepEqual(scenarioSettings(book, d), book.settings);
  assert.equal(dropScenario(book, DEFAULT_SCENARIO_ID), book);
});

test("a scenario sets its own report date, max life, discounting and cases", () => {
  const s = { ...newScenario(book, "Year-end"), asOf: "2027-12", maxLifeMonths: 240, discount: "continuous" as const, caseIds: [book.cases[0]!.id] };
  const b = putScenario(book, s);
  const st = scenarioSettings(b, s);
  assert.equal(st.asOf, "2027-12");
  assert.equal(st.econLimit?.maxLifeMonths, 240);
  assert.equal(st.conventions?.discount, "continuous");
  assert.equal(scenarioBook(b, s).cases.length, 1);
  assert.equal(scenarioBook(b, s, false).cases.length, book.cases.length);
  assert.ok(inScenario(b, s, book.cases[0]!));
  assert.ok(!inScenario(b, s, book.cases[1]!));
});

test("links share settings and case lists, and a loop does not hang", () => {
  const a = { ...newScenario(book, "A"), asOf: "2028-06", caseIds: [book.cases[1]!.id] };
  const b0 = putScenario(book, a);
  const l = { ...newScenario(b0, "B"), linkSettings: a.id, linkCases: a.id };
  let b = putScenario(b0, l);
  assert.equal(scenarioSettings(b, l).asOf, "2028-06");
  assert.deepEqual([...(scenarioCaseIds(b, l) ?? [])], [book.cases[1]!.id]);
  b = putScenario(b, { ...a, linkSettings: l.id });
  assert.ok(scenarioSettings(b, l));
  // Deleting the linked one drops the links.
  const after = dropScenario(b, a.id);
  assert.equal(scenariosOf(after).find((x) => x.id === l.id)?.linkSettings, null);
});

test("a multi-scenario run with -1 on one scenario gives the difference", () => {
  const s = { ...newScenario(book, "Same") };
  const b = putScenario(book, s);
  const runs = evaluate(scenarioBook(b, s)).runs;
  const t = multiScenario(
    b,
    [
      { id: "a", name: "Default", runs, mult: 1 },
      { id: "b", name: "Same", runs, mult: -1 },
    ],
    "sum",
  );
  for (const r of t.rows) assert.ok(Math.abs(Number(r.s_pv)) < 1e-6);
  const sep = multiScenario(b, [{ id: "a", name: "Default", runs, mult: 1 }, { id: "b", name: "Same", runs, mult: 1 }], "summaryOnly");
  const last = sep.rows.at(-1)!;
  const pvA = sep.rows.slice(0, -1).reduce((x, r) => x + (Number(r.a_pv) || 0), 0);
  assert.ok(Math.abs(Number(last.c_pv) - 2 * pvA) < 1e-3);
});

test("a multi-scenario run leaves money-losing cases out of its totals", async () => {
  const { multiScenario } = await import("./scenarios.ts");
  const { demoBook, evaluate } = await import("./workbench.ts");
  const book = demoBook("2026-11");
  const runs = evaluate(book).runs;
  const loser = book.cases[0]!;
  const r = runs.get(loser.id)!;
  const lossRuns = new Map(runs);
  lossRuns.set(loser.id, { ...r, econ: { ...r.econ!, netCf: -1000, pv: { ...r.econ!.pv, "10": -900 } } });
  const t = multiScenario(book, [{ id: "a", name: "A", mult: 1, runs: lossRuns }], "separate");
  assert.ok(!t.rows.some((row) => row._id === loser.id));
});
