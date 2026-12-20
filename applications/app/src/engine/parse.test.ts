// Ruling 69: the pure half of the old reserves.test.ts and the export test of reserves-decisions.test.ts,
// plus ruling 69's new tests (import over the row limit refused whole; CSV escaping).
import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths, type CaseEconInput, runCase } from "./engine.ts";
import {
  analyzeText,
  ariesExport,
  cleanApi,
  csvCell,
  detectColumns,
  type ExportCase,
  extract,
  matchCase,
  newCaseProblems,
  num,
  parseCsv,
  parseMonth,
  caseTableExport,
  REFUSAL_HEADING,
  readThirdPartyForecast,
  vendorHint,
} from "./parse.ts";

test("parseMonth understands the formats operators actually send", () => {
  for (const [input, want] of [
    ["2025-03", "2025-03"],
    ["2025-03-15", "2025-03"],
    ["3/15/2025", "2025-03"],
    ["03/2025", "2025-03"],
    ["202503", "2025-03"],
    ["Mar-25", "2025-03"],
    ["MARCH 2025", "2025-03"],
    ["15-Mar-2025", "2025-03"],
    ["45731", "2025-03"],
  ] as const)
    assert.equal(parseMonth(input), want, input);
  assert.equal(parseMonth(""), null);
  assert.equal(parseMonth("not a date"), null);
  assert.equal(parseMonth(null), null);
});
test("num and cleanApi handle accounting formats", () => {
  assert.equal(num("$1,234.50"), 1234.5);
  assert.equal(num("(500)"), -500);
  assert.equal(num("-"), 0);
  assert.equal(num(""), 0);
  assert.equal(cleanApi("42-329-41234"), "4232941234");
  assert.equal(cleanApi("42329412340000"), "42329412340000");
  assert.equal(cleanApi("n/a"), "");
});
const WIDE = [
  "Owner,API Number,Well Name,Lease,Operator,Prod Month,Oil (bbl),Gas (mcf),Gross Revenue,Severance Tax,LOE,Latitude,Longitude,WI,NRI",
  "Fifth Meridian,42-329-41234,HENSLEY 1H,HENSLEY UNIT,Diamondback,2025-01,1200,2400,90000,5940,9100,31.98,-102.11,0.05,0.039",
  "Fifth Meridian,42-329-41234,HENSLEY 1H,HENSLEY UNIT,Diamondback,2025-02,1150,2300,86000,5676,8800,31.98,-102.11,0.05,0.039",
].join("\n");
test("detectColumns maps a wide operator statement and extract normalises it", () => {
  const rows = parseCsv(WIDE);
  const det = detectColumns(rows);
  assert.equal(det.layout, "wide");
  assert.ok(det.confidence >= 0.8);
  assert.equal(det.mapping.oil, 6);
  assert.equal(det.mapping.gas, 7);
  assert.equal(det.mapping.loe, 10);
  assert.equal(det.mapping.month, 5);
  const ex = extract(rows, det);
  assert.equal(ex.production.length, 2);
  assert.equal(ex.costs.length, 2);
  assert.equal(ex.production[0]?.oil, 1200);
  assert.equal(ex.costs[0]?.loe, 9100);
  assert.equal(ex.costs[0]?.taxes, 5940);
  assert.equal(ex.keys.length, 1);
  assert.equal(ex.keys[0]?.api, "4232941234");
  assert.equal(ex.keys[0]?.lat, 31.98);
  assert.equal(ex.keys[0]?.wi, 0.05);
});
test("detectColumns handles a JIB long-description layout and classifies line items", () => {
  const csv = [
    "Lease,Operator,Service Month,Description,Amount",
    "BOONE LEASE,Fifth Meridian Operating,2025-01,Pumper / contract labor,1450",
    "BOONE LEASE,Fifth Meridian Operating,2025-01,Severance tax,1900",
    "BOONE LEASE,Fifth Meridian Operating,2025-01,Workover - rod pump,18500",
    "BOONE LEASE,Fifth Meridian Operating,2025-02,Electricity,980",
  ].join("\n");
  const det = detectColumns(parseCsv(csv));
  assert.equal(det.layout, "long_description");
  const ex = extract(parseCsv(csv), det);
  const jan = ex.costs.find((c) => c.month === "2025-01");
  assert.equal(jan?.loe, 1450);
  assert.equal(jan?.taxes, 1900);
  assert.equal(jan?.capex, 18500);
  assert.equal(ex.costs.find((c) => c.month === "2025-02")?.loe, 980);
});
test("detectColumns handles a long-by-product layout", () => {
  const csv = [
    "Well,API,Prod Date,Product,Volume,Value",
    "WILDCAT 1,3505124418,2025-01,OIL,900,63000",
    "WILDCAT 1,3505124418,2025-01,GAS,2800,6700",
  ].join("\n");
  const det = detectColumns(parseCsv(csv));
  assert.equal(det.layout, "long_product");
  const p = extract(parseCsv(csv), det).production.find(
    (x) => x.month === "2025-01",
  );
  assert.equal(p?.oil, 900);
  assert.equal(p?.gas, 2800);
});
test("vendor hints name the party whose file it is", () => {
  assert.equal(vendorHint(["PROPNUM", "P_DATE", "OIL"]), "ARIES");
  assert.equal(vendorHint(["Case Name", "Oil"]), "Case table");
  assert.equal(vendorHint(["Lease", "Oil"]), null);
});

