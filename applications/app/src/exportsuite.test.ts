import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyPreset,
  buildExport,
  columnId,
  defaultSpec,
  exportCsv,
  exportSheets,
  fiscalYear,
  formatFile,
  graphSvg,
  normaliseSpec,
  parseColumn,
  periodList,
  periodOf,
  pickWells,
  readFormatFile,
  runFromSaved,
  saveRun,
  scaledText,
} from "./exportsuite.ts";
import { DEFAULT_DISPLAY } from "./format.ts";
import { exportPdf } from "./pdfreport.ts";
import { demoBook, evaluate } from "./workbench.ts";

const book = demoBook("2026-11");
const { runs } = evaluate(book);
const base = [{ name: "Base", runs }];
const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
const live = book.cases.filter((c) => runs.get(c.id)?.econ);

test("periods: years from the first forecast month, the first ones monthly or quarterly, then Remaining", () => {
  const start = "2026-12";
  const p = periodList(start, { years: 3, monthlyYears: 1, quarterly: false, fiscalStart: 1, remaining: true });
  // December 2026 is the whole first calendar year, then 2027 and 2028, then the rest.
  assert.deepEqual(p.map((x) => x.label), ["2026-12", "2027", "2028", "Remaining"]);
  const q = periodList("2027-01", { years: 2, monthlyYears: 1, quarterly: true, fiscalStart: 1, remaining: false });
  assert.deepEqual(q.map((x) => x.label), ["2027 Q1", "2027 Q2", "2027 Q3", "2027 Q4", "2028"]);
  // A fiscal year starting in October is named by the year it ends in.
  assert.equal(fiscalYear("2027-10", 10), 2028);
  assert.equal(fiscalYear("2027-09", 10), 2027);
  assert.equal(periodOf("2027-11", "2027-01", { years: 5, monthlyYears: 0, quarterly: false, fiscalStart: 10, remaining: true })!.label, "FY2028");
  assert.equal(periodOf("2040-01", "2027-01", { years: 5, monthlyYears: 0, quarterly: false, fiscalStart: 1, remaining: false }), null);
});

test("columns: stream, basis and running total parse to labels", () => {
  assert.equal(parseColumn("oil:net")!.label, "Net oil");
  assert.equal(parseColumn("gas:gross:cum")!.label, "Gross gas (cumulative)");
  assert.equal(parseColumn("disc:net", 0.15)!.label, "Discounted at 15%");
  assert.equal(parseColumn("nope:net"), null);
  // A basis the stream does not have falls back to its first.
  assert.equal(parseColumn("netCf:gross")!.basis, "net");
  assert.equal(columnId("oil", "wi", true), "oil:wi:cum");
});

test("the grand total's cash-flow table adds up to the engine, year by year and in total", () => {
  const spec = { ...defaultSpec("standard"), years: 50, remaining: true, columns: ["oil:net", "gas:gross", "netCf:net", "netCf:net:cum", "revenue:net", "capex:net"] };
  const r = buildExport(book, base, spec);
  const grand = r.blocks.find((b) => b.kind === "grand")!;
  const start = "2026-12";
  const rows = live.flatMap((c) => runs.get(c.id)!.econ!.rows.filter((x) => x.month >= start));
  assert.ok(close(grand.table.T!["oil:net"]!, rows.reduce((a, x) => a + x.netOil, 0)));
  assert.ok(close(grand.table.T!["gas:gross"]!, rows.reduce((a, x) => a + x.gas, 0)));
  assert.ok(close(grand.table.T!["netCf:net"]!, rows.reduce((a, x) => a + x.netCf, 0)));
  // The periods add up to the total, and the running total ends at it.
  const sumPeriods = r.periods.reduce((a, p) => a + (grand.table[p.key]?.["netCf:net"] ?? 0), 0);
  assert.ok(close(sumPeriods, grand.table.T!["netCf:net"]!));
  const lastKey = r.periods[r.periods.length - 1]!.key;
  assert.ok(close(grand.table[lastKey]!["netCf:net:cum"]!, grand.table.T!["netCf:net"]!));
  // Wells add up to the grand total.
  const wells = r.blocks.filter((b) => b.kind === "well");
  assert.equal(wells.length, live.length);
  assert.ok(close(wells.reduce((a, b) => a + b.table.T!["revenue:net"]!, 0), grand.table.T!["revenue:net"]!));
});

