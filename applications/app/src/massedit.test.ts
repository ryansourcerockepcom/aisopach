// Release 6: the edit-as-a-table grid and lookup tables.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_DISPLAY } from "./format.ts";
import {
  applyEdits,
  cellMatches,
  columnEdits,
  editCount,
  fieldOf,
  fromText,
  type Lookup,
  lookupChanges,
  lookupFromPaste,
  matchRow,
  parsePaste,
  pasteEdits,
  realEdits,
  changesToEdits,
} from "./massedit.ts";
import { demoBook, type WellCase } from "./workbench.ts";

const d = DEFAULT_DISPLAY;
const book = demoBook();
const [a, b, c] = book.cases as [WellCase, WellCase, WellCase];

test("typed text becomes stored values: percentages, money, months, categories", () => {
  assert.equal(fromText(fieldOf("wi")!, "75%", d), 0.75);
  assert.equal(fromText(fieldOf("loeFixed")!, "$12,500", d), 12500);
  assert.equal(fromText(fieldOf("oil_diff")!, "(2.5)", d), -2.5);
  assert.equal(fromText(fieldOf("leaseEnd")!, "2031/3", d), "2031-03");
  assert.equal(fromText(fieldOf("leaseEnd")!, "3/2031", d), "2031-03");
  assert.equal(fromText(fieldOf("category")!, "pud", d), "PUD");
  assert.equal(fromText(fieldOf("category")!, "maybe", d), undefined);
  assert.equal(fromText(fieldOf("wi")!, "", d), null);
  assert.equal(fromText(fieldOf("wi")!, "abc", d), undefined);
});

test("a block pasted from Excel fills right and down from the cell", () => {
  const block = parsePaste("50\t1000\n60\tx\n70\t3000\n");
  assert.deepEqual(block, [["50", "1000"], ["60", "x"], ["70", "3000"]]);
  const { edits, skipped } = pasteEdits(block, [a.id, b.id], ["wi", "loeFixed"], { row: 0, col: 0 }, d);
  assert.equal(skipped, 1);
  assert.equal(edits[a.id]?.wi, 0.5);
  assert.equal(edits[a.id]?.loeFixed, 1000);
  assert.equal(edits[b.id]?.wi, 0.6);
  assert.equal(edits[b.id]?.loeFixed, undefined);
  assert.equal(Object.keys(edits).length, 2, "rows past the last well are dropped");
  assert.deepEqual(parsePaste('a,"b, c",d'), [["a", "b, c", "d"]]);
});

test("column operations: set, add, multiply, change by percent, move months", () => {
  const ws = [a, b];
  const m = columnEdits(ws, "loeFixed", "mul", 2);
  assert.equal(m[a.id]?.loeFixed, a.loeFixed * 2);
  const p = columnEdits(ws, "loeFixed", "pct", 10);
  assert.ok(Math.abs((p[b.id]?.loeFixed as number) - b.loeFixed * 1.1) < 1e-9);
  const s = columnEdits(ws, "operator", "set", "Acme");
  assert.equal(s[b.id]?.operator, "Acme");
  const lease = { ...a, leaseEnd: "2030-01" };
  assert.equal(columnEdits([lease], "leaseEnd", "add", 6)[a.id]?.leaseEnd, "2030-07");
  // Operations build on edits not yet saved.
  const twice = columnEdits(ws, "loeFixed", "add", 100, m);
  assert.equal(twice[a.id]?.loeFixed, a.loeFixed * 2 + 100);
});

test("only real changes count, and saving applies them", () => {
  const e = { [a.id]: { wi: a.wi, loeFixed: a.loeFixed + 1 }, [b.id]: { operator: "New Op" } };
  const r = realEdits(book, e);
  assert.equal(editCount(r), 2);
  const after = applyEdits(book, r);
  assert.equal(after.cases.find((x) => x.id === a.id)?.loeFixed, a.loeFixed + 1);
  assert.equal(after.cases.find((x) => x.id === b.id)?.operator, "New Op");
  assert.equal(after.cases.find((x) => x.id === c.id), c);
});

