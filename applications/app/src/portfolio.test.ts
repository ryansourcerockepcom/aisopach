import assert from "node:assert/strict";
import { test } from "node:test";
import { applyFieldPlan, biggestFields, copySettings, parseFieldList, saveSummary, settingsAcross, summarize, totals } from "./portfolio.ts";
import { createProject, type KV, loadIndex, readBook, writeBook } from "./projects.ts";
import { demoBook, emptyBook, evaluate, withDefaults } from "./workbench.ts";
import { checkBook } from "./checks.ts";

const store = (): KV => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};

test("a pasted list makes fields and their leases", () => {
  const plan = parseFieldList("Spraberry Trend\n  › Tatum Unit\n  - Blake Lease\nWolfcamp D\n\tCross Unit\nDean Sand\nEllenburger > Smith Lease\nspraberry trend\n");
  assert.deepEqual(plan, [
    { field: "Spraberry Trend", leases: ["Tatum Unit", "Blake Lease"] },
    { field: "Wolfcamp D", leases: ["Cross Unit"] },
    { field: "Dean Sand", leases: [] },
    { field: "Ellenburger", leases: ["Smith Lease"] },
  ]);
  const b = applyFieldPlan(withDefaults(emptyBook("2026-12")), plan);
  assert.equal(b.fields?.length, 4);
  assert.equal(b.leases?.length, 4);
  const tatum = b.leases!.find((l) => l.name === "Tatum Unit")!;
  assert.equal(b.fields!.find((f) => f.id === tatum.fieldId)?.name, "Spraberry Trend");
  assert.equal(applyFieldPlan(b, plan).fields?.length, 4, "applying again doubles nothing");
});

test("summaries total across projects and list the biggest fields", () => {
  const kv = store();
  const a = loadIndex(kv).active;
  let book = withDefaults(demoBook("2026-11"));
  book = applyFieldPlan(book, [{ field: "Spraberry", leases: [] }]);
  book = { ...book, cases: book.cases.map((c) => ({ ...c, field: "Spraberry" })) };
  book = withDefaults(book);
  writeBook(kv, a, book);
  const ev = evaluate(book);
  const s = summarize(book, ev.runs, ev.dashboard, checkBook(book, ev.runs).length);
  assert.ok(s.pv1p > 0);
  assert.equal(s.topFields[0]?.name, "Spraberry");
  assert.ok(Math.abs(s.topFields[0]!.pv1p - s.pv1p) < 1, "every proved well is in the one field");
  saveSummary(kv, a, s);
  createProject(kv, "Empty");
  const ix = loadIndex(kv);
  const t = totals(ix);
  assert.equal(t.projects, 2);
  assert.equal(t.unknown, 1, "the new project has not been opened yet");
  assert.equal(Math.round(t.pv1p), Math.round(s.pv1p));
  assert.equal(biggestFields(ix)[0]?.projectId, a);
});

test("copying settings from one project to others", () => {
  const kv = store();
  const a = loadIndex(kv).active;
  const src = withDefaults(emptyBook("2026-12"));
  writeBook(kv, a, { ...src, settings: { ...src.settings, wti: 61, hh: 2.9, mode: "sec", checked: { evaluation: { at: "", by: "", sig: "" } } } });
  const b = createProject(kv, "B").active;
  writeBook(kv, b, { ...withDefaults(emptyBook("2026-10")), settings: { ...withDefaults(emptyBook("2026-10")).settings, checked: { evaluation: { at: "x", by: "y", sig: "z" } } } });
  const books = () => loadIndex(kv).list.map((p) => ({ id: p.id, book: withDefaults(readBook(kv, p.id)!) }));
  assert.equal(settingsAcross(books()).find((r) => r.key === "prices")?.kinds, 2);
  assert.equal(copySettings(kv, a, [a, b], "prices"), 1);
  const nb = readBook(kv, b)!;
  assert.equal(nb.settings.wti, 61);
  assert.equal(nb.settings.asOf, "2026-10", "only the chosen group is copied");
  assert.equal(nb.settings.mode, "prms");
  assert.equal(nb.settings.checked?.evaluation, undefined, "the copied section needs checking again");
  assert.equal(settingsAcross(books()).find((r) => r.key === "prices")?.kinds, 1);
  copySettings(kv, a, [b], "standard");
  assert.equal(loadIndex(kv).list.find((p) => p.id === b)?.standard, "SEC");
});

test("find anything reaches wells in other projects", async () => {
  const { everywhere } = await import("./everywhere.ts");
  const kv = store();
  const a = loadIndex(kv).active;
  writeBook(kv, a, withDefaults(demoBook("2026-11")));
  const b = createProject(kv, "Other").active;
  const jumps: unknown[] = [];
  const items = everywhere(kv as unknown as Storage, loadIndex(kv), b, (id, to) => jumps.push([id, to]));
  const well = items.find((i) => i.group === "Well")!;
  assert.ok(well.hint!.includes("My project"));
  well.run();
  assert.equal((jumps[0] as [string, { open: string }])[0], a);
  assert.ok((jumps[0] as [string, { open: string }])[1].open);
  assert.ok(!items.some((i) => i.id === `project:${b}`), "the open project is not offered");
});
