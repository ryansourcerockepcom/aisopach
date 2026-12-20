import assert from "node:assert/strict";
import { test } from "node:test";
import { createProject, deleteProject, type KV, LEGACY_STORE, loadIndex, openProject, readBook, renameProject, writeBook } from "./projects.ts";
import { demoBook, emptyBook } from "./workbench.ts";

const store = (): KV & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};

test("the book from before projects becomes the first project", () => {
  const kv = store();
  const old = demoBook("2026-11");
  kv.setItem(LEGACY_STORE, JSON.stringify(old));
  const ix = loadIndex(kv);
  assert.equal(ix.list.length, 1);
  assert.equal(ix.list[0]!.name, "My project");
  assert.equal(readBook(kv, ix.active)?.cases.length, old.cases.length);
  assert.equal(loadIndex(kv).active, ix.active, "made once");
});

test("projects keep their own books; open, rename, delete", () => {
  const kv = store();
  const first = loadIndex(kv).active;
  writeBook(kv, first, demoBook("2026-11"));
  let ix = createProject(kv, "Acquisition");
  const second = ix.active;
  assert.notEqual(second, first);
  assert.equal(readBook(kv, second), null, "a new project starts empty");
  writeBook(kv, second, emptyBook("2026-11"));
  ix = createProject(kv, "Acquisition");
  assert.equal(ix.list.at(-1)!.name, "Acquisition (2)", "names stay distinct");
  ix = renameProject(kv, second, "Permian deal");
  assert.equal(ix.list.find((p) => p.id === second)!.name, "Permian deal");
  ix = openProject(kv, first);
  assert.equal(ix.active, first);
  assert.ok((readBook(kv, first)?.cases.length ?? 0) > 0);
  ix = deleteProject(kv, first);
  assert.notEqual(ix.active, first);
  assert.equal(readBook(kv, first), null);
  for (const p of ix.list.slice(1)) ix = deleteProject(kv, p.id);
  assert.equal(deleteProject(kv, ix.active).list.length, 1, "the last project stays");
});

test("each project keeps its own settings; a new one can start from another's", async () => {
  const { withSettingsOf, settingsSummary } = await import("./projects.ts");
  const { sectionState } = await import("./settings.ts");
  const kv = store();
  const a = loadIndex(kv).active;
  const src = demoBook("2026-11");
  src.settings = { ...src.settings, mode: "prms", ni51: true, display: { units: "metric", currency: "CAD", perUsd: 1.37 }, jurisdiction: { country: "Canada", state: "AB" } };
  writeBook(kv, a, src);
  const copy = withSettingsOf(src);
  assert.equal(copy.cases.length, 0);
  assert.equal(copy.settings.display.currency, "CAD");
  assert.deepEqual(copy.settings.checked, {}, "a new project is checked on its own");
  const ix = createProject(kv, "Alberta deal", copy);
  assert.deepEqual(settingsSummary(readBook(kv, ix.active)!), { standard: "NI 51-101", currency: "CAD", units: "Metric" });
  // Changing the new project's settings leaves the first one alone.
  const b = readBook(kv, ix.active)!;
  b.settings.display = { units: "field", currency: "USD", perUsd: 1 };
  b.settings.mode = "sec";
  b.settings.ni51 = false;
  writeBook(kv, ix.active, b);
  assert.equal(readBook(kv, a)!.settings.display.currency, "CAD");
  assert.equal(loadIndex(kv).list.find((p) => p.id === ix.active)!.standard, "SEC");
  // A checked section shows when it changed afterwards.
  const { sigOf } = await import("./settings.ts");
  const checked = { ...b, settings: { ...b.settings, checked: { units: { at: "2026-12-19", by: "Me", sig: sigOf("units", b) } } } };
  assert.equal(sectionState(checked, "units"), "checked");
  assert.equal(sectionState({ ...checked, settings: { ...checked.settings, display: { ...checked.settings.display, units: "metric" } } }, "units"), "changed");
  assert.equal(sectionState(checked, "market"), "open");
});

test("backup before a merge keeps the open project open", async () => {
  const { backupProject } = await import("./projects.ts");
  const kv = store();
  const ix = createProject(kv, "Main", demoBook());
  const after = backupProject(kv, ix.active, demoBook(), "before merge");
  assert.equal(after.active, ix.active);
  assert.equal(after.list.length, ix.list.length + 1);
  assert.ok(after.list.some((p) => p.name === "Main (before merge)"));
  assert.equal(loadIndex(kv).active, ix.active);
});
