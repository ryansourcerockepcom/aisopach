// The PHDWin database reader, on a small made-up project laid out the way PHDWin 3.1 stores one in SQL Server.
// The numbers are PHDWin's own practice cases (December 2026), so its results are the answers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceSegments, compareWithPhdwin, parsePhdwinDb, type PhdwinDb, readPhdwinDb } from "./phdwindb.ts";
import { evaluate, withDefaults } from "./workbench.ts";

const near = (a: number, b: number, tol: number, msg?: string) => assert.ok(Math.abs(a - b) <= tol, msg ?? `${a} not within ${tol} of ${b}`);
type V = string | number | boolean | null;
const tbl = (rows: Record<string, V>[]) => {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return { columns, rows: rows.map((r) => columns.map((c) => r[c] ?? null)) };
};
const D = (d: string) => `${d}T00:00:00`;
const SEC = 86_400;

function fixture(): PhdwinDb {
  // Cases: 1 Test Oil Well 1, 2 its duplicate, 3 a GEL unit of 1 and 2, 4 an incremental of 2, 5 a recompletion
  // under 1, 6 Practice Import Well A (Texas, fitted to history), 12/13 prospects (13 starts 30 days in, risked 50%).
  const cases = [
    { CaseCaseId: 1, Label: "Test Oil Well 1", Field: "Unknown", Reservoir: "Unknown", MajorPhaseId: 2 },
    { CaseCaseId: 2, Label: "Test Oil Well 1 - Dup", Field: "Unknown", MajorPhaseId: 2 },
    { CaseCaseId: 3, Label: "New Case 1", MajorPhaseId: 2 },
    { CaseCaseId: 4, Label: "Test Oil Well 1 - Inc", MajorPhaseId: 2 },
    { CaseCaseId: 5, Label: "Test Oil Well 1 - Recomp", MajorPhaseId: 2 },
    { CaseCaseId: 6, Label: "Practice Import Well A", County: "Practice", State: "TX", Country: "USA", OperatorName: "Practice Operator", MajorPhaseId: 2 },
    { CaseCaseId: 12, Label: "Practice Prospect 1", MajorPhaseId: 2 },
    { CaseCaseId: 13, Label: "Practice Prospect 2", MajorPhaseId: 2 },
  ];
  const linkDates: Record<string, V>[] = [{ LinkDateId: 900, LinkDate: D("1799-12-31"), Offset: 0 }];
  let ld = 1000;
  const date = (d: string, offset = 0) => {
    linkDates.push({ LinkDateId: ++ld, LinkDate: D(d), Offset: offset });
    return ld;
  };
  const pq: Record<string, V>[] = [];
  const pp: Record<string, V>[] = [];
  const mml: Record<string, V>[] = [];
  const proj: Record<string, V>[] = [];
  const seg: Record<string, V>[] = [];
  let n = 0;
  const arps = (caseId: number, product: number, start: string, segs: { qi: number; d: number; b: number; dmin: number; days: number }[]) => {
    n++;
    if (!pq.some((r) => r.CaseCaseId === caseId)) pq.push({ CaseProjectionQualifierId: caseId, CaseCaseId: caseId, CorpQualifierId: 1, RecompletionOffset: 0 });
    pp.push({ CaseProductProjectionId: n, CaseProjectionQualifierId: caseId, ProductId: product });
    mml.push({ CaseProductProjectionId: n, ModelProjectionId: n });
    proj.push({ ModelProjectionId: n, Label: "Auto Add", LinkDateId: date(start) });
    segs.forEach((s, i) => seg.push({ ModelProjSegmentId: n * 10 + i, ModelProjectionId: n, Segment: i, ProjectionType: 1, SegmentLength: s.days * SEC, Qi: s.qi, Decline: s.d, BFactor: s.b, DMin: s.dmin }));
  };
  const tow = [{ qi: 1000, d: 0.250984257623065, b: 0.8, dmin: 0, days: 23337.7 }];
  for (const id of [1, 2, 4, 12]) arps(id, 2, "2026-12-01", tow);
  arps(13, 2, "2026-12-31", tow);
  arps(6, 2, "2024-08-13", [
    { qi: 861.619360526293, d: 0.805712280273437, b: 0.97, dmin: 0.0512932943875506, days: 30.54 * 30.4375 },
    { qi: 278.631978960637, d: 0.269528086596353, b: 0.97, dmin: 0.0512932943875506, days: 595.23 * 30.4375 },
  ]);
  arps(6, 1, "2026-12-01", [{ qi: 599.723376095965, d: 0.317919311523437, b: 0, dmin: 0.0618754037180875, days: 241.44 * 30.4375 }]);
  pq.push({ CaseProjectionQualifierId: 5, CaseCaseId: 5, CorpQualifierId: 1, RecompletionOffset: 0 });

  // Prices ($65 oil) and fixed costs ($4,000 a month) on every producing case.
  const ps: Record<string, V>[] = [];
  const psd: Record<string, V>[] = [];
  const mm: Record<string, V>[] = [];
  const deck: Record<string, V>[] = [];
  const dseg: Record<string, V>[] = [];
  let k = 0;
  const stream = (caseId: number, product: number, streamId: number, type: number, value: number) => {
    k++;
    ps.push({ CaseProductStreamId: k, CaseId: caseId, CorpProductId: product, CorpStreamId: streamId, CorpQualifierId: 1 });
    psd.push({ ProdStreamDeckId: k, CaseProductStreamId: k, CorpQualifierId: 1, CorpDeckTypesId: type });
    mm.push({ ProdStreamDeckId: k, ModelDeckId: 5000 + k });
    deck.push({ ModelDeckId: 5000 + k, LinkDateId: date("2026-12-01") });
    dseg.push({ ModelDeckSegmentId: k, ModelDeckId: 5000 + k, Sequence: 1, Length: -1, SegmentValue: value });
  };
  for (const id of [1, 2, 4, 5, 6, 12, 13]) {
    stream(id, 2, 2, 2, 65);
    stream(id, 10004, 7, 9, 4000);
  }

  // Well A's history: 36 months, so its fitted curve is already 27.6 months along at the report date.
  const hist: Record<string, V>[] = [];
  for (let i = 0; i < 36; i++) {
    const y = 2023 + Math.floor((11 + i) / 12);
    const m = ((11 + i) % 12) + 1;
    const month = `${y}-${String(m).padStart(2, "0")}-15`;
    hist.push({ CaseCaseId: 6, CorpProductId: 2, CorpScenarioId: 0, ProductionMonth: D(month), ProductionAmount: 1500 - i * 33 });
    hist.push({ CaseCaseId: 6, CorpProductId: 1, CorpScenarioId: 0, ProductionMonth: D(month), ProductionAmount: 3000 - i * 66 });
  }

  const scenSet = (sid: number) => cases.map((c) => ({ CorpScenarioId: sid, CaseCaseId: c.CaseCaseId, MaxEcoYears: 50, KillDateLinkId: 900, StartDateLinkId: c.CaseCaseId === 13 ? date("2026-12-01", 30) : date("2026-12-01"), IsIncremental: c.CaseCaseId === 4 }));

  const db: PhdwinDb = {
    kind: "phdwin-db",
    version: 1,
    database: "Phd_fixture",
    tables: {
      "Cases.Cases": tbl(cases),
      "Corp.Scenario": tbl([{ CorpScenarioId: 1, Label: "Default" }, { CorpScenarioId: 2, Label: "Practice 15 Pct" }]),
      "Corp.ScenarioSettings": tbl([
        { CorpScenarioId: 1, ReportDate: D("2026-12-01"), MaxEcoYears: 50, PrimaryDiscount: 0.1, DiscountDate: D("2026-12-01"), DiscountingMethod: 2 },
        { CorpScenarioId: 2, ReportDate: D("2026-12-01"), MaxEcoYears: 50, PrimaryDiscount: 0.15, DiscountDate: D("2026-12-01"), DiscountingMethod: 2 },
      ]),
      "Corp.Qualifier": tbl([{ CorpQualifierId: 1, Label: "Default" }]),
      "Corp.RsvClass": tbl([{ RsvClassSortNumber: 1, Abbr: "PV" }, { RsvClassSortNumber: 2, Abbr: "PB" }]),
      "Corp.RsvCategory": tbl([{ RsvCatSortNumber: 1, Abbr: "PD" }, { RsvCatSortNumber: 5, Abbr: "UD" }]),
      "Corp.IdCodes": tbl([{ CorpIdCodeId: 2, Label: "API_Number" }]),
      "Corp.InvestmentCat": tbl([{ InvestmentCatId: 4, Label: "Drilling" }]),
      "Cases.IdCodeEntry": tbl([{ CaseCaseId: 6, CorpIdCodeId: 2, StringValue: "42-000-00001" }]),
      "Cases.PRMSQualifier": tbl([
        ...cases.map((c) => ({ CaseId: c.CaseCaseId, QualifierId: 1, RsvClassSortNumber: c.CaseCaseId === 4 ? 2 : 1, RsvCatSortNumber: [12, 13].includes(c.CaseCaseId) ? 5 : 1 })),
      ]),
      "Cases.Ownership": tbl(cases.map((c) => ({ CaseCaseId: c.CaseCaseId, CorpQualifierId: 1, Sequence: 1, WI: 1, NRI: 0.75, CorpProductId: -1 }))),
      "Cases.ProjectionQualifier": tbl(pq),
      "Cases.ProductProjection": tbl(pp),
      "Model.MML_CaseProdModelLink": tbl(mml),
      "Model.Projection": tbl(proj),
      "Model.ProjSegment": tbl(seg),
      "Cases.ProductStream": tbl(ps),
      "Model.ProdStreamDeck": tbl(psd),
      "Model.MM_StreamDeckModelDeck": tbl(mm),
      "Model.Deck": tbl(deck),
      "Model.DeckSegment": tbl(dseg),
      "Cases.MonthlyProduction": tbl(hist),
      "Cases.Investment": tbl([{ CaseCaseId: 12, CorpQualifierId: 1, DepreciationCatId: 4, CorpLinkDateId: date("2026-12-01"), Label: "Practice drilling", InTangibleValue: 300, TangibleValue: 100, InvestmentMultiplier: 1 }]),
      "Cases.ScenarioSettings": tbl([...scenSet(1), ...scenSet(2).filter((r) => r.CaseCaseId !== 13)]),
      "Cases.LinksCaseGroup": tbl([
        { LinkNode: "/2/1/1/", GroupType: 7, CorpScenarioId: 1, CaseId: 1 },
        { LinkNode: "/2/1/1/1/", GroupType: 7, CorpScenarioId: 1, CaseId: 5 },
        { LinkNode: "/1/1/1/", GroupType: 8, CorpScenarioId: 1, CaseId: 2 },
        { LinkNode: "/1/1/1/1/", GroupType: 8, CorpScenarioId: 1, CaseId: 4 },
      ]),
      "Cases.IncrementalProperties": tbl([{ GroupType: 8, CorpScenarioId: 1, CaseId: 4, Investments: true, Ownership: true, ProjectionsAll: false, GeneralInfo: true, Revenue: true, Expenses: true }]),
      "Groups.LinksGroups": tbl([
        { LinkNode: "/1/3/", CorpScenarioId: 1, CaseId: 3, EconomicGrp: false },
        { LinkNode: "/1/3/1/", CorpScenarioId: 1, CaseId: 1, EconomicGrp: true },
        { LinkNode: "/1/3/2/", CorpScenarioId: 1, CaseId: 2, EconomicGrp: true },
      ]),
      "Groups.CaseProperty": tbl([{ CorpScenarioId: 1, CaseId: 3, SumPlot: 1 }]),
      "Cases.RiskCaseGroup": tbl([
        { LinkNode: "/1/", CorpScenarioId: 1, CaseId: -1, IncrementalRisk: 1 },
        { LinkNode: "/1/2/", CorpScenarioId: 1, CaseId: 13, IncrementalRisk: 0.5 },
      ]),
      "Prospects.Projects": tbl([{ ProjectId: 1, Label: "Practice Program" }]),
      "Prospects.ScenarioProjects": tbl([{ ProjectId: 1, ScenarioId: 1, StartDate: D("2026-12-01") }]),
      "Prospects.Membership": tbl([12, 13].map((id) => ({ ProjectId: 1, ScenarioId: 1, CaseId: id, LinkedToProject: true }))),
      "Eco.Aggregates": tbl([
        { ScenarioId: 1, CaseId: 1, OilRemainingReserves: 94404.79, GasRemainingReserves: 0, ValueMUndiscounted: 3058.23, ValueMDiscounted: 1828.94, ECLDate: D("2059-02-01") },
        { ScenarioId: 2, CaseId: 1, OilRemainingReserves: 94404.79, GasRemainingReserves: 0, ValueMUndiscounted: 3058.23, ValueMDiscounted: 1526.62, ECLDate: D("2059-02-01") },
        { ScenarioId: 1, CaseId: 6, OilRemainingReserves: 14955.68, GasRemainingReserves: 20950.99, ValueMUndiscounted: 286.14, ValueMDiscounted: 233.07, ECLDate: D("2035-02-01") },
        { ScenarioId: 1, CaseId: 12, OilRemainingReserves: 94404.79, ValueMUndiscounted: 2658.23, ValueMDiscounted: 1428.94, ECLDate: D("2059-02-01") },
        { ScenarioId: 1, CaseId: 13, OilRemainingReserves: 94324.72, ValueMUndiscounted: 3054.33, ValueMDiscounted: 1810.08, ECLDate: D("2059-02-01") },
      ]),
    },
  };
  // Last, once every date above is made.
  db.tables["Corp.LinkDate"] = tbl(linkDates);
  return db;
}

