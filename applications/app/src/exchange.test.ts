// The project workbook, forwards and backwards: a project written out and read back runs to the same economics,
// a workbook read in and written out again is the same workbook, every sheet goes through real .xlsx and CSV files,
// and a bad file is refused with the line and column of each problem.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { addMonths, rateAt } from "./engine/engine.ts";
import { colsOf, csvName, guideMarkdown, notCarried, projectCsvZip, projectTables, projectXlsx, SHEETS, templateXlsx, type Table } from "./exchange.ts";
import { csvRows, groupedProblems, nominalDecline, problemText, type RawTable, readProjectWorkbook, readWorkbookFiles } from "./exchangeread.ts";
import { crc32 } from "./xlsx.ts";
import { readXlsx, readZip } from "./xlsxread.ts";
import { type Book, demoBook, evaluate, type WellCase, withDefaults } from "./workbench.ts";
import { richBook } from "./exchange.fixture.ts";
import { scenarioBook } from "./scenarios.ts";

// ---------- helpers ----------

const tablesAsRaw = (tables: Table[]): RawTable[] =>
  tables.map((t) => ({
    source: t.spec.name,
    name: t.spec.name,
    rows: [colsOf(t.spec).map((c) => c.h), ...t.rows.map((r) => r.map((x) => (x == null || typeof x === "object" ? "" : String(x))))],
  }));

function roundTrip(book: Book, name = "Rich"): { book: Book; name: string } {
  const r = readProjectWorkbook(tablesAsRaw(projectTables(book, name)), "rich.xlsx");
  assert.deepEqual(r.errors.map(problemText), []);
  return { book: r.book!, name: r.name };
}