test("lookup rows match on wildcards, lists and prefixes; the first match wins", () => {
  assert.ok(cellMatches("*", "anything"));
  assert.ok(cellMatches("", "anything"));
  assert.ok(cellMatches("Midland, Martin", "martin"));
  assert.ok(cellMatches("Wolf*", "Wolfcamp A"));
  assert.ok(!cellMatches("Spraberry", "Wolfcamp A"));
  const w1: WellCase = { ...a, county: "Midland", formation: "Wolfcamp A" };
  const w2: WellCase = { ...b, county: "Reeves", formation: "Bone Spring" };
  const l: Lookup = {
    id: "l",
    name: "LOE",
    keys: ["county", "formation"],
    targets: ["loeFixed", "oil_diff"],
    rows: [
      { match: { county: "Midland", formation: "Wolf*" }, values: { loeFixed: 12000, oil_diff: -2.5 } },
      { match: { county: "*" }, values: { loeFixed: 9000 } },
    ],
  };
  assert.equal(matchRow(l, w1), 0);
  assert.equal(matchRow(l, w2), 1);
  const bk = { ...book, cases: [w1, w2] };
  const { changes, unmatched } = lookupChanges(bk, l);
  assert.equal(unmatched.length, 0);
  const after = applyEdits(bk, changesToEdits(changes));
  assert.equal(after.cases[0]?.loeFixed, 12000);
  assert.equal(after.cases[0]?.econ?.market?.oil_diff, -2.5);
  assert.equal(after.cases[1]?.loeFixed, 9000);
  // A blank value cell leaves the well's own value.
  assert.equal(after.cases[1]?.econ?.market?.oil_diff, w2.econ?.market?.oil_diff);
});

test("a lookup pasted from Excel reads its key and input columns from the header", () => {
  const r = lookupFromPaste("LOE by county", "County\tFormation\tFixed LOE per month\tOil differential\tColour\nMidland\tWolf*\t12000\t-2.5\tred\n*\t*\t9000\t\t", d, "x");
  assert.ok(r);
  assert.deepEqual(r.lookup.keys, ["county", "formation"]);
  assert.deepEqual(r.lookup.targets, ["loeFixed", "oil_diff"]);
  assert.deepEqual(r.unknown, ["Colour"]);
  assert.equal(r.lookup.rows.length, 2);
  assert.equal(r.lookup.rows[1]?.values.loeFixed, 9000);
  assert.equal(r.lookup.rows[1]?.values.oil_diff, undefined);
});

test("global editor extras: formula, find and replace, text case, copy from case and version", async () => {
  const m = await import("./massedit.ts");
  const b = demoBook();
  const ws = b.cases.slice(0, 3).map((c, i) => ({ ...c, wi: 0.5 + i * 0.1, nri: 0.4, operator: i === 0 ? "acme oil co" : "Other" }));
  const f = m.formulaEdits(ws, "nri", "round([wi] * 0.8, 3)");
  assert.equal(f.error, null);
  assert.equal(f.edits[ws[1]!.id]!.nri, 0.48);
  assert.ok(m.formulaEdits(ws, "nri", "wi * nope").error);
  assert.ok(m.formulaEdits(ws, "nri", "wi * (2").error);
  assert.equal(m.formulaEdits(ws, "nri", "max(wi, 0.65) - -1").edits[ws[0]!.id]!.nri, 1.65);
  const fr = m.findReplaceEdits(ws, ["operator"], "acme", "ACME", {});
  assert.deepEqual(Object.keys(fr), [ws[0]!.id]);
  assert.equal(fr[ws[0]!.id]!.operator, "ACME oil co");
  assert.equal(Object.keys(m.findReplaceEdits(ws, ["operator"], "acme", "X", { whole: true })).length, 0);
  assert.equal(m.textCaseEdits(ws, "operator", "title")[ws[0]!.id]!.operator, "Acme Oil Co");
  const cp = m.copyFromCase(ws, ws[2]!, ["wi"]);
  assert.equal(cp[ws[0]!.id]!.wi, ws[2]!.wi);
  assert.equal(cp[ws[2]!.id], undefined);
  const withV = [{ ...ws[0]!, versions: { YE: { ownership: { fields: { wi: 0.9 }, econ: {} } } } }, ws[1]!];
  const cv = m.copyFromVersion(withV, "YE", ["wi"]);
  assert.equal(cv[ws[0]!.id]!.wi, 0.9);
  assert.equal(cv[ws[1]!.id], undefined);
});
