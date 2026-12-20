import assert from "node:assert/strict";
import { test } from "node:test";
import {
  annualCashFlow,
  ariesFiles,
  backupJson,
  buildReport,
  cellText,
  DEFAULT_SPEC,
  oneLinePerWell,
  caseTableFiles,
  readBackup,
  reservesSummary,
  standardizedMeasure,
  tableCsv,
  tableSheet,
  totalsOf,
} from "./reports.ts";
import { DEFAULT_DISPLAY } from "./format.ts";
import { demoBook, evaluate } from "./workbench.ts";
import { colName, crc32, sheetName, workbookFiles, xlsx } from "./xlsx.ts";

const book = demoBook("2026-11");
const { runs } = evaluate(book);
const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

test("the one-line report adds up to the engine's own totals, and the summary's 1P line matches", () => {
  const t = oneLinePerWell(book, runs);
  const tot = totalsOf(t);
  const econs = book.cases.map((c) => runs.get(c.id)?.econ).filter((e) => e != null);
  assert.ok(close(tot.pv10 as number, econs.reduce((a, e) => a + (e.pv["10"] ?? 0), 0)));
  assert.ok(close(tot.netBoe as number, econs.reduce((a, e) => a + e.net.boe, 0)));
  const s = reservesSummary(book, runs);
  const p1 = s.rows.find((r) => r.label === "Total 1P");
  assert.ok(p1);
  const proved = book.cases.filter((c) => ["PDP", "PDNP", "PUD"].includes(c.category));
  assert.equal(p1.wells, proved.length);
  assert.ok(close(p1.pv10 as number, proved.reduce((a, c) => a + (runs.get(c.id)?.econ?.pv["10"] ?? 0), 0)));
});

test("under the SEC, resources leave every report", () => {
  const sec = { ...book, settings: { ...book.settings, mode: "sec" as const } };
  const r = evaluate(sec).runs;
  const t = oneLinePerWell(sec, r);
  assert.ok(t.rows.every((x) => !String(x.category).match(/^[CU]/)));
  assert.ok(reservesSummary(sec, r).rows.every((x) => !String(x.label).match(/^[CU]\d/)));
});

test("a well's annual cash flow sums to its net cash flow and its discounted column to its PV10", () => {
  const c = book.cases[0];
  assert.ok(c);
  const e = runs.get(c.id)?.econ;
  assert.ok(e);
  const t = annualCashFlow(book, runs, { caseId: c.id });
  const tot = totalsOf(t);
  assert.ok(close(tot.netCf as number, e.netCf));
  assert.ok(close(tot.disc as number, e.pv["10"] ?? 0, 1e-4));
  const m = annualCashFlow(book, runs, { caseId: c.id, by: "month" });
  assert.equal(m.rows.length, e.rows.length);
  assert.equal(t.rows.at(-1)?.cumCf, totalsOf(t).netCf);
});

test("the standardized measure is inflows less costs and tax, less the discount", () => {
  const t = standardizedMeasure(book);
  const v = Object.fromEntries(t.rows.map((r) => [r.label, r.v as number]));
  const fnc = v["Future net cash flows"] as number;
  assert.ok(
    close(
      fnc,
      (v["Future cash inflows"] as number) +
        (v["Future production costs (including production taxes)"] as number) +
        (v["Future development costs (including abandonment)"] as number) +
        (v["Future income tax expense"] as number),
      1e-4,
    ),
  );
  assert.ok(close(v["Standardized measure"] as number, fnc + (v["10% annual discount for timing of cash flows"] as number), 1e-4));
});

test("the builder groups by any field, filters, sorts and evaluates formulas", () => {
  const spec = { ...DEFAULT_SPEC(), rowsBy: "lease" as const, columns: ["wells", "netBoe", "pv10", "f:f1"] };
  const { table, errors } = buildReport(book, runs, spec);
  assert.deepEqual(errors, []);
  const leases = new Set(book.cases.filter((c) => !/^[CU]/.test(c.category)).map((c) => c.lease));
  assert.ok(table.rows.length <= leases.size + 2);
  const pv = table.rows.map((r) => r.pv10 as number);
  assert.deepEqual(pv, [...pv].sort((a, b) => b - a));
  for (const r of table.rows) if ((r.netBoe as number) > 0) assert.ok(close(r["f:f1"] as number, (r.pv10 as number) / (r.netBoe as number)));
  const one = buildReport(book, runs, { ...DEFAULT_SPEC(), filter: "HENSLEY 1H" });
  assert.equal(one.table.rows.length, 1);
  const bad = buildReport(book, runs, { ...DEFAULT_SPEC(), formulas: [{ id: "f1", name: "Bad", expression: "nope +", kind: "num" }] });
  assert.equal(bad.errors.length, 1);
});

