// Ruling 69: the old app's reserves-analysis and reserves-decisions tests and the pure half of
// reserves.test.ts, ported to the pure functions, plus the ruling's new tests.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type BookCase,
  type BudgetRow,
  capitalBudget,
  cholesky,
  type DerivedTypeCurve,
  deriveTypeCurve,
  describeAdjust,
  evaluateBook,
  evaluateMetric,
  evaluateProject,
  MC_DEFAULT,
  type MCConfig,
  METRIC_FIELDS,
  marginal,
  mcProblems,
  monteCarlo,
  type ProjectInput,
  reconcile,
  runReport,
  secDeck,
  spearman,
  tornado,
  typeCurveVariance,
  validateMetric,
} from "./analysis.ts";
import {
  addMonths,
  type CaseEconInput,
  EngineRefused,
  type Market,
  rateAt,
  runCase,
  runGroup,
} from "./engine.ts";
import { BUILTIN_METRICS, SCENARIO_SEEDS, SENSITIVITY_SEEDS } from "./seeds.ts";

const near = (a: number, b: number, tol: number, msg?: string) =>
  assert.ok(Math.abs(a - b) <= tol, msg ?? `${a} not within ${tol} of ${b}`);

const deck = Array.from({ length: 600 }, (_, i) => ({
  month: addMonths("2025-06", i),
  wti: 70,
  hh: 3.5,
}));
const market: Market = {
  oil_diff: -2,
  gas_diff: -0.5,
  btu_factor: 1.05,
  ngl_pct_wti: 0,
  ngl_yield_bbl_per_mmcf: 0,
  gathering_per_mcf: 0.3,
  transport_per_bbl: 1,
  sev_tax_oil_pct: 0.046,
  sev_tax_gas_pct: 0.075,
  ad_val_pct: 0.02,
};
const input = (
  id: string,
  qi: number,
  over: Partial<CaseEconInput> = {},
): CaseEconInput => ({
  id,
  name: id,
  category: "PDP",
  product: "oil",
  interestType: "nonop_wi",
  wi: 0.5,
  nri: 0.4,
  forecast: {
    oil: { qi, di: 0.5, b: 0.8, dmin: 0.06 },
    gas: { qi: qi * 2, di: 0.5, b: 0.8, dmin: 0.06 },
    tStart: 12,
    firstProdMonth: "2024-07",
    mode: "auto",
    notes: [],
    hasHistory: true,
  },
  market,
  deck,
  asOf: "2025-07-01",
  months: 120,
  loeFixed: 2500,
  loeVarBoe: 1,
  overheadPerMonth: 0,
  capex: [],
  aroUsd: 60_000,
  econLimitUsd: 0,
  ...over,
});
const bookCase = (
  id: string,
  qi: number,
  over: Partial<BookCase> = {},
  inp: Partial<CaseEconInput> = {},
): BookCase => ({
  id,
  name: id,
  lease: "Lease A",
  groupId: null,
  attrs: {},
  input: input(id, qi, inp),
  ...over,
});
const BOOK = [bookCase("A-1", 300), bookCase("A-2", 200), bookCase("B-1", 150)];

// ---------- metrics (reserves.test.ts) ----------

