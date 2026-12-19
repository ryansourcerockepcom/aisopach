import assert from "node:assert/strict";
import { test } from "node:test";
import {
  coverage,
  deleteVersion,
  dropSection,
  patchForVersion,
  type QualifierUse,
  renameVersion,
  resolveWell,
  snapshotVersion,
  useLabel,
  versionFor,
  viewWell,
} from "./qualifiers.ts";
import { demoBook, runOne, type WellCase } from "./workbench.ts";

const book = demoBook();
const well = book.cases.find((c) => (c.interest ?? "wi") === "wi" && c.history.length > 0) as WellCase;
const apply = (c: WellCase, p: Partial<WellCase>): WellCase => ({ ...c, ...p });
const all = (q: string): QualifierUse => ({ names: [q], use: { forecast: [q], ownership: [q], costs: [q], prices: [q] } });

test("editing a version copies the section into it and leaves the base alone", () => {
  const p = patchForVersion(well, "High cost", { loeFixed: well.loeFixed + 5000 });
  const c = apply(well, p);
  assert.equal(c.loeFixed, well.loeFixed);
  assert.equal(c.versions?.["High cost"]?.costs?.fields.loeFixed, well.loeFixed + 5000);
  // The rest of the costs section came along, so the version is whole.
  assert.equal(c.versions?.["High cost"]?.costs?.fields.loeVarBoe, well.loeVarBoe);
  // Only the section touched is in the version.
  assert.equal(c.versions?.["High cost"]?.forecast, undefined);
  assert.equal(viewWell(c, "High cost").loeFixed, well.loeFixed + 5000);
});

test("economics settings land in their own section", () => {
  const p = patchForVersion(well, "Q", { econ: { ...(well.econ ?? {}), overheadPerMonth: 1234, deckId: "x" } });
  const c = apply(well, p);
  assert.equal(c.versions?.Q?.costs?.econ.overheadPerMonth, 1234);
  assert.equal(c.versions?.Q?.prices?.econ.deckId, "x");
  assert.equal(c.econ?.overheadPerMonth, well.econ?.overheadPerMonth);
});

test("fields outside every section change on the well itself", () => {
  const p = patchForVersion(well, "Q", { notes: "checked", wi: 0.25 });
  assert.equal(p.notes, "checked");
  assert.equal(p.wi, undefined);
  assert.equal(apply(well, p).versions?.Q?.ownership?.fields.wi, 0.25);
});

test("runs fall back section by section in the order given", () => {
  const c = apply(well, patchForVersion(well, "YE", { loeFixed: 99_999 }));
  const use: QualifierUse = { names: ["YE", "Other"], use: { costs: ["Other", "YE"], forecast: ["YE"] } };
  assert.equal(versionFor(c, "costs", use), "YE");
  assert.equal(versionFor(c, "forecast", use), "");
  assert.equal(resolveWell(c, use).loeFixed, 99_999);
  assert.equal(resolveWell(c, null).loeFixed, well.loeFixed);
  assert.equal(resolveWell(well, use), well);
});

test("the run uses the project's versions", () => {
  const c = apply(well, patchForVersion(well, "Dear", { loeFixed: well.loeFixed * 4 + 20_000 }));
  const base = runOne(c, book.settings).econ;
  const dear = runOne(c, { ...book.settings, qualifiers: all("Dear") }).econ;
  assert.ok(base && dear);
  assert.ok(dear.netCf < base.netCf);
});

test("snapshot, rename, drop and delete", () => {
  const snap = apply(well, snapshotVersion(well, "YE 2025", null));
  assert.equal(Object.keys(snap.versions?.["YE 2025"] ?? {}).length, 4);
  assert.deepEqual(coverage([snap, well], "YE 2025"), { forecast: 1, ownership: 1, costs: 1, prices: 1 });
  const ren = apply(snap, renameVersion(snap, "YE 2025", "Last year") ?? {});
  assert.ok(ren.versions?.["Last year"] && !ren.versions["YE 2025"]);
  const dropped = apply(ren, dropSection(ren, "Last year", "costs"));
  assert.equal(dropped.versions?.["Last year"]?.costs, undefined);
  const gone = apply(dropped, deleteVersion(dropped, "Last year") ?? {});
  assert.equal(gone.versions, undefined);
  // A snapshot of the base runs the same as the base.
  const same = runOne(snap, { ...book.settings, qualifiers: all("YE 2025") }).econ;
  const base = runOne(well, book.settings).econ;
  assert.ok(same && base);
  assert.equal(Math.round(same.netCf), Math.round(base.netCf));
});

test("useLabel says what runs", () => {
  assert.equal(useLabel(null), "Base inputs");
  assert.equal(useLabel({ names: ["A"], use: { forecast: ["A"] } }), "Forecast: A, else Base");
});
