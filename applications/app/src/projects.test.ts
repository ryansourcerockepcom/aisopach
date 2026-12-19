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