const load = () => {
  const r = readPhdwinDb(parsePhdwinDb(JSON.stringify(fixture()))!);
  const book = withDefaults(r.book);
  return { r, book, ev: evaluate(book), by: (name: string) => book.cases.find((c) => c.name === name)! };
};

test("only a PHDWin database export is read", () => {
  assert.equal(parsePhdwinDb("{}"), null);
  assert.equal(parsePhdwinDb("not json"), null);
  assert.equal(parsePhdwinDb(JSON.stringify({ kind: "aisopach-forecast/project-transfer" })), null);
  assert.equal(parsePhdwinDb(`\ufeff${JSON.stringify(fixture())}`)?.database, "Phd_fixture");
});

test("project settings: effective month before the report date, PHDWin's conventions and limit", () => {
  const { r, book } = load();
  assert.equal(r.name, "PHDWin fixture");
  assert.equal(book.settings.asOf, "2026-11");
  assert.deepEqual(book.settings.conventions, { volumes: "calendar", discount: "continuous", discountDate: "2026-12-01" });
  assert.equal(book.settings.econLimit?.cut, "max");
  assert.equal(book.settings.econLimit?.maxLifeMonths, 600);
  assert.equal(book.settings.wti, 65);
  assert.deepEqual(book.settings.pwRates, [0.1, 0.15]);
  assert.equal(book.scenarios?.[0]?.name, "Practice 15 Pct");
  assert.equal(book.scenarios?.[0]?.caseIds?.length, 7);
});

