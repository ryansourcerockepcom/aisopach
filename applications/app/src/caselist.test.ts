import assert from "node:assert/strict";
import { test } from "node:test";
import { BUILTIN_FILTERS, flatten, groupCases, listOf, matches, nextBookmark, searchHit, sortCases, toggleBookmark } from "./caselist.ts";
import type { CaseRun, WellCase } from "./workbench.ts";

const w = (id: string, over: Partial<WellCase> = {}): WellCase =>
  ({ id, name: id, api: "", lease: "L", operator: "Op", category: "PDP", wi: 1, nri: 0.8, history: [], capex: [], loeFixed: 0, loeVarBoe: 0, meta: {} as never, source: "", ...over }) as WellCase;
const run = (pv: number, netCf = pv): CaseRun => ({ forecast: null, econ: { pv: { "10": pv }, netCf, lifeMonths: 10, net: { boe: pv / 10 } } as never, error: null }) as never;

const cases = [w("B 2", { field: "Spraberry", category: "PUD" }), w("A 1", { field: "Wolfberry" }), w("C 3", { field: "Spraberry" }), w("D 4", { field: "Spraberry", category: "PROB" })];
const runs = new Map([["B 2", run(500)], ["A 1", run(100)], ["C 3", run(300)], ["D 4", run(-50, -50)]]);

test("sorts by several fields, blanks last", () => {
  const s = sortCases(cases, runs, [{ key: "field", dir: "asc" }, { key: "pv10", dir: "desc" }]);
  assert.deepEqual(s.map((x) => x.id), ["B 2", "C 3", "D 4", "A 1"]);
});

test("grouped sort builds a tree with counts and totals", () => {
  const t = groupCases(cases, runs, { levels: [{ key: "field", dir: "asc", group: true }, { key: "name", dir: "asc" }], sums: ["pv10"] });
  assert.equal(t.count, 4);
  assert.deepEqual(t.children.map((g) => [g.label, g.count, g.sums.pv10]), [["Spraberry", 3, 750], ["Wolfberry", 1, 100]]);
  assert.deepEqual(flatten(t).map((x) => x.id), ["B 2", "C 3", "D 4", "A 1"]);
  assert.deepEqual(flatten(t, new Set([t.children[0]!.id])).map((x) => x.id), ["A 1"]);
});

test("nested any/all filters and the built-in ones", () => {
  const proved = BUILTIN_FILTERS.find((f) => f.id === "b:proved")!;
  assert.deepEqual(cases.filter((c) => matches(proved.where, c, runs.get(c.id))).map((c) => c.id), ["B 2", "A 1", "C 3"]);
  const g = { join: "all" as const, rules: [{ key: "field", op: "is" as const, value: "spraberry" }, { join: "any" as const, rules: [{ key: "pv10", op: "gt" as const, value: "400" }, { key: "category", op: "is" as const, value: "PROB" }] }] };
  assert.deepEqual(cases.filter((c) => matches(g, c, runs.get(c.id))).map((c) => c.id), ["B 2", "D 4"]);
  const econ = BUILTIN_FILTERS.find((f) => f.id === "b:nonecon")!;
  assert.deepEqual(cases.filter((c) => matches(econ.where, c, runs.get(c.id))).map((c) => c.id), ["D 4"]);
});

test("search: case sensitive and whole word", () => {
  const c = w("x", { name: "Smith 1H" });
  assert.ok(searchHit(c, undefined, "smith"));
  assert.ok(!searchHit(c, undefined, "smith", { caseSensitive: true }));
  assert.ok(!searchHit(c, undefined, "Smit", { wholeWord: true }));
  assert.ok(searchHit(c, undefined, "1H", { wholeWord: true }));
});

test("bookmarks toggle and step through in list order", () => {
  let marks = toggleBookmark({}, "C 3");
  marks = toggleBookmark({ bookmarks: marks }, "A 1");
  const order = ["B 2", "C 3", "D 4", "A 1"];
  assert.equal(nextBookmark(order, marks, "B 2", 1), "C 3");
  assert.equal(nextBookmark(order, marks, "C 3", 1), "A 1");
  assert.equal(nextBookmark(order, marks, "A 1", 1), "C 3");
  assert.equal(nextBookmark(order, marks, "D 4", -1), "C 3");
  assert.deepEqual(toggleBookmark({ bookmarks: marks }, "C 3"), ["A 1"]);
});

test("listOf filters, searches and sorts together", () => {
  const r = listOf(cases, runs, { sortId: "s:pv", filterId: "b:proved" }, "", {});
  assert.deepEqual(r.kept.length, 3);
  assert.deepEqual(flatten(r.tree).map((x) => x.id), ["B 2", "C 3", "A 1"]);
});