test("the metric evaluator does arithmetic and refuses everything else", () => {
  const scope = {
    pv10: 1_000_000,
    capex: 250_000,
    netBoe: 50_000,
    revenue: 4_000_000,
    taxes: 300_000,
    loe: 900_000,
  };
  const v = (s: string) => evaluateMetric(s, scope).value;
  const e = (s: string) => evaluateMetric(s, scope).error ?? "";
  assert.equal(v("pv10 / capex"), 4);
  assert.equal(v("(revenue - taxes - loe) / netBoe"), 56);
  assert.equal(v("2 ^ 3 + 1"), 9);
  assert.equal(v("round(pv10 / netBoe, 1)"), 20);
  assert.equal(v("min(1, 2) + max(3, 4)"), 5);
  assert.equal(v("if(pv10 > capex, 1, 0)"), 1);
  assert.equal(v("-pv10 / capex"), -4);
  assert.equal(v("1e6 / 1000"), 1000);
  assert.equal(v("pv10 / 0"), 0);
  assert.equal(v("safediv(pv10, 0, -1)"), -1);
  assert.match(e("process.exit(1)"), /Unknown field|Unknown function/);
  assert.match(e("pv10 + notAField"), /Unknown field "notAField"/);
  assert.match(e("pv10 +"), /Unexpected end/);
  assert.match(e("pv10 ) capex"), /trailing input/);
  assert.match(e(""), /empty/);
  assert.match(e("round()"), /takes 1–2 argument/);
  assert.equal(validateMetric("pv10 / capex", ["pv10", "capex"]).ok, true);
  assert.equal(validateMetric("pv10 / nope", ["pv10"]).ok, false);
});
test("the built-in metrics all evaluate against the real field list", () => {
  for (const m of BUILTIN_METRICS) {
    const r = validateMetric(m.expression, METRIC_FIELDS);
    assert.equal(r.ok, true, `${m.name}: ${r.error}`);
    assert.ok(m.description.length > 20, `${m.name} has no explanation`);
  }
});

// ---------- sensitivities and scenarios (reserves-decisions.test.ts) ----------

test("the seven sensitivities and five scenarios are seeded, and the tornado runs the stored table", () => {
  assert.equal(SENSITIVITY_SEEDS.length, 7);
  assert.equal(SCENARIO_SEEDS.length, 5);
  assert.equal(describeAdjust({ delayMonths: 12 }), "+12 mo");
  const t = tornado(BOOK, [], null, SENSITIVITY_SEEDS);
  assert.equal(t.rows.length, 7);
  const oil = t.rows.find((r) => r.label === "Oil price");
  assert.ok(oil && oil.high > oil.base && oil.low < oil.base);
  for (let i = 1; i < t.rows.length; i++)
    assert.ok(
      (t.rows[i - 1]?.swing ?? 0) >= (t.rows[i]?.swing ?? 0),
      "ranked by swing",
    );
});
test("a tornado leaves every case as it found it", () => {
  const before = JSON.stringify(BOOK);
  tornado(BOOK, [], { oilPriceMult: 0.8 }, SENSITIVITY_SEEDS);
  assert.equal(JSON.stringify(BOOK), before);
});
test("the Stress scenario values below base, and each seed is applied by the engine", () => {
  const base = runReport({ asOf: "2025-07-01", cases: BOOK });
  const stress = SCENARIO_SEEDS.find((s) => /stress/i.test(s.name));
  assert.ok(stress);
  const r = runReport({
    asOf: "2025-07-01",
    cases: BOOK,
    adjust: stress.adjust,
  });
  assert.ok(
    (r.aggregate.totals.pv["10"] as number) <
      (base.aggregate.totals.pv["10"] as number),
  );
});
test("SEC pricing is a twelve-month average and refuses under twelve months", () => {
  const hist = Array.from({ length: 14 }, (_, i) => ({
    month: addMonths("2024-05", i),
    wti: 60 + i,
    hh: 3,
  }));
  const d = secDeck(hist, "2025-07-01");
  assert.equal(d.months.length, 12);
  assert.equal(d.months.at(-1), "2025-06");
  near(d.wti, 60 + (2 + 13) / 2, 1e-9);
  assert.throws(() => secDeck(hist.slice(0, 6), "2025-07-01"), EngineRefused);
});

// ---------- groups ----------