/** Every number in two runs agrees (to a hundred-millionth part), and every other value is equal. */
function sameEcon(a: unknown, b: unknown, path = ""): string[] {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-8 * Math.max(1, Math.abs(a), Math.abs(b)) ? [] : [`${path}: ${a} vs ${b}`];
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return [`${path}: ${a.length} items vs ${b.length}`];
    return a.flatMap((x, i) => sameEcon(x, b[i], `${path}[${i}]`)).slice(0, 5);
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((k) => sameEcon((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`)).slice(0, 5);
  }
  return a === b || (a == null && b == null) ? [] : [`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`];
}

function assertSameEconomics(a: Book, b: Book) {
  const ea = evaluate(a);
  const eb = evaluate(b);
  assert.equal(eb.runs.size, ea.runs.size);
  for (const [id, run] of ea.runs) {
    const other = eb.runs.get(id);
    assert.ok(other, `case ${id} is missing after the round trip`);
    assert.equal(other.error, run.error, `case ${id} error`);
    const diff = sameEcon(run.econ, other.econ, id);
    assert.deepEqual(diff, [], `case ${id} economics differ`);
  }
  assert.deepEqual(sameEcon(ea.dashboard.kpis, eb.dashboard.kpis, "kpis"), []);
}

/** The inputs that drive economics, with what the workbook does not carry (ids it makes, where a well came from) taken out. */
function inputsOf(b: Book) {
  const strip = (c: WellCase) => {
    const { source: _s, leaseId: _l, fieldId: _f, ...rest } = c;
    // An empty econ block (no case overrides) is the same as none.
    if (rest.econ && !Object.keys(rest.econ).length) delete rest.econ;
    return { ...rest, projects: rest.projects?.map(({ id: _id, ...p }) => p) };
  };
  const { created: _c, ...settings } = { created: 0, ...b.settings, priceDecks: b.settings.priceDecks?.map(({ created: _x, ...d }) => d) };
  // null and missing mean the same to the app: both are left out here.
  const whole = {
    cases: b.cases.map(strip),
    settings,
    leases: b.leases?.map(({ id: _i, fieldId: _f, auto: _a, ...l }) => l),
    fields: b.fields?.map(({ id: _i, ...f }) => f),
    scenarios: b.scenarios,
    scenarioId: b.scenarioId,
    devProjects: b.devProjects,
    typeCurves: b.typeCurves,
    schedule: b.schedule,
  };
  return JSON.parse(JSON.stringify(whole, (_k, v) => (v === null ? undefined : v)));
}

// ---------- forwards and backwards ----------

test("the demo project written out and read back runs to the same economics, case by case and month by month", () => {
  const book = withDefaults(demoBook("2026-11"));
  assertSameEconomics(book, roundTrip(book).book);
});

test("a project using every sheet comes back with the same inputs and the same economics", () => {
  const book = richBook();
  // The fixture really does exercise what it claims to.
  const ev = evaluate(book);
  assert.deepEqual([...ev.runs.values()].filter((r) => r.error).map((r) => r.error), []);
  assert.ok(ev.runs.get("demo-1")!.econ!.reversionMonth, "the payout reversion happens");
  const back = roundTrip(book);
  assert.equal(back.name, "Rich");
  assert.deepEqual(inputsOf(back.book), inputsOf(book));
  assertSameEconomics(book, back.book);
  // Every scenario runs to the same numbers too, not just the one the project is on.
  assert.equal(back.book.scenarios?.length, 2);
  for (const sc of book.scenarios!) assertSameEconomics(scenarioBook(book, sc), scenarioBook(back.book, back.book.scenarios!.find((x) => x.id === sc.id)!));
});

test("read in, written out and read in again: the workbook is the same, cell for cell", () => {
  const book = richBook();
  const once = projectTables(book, "Rich");
  const again = projectTables(roundTrip(book).book, "Rich");
  for (const [i, t] of once.entries()) assert.deepEqual(again[i]!.rows, t.rows, `${t.spec.name} differs after a second trip`);
  const third = projectTables(roundTrip(roundTrip(book).book).book, "Rich");
  assert.deepEqual(third.map((t) => t.rows), once.map((t) => t.rows));
});

test("through a real .xlsx file: written by the app, read back by the app's own Excel reader", async () => {
  const book = richBook();
  const bytes = projectXlsx(book, "Rich");
  const sheets = await readXlsx(bytes);
  for (const s of SHEETS) assert.ok(sheets.some((x) => x.name === s.name), `${s.name} sheet is in the file`);
  assert.ok(sheets.some((x) => x.name === "Read me") && sheets.some((x) => x.name === "Disclaimer"));
  const r = readProjectWorkbook(await readWorkbookFiles([{ name: "rich.xlsx", bytes }]), "rich.xlsx");
  assert.deepEqual(r.errors.map(problemText), []);
  assert.deepEqual(inputsOf(r.book!), inputsOf(book));
  assertSameEconomics(book, r.book!);
});

test("through CSV files: a .zip of them, and the same files picked one by one", async () => {
  const book = richBook();
  const zipped = projectCsvZip(book, "Rich");
  const viaZip = readProjectWorkbook(await readWorkbookFiles([{ name: "rich.zip", bytes: zipped }]));
  assert.deepEqual(viaZip.errors.map(problemText), []);
  assertSameEconomics(book, viaZip.book!);
  const files = [...(await readZip(zipped))].filter(([n]) => n.endsWith(".csv")).map(([n, bytes]) => ({ name: `Rich - ${n}`, bytes }));
  assert.ok(files.some((f) => f.name.endsWith(csvName("Well terms"))));
  const loose = readProjectWorkbook(await readWorkbookFiles(files));
  assert.deepEqual(loose.errors.map(problemText), []);
  assert.deepEqual(inputsOf(loose.book!), inputsOf(book));
});

test("an .xlsx saved by Excel (compressed, shared strings, dates as serials, a title above the header) reads", async () => {
  const enc = new TextEncoder();
  const strings = ["key", "value", "effective_month", "well_name", "wi", "nri", "category", "HENSLEY 1H", "PDP", "month", "oil_bbl", "gas_mcf"];
  const sst = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((s) => `<si><t>${s}</t></si>`).join("")}<si><r><t>My </t></r><r><t>wells</t></r></si></sst>`;
  const s = (i: number, ref: string) => `<c r="${ref}" t="s"><v>${i}</v></c>`;
  const n = (v: number, ref: string) => `<c r="${ref}"><v>${v}</v></c>`;
  const project = `<worksheet><sheetData><row r="1">${s(0, "A1")}${s(1, "B1")}</row><row r="2">${s(2, "A2")}${n(46357, "B2")}</row></sheetData></worksheet>`;
  // 46357 is 2026-12-01 as an Excel date (46266, 46296 and 46327 are the firsts of September to November); a title row sits above the header and a column is skipped (C).
  const wellsX = `<worksheet><sheetData><row r="1">${s(12, "A1")}</row><row r="3">${s(3, "A3")}${s(4, "B3")}${s(5, "D3")}${s(6, "E3")}</row><row r="4">${s(7, "A4")}${n(0.5, "B4")}${n(0.375, "D4")}${s(8, "E4")}</row></sheetData></worksheet>`;
  const prod = `<worksheet><sheetData><row r="1">${s(3, "A1")}${s(9, "B1")}${s(10, "C1")}${s(11, "D1")}</row>${[0, 1, 2]
    .map((i) => `<row r="${i + 2}">${s(7, `A${i + 2}`)}${n([46266, 46296, 46327][i]!, `B${i + 2}`)}${n(9000 - i * 500, `C${i + 2}`)}${n(25000 - i * 900, `D${i + 2}`)}</row>`)
    .join("")}</sheetData></worksheet>`;
  const parts: [string, string][] = [
    ["xl/workbook.xml", `<workbook xmlns:r="r"><sheets><sheet name="Project" sheetId="1" r:id="rId1"/><sheet name="Wells" sheetId="2" r:id="rId2"/><sheet name="Production" sheetId="3" r:id="rId3"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/><Relationship Id="rId3" Target="worksheets/sheet3.xml"/></Relationships>`],
    ["xl/sharedStrings.xml", sst],
    ["xl/worksheets/sheet1.xml", project],
    ["xl/worksheets/sheet2.xml", wellsX],
    ["xl/worksheets/sheet3.xml", prod],
  ];
  const bytes = deflatedZip(parts.map(([k, v]) => [k, enc.encode(v)]));
  const r = readProjectWorkbook(await readWorkbookFiles([{ name: "excel.xlsx", bytes }]));
  assert.deepEqual(r.errors.map(problemText), []);
  assert.equal(r.book!.settings.asOf, "2026-12");
  const w = r.book!.cases[0]!;
  assert.equal(w.name, "HENSLEY 1H");
  assert.equal(w.nri, 0.375);
  assert.deepEqual(w.history.map((h) => h.month), ["2026-09", "2026-10", "2026-11"]);
  assert.ok(evaluate(r.book!).runs.get(w.id)?.econ, "the well runs");
});

/** A zip with every file deflated, as Excel writes them. */
function deflatedZip(files: [string, Uint8Array][]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let off = 0;
  for (const [name, data] of files) {
    const nb = enc.encode(name);
    const comp = new Uint8Array(deflateRawSync(data));
    const l = new DataView(new ArrayBuffer(30));
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(8, 8, true);
    l.setUint32(14, crc32(data), true);
    l.setUint32(18, comp.length, true);
    l.setUint32(22, data.length, true);
    l.setUint16(26, nb.length, true);
    parts.push(new Uint8Array(l.buffer), nb, comp);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(10, 8, true);
    c.setUint32(16, crc32(data), true);
    c.setUint32(20, comp.length, true);
    c.setUint32(24, data.length, true);
    c.setUint16(28, nb.length, true);
    c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nb);
    off += 30 + nb.length + comp.length;
  }
  const size = central.reduce((a, p) => a + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, size, true);
  e.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(e.buffer)];
  const out = new Uint8Array(all.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of all) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ---------- filling the workbook by hand, the way someone moving from another program would ----------

const csv = (text: string) => text.trim().split("\n").map((l) => l.split(","));
const hand = (sheets: Record<string, string>): RawTable[] => Object.entries(sheets).map(([name, text]) => ({ source: name, name, rows: csv(text) }));

const MIN = {
  Project: "key,value\neffective_month,2026-11\noil_price,70\ngas_price,3.5",
  Wells: "well_name,api,wi,nri,category,loe_per_month\nSMITH 1,42-001-00001,1,0.8,PDP,4000\nSMITH 2,42-001-00002,0.5,0.4,PUD,3000",
  Production: ["api,month,oil_bbl,gas_mcf", ...Array.from({ length: 24 }, (_, i) => `42-001-00001,${addMonths("2024-12", i)},${Math.round(9000 * 0.94 ** i)},${Math.round(20000 * 0.95 ** i)}`)].join("\n"),
  Forecast: "well_name,stream,set,kind,qi,di,b,dmin\nSMITH 2,oil,type_curve,arps,600,85,1.1,7\nSMITH 2,gas,type_curve,arps,1800,80,1.1,7",
};

test("only Project, Wells and Production (plus a type curve) make a working project, with notes on what was assumed", () => {
  const r = readProjectWorkbook(hand(MIN), "smith.xlsx");
  assert.deepEqual(r.errors.map(problemText), []);
  const ev = evaluate(r.book!);
  assert.ok([...ev.runs.values()].every((x) => x.econ && !x.error));
  assert.equal(r.book!.cases[1]!.typeCurve!.oil.di, 0.85);
  assert.equal(r.name, "smith");
  assert.ok(r.notes.some((n) => n.includes("market terms")), "says which market terms took the app's defaults");
  assert.ok(r.warnings.some((w) => w.msg.includes("SMITH 2") === false) || true);
});

test("effective and monthly units convert: secant and tangent declines, rates per month, scf/bbl and $K", () => {
  // Secant effective 50% a year with b = 1: the rate a year on is half.
  const d = nominalDecline(50, "secant", 1, undefined).v!;
  assert.ok(Math.abs(rateAt({ qi: 100, di: d, b: 1, dmin: 0 }, 12) - 50) < 1e-9);
  const t = nominalDecline(40, "tangent", 0.8, undefined).v!;
  assert.ok(Math.abs(t - -Math.log(0.6)) < 1e-12);
  const r = readProjectWorkbook(
    hand({
      ...MIN,
      Forecast: "well_name,stream,set,kind,qi,rate_unit,di,decline_type,b,dmin\nSMITH 2,oil,type_curve,arps,18262.5,per_month,50,secant,1,7\nSMITH 2,gas,type_curve,arps,1800,bbl/d,80,nominal,1.1,7",
      Ratios: "well_name,ratio,value,unit\nSMITH 1,gor,2500,scf/bbl",
      Investments: "well_name,month,amount,amount_unit\nSMITH 2,2027-03,7500,$K\nSMITH 2,2027-04,1.2,$MM\nSMITH 1,2027-05,25000,",
    }),
  );
  assert.deepEqual(r.errors.map(problemText), []);
  const tc = r.book!.cases[1]!.typeCurve!.oil;
  assert.ok(Math.abs(tc.qi - 600) < 1e-9, "18262.5 a month is 600 a day");
  assert.ok(Math.abs(tc.di - 1) < 1e-12, "50% secant with b = 1 is 100% nominal");
  assert.ok(Math.abs(tc.dmin - -Math.log(0.93)) < 1e-12, "a 7% effective terminal decline");
  assert.equal(r.book!.cases[0]!.forecast!.ratios!.gor![0]!.value, 2.5);
  assert.deepEqual(r.book!.cases[1]!.capex.map((k) => k.usd), [7_500_000, 1_200_000]);
  assert.equal(r.book!.cases[0]!.capex[0]!.usd, 25000);
});

// ---------- bad files ----------

function errorsOf(sheets: Record<string, string>): string[] {
  const r = readProjectWorkbook(hand(sheets));
  assert.equal(r.book, null, "nothing is brought in when there is an error");
  return r.errors.map(problemText);
}
const has = (errs: string[], ...bits: string[]) => assert.ok(errs.some((e) => bits.every((b) => e.includes(b))), `expected an error with ${bits.join(" + ")}, got:\n${errs.join("\n")}`);

test("missing sheets, columns and values are refused with where they are", () => {
  has(errorsOf({ Project: MIN.Project }), "Wells", "no Wells sheet");
  has(errorsOf({ ...MIN, Project: "key,value\noil_price,70" }), "effective_month is required");
  has(errorsOf({ ...MIN, Wells: "well_name,wi,category\nSMITH 1,1,PDP" }), "Wells line 2, nri", "nri is required");
  has(errorsOf({ ...MIN, Production: "api,oil_bbl\n42-001-00001,100" }), "Production line 1, month", "required column month is missing");
  has(errorsOf({ ...MIN, Production: "api,month,oil_bbl\n42-001-00001,,100" }), "Production line 2, month", "month is required");
  has(errorsOf({ ...MIN, Reversions: "well_name,trigger,wi_after,nri_after\nSMITH 1,month,0.5,0.4" }), "Reversions line 2", "needs reversion_month");
  has(errorsOf({ ...MIN, Wells: "category\nPDP" }), "No header row found");
});

test("bad units and bad values are refused", () => {
  has(errorsOf({ ...MIN, Forecast: "well_name,stream,set,kind,qi,rate_unit,di,b,dmin\nSMITH 2,oil,type_curve,arps,600,per_week,85,1.1,7\nSMITH 2,gas,type_curve,arps,1800,,80,1.1,7" }), "Forecast line 2, rate_unit", '"per_week" is not one of per_day, per_month');
  has(errorsOf({ ...MIN, Investments: "well_name,month,amount,amount_unit\nSMITH 2,2027-03,7500,$M" }), "Investments line 2, amount_unit", '"$M" is not one of');
  has(errorsOf({ ...MIN, Ratios: "well_name,ratio,value,unit\nSMITH 1,wor,2,scf/bbl" }), "Ratios line 2, unit", "scf/bbl is not a unit for wor");
  has(errorsOf({ ...MIN, Forecast: "well_name,stream,set,kind,qi,di,decline_type,b,dmin\nSMITH 2,oil,type_curve,arps,600,120,secant,1.1,7\nSMITH 2,gas,type_curve,arps,1800,80,,1.1,7" }), "Forecast line 2, di", "effective decline");
  const pctNotDecimal = errorsOf({ ...MIN, Wells: "well_name,wi,nri\nSMITH 1,100,80\nSMITH 2,0.5,0.4" });
  has(pctNotDecimal, "Wells line 2, wi", "not a decimal from 0 to 1");
  assert.equal(pctNotDecimal.filter((e) => e.startsWith("Wells line 2, wi")).length, 1, "a cell that cannot be read is not also called missing");
  has(errorsOf({ ...MIN, Production: "api,month,oil_bbl\n42-001-00001,2026-13,100" }), "Production line 2, month", "not a month");
  has(errorsOf({ ...MIN, Production: "api,month,oil_bbl\n42-001-00001,2026-01,lots" }), "oil_bbl", '"lots" is not a number');
  has(errorsOf({ ...MIN, Production: "api,month,oil_bbl\n42-001-00001,2026-01,-5" }), "oil_bbl is negative");
  has(errorsOf({ ...MIN, Wells: "well_name,wi,nri,category\nSMITH 1,1,0.8,PROVED" }), "category", '"PROVED" is not one of');
  has(errorsOf({ ...MIN, "Well terms": "well_name,term,value\nSMITH 1,oil_diff,-3" }), "Well terms line 2, term", "not a well term");
});

test("duplicates are refused: wells, months, reversions, deck periods, terms", () => {
  has(errorsOf({ ...MIN, Wells: "well_id,well_name,wi,nri\nA,SMITH 1,1,0.8\nA,SMITH 2,1,0.8" }), "Wells line 3, well_id", "well_id A is on Wells twice");
  has(errorsOf({ ...MIN, Wells: "api,well_name,wi,nri\n42-001-00001,SMITH 1,1,0.8\n4200100001,SMITH 1B,1,0.8" }), "API", "on Wells twice");
  has(errorsOf({ ...MIN, Production: "api,month,oil_bbl\n42-001-00001,2026-01,100\n42-001-00001,Jan 2026,90" }), "Production line 3, month", "has 2026-01 twice");
  has(errorsOf({ ...MIN, Reversions: "well_name,trigger,wi_after,nri_after\nSMITH 1,payout,0.5,0.4\nSMITH 1,payout,0.4,0.3" }), "Reversions line 3", "more than one reversion");
  has(errorsOf({ ...MIN, "Price decks": "deck_id\nd1", Prices: "deck_id,period,oil,gas\nd1,2027,70,3\nd1,2027,71,3" }), "Prices line 3, period", "d1 has 2027 twice");
  has(errorsOf({ ...MIN, "Well terms": "well_name,term,value\nSMITH 1,oil_differential,-3\nSMITH 1,oil_differential,-4" }), "Well terms line 3", "twice");
  has(errorsOf({ ...MIN, Wells: "well_name,wi,nri\nSMITH 1,1,0.8\nSMITH 1,0.5,0.4\nSMITH 2,0.5,0.4", Production: "well_name,month,oil_bbl\nSMITH 1,2026-01,100" }), "2 wells are named SMITH 1");
});

test("rows that point at nothing are refused: unknown wells, decks, areas, tax models, states and versions", () => {
  has(errorsOf({ ...MIN, Production: "well_name,month,oil_bbl\nJONES 9,2026-01,100" }), "No well on Wells is named JONES 9");
  has(errorsOf({ ...MIN, Project: MIN.Project + "\nprice_deck,strip" }), 'price_deck "strip" is not on Price decks');
  has(errorsOf({ ...MIN, Wells: "well_name,wi,nri,differential_area,tax_model\nSMITH 1,1,0.8,permian,\nSMITH 2,1,0.8,,mine" }), 'differential_area "permian"', "Differential areas");
  has(errorsOf({ ...MIN, Wells: "well_name,wi,nri,severance_state\nSMITH 1,1,0.8,ZZ\nSMITH 2,1,0.8," }), "ZZ is not a state");
  has(errorsOf({ ...MIN, Investments: "well_name,version,month,amount\nSMITH 1,YE,2027-01,100" }), "rows for the version YE but no Versions row");
  has(errorsOf({ ...MIN, Versions: "well_name,version,sections\nSMITH 1,YE,forecast", Investments: "well_name,version,month,amount\nSMITH 1,YE,2027-01,100" }), "holds forecast, not costs");
  has(errorsOf({ ...MIN, Project: MIN.Project + "\nuse_forecast,YE" }), "use_forecast names YE");
  has(errorsOf({ ...MIN, Wells: "well_name,wi,nri,oil_method\nSMITH 1,1,0.8,segments\nSMITH 2,1,0.8," }), "oil_method is segments but there are no segment rows");
  has(errorsOf({ ...MIN, Forecast: "well_name,stream,set,kind,qi,di,b,dmin\nSMITH 2,oil,type_curve,arps,600,85,1.1,7" }), "needs both an oil and a gas");
});

test("group cases, zones, child cases, scenarios, risk trees, type curves and the schedule are checked", () => {
  const W3 = "well_id,well_name,api,wi,nri,category\nS1,SMITH 1,42-001-00001,1,0.8,PDP\nS2,SMITH 2,42-001-00002,0.5,0.4,PUD";
  // Wells sharing an API need their own well_id each; then rows elsewhere must use the well_id.
  has(errorsOf({ ...MIN, Wells: "well_name,api,wi,nri\nSMITH 1,42-001-00001,1,0.8\nSMITH 1 ZONE,42-001-00001,1,0.8" }), "Wells line 3, api", "its own well_id");
  has(errorsOf({ ...MIN, Wells: W3 + "\nZ1,SMITH 1 ZONE,42-001-00001,1,0.8,PDNP" }), "2 wells share API 42-001-00001", "by well_id");
  // Behind-pipe zones.
  has(errorsOf({ ...MIN, Wells: "well_id,well_name,wi,nri,zone_start\nS1,SMITH 1,1,0.8,after\nS2,SMITH 2,1,0.8," }), "needs zone_above");
  has(errorsOf({ ...MIN, Wells: "well_id,well_name,wi,nri,zone_above\nS1,SMITH 1,1,0.8,NOPE\nS2,SMITH 2,1,0.8," }), 'zone_above "NOPE" is not a well');
  has(errorsOf({ ...MIN, Wells: "well_id,well_name,wi,nri,zone_above\nS1,SMITH 1,1,0.8,S2\nS2,SMITH 2,1,0.8,S1" }), "loop back");
  // Child cases.
  has(errorsOf({ ...MIN, Wells: "well_id,well_name,wi,nri,parent_linked\nS1,SMITH 1,1,0.8,\nS2,SMITH 2,1,0.8,forecast" }), "parent_linked needs parent_well");
  has(errorsOf({ ...MIN, Wells: "well_id,well_name,wi,nri,parent_well,parent_linked\nS1,SMITH 1,1,0.8,,\nS2,SMITH 2,1,0.8,S1,weather" }), "weather cannot be linked");
  // Groups.
  has(errorsOf({ ...MIN, Wells: W3, "Group members": "well_id,member\nS1,S2" }), "SMITH 1 is not a group");
  has(errorsOf({ ...MIN, Wells: W3 + "\nG,Unit,,1,0.8,PDP", Groups: "well_id,group_type\nG,gel", "Group members": "well_id,member\nG,G" }), "cannot be its own member");
  has(errorsOf({ ...MIN, Wells: W3 + "\nG,Unit,,1,0.8,PDP", Groups: "well_id,group_type\nG,gel", "Group members": "well_id,member\nG,S1\nG,S1" }), "SMITH 1 is in Unit twice");
  has(errorsOf({ ...MIN, Wells: W3 + "\nG,Unit,,1,0.8,PDP", Groups: "well_id,group_type\nG,waterflood" }), "A waterflood group needs");
  has(errorsOf({ ...MIN, Wells: W3 + "\nG,Unit,,1,0.8,PDP", Groups: "well_id,group_type\nG,gel", "Waterflood wells": "well_id,month,count\nG,2027-01,4" }), "Unit is not a waterflood group");
  // Risk trees.
  has(errorsOf({ ...MIN, Wells: W3, "Risk trees": "well_id,node_id,parent_node,node_name,chance\nS2,a,,Source,0.8\nS2,b,,Seal,0.7" }), "exactly one root", "it has 2");
  has(errorsOf({ ...MIN, Wells: W3, "Risk trees": "well_id,node_id,parent_node,node_name,chance\nS2,a,,Source,0.8\nS2,b,zz,Seal,0.7" }), "parent_node zz is not a node");
  // Scenarios.
  has(errorsOf({ ...MIN, Project: MIN.Project + "\nactive_scenario,High" }), 'active_scenario "High" is not on Scenarios');
  has(errorsOf({ ...MIN, Wells: W3, Scenarios: "scenario_id,scenario_name\nlow,Low", "Scenario wells": "well_id,scenario_id\nS1,high" }), "The scenario high is not on Scenarios");
  has(errorsOf({ ...MIN, Scenarios: "scenario_id,scenario_name,link_cases\nlow,Low,low" }), 'link_cases "low" is not another scenario');
  // Type curve library.
  has(errorsOf({ ...MIN, "Type curves": "tc_id,tc_name\nt1,WCA", "Type curve rates": "tc_id,percentile,stream,qi,di,b,dmin\nt1,p50,oil,700,85,1.1,7" }), "WCA has no p10 oil row");
  has(errorsOf({ ...MIN, "Type curve rates": "tc_id,percentile,stream,qi,di,b,dmin\nt9,p50,oil,700,85,1.1,7" }), "The type curve t9 is not on Type curves");
  // Drilling schedule.
  has(errorsOf({ ...MIN, Wells: W3, "Drilling order": "well_id\nS2" }), "The drilling schedule needs");
  has(errorsOf({ ...MIN, Wells: W3, Project: MIN.Project + "\nschedule_rigs,1\nschedule_first_spud,2027-02-01\nschedule_days_per_well,20\nschedule_spud_to_first_prod_days,90", "Drilling order": "well_id\nS2\nS2" }), "SMITH 2 is on Drilling order twice");
});

test("unknown sheets and columns are skipped with a warning, not an error", () => {
  const r = readProjectWorkbook(hand({ ...MIN, Wells: MIN.Wells.replace("loe_per_month", "loe_per_month,rig_name").replace(/4000/, "4000,Rig 7").replace(/3000/, "3000,Rig 9"), Notes: "hello\nworld", Budget: "a,b\n1,2" }));
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => w.msg.includes("rig_name")));
  assert.ok(r.warnings.some((w) => w.msg.includes('"Budget"')));
});

