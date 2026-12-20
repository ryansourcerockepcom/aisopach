import assert from "node:assert/strict";
import { test } from "node:test";
import { childCase, createProspects, moveProject, newRiskTree, putNode, riskOf, setOffset, syncChildren } from "./prospects.ts";
import { demoBook, type WellCase } from "./workbench.ts";

const template = (): WellCase => ({ ...demoBook().cases[0]!, id: "tpl", name: "Wolfcamp TC", history: [], startMonth: "2027-01", capex: [{ month: "2027-01", usd: 8e6 }] });

test("prospect creator copies the template at the spacing, and moving the project moves the cases", () => {
  const b0 = { ...demoBook(), cases: [template()] };
  const { book, ids } = createProspects(b0, { templateId: "tpl", count: 3, start: "2027-03-01", spacingDays: 45, projectName: "Pad A", category: "PUD" });
  assert.equal(ids.length, 3);
  const made = ids.map((id) => book.cases.find((c) => c.id === id)!);
  assert.deepEqual(made.map((c) => c.name), ["Wolfcamp TC 1", "Wolfcamp TC 2", "Wolfcamp TC 3"]);
  assert.deepEqual(made.map((c) => c.startMonth), ["2027-03", "2027-04", "2027-05"]);
  assert.deepEqual(made.map((c) => c.capex[0]!.month), ["2027-03", "2027-04", "2027-05"]);
  assert.equal(made[0]!.category, "PUD");
  const pid = book.devProjects![0]!.id;
  const moved = moveProject(book, pid, "2027-09-15");
  const again = ids.map((id) => moved.cases.find((c) => c.id === id)!);
  // 15 Sep + 0, + 45 (30 Oct), + 90 (14 Dec).
  assert.deepEqual(again.map((c) => c.startMonth), ["2027-09", "2027-10", "2027-12"]);
  assert.equal(again[2]!.capex[0]!.month, "2027-12");
  const off = setOffset(moved, ids[0]!, 200);
  assert.equal(off.cases.find((c) => c.id === ids[0])!.startMonth, "2028-04");
});

test("incremental child keeps linked data in step with its parent", () => {
  const b = demoBook();
  const p = b.cases[0]!;
  const kid = childCase(p, ["ownership"]);
  assert.equal(kid.category, "PROB");
  const book = { ...b, cases: [...b.cases, { ...kid, loeFixed: 1 }] };
  assert.equal(syncChildren(book), book, "nothing to copy");
  const changed = { ...book, cases: book.cases.map((c) => (c.id === p.id ? { ...c, wi: 0.33, loeFixed: 999 } : c)) };
  const synced = syncChildren(changed).cases.find((c) => c.id === kid.id)!;
  assert.equal(synced.wi, 0.33);
  assert.equal(synced.loeFixed, 1, "costs not linked");
});

test("risk tree: all of multiplies, any of combines failures", () => {
  const t = newRiskTree();
  assert.ok(Math.abs(riskOf(t) - 0.9 * 0.8 * 0.7 * 0.8) < 1e-12);
  const any = { id: "a", name: "Either", combine: "any" as const, children: [{ id: "x", name: "x", p: 0.5 }, { id: "y", name: "y", p: 0.5 }] };
  assert.equal(riskOf(any), 0.75);
  const cut = putNode(t, t.children![0]!.id, null)!;
  assert.equal(cut.children!.length, 3);
});
