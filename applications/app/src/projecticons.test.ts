import assert from "node:assert/strict";
import { test } from "node:test";
import { PROJECT_COLORS, PROJECT_ICONS, projectLook } from "./projecticons.ts";
import { createProject, type KV, loadIndex, setProjectLook, writeBook } from "./projects.ts";
import { emptyBook } from "./workbench.ts";

const store = (): KV => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};

test("icons and colours have unique keys and well-formed strokes", () => {
  assert.equal(new Set(PROJECT_ICONS.map((i) => i.key)).size, PROJECT_ICONS.length);
  assert.equal(new Set(PROJECT_COLORS.map((c) => c.key)).size, PROJECT_COLORS.length);
  for (const i of PROJECT_ICONS) assert.match(i.d, /^M[-0-9. MmLlHhVvCcSsAaZz]+$/, i.key);
  for (const c of PROJECT_COLORS) assert.match(c.hex, /^#[0-9a-f]{6}$/, c.key);
});

test("a project without a chosen look gets a steady default, and a chosen one is kept", () => {
  const a = projectLook({ id: "p1" });
  assert.equal(a.icon, "pumpjack");
  assert.deepEqual(projectLook({ id: "p1" }), a, "same id, same colour");
  assert.deepEqual(projectLook({ id: "p1", icon: "flame", color: "teal" }), { icon: "flame", color: "teal" });
  assert.equal(projectLook({ id: "p1", icon: "nonsense" }).icon, "pumpjack");
});

test("the look is saved when a project is made or changed, and survives saving its book", () => {
  const kv = store();
  let ix = createProject(kv, "Permian", undefined, { icon: "derrick", color: "orange" });
  const id = ix.active;
  assert.deepEqual(projectLook(ix.list.find((p) => p.id === id)!), { icon: "derrick", color: "orange" });
  ix = setProjectLook(kv, id, { icon: "offshore", color: "blue" });
  writeBook(kv, id, emptyBook("2026-12"));
  const p = loadIndex(kv).list.find((x) => x.id === id)!;
  assert.equal(p.icon, "offshore");
  assert.equal(p.color, "blue");
});