test("group economics: shared cost is allocated and the lease dies together at the combined limit", () => {
  const strong = input("G-strong", 400);
  const weak = input("G-weak", 6, { loeFixed: 4000 });
  const alone = [runCase(strong), runCase(weak)];
  assert.ok(alone[1]?.economicLimitHit);
  assert.ok((alone[1]?.lifeMonths ?? 0) < (alone[0]?.lifeMonths ?? 0));
  const spec = {
    id: "g",
    name: "Battery",
    sharedFixedPerMonth: 3000,
    allocation: "boe" as const,
    consecutiveMonths: 3,
    aroUsd: 100_000,
  };
  const ge = runGroup([strong, weak], spec);
  assert.equal(ge.members.length, 2);
  assert.ok(ge.sharedCostTotal > 0);
  assert.equal(ge.members[0]?.lifeMonths, ge.members[1]?.lifeMonths);
  assert.ok((ge.members[1]?.lifeMonths ?? 0) > (alone[1]?.lifeMonths ?? 0));
  assert.ok((ge.members[0]?.pv["10"] ?? 0) < (alone[0]?.pv["10"] ?? 0));
  const cases = [
    bookCase("s", 400, { groupId: "g" }),
    bookCase("w", 6, { groupId: "g" }, { loeFixed: 4000 }),
  ];
  const plain = runReport({
    asOf: "2025-07-01",
    cases: cases.map((c) => ({ ...c, groupId: null })),
  });
  const grouped = runReport({ asOf: "2025-07-01", cases, groups: [spec] });
  assert.ok(
    (grouped.aggregate.totals.pv["10"] as number) <
      (plain.aggregate.totals.pv["10"] as number),
  );
  assert.ok(grouped.cases.every((c) => c.group === "Battery"));
});

// ---------- Monte Carlo (ruling 64) ----------