test("a period narrows volumes and money: next 12 months is less than life", () => {
  const life = buildReport(book, runs, { ...DEFAULT_SPEC(), columns: ["netBoe", "netCf"] });
  const ntm = buildReport(book, runs, { ...DEFAULT_SPEC(), columns: ["netBoe", "netCf"], period: "ntm" });
  assert.ok((totalsOf(ntm.table).netBoe as number) < (totalsOf(life.table).netBoe as number));
});

test("CSV and Excel carry numbers in display units, with units in the header", () => {
  const t = oneLinePerWell(book, runs);
  const metric = { units: "metric" as const, currency: "CAD", perUsd: 1.4 };
  const csv = tableCsv(t, metric);
  assert.match(csv, /Net oil \(m³\)/);
  assert.match(csv, /PV10 \(CAD\)/);
  const sh = tableSheet(t, metric);
  const pvCol = sh.header.indexOf("PV10 (CAD)");
  const first = t.rows[0];
  assert.ok(first);
  assert.ok(close(sh.rows[0]?.[pvCol] as number, (first.pv10 as number) * 1.4, 1e-6));
  assert.equal(cellText("pct", 0.123, DEFAULT_DISPLAY), "12.3%");
});

test("the xlsx package is a valid zip with a SUM total row", () => {
  const files = workbookFiles([tableSheet(oneLinePerWell(book, runs), DEFAULT_DISPLAY)]);
  const sheet = files.find(([n]) => n === "xl/worksheets/sheet1.xml")?.[1] ?? "";
  assert.match(sheet, /<f>SUM\([A-Z]+\d+:[A-Z]+\d+\)<\/f>/);
  const bytes = xlsx([{ name: "A", header: ["x"], rows: [[1], ["b & <c>"]] }]);
  assert.deepEqual([...bytes.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  assert.equal(colName(0), "A");
  assert.equal(colName(27), "AB");
  const used = new Set<string>();
  assert.equal(sheetName("Cash flow: HENSLEY [1H]", used), "Cash flow  HENSLEY  1H");
  assert.equal(sheetName("Cash flow: HENSLEY [1H]", used), "Cash flow  HENSLEY  1H 2");
});

test("ARIES and case table exports carry every reported well", () => {
  const a = ariesFiles(book, runs);
  assert.match(a.property, /HENSLEY 1H/);
  assert.match(a.economic, /OIL/);
  assert.match(caseTableFiles(book, runs).table, /HENSLEY 1H/);
});

test("a backup reads back to the same book, and anything else is refused", () => {
  const b = readBackup(backupJson(book));
  assert.equal(b.cases.length, book.cases.length);
  assert.throws(() => readBackup("{}"));
  assert.throws(() => readBackup("not json"));
});

test("cash flow tables discount the way PV10 does, under calendar conventions too", () => {
  for (const conventions of [null, { volumes: "calendar" as const, discount: "continuous" as const, discountDate: "2026-12-01" }]) {
    const b = { ...book, settings: { ...book.settings, conventions } };
    const r = evaluate(b).runs;
    const c = b.cases.find((x) => r.get(x.id)?.econ && (r.get(x.id)!.econ!.capex ?? 0) > 0) ?? b.cases[0]!;
    const t = annualCashFlow(b, r, { caseId: c.id, cats: null });
    assert.ok(close(totalsOf(t).disc as number, r.get(c.id)!.econ!.pv["10"]!, 1e-9), `${conventions?.discount ?? "midMonth"}`);
  }
});

test("a sum plot and a losing case stay out of the one-liner's totals", () => {
  const sp = { ...book.cases[0]!, id: "sp", name: "Sum plot", unit: { type: "sumPlot" as const, members: book.cases.slice(0, 2).map((c) => c.id) } };
  const b = { ...book, cases: [...book.cases, sp] };
  const r = evaluate(b).runs;
  const t = oneLinePerWell(b, r);
  assert.ok(!t.rows.some((row) => row.name === "Sum plot" || row.well === "Sum plot"));
  for (const row of t.rows) assert.ok((row.netCf as number) > 0 || row.netCf == null);
});