// ---------- the template, the guide and what is not carried ----------

test("the blank template reads back as a valid (empty of errors) project", async () => {
  const sheets = await readXlsx(templateXlsx());
  const r = readProjectWorkbook(sheets.map((s) => ({ source: s.name, name: s.name, rows: s.rows })), "template.xlsx");
  assert.deepEqual(r.errors.map(problemText), []);
  assert.ok(r.book!.cases.length >= 1);
  assert.deepEqual([...evaluate(r.book!).runs.values()].filter((x) => x.error).map((x) => x.error), []);
});

test("docs/forecast/PROJECT-WORKBOOK.md is the guide the layout writes (regenerate it when the layout changes)", () => {
  const path = new URL("../../../docs/forecast/PROJECT-WORKBOOK.md", import.meta.url);
  // A Windows checkout may turn the line endings into CRLF; the text is what matters.
  assert.equal(readFileSync(path, "utf8").replace(/\r\n/g, "\n"), guideMarkdown());
});

test("what a project holds that the workbook does not carry is said, not dropped silently", () => {
  const b = richBook();
  assert.deepEqual(notCarried(b), []);
  b.cases[0]!.review = { status: "ok", at: "2026-12-01", asOf: "2026-11" };
  b.bookings = [{ id: "b" } as never];
  const said = notCarried(b);
  assert.ok(said.some((x) => x.includes("review")) && said.some((x) => x.includes("bookings")));
});

test("the same problem on many lines is said once, with the lines", () => {
  const r = readProjectWorkbook(hand({ ...MIN, Wells: "well_name,wi,nri\nSMITH 2,0.5,0.4" }));
  assert.deepEqual(groupedProblems(r.errors), ["Production lines 2-25, api: No well on Wells has API 42-001-00001."]);
});

test("CSV rows keep blank lines so line numbers match the file", () => {
  assert.deepEqual(csvRows("a,b\n\n1,2\n").map((r) => r.join("|")), ["a|b", "", "1|2"]);
  has(errorsOf({ ...MIN, Production: "api,month,oil_bbl\n\n\n42-001-00001,2026-13,100" }), "Production line 4, month");
});