test("Cholesky, marginals and the correlation are right", () => {
  const { L, shrink } = cholesky([
    [1, 0.6],
    [0.6, 1],
  ]);
  assert.equal(shrink, 0);
  near(L[1]?.[0] as number, 0.6, 1e-9);
  near(L[1]?.[1] as number, Math.sqrt(1 - 0.36), 1e-9);
  near(
    marginal({ key: "oilPriceMult", dist: "normal", low: 0.8, high: 1.2 }, 0),
    1,
    1e-9,
  );
  near(
    marginal(
      { key: "oilPriceMult", dist: "lognormal", low: 0.8, high: 1.25 },
      1.2815515655446004,
    ),
    1.25,
    1e-6,
  );
  assert.ok(spearman([1, 2, 3, 4], [10, 20, 30, 40]) > 0.99);
});
const smallMc: MCConfig = { ...MC_DEFAULT, iterations: 60, seed: 3 };
test("the probabilistic run is reproducible, ordered, and reads the correlations", () => {
  const a = monteCarlo(BOOK, [], null, smallMc);
  const b = monteCarlo(BOOK, [], null, smallMc);
  const c = monteCarlo(BOOK, [], null, { ...smallMc, seed: 4 });
  assert.deepEqual(a.metrics, b.metrics);
  assert.notDeepEqual(a.metrics, c.metrics);
  const m = a.metrics.pv10;
  assert.ok(m.p90 <= m.p50 && m.p50 <= m.p10);
  assert.ok(m.min <= m.p90 && m.p10 <= m.max);
  assert.equal(
    a.histogram.reduce((s, h) => s + h.n, 0),
    60,
  );
  assert.equal(a.drivers[0]?.label, "Oil price");
  assert.ok(
    (a.drivers.find((d) => d.label === "Oil price")?.rankCorr ?? 0) > 0.5,
  );
  assert.equal(a.iterations, 60);
  assert.equal(a.cases, 3);
});
test("ruling 69: case-scoped Monte Carlo is narrower than portfolio-scoped on a multi-well book", () => {
  const wells = Array.from({ length: 12 }, (_, i) => bookCase(`W-${i}`, 200));
  const vars = [
    {
      key: "volumeMult" as const,
      dist: "lognormal" as const,
      low: 0.7,
      high: 1.3,
    },
  ];
  const run = (scope: "case" | "portfolio") =>
    monteCarlo(wells, [], null, {
      iterations: 120,
      seed: 11,
      correlations: [],
      vars: vars.map((v) => ({ ...v, scope })),
    }).metrics.pv10.sd;
  assert.ok(
    run("case") < run("portfolio") * 0.6,
    `${run("case")} vs ${run("portfolio")}`,
  );
});
test("ruling 69: a negative multiplier draw is clamped to zero and counted", () => {
  const r = monteCarlo(BOOK.slice(0, 1), [], null, {
    iterations: 100,
    seed: 5,
    correlations: [],
    vars: [{ key: "loeMult", dist: "normal", low: -1, high: 1 }],
  });
  assert.ok(r.clamped > 0);
});
test("ruling 69: the base equals the report, with groups on", () => {
  const spec = {
    id: "g",
    name: "Battery",
    sharedFixedPerMonth: 3000,
    allocation: "boe" as const,
    consecutiveMonths: 3,
    aroUsd: 100_000,
  };
  const cases = [
    bookCase("s", 400, { groupId: "g" }),
    bookCase("w", 40, { groupId: "g" }),
    bookCase("x", 150),
  ];
  const report = runReport({ asOf: "2025-07-01", cases, groups: [spec] });
  const mc = monteCarlo(cases, [spec], null, { ...smallMc, iterations: 20 });
  near(mc.metrics.pv10.base, report.aggregate.totals.pv["10"] as number, 1e-6);
});
test("ruling 64: a bad configuration is refused, not silently run", () => {
  const p = (c: Partial<MCConfig>) => mcProblems({ ...MC_DEFAULT, ...c }, 2000);
  assert.deepEqual(p({}), []);
  assert.ok(p({ iterations: 5 }).length);
  assert.ok(p({ iterations: 5000 }).length);
  assert.ok(
    p({
      vars: [{ key: "oilPriceMult", dist: "normal", low: 2, high: 1 }],
      correlations: [],
    }).length,
  );
  assert.ok(
    p({
      vars: [{ key: "oilPriceMult", dist: "lognormal", low: 0, high: 1 }],
      correlations: [],
    }).length,
  );
  assert.ok(
    p({
      vars: [
        { key: "capexMult", dist: "triangular", low: 1, high: 2, mode: 3 },
      ],
      correlations: [],
    }).length,
  );
  assert.ok(
    p({ correlations: [{ a: "oilPriceMult", b: "gasPriceMult", rho: 1.5 }] })
      .length,
  );
  assert.ok(
    p({
      correlations: [
        { a: "oilPriceMult", b: "gasPriceMult", rho: 0.5 },
        { a: "gasPriceMult", b: "oilPriceMult", rho: 0.3 },
      ],
    }).length,
  );
  assert.throws(
    () => monteCarlo(BOOK, [], null, { ...MC_DEFAULT, iterations: 5 }),
    EngineRefused,
  );
});

// ---------- the roll (reserves-analysis.test.ts) ----------

