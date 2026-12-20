// Release 7: ARIES economic lines, case tables, and vendor production layouts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyImport, nominalFromEffective, parseExpression, planImport, readAries, readCaseTable, readSource } from "./ariesimport.ts";
import { rateAt } from "./engine/engine.ts";
import { ariesFiles, caseTableFiles } from "./reports.ts";
import { fromVendor } from "./vendors.ts";
import { demoBook, evaluate, importText, runOne } from "./workbench.ts";

const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

test("expressions: rates, ends, lengths, dates and declines", () => {
  const e = parseExpression("1000 X B/D 12/2030 B/0.9 65");
  assert.equal(e.a, 1000);
  assert.equal(e.b, null);
  assert.equal(e.unit, "B/D");
  assert.equal(e.until, "2030-12");
  assert.equal(e.method, "B/0.9");
  assert.equal(e.param, 65);
  const f = parseExpression("X 5 M/D X YRS EXP 8");
  assert.equal(f.a, null);
  assert.equal(f.b, 5);
  assert.equal(f.months, null);
  assert.equal(f.method, "EXP");
  assert.equal(parseExpression("250 X B/D 30 YRS EXP 8").months, 360);
  assert.equal(parseExpression("'-3 X $/B TO LIFE PC 0").a, -3);
  assert.equal(parseExpression("75 X % TO LIFE").life, true);
});

test("an effective decline becomes the nominal one that gives it", () => {
  for (const b of [0, 0.5, 0.9, 1.3]) {
    const di = nominalFromEffective(60, b);
    const p = { qi: 100, di, b, dmin: 0 };
    assert.ok(close(1 - rateAt(p, 12) / rateAt(p, 0), 0.6, 1e-6), `b=${b}`);
  }
});