// ---------- the inbox's rules ----------

const LIMITS = { maxRows: 100_000, maxBytes: 26_214_400 };
test("a clear file is ready, an unclear one needs a mapping, an empty one fails", () => {
  assert.equal(analyzeText(WIDE, LIMITS).status, "ready");
  assert.equal(
    analyzeText("alpha,beta,gamma\n1,2,3", LIMITS).status,
    "needs_mapping",
  );
  const empty = analyzeText("", LIMITS);
  assert.equal(empty.status, "failed");
  assert.ok(empty.reason);
});
test("ruling 69: an import over the row limit is refused whole", () => {
  const body = Array.from(
    { length: 50 },
    (_, i) => `W,${addMonths("2020-01", i)},1,2`,
  );
  const r = analyzeText(["Well,Prod Month,Oil,Gas", ...body].join("\n"), {
    ...LIMITS,
    maxRows: 10,
  });
  assert.equal(r.status, "failed");
  assert.match(r.reason ?? "", /Refused whole/);
  assert.equal(r.extracted, null, "nothing is kept from a refused file");
  const big = analyzeText("x".repeat(100), { ...LIMITS, maxBytes: 10 });
  assert.equal(big.status, "failed");
  assert.match(big.reason ?? "", /Refused whole/);
});
test("a remembered mapping makes a file with the same signature ready", () => {
  const file = "alpha,beta,gamma\n2025-01,1,2";
  const det = detectColumns(parseCsv(file));
  const r = analyzeText(file, LIMITS, (sig) =>
    sig === det.signature
      ? { mapping: { month: 0, oil: 1, gas: 2 }, layout: "wide", headerRow: 0 }
      : null,
  );
  assert.equal(r.status, "ready");
  assert.equal(r.extracted?.production[0]?.oil, 1);
});
test("matching goes by API, then lease number, then name", () => {
  const cases = [
    { id: "1", api: "4232941234", leaseNo: "L-9", name: "Hensley 1H" },
    { id: "2", api: null, leaseNo: "L-7", name: "Boone" },
    { id: "3", api: null, leaseNo: null, name: "Wildcat" },
  ];
  const k = (api: string, leaseNo: string, well: string) => ({
    api,
    leaseNo,
    well,
    lease: "",
  });
  assert.equal(matchCase(k("4232941234", "L-7", "Wildcat"), cases)?.id, "1");
  assert.equal(matchCase(k("", "L-7", "Wildcat"), cases)?.id, "2");
  assert.equal(matchCase(k("", "", "wildcat"), cases)?.id, "3");
  assert.equal(matchCase(k("", "", "nope"), cases), null);
});
test("defect 27: a new case without an NRI or a category is not silently usable", () => {
  const key = { api: "", well: "W", lease: "", leaseNo: "", operator: "" };
  assert.equal(
    newCaseProblems({ ...key, nri: 0.4, category: "PDP" }).length,
    0,
  );
  assert.equal(newCaseProblems({ ...key, category: "PDP" }).length, 1);
  assert.equal(
    newCaseProblems({ ...key, nri: 0.4, category: "XYZ" }).length,
    1,
  );
  assert.equal(newCaseProblems({ ...key, nri: 0.4 }, "PUD").length, 0);
});

// ---------- exports (ruling 67, defect 28) ----------

test("ruling 69: text cells that could run are escaped, and a negative number stays a number", () => {
  assert.equal(csvCell("=SUM(A1:A9)"), "'=SUM(A1:A9)");
  assert.equal(csvCell("+1"), "'+1");
  assert.equal(csvCell("-x"), "'-x");
  assert.equal(csvCell("@cmd"), "'@cmd");
  assert.equal(csvCell(-12.5), "-12.5");
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  assert.equal(csvCell(null), "");
});

