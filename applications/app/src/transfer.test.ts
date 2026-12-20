import assert from "node:assert/strict";
import { test } from "node:test";
import { NeedsPassword, packProject, uniqueName, unpackProject } from "./transfer.ts";
import { layoutFrom, matchLayout } from "./importplus.ts";
import { mergeProject } from "./projectmerge.ts";
import { demoBook, importText } from "./workbench.ts";

const book = demoBook();

test("transfer out and in, open and locked", async () => {
  const open = await packProject("North", book);
  const r = await unpackProject(open);
  assert.equal(r.name, "North");
  assert.equal(r.book.cases.length, book.cases.length);
  const locked = await packProject("North", book, "s3cret");
  await assert.rejects(unpackProject(locked), NeedsPassword);
  await assert.rejects(unpackProject(locked, "wrong"), NeedsPassword);
  const ok = await unpackProject(locked, "s3cret");
  assert.deepEqual(ok.book.cases.map((c) => c.id), book.cases.map((c) => c.id));
});

test("transfer in never overwrites a name", () => {
  assert.equal(uniqueName(["A", "B"], "C"), "C");
  assert.equal(uniqueName(["A", "a_1"], "A"), "A_2");
});

const csv = "Monthly statement\nLease Name,Prod Date,Oil BBLS,Gas MCF,Wtr\nSMITH 1,2025-01,100,200,5\nSMITH 1,2025-02,90,190,6\n";

test("a saved layout reads the next file by its header names", () => {
  const rows = csv.trim().split("\n").map((l) => l.split(","));
  const m = { mapping: { well: 0, month: 1, oil: 2, gas: 3, water: 4 }, layout: "wide" as const, headerRow: 1 };
  const l = layoutFrom(rows, m, "Statement", "x");
  assert.equal(l.headers.oil, "Oil BBLS");
  // Same headers, columns moved and a different preamble.
  const next = "Another\nheader\nGas MCF,Lease Name,Oil BBLS,Prod Date,Wtr\n300,JONES 2,50,2025-03,1\n";
  const hit = matchLayout(next, [l])!;
  assert.equal(hit.confirmed.headerRow, 2);
  assert.deepEqual(hit.confirmed.mapping, { well: 1, month: 3, oil: 2, gas: 0, water: 4 });
  const r = importText("next.csv", next, { ...book, cases: [] }, hit.confirmed);
  assert.equal(r.result.status, "added");
  assert.equal(r.book.cases[0]!.history[0]!.gas, 300);
});

test("overwrite choices when months are already there", () => {
  const a = importText("a.csv", "Well,Month,Oil,Gas\nX 1,2025-01,100,0\nX 1,2025-02,100,0\n", { ...book, cases: [] }).book;
  const again = "Well,Month,Oil,Gas\nX 1,2025-02,7,0\nX 1,2025-03,7,0\n";
  const keep = importText("b.csv", again, a, undefined, { overwrite: "keep" }).book.cases[0]!.history;
  assert.deepEqual(keep.map((h) => h.oil), [100, 100, 7]);
  const months = importText("b.csv", again, a, undefined, { overwrite: "months" }).book.cases[0]!.history;
  assert.deepEqual(months.map((h) => h.oil), [100, 7, 7]);
  const all = importText("b.csv", again, a, undefined, { overwrite: "all" }).book.cases[0]!.history;
  assert.deepEqual(all.map((h) => h.oil), [7, 7]);
});

test("merge from another project matches on id, ID code, API, name and logs it", () => {
  const src = {
    ...book,
    cases: [
      { ...book.cases[0]!, loeFixed: 999, history: [{ month: "2030-01", oil: 1, gas: 1 }] },
      { ...book.cases[1]!, id: "other", idCodes: { AFE: "A-1" }, wi: 0.123 },
      { ...book.cases[2]!, id: "zzz", name: "Brand new", api: "" },
    ],
  };
  const tgt = { ...book, cases: book.cases.map((c, i) => (i === 1 ? { ...c, idCodes: { AFE: "A-1" } } : c)) };
  const r = mergeProject(tgt, src, { kinds: ["history", "ownership"], idCode: "AFE", addUnmatched: true });
  assert.equal(r.log.matched, 2);
  assert.equal(r.log.added, 1);
  const c0 = r.book.cases.find((c) => c.id === book.cases[0]!.id)!;
  assert.equal(c0.loeFixed, book.cases[0]!.loeFixed, "costs not ticked");
  assert.ok(c0.history.some((h) => h.month === "2030-01"));
  assert.equal(r.book.cases.find((c) => c.id === book.cases[1]!.id)!.wi, 0.123);
  assert.ok(r.log.lines.some((l) => l.includes("matched on AFE")));
});

test("merge brings chosen scenarios with their wells mapped and decks, and new data kinds", () => {
  const src = {
    ...book,
    cases: [{ ...book.cases[1]!, id: "other", subcategory: "Infill" }],
    settings: { ...book.settings, priceDecks: [{ id: "d1", name: "Strip", created: "2026-01-01", points: [] }] },
    scenarios: [
      { id: "s1", name: "Default", caseIds: ["other", "gone"], deckId: "d1" },
      { id: "s2", name: "Low", linkSettings: "s1" },
    ],
  };
  const tgt = { ...book, scenarios: [{ id: "s1", name: "Default" }] };
  const r = mergeProject(tgt as never, src as never, { kinds: ["category"], addUnmatched: false, scenarioIds: ["s1", "s2"] });
  assert.equal(r.log.scenarios, 2);
  const got = r.book.scenarios!;
  assert.equal(got.length, 3);
  const merged = got.find((x) => x.name === "Default (merged)")!;
  assert.notEqual(merged.id, "s1");
  assert.deepEqual(merged.caseIds, [book.cases[1]!.id]);
  assert.equal(got.find((x) => x.name === "Low")!.linkSettings, merged.id);
  assert.ok(r.book.settings.priceDecks!.some((d) => d.id === "d1"));
  assert.equal(r.book.cases.find((c) => c.id === book.cases[1]!.id)!.subcategory, "Infill");
});

test("text encodings: UTF-8, Windows fallback, UTF-16 by its mark; folder files skip hidden ones", async () => {
  const { decodeText, folderFiles } = await import("./importplus.ts");
  assert.equal(decodeText(new TextEncoder().encode("Ñandú,1")), "Ñandú,1");
  assert.equal(decodeText(new Uint8Array([0x4e, 0xe9, 0x2c, 0x31])), "Né,1");
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0x00])), "A");
  assert.deepEqual(folderFiles([{ name: "a.csv" }, { name: ".DS_Store" }, { name: "~$b.xlsx" }, { name: "Thumbs.db" }]).map((f) => f.name), ["a.csv"]);
});