test("subtotals nest by field, summarization picks what prints, and PV adds up", () => {
  const spec = { ...defaultSpec("oneline"), subtotalBy: ["category" as const], summarize: "all" as const };
  const r = buildExport(book, base, spec);
  const subs = r.blocks.filter((b) => b.kind === "subtotal");
  assert.ok(subs.length >= 2);
  const grand = r.blocks.find((b) => b.kind === "grand")!;
  assert.ok(close(subs.reduce((a, b) => a + (b.line["pv@10"] as number), 0), grand.line["pv@10"] as number));
  // Each subtotal follows its own wells.
  const firstSub = r.blocks.findIndex((b) => b.kind === "subtotal");
  assert.ok(r.blocks.slice(0, firstSub).every((b) => b.kind === "well"));
  const totalsOnly = buildExport(book, base, { ...spec, summarize: "totals" });
  assert.ok(totalsOnly.blocks.every((b) => b.kind !== "well"));
  const grandOnly = buildExport(book, base, { ...spec, summarize: "grand" });
  assert.equal(grandOnly.blocks.length, 1);
  const wellsOnly = buildExport(book, base, { ...spec, summarize: "wells" });
  assert.ok(wellsOnly.blocks.every((b) => b.kind === "well"));
  // Wells are ranked by PV10, highest first, inside each group.
  const inFirst = r.blocks.slice(0, firstSub).map((b) => b.line["pv@10"] as number);
  assert.deepEqual(inFirst, [...inFirst].sort((a, b) => b - a));
});

test("report flags: a well left out, a well with no money, and gross kept out of totals", () => {
  const b2 = structuredClone(book);
  const [a, bb, c] = b2.cases.filter((x) => runs.get(x.id)?.econ);
  a!.report = { skip: true };
  bb!.report = { noCash: true };
  c!.report = { grossOutOfTotals: true };
  const spec = { ...defaultSpec("standard"), columns: ["oil:gross", "oil:net", "netCf:net"] };
  const r = buildExport(b2, base, spec);
  assert.ok(!r.wells.some((w) => w.id === a!.id));
  const blockOf = (id: string) => r.blocks.find((x) => x.kind === "well" && x.ids[0] === id)!;
  assert.equal(blockOf(bb!.id).table.T!["netCf:net"], 0);
  assert.ok(blockOf(bb!.id).table.T!["oil:net"]! > 0);
  const grand = r.blocks.find((x) => x.kind === "grand")!;
  const wellGross = r.blocks.filter((x) => x.kind === "well" && x.ids[0] !== c!.id).reduce((s, x) => s + x.table.T!["oil:gross"]!, 0);
  assert.ok(close(grand.table.T!["oil:gross"]!, wellGross));
});

test("scenarios: side by side interleaves, a sum adds, a difference subtracts", () => {
  const b2 = structuredClone(book);
  b2.settings.wti = book.settings.wti + 10;
  const high = evaluate(b2).runs;
  const sets = [
    { name: "Base", runs },
    { name: "High", runs: high },
  ];
  const spec = { ...defaultSpec("oneline"), scenarios: ["", "x"] };
  const side = buildExport(book, sets, { ...spec, scenarioMode: "side" });
  assert.equal(side.blocks.length, 2 * (live.length + 1));
  assert.equal(side.blocks[0]!.scenario, "Base");
  assert.equal(side.blocks[1]!.scenario, "High");
  const sum = buildExport(book, sets, { ...spec, scenarioMode: "sum" });
  const diff = buildExport(book, sets, { ...spec, scenarioMode: "diff" });
  const g = (r: typeof sum) => r.blocks.find((b) => b.kind === "grand")!.line["netCf:net"] as number;
  const gs = side.blocks.filter((b) => b.kind === "grand").map((b) => b.line["netCf:net"] as number);
  assert.ok(close(g(sum), gs[0]! + gs[1]!));
  assert.ok(close(g(diff), gs[0]! - gs[1]!));
  assert.ok(g(diff) < 0);
});

test("wells: a saved group, ticked wells and a text filter", () => {
  const ids = live.slice(0, 2).map((c) => c.id);
  const b2 = { ...book, reportGroups: [{ id: "g1", name: "Two", ids }] };
  assert.equal(pickWells(b2, { ...defaultSpec(), wells: { pick: "group", groupId: "g1" } }).length, 2);
  assert.equal(pickWells(book, { ...defaultSpec(), wells: { pick: "ticked", ids: [ids[0]!] } }).length, 1);
  const name = live[0]!.name;
  assert.ok(pickWells(book, { ...defaultSpec(), wells: { pick: "filter", filter: name } }).some((c) => c.name === name));
});