const econ = (lines: string[][]) =>
  readSource("AC_ECONOMIC.csv", ["PROPNUM,SECTION,SEQUENCE,QUALIFIER,KEYWORD,EXPRESSION", ...lines.map((l) => l.map((c) => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(","))].join("\n"))!;

test("a hyperbolic line of open length and an exponential after it make one curve with a terminal decline", () => {
  const src = econ([
    ["W1", "2", "1", "RSV", "START", "01/2027"],
    ["W1", "2", "2", "RSV", "OIL", "600 X B/D X YRS B/1.1 70"],
    ["W1", "2", "3", "RSV", '"', "X X B/D TO LIFE EXP 7"],
    ["W1", "2", "4", "RSV", "GAS", "1500 X M/D 24 MO EXP 40"],
    ["W1", "2", "5", "RSV", '"', "X X M/D TO LIFE FLAT"],
    ["W1", "5", "6", "RSV", "WI", "100 X % TO LIFE"],
    ["W1", "5", "7", "RSV", "NRI", "75 X % TO LIFE"],
    ["W1", "5", "8", "RSV", "WI", "50 X % AFTER PAYOUT"],
    ["W1", "6", "9", "RSV", "OPC/T", "8000 X $/M 12/2028 PC 0"],
    ["W1", "6", "10", "RSV", '"', "11000 X $/M TO LIFE PC 0"],
    ["W1", "6", "11", "RSV", "STX/OIL", "4.6 X % TO LIFE"],
    ["W1", "4", "12", "RSV", "PAJ/OIL", "-2.75 X $/B TO LIFE"],
    ["W1", "8", "13", "RSV", "DRILL", "4500 X M$ 11/2026"],
    ["W1", "9", "14", "RSV", "ABAN", "150 X M$ TO LIFE"],
    ["W1", "9", "15", "RSV", "MYSTERY", "1 X FRAC"],
    ["W1", "2", "1", "ALT", "OIL", "900 X B/D TO LIFE EXP 20"],
  ]);
  const { wells, qualifiers } = readAries([src], "2026-12", "RSV");
  assert.deepEqual(qualifiers, ["RSV", "ALT"]);
  const w = wells[0]!;
  assert.equal(w.startMonth, "2027-01");
  assert.equal(w.streams.oil.length, 1);
  const o = w.streams.oil[0]!;
  assert.equal(o.qi, 600);
  assert.equal(o.b, 1.1);
  assert.ok(close(o.dmin!, -Math.log(0.93), 1e-9));
  assert.equal(w.streams.gas.length, 2);
  assert.equal(w.streams.gas[0]?.months, 24);
  assert.equal(w.streams.gas[1]?.kind, "flat");
  assert.equal(w.wi, 1);
  assert.equal(w.nri, 0.75);
  assert.equal(w.reversion?.trigger, "payout");
  assert.equal(w.reversion?.wi, 0.5);
  assert.equal(w.loeFixed, 8000);
  assert.deepEqual(w.costSteps, [{ from: "2029-01", loeFixed: 11000 }]);
  assert.equal(w.market.sev_tax_oil_pct, 0.046);
  assert.equal(w.market.oil_diff, -2.75);
  assert.deepEqual(w.capex, [{ month: "2026-11", usd: 4_500_000, note: "DRILL" }]);
  assert.equal(w.aro, 150_000);
  assert.equal(w.skipped.length, 1);
  assert.equal(w.skipped[0]?.keyword, "MYSTERY");
  // The other qualifier reads its own oil line.
  const alt = readAries([src], "2026-12", "ALT").wells[0]!;
  assert.equal(alt.streams.oil[0]?.qi, 900);
  // It runs as a new, undrilled well.
  const book = demoBook();
  const out = applyImport({ ...book, cases: [] }, planImport({ ...book, cases: [] }, wells), "AC_ECONOMIC.csv").book;
  const run = runOne(out.cases[0]!, book.settings);
  assert.equal(run.error, null);
  assert.equal(run.econ?.firstMonth, "2027-01");
});

test("this app's ARIES export reads back to the same wells, within a few percent of value", () => {
  const book = demoBook();
  const a = ariesFiles(book, evaluate(book).runs);
  const r = readAries([readSource("AC_PROPERTY.csv", a.property)!, readSource("AC_ECONOMIC.csv", a.economic)!], book.settings.asOf);
  assert.equal(r.wells.length, book.cases.length);
  const empty = { ...book, cases: [] };
  const out = applyImport(empty, planImport(empty, r.wells), "aries").book;
  for (const c of book.cases) {
    const d = out.cases.find((x) => x.name === c.name)!;
    const p0 = runOne(c, book.settings).econ!.pv["10"]!;
    const p1 = runOne(d, book.settings).econ!.pv["10"]!;
    assert.ok(close(p1, p0, 0.06), `${c.name}: ${p1} vs ${p0}`);
  }
  // Into the same project, every well is matched and updated, none added.
  const again = planImport(book, r.wells);
  assert.equal(again.filter((p) => p.match).length, book.cases.length);
});

test("a case table reads its interests, declines and costs", () => {
  const book = demoBook();
  const t = caseTableFiles(book, evaluate(book).runs).table;
  const src = readSource("case-table.csv", t)!;
  assert.equal(src.kind, "case_table");
  const ws = readCaseTable(src);
  assert.equal(ws.length, book.cases.length);
  const h = ws.find((w) => w.name === "HENSLEY 1H")!;
  const c = book.cases.find((x) => x.name === "HENSLEY 1H")!;
  assert.equal(h.wi, c.wi);
  assert.equal(h.nri, c.nri);
  assert.ok(h.curves.oil && h.curves.oil.qi > 0);
  assert.equal(ws.find((w) => w.name.startsWith("SMITH"))?.notes.includes("royalty"), true);
});

test("Texas RRC production is read by its own columns, crude plus condensate and both gases", () => {
  const rrc = [
    "OIL_GAS_CODE,DISTRICT_NO,LEASE_NO,CYCLE_YEAR_MONTH,LEASE_NAME,OPERATOR_NAME,LEASE_OIL_PROD_VOL,LEASE_COND_PROD_VOL,LEASE_GAS_PROD_VOL,LEASE_CSGD_PROD_VOL",
    "O,08,12345,202401,SMITH UNIT,ACME OIL,1000,50,0,2000",
    "O,08,12345,202402,SMITH UNIT,ACME OIL,900,40,0,1800",
  ].join("\n");
  const v = fromVendor(rrc)!;
  assert.equal(v.vendor, "Texas RRC (PDQ)");
  assert.equal(v.rows, 2);
  const book = demoBook();
  const r = importText("rrc.csv", rrc, { ...book, cases: [] });
  assert.equal(r.result.vendor, "Texas RRC (PDQ)");
  assert.equal(r.result.status, "added");
  const w = r.book.cases[0]!;
  assert.equal(w.name, "SMITH UNIT");
  assert.deepEqual(w.history.map((h) => [h.month, h.oil, h.gas]), [
    ["2024-01", 1050, 2000],
    ["2024-02", 940, 1800],
  ]);
  assert.equal(fromVendor("API,Month,Oil\n1,2024-01,5"), null);
});
