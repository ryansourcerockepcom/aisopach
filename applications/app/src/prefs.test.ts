import assert from "node:assert/strict";
import { test } from "node:test";
import { comboOf, fxAt, hurdleFails, intangibleFor, pressed } from "./prefs.ts";
import { demoBook, evaluate, inputFor } from "./workbench.ts";

const ev = (key: string, o: Partial<{ ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }> = {}) => ({
  key,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...o,
});

test("exchange rate in effect at a month", () => {
  const t = [
    { month: "2026-01", perUsd: 1.35 },
    { month: "2026-07", perUsd: 1.4 },
  ];
  assert.equal(fxAt(t, "2025-12"), 1.35);
  assert.equal(fxAt(t, "2026-06"), 1.35);
  assert.equal(fxAt(t, "2026-07"), 1.4);
  assert.equal(fxAt([], "2026-07"), null);
});

test("a line's intangible share: its own, then its category's", () => {
  const s = { investCats: [{ name: "Drilling", intangiblePct: 0.8 }] };
  assert.equal(intangibleFor({ category: "Drilling", intangiblePct: 0.5 }, s), 0.5);
  assert.equal(intangibleFor({ category: "Drilling" }, s), 0.8);
  assert.equal(intangibleFor({ category: "Other" }, s), null);
  assert.equal(intangibleFor({ category: "Drilling" }, {}), null);
});

test("category share reaches the engine input", () => {
  const b = demoBook();
  const c = b.cases.find((x) => x.capex.length)!;
  const cc = { ...c, capex: c.capex.map((k) => ({ ...k, category: "Drilling", intangiblePct: null })) };
  const s = { ...b.settings, investCats: [{ name: "Drilling", intangiblePct: 0.9 }] };
  assert.equal(inputFor(cc, s).capex?.[0]?.intangiblePct, 0.9);
});

test("hurdles mark cases that miss them", () => {
  const b = demoBook();
  const { runs } = evaluate(b);
  const withCapex = b.cases.find((c) => (runs.get(c.id)?.econ?.capex ?? 0) > 0)!;
  assert.deepEqual(hurdleFails(runs.get(withCapex.id), null), []);
  assert.deepEqual(hurdleFails(runs.get(withCapex.id), { minPv10: 1e12 }), ["PV10"]);
  assert.ok(hurdleFails(runs.get(withCapex.id), { minPvRatio: 1e6 }).includes("PV / capital"));
});

test("key combos", () => {
  assert.equal(comboOf(ev("f", { ctrlKey: true })), "Ctrl+F");
  assert.equal(comboOf(ev("L", { ctrlKey: true, shiftKey: true })), "Ctrl+Shift+L");
  assert.ok(pressed(ev("b"), "graph.bend"));
  assert.ok(!pressed(ev("b", { ctrlKey: true }), "graph.bend"));
  assert.ok(pressed(ev("ArrowUp", { ctrlKey: true }), "graph.qiUp", true));
  assert.ok(pressed(ev("F9"), "list.bookmark"));
  assert.ok(pressed(ev("F9", { ctrlKey: true }), "list.nextBookmark"));
});

test("hurdles by subcategory replace the project's, and subcategories gather from cases", async () => {
  const { hurdlesFor, subcategoriesOf } = await import("./prefs.ts");
  const s = { hurdles: { minIrr: 10 }, hurdlesBySub: { PUD: { minIrr: 25 }, Empty: {} } } as never;
  assert.deepEqual(hurdlesFor({ subcategory: "PUD" }, s), { minIrr: 25 });
  assert.deepEqual(hurdlesFor({ subcategory: "Empty" }, s), { minIrr: 10 });
  assert.deepEqual(hurdlesFor({}, s), { minIrr: 10 });
  assert.deepEqual(subcategoriesOf({ settings: { subcategories: ["B"] }, cases: [{ subcategory: "A" }, {}, { subcategory: "B" }] }), ["A", "B"]);
});

test("views file round trip renames clashes and drops built-in flags", async () => {
  const { BUILTIN_VIEWS, readViews } = await import("./caselist.ts");
  const text = JSON.stringify({ kind: "aisopach-views", views: [{ ...BUILTIN_VIEWS[0] }, { id: "x", name: "Mine", sortId: null, filterId: null }] });
  const got = readViews(text, BUILTIN_VIEWS);
  assert.equal(got.length, 2);
  assert.ok(got[0].name.endsWith("(imported)"));
  assert.equal(got[0].builtIn, false);
  assert.equal(got[1].name, "Mine");
  assert.throws(() => readViews("{}", []));
});