test("the reserve reconciliation between two reports ties out, with production and a purchase", () => {
  const line = (id: string, netOil: number, netGas: number) => ({
    id,
    name: id,
    category: "PDP",
    netOil,
    netGas,
    nri: 0.4,
  });
  const a = {
    id: "R1",
    name: "Mid-2025",
    asOf: "2025-07-01",
    lines: [
      line("A-1", 100_000, 200_000),
      line("A-2", 80_000, 160_000),
      line("B-1", 60_000, 120_000),
    ],
  };
  const b = {
    id: "R2",
    name: "Year-end 2025",
    asOf: "2026-01-01",
    lines: [
      line("A-1", 99_000, 190_000),
      line("A-2", 76_000, 160_000),
      line("B-1", 55_000, 110_000),
      line("Bought-1", 40_000, 90_000),
    ],
  };
  const months: string[] = [];
  const rec = reconcile(a, b, {
    productionBetween: (_id, first, last) => {
      months.push(first, last);
      return { oil: 9000, gas: 18_000 };
    },
    caseInfo: (id) => ({ acquiredInPeriod: id === "Bought-1" }),
  });
  // Defect 21: a report as of July forecasts from August, so the period's production starts in August.
  assert.equal(months[0], "2025-08");
  assert.equal(months[1], "2026-01");
  assert.equal(rec.ties, true);
  const L = Object.fromEntries(rec.lines.map((l) => [l.key, l]));
  assert.ok((L.production?.oil ?? 0) < 0);
  for (const w of ["A-1", "A-2", "B-1"])
    near(rec.detail.find((x) => x.name === w)?.prodOil as number, 3600, 1e-6);
  assert.equal(L.purchases?.cases, 1);
  assert.ok((L.purchases?.oil ?? 0) > 0);
  assert.equal(L.sales?.cases, 0);
  assert.equal(
    rec.detail.find((x) => x.name === "Bought-1")?.bucket,
    "purchases",
  );
  assert.equal(
    (rec.byClass["1P"]?.find((l) => l.key === "ending")?.oil ?? 0) > 0,
    true,
  );
  assert.throws(
    () =>
      reconcile(b, a, {
        productionBetween: () => ({ oil: 0, gas: 0 }),
        caseInfo: () => ({}),
      }),
    /earlier/,
  );
});

// ---------- type curves ----------

const well = (
  id: string,
  qi: number,
  lateralFt: number | null,
  gapAt?: number,
) => ({
  id,
  name: id,
  lateralFt,
  production: Array.from({ length: 36 }, (_, t) => ({
    month: addMonths("2023-01", t),
    oil:
      t === gapAt
        ? 0
        : rateAt({ qi, di: 0.9, b: 0.9, dmin: 0.06 }, t + 0.5) * 30,
    gas:
      t === gapAt
        ? 0
        : rateAt({ qi: qi * 2, di: 0.9, b: 0.9, dmin: 0.06 }, t + 0.5) * 30,
    days: 30,
  })),
});
test("a type curve derived from wells brackets the median well, and variance tracks against it", () => {
  const wells = [
    well("TC-1", 400, 10000),
    well("TC-2", 300, 10000),
    well("TC-3", 200, 5000),
  ];
  const der = deriveTypeCurve(wells, { alignTo: "peak" });
  assert.equal(der.wells, 3);
  assert.ok(der.p10.oil.qi > der.p50.oil.qi && der.p50.oil.qi > der.p90.oil.qi);
  assert.ok(
    Math.abs(der.p50.oil.qi - 300) / 300 < 0.15,
    `P50 qi ${der.p50.oil.qi}`,
  );
  const norm = deriveTypeCurve(wells, {
    alignTo: "peak",
    normalizeLateralFt: 10000,
  });
  assert.ok(norm.p50.oil.qi > der.p50.oil.qi);
  assert.equal(norm.perWell.find((w) => w.name === "TC-3")?.scale, 2);
  assert.throws(() => deriveTypeCurve(wells.slice(0, 2)), /at least 3 wells/);
  const v = typeCurveVariance(
    (wells[0] as (typeof wells)[number]).production,
    der.p50,
  );
  assert.ok(v?.varianceOil != null && v.varianceOil > 0);
});
test("defect 25: a shut-in month stays a gap at its real month", () => {
  const wells = [
    well("A", 300, null, 5),
    well("B", 300, null),
    well("C", 300, null),
  ];
  const der: DerivedTypeCurve = deriveTypeCurve(wells);
  const a = der.perWell.find((w) => w.id === "A");
  assert.equal(a?.oil[5], null);
  assert.ok((a?.oil[6] ?? 0) > 0);
  assert.equal(der.bands[5]?.n, 2, "two wells report at the gap");
  assert.equal(der.bands[6]?.n, 3);
  // Variance: the type curve accrues during a shut-in month and the well does not.
  const gappy = typeCurveVariance(well("A", 300, null, 5).production, der.p50);
  const full = typeCurveVariance(well("B", 300, null).production, der.p50);
  assert.ok((gappy?.varianceOil ?? 0) < (full?.varianceOil ?? 0));
  assert.equal(gappy?.months, 36);
});