test("numbers: M$ and MM$ scaling, decimals, negatives in brackets", () => {
  const s = { moneyScale: 1000 as const, volumeScale: 1 as const, decimals: 1 };
  assert.equal(scaledText("money", 1234567, DEFAULT_DISPLAY, s), "1,234.6");
  assert.equal(scaledText("money", -2500, DEFAULT_DISPLAY, { ...s, moneyScale: 1, decimals: 0 }), "(2,500)");
  assert.equal(scaledText("money", 5e6, DEFAULT_DISPLAY, { ...s, moneyScale: 1000000, decimals: 2 }), "5.00");
  assert.equal(scaledText("pct", 0.153, DEFAULT_DISPLAY, s), "15.3%");
});

test("Excel, CSV, saved runs and format files", () => {
  const r = buildExport(book, base, applyPreset(defaultSpec(), "combo"));
  const sheets = exportSheets(r, DEFAULT_DISPLAY);
  assert.equal(sheets[0]!.name, "One line");
  assert.equal(sheets.length, 1 + r.blocks.length);
  const csv = exportCsv(r, DEFAULT_DISPLAY);
  assert.ok(csv.split("\n")[0]!.startsWith("Well or total,Period,"));
  const saved = saveRun(r, "Year-end", "2026-12-19", "me", "run1");
  const back = runFromSaved(JSON.parse(JSON.stringify(saved)));
  assert.equal(back.blocks.length, r.blocks.length);
  assert.equal(back.wells.length, r.wells.length);
  const spec = { ...defaultSpec("detailed"), name: "Bank pack", years: 99 };
  const loaded = readFormatFile(formatFile(spec));
  assert.equal(loaded.name, "Bank pack");
  assert.equal(loaded.years, 60);
  assert.throws(() => readFormatFile("{}"));
  assert.equal(normaliseSpec({ monthlyYears: 9, years: 3 }).monthlyYears, 3);
});

test("the PDF is a well-formed file with a page per block, bookmarks and a watermark", () => {
  const spec = applyPreset(defaultSpec(), "combo");
  spec.layout = { ...spec.layout, watermark: "DRAFT" };
  spec.sections = { ...spec.sections, graph: true, capital: true };
  const r = buildExport(book, base, spec);
  const bytes = exportPdf(r, DEFAULT_DISPLAY, {
    company: "Test Co (Pty)",
    generated: "2026-12-19",
    units: "bbl, mcf, US$ thousands",
    assumptions: [["Oil price", "$70.00/bbl"]],
    graphs: new Map(live.map((c) => [c.id, [{ label: "Oil", color: "#1a8", history: [{ month: "2025-01", rate: 100 }], forecast: [{ month: "2026-12", rate: 80 }, { month: "2030-12", rate: 30 }] }]])),
  });
  const text = new TextDecoder("latin1").decode(bytes);
  assert.ok(text.startsWith("%PDF-1.4"));
  assert.ok(text.trimEnd().endsWith("%%EOF"));
  const pages = (text.match(/\/Type \/Page /g) ?? []).length;
  // Cover, assumptions, the one-liner, then a page (at least) per block.
  assert.ok(pages >= 3 + r.blocks.length, `${pages} pages`);
  assert.ok(text.includes("/Outlines"));
  assert.ok(text.includes("(DRAFT) Tj"));
  assert.ok(text.includes("Test Co \\(Pty\\)"));
  // Every object the cross-reference table points at starts where it says.
  const xref = text.slice(text.lastIndexOf("xref"));
  const offsets = [...xref.matchAll(/(\d{10}) 00000 n/g)].map((m) => +m[1]!);
  offsets.forEach((o, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, o), `object ${i + 1}`));
});

test("a graph as SVG", () => {
  const svg = graphSvg("Well 1", [{ label: "Oil", color: "#080", history: [{ month: "2024-01", rate: 120 }], forecast: [{ month: "2026-12", rate: 60 }, { month: "2030-12", rate: 20 }] }]);
  assert.ok(svg.startsWith("<svg"));
  assert.ok(svg.includes("<polyline"));
  assert.ok(graphSvg("Empty", []).includes("no production"));
});