test("Test Oil Well 1 matches PHDWin's own results", () => {
  const { r, ev, by } = load();
  const c = by("Test Oil Well 1");
  const e = ev.runs.get(c.id)!.econ!;
  const want = r.results.get(c.id)![0]!;
  near(e.gross.oil, 94404.787, 0.01);
  near(e.netCf, 3058233.37, 1);
  near(e.pv["10"]!, 1828943.88, 1);
  near(e.pv["15"]!, r.results.get(c.id)![1]!.pv, 10);
  assert.equal(e.lastMonth, want.lastMonth);
  const diff = compareWithPhdwin(want, { oil: e.gross.oil, gas: e.gross.gas, netCf: e.netCf, pv: e.pv["10"]! });
  assert.ok(diff.oil < 1e-6 && diff.netCf < 1e-5 && diff.pv < 1e-5);
});

test("a curve fitted to history is moved on to the report date", () => {
  const { by } = load();
  const c = by("Practice Import Well A");
  const oil = c.forecast!.segments!.oil!.segments;
  // PHDWin's own rate and decline at the report date for this case: 298.364 bbl a month, 28.802%.
  near(oil[0]!.qi! * 30.4375, 298.363950586979, 1e-6);
  near(oil[0]!.di!, 0.28802352151109, 1e-9);
  near(oil[0]!.months!, 30.54 - 840 / 30.4375, 1e-9);
  assert.equal(oil[1]!.qi! * 30.4375, 278.631978960637);
  assert.equal(c.history.length, 36);
  assert.equal(c.history[0]!.month, "2023-12");
  assert.equal(c.api, "42-000-00001");
  assert.equal(c.state, "TX");
  assert.equal(c.econ?.taxModelId, "phdwin-tx");
  assert.equal(c.field, undefined, "PHDWin's Unknown is left blank");
});