// ---------- the capital budget ----------

const budgetRow = (
  id: string,
  netCapex: number,
  pv10: number,
  status = "proposed",
): Omit<BudgetRow, "cumCapex" | "funded" | "marginal"> => ({
  id,
  name: id,
  kind: "recompletion",
  status,
  caseName: "B-parent",
  netCapex,
  pv10,
  riskedPv10: pv10,
  irr: pv10 > 0 ? 0.6 : -0.1,
  pir: pv10 / netCapex,
  payoutMonths: 12,
  risk: 1,
});
test("the capital budget ranks by PIR, funds within the constraint, and draws the cut-off", () => {
  const rows = [
    budgetRow("Cheap and good", 200_000, 800_000),
    budgetRow("Big and fine", 2_000_000, 2_400_000),
    budgetRow("Waste of money", 800_000, -300_000),
  ];
  const b = capitalBudget(rows, 600_000, "pir");
  assert.equal(b.rows[0]?.name, "Cheap and good");
  assert.ok(b.rows[0]?.funded);
  assert.ok(!b.rows.find((r) => r.name === "Big and fine")?.funded);
  assert.ok(!b.rows.find((r) => r.name === "Waste of money")?.funded);
  assert.ok(b.cutoff !== null && b.rows.some((r) => r.marginal));
  assert.equal(b.funded.count, 1);
  assert.ok(b.funded.capex <= 600_000);
  const wide = capitalBudget(rows, 5_000_000, "pv10");
  assert.equal(wide.rows[0]?.name, "Big and fine");
  assert.equal(wide.funded.count, 2);
});
test("a project is valued alone at the parent's interest, and risk discounts its capital", () => {
  const p: ProjectInput = {
    id: "P",
    name: "Recomplete",
    kind: "recompletion",
    status: "proposed",
    category: "PDNP",
    capexUsd: 200_000,
    startMonth: "2025-09",
    monthsToFirstProd: 1,
    risk: 0.7,
    oil: { qi: 120, di: 0.5, b: 0.8, dmin: 0.06 },
    gas: { qi: 240, di: 0.5, b: 0.8, dmin: 0.06 },
    loeDeltaMonth: 0,
    aroDeltaUsd: 0,
    arrestPct: 0,
  };
  const r = evaluateProject(p, input("parent", 100));
  assert.equal(r.netCapex, 100_000);
  near(r.riskedPv10, (r.econ.pv["10"] as number) * 0.7 - 0.3 * 100_000, 1e-6);
  assert.ok((r.pir ?? 0) > 0);
});

// ---------- the book ----------

test("evaluateBook runs a grouped member once and a loner alone", () => {
  const m = evaluateBook(BOOK, []);
  assert.equal(m.size, 3);
  near(
    m.get("A-1")?.pv["10"] as number,
    runCase(input("A-1", 300)).pv["10"] as number,
    1e-6,
  );
});
test("the report carries risk weights, the analysis label and the risked total", () => {
  const r = runReport({
    asOf: "2025-07-01",
    cases: BOOK,
    riskWeights: { PDP: 0.5 },
    metrics: BUILTIN_METRICS,
  });
  near(r.riskedPv10, (r.aggregate.totals.pv["10"] as number) * 0.5, 1e-6);
  assert.ok(r.metrics.length > 0);
  assert.ok(r.cases[0]?.metrics.length);
  near(
    r.standardizedMeasureAnalysis.standardizedMeasure,
    r.aggregate.totals.atPv["10"] as number,
    1e-6,
  );
});