const deck = Array.from({ length: 300 }, (_, i) => ({
  month: addMonths("2025-06", i),
  wti: 70,
  hh: 3.5,
}));
const inp = (over: Partial<CaseEconInput> = {}): CaseEconInput => ({
  id: "c",
  name: "Case",
  category: "PDP",
  product: "oil",
  interestType: "nonop_wi",
  wi: 0.5,
  nri: 0.4,
  forecast: {
    oil: { qi: 100, di: 0.5, b: 0.8, dmin: 0.06 },
    gas: { qi: 200, di: 0.5, b: 0.8, dmin: 0.06 },
    tStart: 0,
    firstProdMonth: "2025-07",
    mode: "auto",
    notes: [],
  },
  market: {
    oil_diff: -2,
    gas_diff: -0.5,
    btu_factor: 1.05,
    ngl_pct_wti: 0,
    ngl_yield_bbl_per_mmcf: 0,
    gathering_per_mcf: 0,
    transport_per_bbl: 0,
    sev_tax_oil_pct: 0.046,
    sev_tax_gas_pct: 0.075,
    ad_val_pct: 0.02,
  },
  deck,
  asOf: "2025-06-01",
  months: 60,
  loeFixed: 2500,
  loeVarBoe: 1,
  overheadPerMonth: 0,
  capex: [{ month: "2025-09", usd: 100_000, note: "Workover" }],
  aroUsd: 60_000,
  econLimitUsd: 0,
  ...over,
});
const exp = (input: CaseEconInput): ExportCase => ({
  propnum: "42329412340000",
  name: input.name,
  lease: "Lease A",
  api: "42329412340000",
  state: "TX",
  county: "Midland",
  basin: "Permian",
  category: input.category,
  interest: input.interestType,
  input,
  econ: runCase(input),
});
test("ARIES and case table exports carry the forecast the report valued, under the heading", () => {
  const a = ariesExport([exp(inp())], "2025-06-01", "NAV deck");
  assert.ok(a.property.startsWith(REFUSAL_HEADING));
  assert.ok(a.economic.startsWith(REFUSAL_HEADING));
  assert.match(a.readme, /Not a reserve estimate/);
  assert.match(a.property, /PROPNUM,PROPNAME,LEASE/);
  assert.match(a.property, /PV10_COMPANY_ANALYSIS/);
  assert.match(a.economic, /,2,1,FME,START,07\/2025/);
  assert.match(a.economic, /OIL,[\d.]+ X B\/D TO LIFE B\/[\d.]+ [\d.]+ EXP/);
  assert.match(a.economic, /,5,\d+,FME,NET,0\.5 0\.4 X FRAC/);
  assert.match(a.economic, /ABAN,60 X M\$/);
  const p = caseTableExport([exp(inp())]);
  assert.ok(p.table.startsWith(REFUSAL_HEADING));
  assert.match(p.table, /PV10_COMPANY_ANALYSIS,FLATTENED/);
  assert.match(p.readme, /No case was flattened/);
});
test("defect 28: segments are sequential lines, steps are dated NET lines, and the case table flags the flattening", () => {
  const segmented = inp({
    forecast: {
      ...inp().forecast,
      oil: {
        segments: [
          { kind: "flat", qi: 300, months: 6 },
          { kind: "arps", di: 0.5, b: 0.5, dmin: 0.06 },
        ],
      },
    },
    ownership: {
      steps: [
        { trigger: "start", wi: 1, nri: 0.8 },
        { trigger: "month", month: "2027-01", wi: 0.5, nri: 0.4 },
      ],
    },
  });
  const a = ariesExport([exp(segmented)], "2025-06-01", "NAV deck");
  assert.match(a.economic, /OIL,300 X B\/D 6 MO FLAT 0/);
  assert.match(a.economic, /OIL,300 X B\/D LIFE B\/0\.5/);
  assert.match(a.economic, /NET,1 0\.8 X FRAC TO LIFE/);
  assert.match(a.economic, /NET,0\.5 0\.4 X FRAC 01\/2027 TO LIFE/);
  const p = caseTableExport([exp(segmented)]);
  assert.match(p.readme, /WARNING: 1 case/);
  assert.match(p.table, /,Y(\r|$)/m);
});
test("a third party's table reads back in the form the export writes, marked as theirs", () => {
  const table = caseTableExport([exp(inp())]).table;
  const rows = parseCsv(table).slice(1);
  const r = readThirdPartyForecast(rows);
  assert.equal(r[0]?.name, "Case");
  assert.equal(r[0]?.flattened, false);
  assert.ok((r[0]?.qiOil ?? 0) > 0);
  assert.throws(() => readThirdPartyForecast([["a", "b"]]));
});