test("advancing segments drops spent ones and keeps the last one open", () => {
  const xs = advanceSegments([{ kind: "flat", qi: 5, months: 3 }, { kind: "arps", qi: 10, di: 0.5, b: 0, dmin: 0, months: 12 }], 5);
  assert.equal(xs.length, 1);
  near(xs[0]!.qi!, 10 * Math.exp((-0.5 * 2) / 12), 1e-12);
  assert.equal(xs[0]!.months, 10);
});

test("Texas cases pay PHDWin's state and local taxes; the run lands on PHDWin's numbers", () => {
  const { r, ev, by, book } = load();
  assert.equal(book.settings.taxModels?.[0]?.localAfterSev, true);
  const c = by("Practice Import Well A");
  const e = ev.runs.get(c.id)!.econ!;
  const want = r.results.get(c.id)![0]!;
  // Gas has no price in PHDWin here, so it earns nothing.
  assert.equal(e.lastMonth, want.lastMonth);
  near(e.netCf / want.netCf, 1, 0.001);
  near(e.pv["10"]! / want.pv, 1, 0.001);
});

test("capital, prospects (with a part-month start) and risk", () => {
  const { r, ev, by, book } = load();
  const p1 = by("Practice Prospect 1");
  assert.deepEqual(p1.capex, [{ month: "2026-12", usd: 400_000, note: "Practice drilling", category: "Drilling", intangiblePct: 0.75 }]);
  assert.equal(p1.category, "PUD");
  const e1 = ev.runs.get(p1.id)!.econ!;
  near(e1.pv["10"]!, 1428943.88, 1);
  assert.equal(book.devProjects?.[0]?.name, "Practice Program");
  const p2 = by("Practice Prospect 2");
  assert.deepEqual(p2.prospect, { projectId: book.devProjects![0]!.id, offsetDays: 30 });
  assert.equal(p2.riskTree?.p, 0.5);
  assert.equal(p2.forecast?.segments?.oil?.segments[0]?.kind, "flat");
  const e2 = ev.runs.get(p2.id)!.econ!;
  near(e2.netCf / r.results.get(p2.id)![0]!.netCf, 1, 0.001);
  near(e2.pv["10"]! / r.results.get(p2.id)![0]!.pv, 1, 0.002);
});

test("incrementals, recompletions and group cases keep their links", () => {
  const { by, ev } = load();
  const parent = by("Test Oil Well 1 - Dup");
  const inc = by("Test Oil Well 1 - Inc");
  assert.equal(inc.parent?.id, parent.id);
  assert.deepEqual(inc.parent?.linked, ["ownership", "costs", "prices", "info"]);
  assert.equal(inc.category, "PROB");
  const rc = by("Test Oil Well 1 - Recomp");
  assert.equal(rc.zone?.parentId, by("Test Oil Well 1").id);
  assert.equal(rc.category, "PDNP");
  // It never produces before the life runs out, so (as in PHDWin) it carries no costs.
  assert.equal(ev.runs.get(rc.id)?.econ?.netCf ?? 0, 0);
  const gel = by("New Case 1");
  assert.equal(gel.unit?.type, "gel");
  assert.deepEqual(gel.unit?.members, [by("Test Oil Well 1").id, parent.id]);
  // A GEL unit under Max Cum Cash Flow stops where the group's cumulative cash flow peaks: as each well alone here.
  assert.equal(ev.runs.get(parent.id)!.econ!.lastMonth, "2059-01");
});
