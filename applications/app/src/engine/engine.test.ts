// Ruling 69: the old app's tests/engine.test.ts (decline half) and tests/reserves-engine.test.ts, ported.
// An expectation changes only where a defect is fixed, and each such place says which. Then the ruling's
// new tests. Run with `pnpm test:reserves`; node's built-in runner, no new dependency.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addMonths,
  aggregate,
  arpsOf,
  arpsProblems,
  buildForecast,
  type CaseEcon,
  type CaseEconInput,
  classOf,
  DAYS_PER_MONTH,
  DEFAULT_INCOME_TAX,
  DEFAULT_KNOBS,
  daysInMonth,
  distanceMiles,
  effectiveAnnualDecline,
  type ForecastParams,
  fitArps,
  fitRateCum,
  fitStream,
  formOf,
  IRR_CEILING,
  incomeTaxRows,
  irrMonthly,
  loeStats,
  type Market,
  monthlyVolumes,
  normalizeCategory,
  nriOf,
  priceAt,
  RATES,
  rateAt,
  runCase,
  type SegmentedStream,
  segmentRate,
  severanceFor,
  streamRate,
  trendAt,
  validLatLon,
  volumesToPoints,
} from "./engine.ts";
import { STATE_SEVERANCE } from "./severance.ts";

const near = (a: number, b: number, tol: number, msg?: string) =>
  assert.ok(Math.abs(a - b) <= tol, msg ?? `${a} not within ${tol} of ${b}`);
const row = (e: CaseEcon, i: number) => e.rows[i] as CaseEcon["rows"][number];
const rowAt = (e: CaseEcon, month: string) =>
  e.rows.find((r) => r.month === month) as CaseEcon["rows"][number];

const deck = Array.from({ length: 600 }, (_, i) => ({
  month: addMonths("2026-09", i),
  wti: 70,
  hh: 3.5,
}));
const market: Market = {
  oil_diff: -2,
  gas_diff: -0.5,
  btu_factor: 1.05,
  ngl_pct_wti: 0.3,
  ngl_yield_bbl_per_mmcf: 50,
  gathering_per_mcf: 0.3,
  transport_per_bbl: 1,
  sev_tax_oil_pct: 0.046,
  sev_tax_gas_pct: 0.075,
  ad_val_pct: 0.02,
  water_disposal_per_bbl: 1.25,
};
const arpsFc = (qi: number, di = 0.4, b = 0.8): ForecastParams => ({
  oil: { qi, di, b, dmin: 0.06 },
  gas: { qi: qi * 3, di, b, dmin: 0.06 },
  tStart: 0,
  firstProdMonth: "2026-09",
  mode: "manual",
  notes: [],
});
const base = (over: Partial<CaseEconInput> = {}): CaseEconInput => ({
  id: "c",
  name: "c",
  category: "PDP",
  product: "oil",
  interestType: "nonop_wi",
  wi: 0.5,
  nri: 0.4,
  forecast: arpsFc(100),
  market,
  deck,
  asOf: "2026-09-01",
  loeFixed: 3000,
  loeVarBoe: 2,
  overheadPerMonth: 500,
  capex: [],
  aroUsd: 50_000,
  econLimitUsd: 0,
  ...over,
});
const volFit = (vols: number[], opts: Parameters<typeof fitArps>[1] = {}) =>
  fitArps(volumesToPoints(vols, DAYS_PER_MONTH), opts);

// ---------- decline ----------

test("rateAt: exponential decay", () => {
  const p = { qi: 100, di: 0.5, b: 0, dmin: 0.06 };
  assert.equal(rateAt(p, 0), 100);
  near(rateAt(p, 12), 100 * Math.exp(-0.5), 1e-9);
  assert.ok(rateAt(p, 24) < rateAt(p, 12));
  assert.equal(rateAt({ ...p, qi: 0 }, 5), 0);
});
test("rateAt: hyperbolic then terminal exponential", () => {
  const p = { qi: 1000, di: 1.5, b: 1.0, dmin: 0.07 };
  near(rateAt(p, 12), 1000 / (1 + 1.5), 1e-9);
  let prev = Number.POSITIVE_INFINITY;
  for (let m = 0; m <= 360; m += 6) {
    const q = rateAt(p, m);
    assert.ok(q < prev);
    prev = q;
  }
  near(effectiveAnnualDecline(p, 300), 1 - Math.exp(-0.07), 1e-3);
  assert.ok(rateAt(p, 24) > rateAt({ ...p, b: 0 }, 24));
});
test("effectiveAnnualDecline sanity", () => {
  // The old app's basin table is not ported (ruling 57); its two rows are written out here.
  const permian = { qi: 800, di: 1.6, b: 1, dmin: 0.07 };
  const d1 = effectiveAnnualDecline(permian, 0);
  assert.ok(d1 > 0.55 && d1 < 0.8, `year-1 decline ${d1}`);
  assert.ok(effectiveAnnualDecline(permian, 48) < d1);
  assert.equal(
    effectiveAnnualDecline({ qi: 0, di: 1, b: 1, dmin: 0.07 }, 0),
    0,
  );
  assert.ok(
    effectiveAnnualDecline({ qi: 50, di: 0.12, b: 0.3, dmin: 0.06 }, 0) < 0.2,
  );
});
test("fitArps recovers parameters from synthetic data", () => {
  const truth = { qi: 650, di: 1.2, b: 0.9, dmin: 0.06 };
  const vols = monthlyVolumes(truth, 0, 36);
  const fit = volFit(vols);
  near(fit.qi, truth.qi, truth.qi * 0.05, `qi ${fit.qi}`);
  near(fit.di, truth.di, 0.31, `di ${fit.di}`);
  near(fit.b, truth.b, 0.21, `b ${fit.b}`);
  near(rateAt(fit, 60), rateAt(truth, 60), rateAt(truth, 60) * 0.1);
  // Ruling 56: under three producing months is refused by name, not by a thrown string.
  assert.throws(
    () =>
      fitArps([
        { t: 0, rate: 1 },
        { t: 1, rate: 2 },
      ]),
    /fit|month/i,
  );
});
test("harmonic is b = 1 and exponential is b = 0, and the fit can be forced to either", () => {
  assert.equal(formOf({ b: 1 }), "harmonic");
  assert.equal(formOf({ b: 0 }), "exponential");
  assert.equal(formOf({ b: 0.7 }), "hyperbolic");
  const vols = Array.from(
    { length: 24 },
    (_, t) => (500 / (1 + (0.6 * t) / 12)) * DAYS_PER_MONTH,
  );
  const free = volFit(vols, { dmin: 0.02 });
  const forced = volFit(vols, { dmin: 0.02, form: "exponential" });
  assert.ok(Math.abs(free.b - 1) < 0.15, `free fit b ${free.b}`);
  assert.equal(forced.b, 0);
  assert.ok(forced.rmse > free.rmse);
});
test("the b grid reaches 2.0 for early transient flow", () => {
  const vols = Array.from(
    { length: 18 },
    (_, t) => (1000 / (1 + (1.8 * 2.5 * t) / 12) ** (1 / 1.8)) * DAYS_PER_MONTH,
  );
  const f = volFit(vols, { dmin: 0.06 });
  assert.ok(f.b >= 1.5, `b ${f.b}`);
  assert.ok(f.r2 > 0.99);
});
test("a segmented stream holds flat, then declines from the held rate", () => {
  const s: SegmentedStream = {
    segments: [
      { kind: "flat", qi: 300, months: 6 },
      { kind: "arps", di: 0.5, b: 0.5, dmin: 0.06 },
    ],
  };
  assert.equal(segmentRate(s, 0), 300);
  assert.equal(segmentRate(s, 5.9), 300);
  assert.ok(segmentRate(s, 6.0) <= 300 && segmentRate(s, 6.0) > 295);
  assert.ok(segmentRate(s, 30) < segmentRate(s, 12));
  const r: SegmentedStream = {
    segments: [{ kind: "ramp", qi: 0, qEnd: 300, months: 3 }, { kind: "flat" }],
  };
  assert.equal(segmentRate(r, 0), 0);
  near(segmentRate(r, 1.5), 150, 1e-9);
  assert.equal(segmentRate(r, 3), 300);
  assert.equal(segmentRate(r, 40), 300);
});
test("rate-versus-cumulative recovers the EUR of an exponential decline", () => {
  const qi = 200;
  const di = 0.3;
  const monthly = Array.from(
    { length: 60 },
    (_, t) => rateAt({ qi, di, b: 0, dmin: 0.01 }, t + 0.5) * DAYS_PER_MONTH,
  );
  const f = fitRateCum(monthly);
  assert.ok(f);
  const eur = (qi * 365) / di;
  assert.ok(Math.abs(f.eur - eur) / eur < 0.03, `EUR ${f.eur} vs ${eur}`);
  assert.ok(Math.abs(f.di - di) / di < 0.05);
  assert.ok(f.r2 > 0.999);
});

// ---------- ratio streams ----------

test("a trend interpolates within a segment and holds after the last", () => {
  const t = [{ value: 1000, endValue: 2000, months: 10 }, { value: 2000 }];
  assert.equal(trendAt(t, 0), 1000);
  assert.equal(trendAt(t, 5), 1500);
  assert.equal(trendAt(t, 10), 2000);
  assert.equal(trendAt(t, 100), 2000);
  assert.equal(trendAt(null, 3), null);
});
test("gas from a GOR trend, and water from a WOR trend with disposal cost", () => {
  const fc: ForecastParams = {
    ...arpsFc(100),
    ratios: { gor: [{ value: 2000 }], wor: [{ value: 3 }] },
  };
  const e = runCase(base({ forecast: fc, months: 24 }));
  const r = row(e, 0);
  near(r.gas, r.oil * 2, 1e-6);
  near(r.water, r.oil * 3, 1e-6);
  near(r.waterCost, r.water * 1.25 * 0.5, 1e-6);
  const noWater = runCase(
    base({
      forecast: { ...arpsFc(100), ratios: { gor: [{ value: 2000 }] } },
      months: 24,
    }),
  );
  assert.ok(e.netCf < noWater.netCf);
});
test("water cut converts to water volume correctly", () => {
  const fc: ForecastParams = {
    ...arpsFc(100),
    ratios: { waterCut: [{ value: 0.8 }] },
  };
  const r = row(runCase(base({ forecast: fc, months: 3 })), 0);
  near(r.water, r.oil * 4, 1e-6);
});

// ---------- ownership ----------

test("NRI derives from WI and burdens, and a royalty case has none", () => {
  const own = {
    royalty: 0.2,
    orri: 0.03,
    steps: [{ trigger: "start" as const, wi: 0.5 }],
  };
  near(nriOf({ wi: 0.5 }, own), 0.5 * 0.77, 1e-12);
  const roy = { steps: [{ trigger: "start" as const, wi: 0, nri: 0.05 }] };
  assert.equal(nriOf({ wi: 0, nri: 0.05 }, roy), 0.05);
});
test("a calendar-dated step changes the interest from that month", () => {
  const e = runCase(
    base({
      ownership: {
        steps: [
          { trigger: "start", wi: 1, nri: 0.8 },
          { trigger: "month", month: "2027-01", wi: 0.5, nri: 0.4 },
        ],
      },
      months: 12,
    }),
  );
  assert.equal(row(e, 0).nri, 0.8);
  // Defect 21: rows[0] is October, so December is rows[2], the last month before the step.
  assert.equal(row(e, 2).nri, 0.8);
  const jan = rowAt(e, "2027-01");
  assert.equal(jan.nri, 0.4);
  assert.equal(jan.wi, 0.5);
  assert.equal(e.reversionMonth, null);
});
test("a back-in after payout reverts once operating cash has recovered the capital", () => {
  const own = {
    royalty: 0.2,
    steps: [
      { trigger: "start" as const, wi: 1 },
      { trigger: "payout" as const, wi: 0.5, label: "back-in" },
    ],
  };
  // Defect 21: capital in the first forecast month, October; September is the as-of month.
  const e = runCase(
    base({
      ownership: own,
      capex: [{ month: "2026-10", usd: 3_000_000 }],
      forecast: arpsFc(300, 0.3, 0.6),
      loeFixed: 2000,
      months: 120,
    }),
  );
  assert.ok(e.reversionMonth);
  const idx = e.rows.findIndex((r) => r.month === e.reversionMonth);
  assert.ok(idx > 3);
  assert.equal(row(e, idx - 1).wi, 1);
  assert.equal(row(e, idx).wi, 0.5);
  near(row(e, idx).nri, 0.4, 1e-12);
  const cash = (n: number) =>
    e.rows
      .slice(0, n)
      .reduce(
        (a, r) => a + r.grossRev - r.taxes - r.loe - r.overhead - r.waterCost,
        0,
      );
  assert.ok(cash(idx) >= 3_000_000);
  assert.ok(cash(idx - 1) < 3_000_000);
});
test("a payout multiple delays reversion, and a dollar payout is a plain threshold", () => {
  const fc = arpsFc(300, 0.3, 0.6);
  const cap = [{ month: "2026-10", usd: 500_000 }];
  const step = (x: object) => ({
    steps: [
      { trigger: "start" as const, wi: 1, nri: 0.8 },
      { trigger: "payout" as const, wi: 0.5, nri: 0.4, ...x },
    ],
  });
  const of = (x: object) =>
    runCase(
      base({ ownership: step(x), capex: cap, forecast: fc, months: 240 }),
    );
  const one = of({});
  const two = of({ payoutMultiple: 2 });
  const usd = of({ payoutUsd: 100_000 });
  assert.ok((one.reversionMonth as string) < (two.reversionMonth as string));
  assert.ok((usd.reversionMonth as string) < (one.reversionMonth as string));
  assert.ok((two.pv["10"] as number) > (one.pv["10"] as number));
});

// ---------- costs, salvage, limits, severance ----------

test("cost escalation raises costs over time while prices come from the deck unchanged", () => {
  const flat = runCase(base({ forecast: arpsFc(100, 0.05, 0.5), months: 60 }));
  const esc = runCase(
    base({ forecast: arpsFc(100, 0.05, 0.5), months: 60, costEscPct: 0.03 }),
  );
  near(row(flat, 0).loe, row(esc, 0).loe, 1e-6);
  const f = row(flat, 48);
  const e = row(esc, 48);
  assert.equal(f.oilPrice, e.oilPrice);
  assert.equal(f.oil, e.oil);
  near(e.overhead / f.overhead, 1.03 ** 4, 1e-6);
  assert.ok(esc.netCf < flat.netCf);
});
test("salvage is credited at abandonment and ARO is charged there", () => {
  const e = runCase(
    base({
      forecast: arpsFc(20, 1.5, 0.3),
      loeFixed: 4000,
      salvageUsd: 30_000,
      aroUsd: 50_000,
      months: 600,
    }),
  );
  assert.ok(e.economicLimitHit);
  assert.ok(e.limitReason);
  const last = row(e, e.rows.length - 1);
  near(last.aro, 25_000, 1e-6);
  near(last.salvage, 15_000, 1e-6);
  assert.equal(e.salvage, 15_000);
});
test("a rate floor ends a well the cash-flow test would keep alive", () => {
  const cash = runCase(
    base({ forecast: arpsFc(50, 0.5, 0.5), loeFixed: 500, months: 600 }),
  );
  const rate = runCase(
    base({
      forecast: arpsFc(50, 0.5, 0.5),
      loeFixed: 500,
      months: 600,
      econLimit: { mode: "rate", minRateBoePerDay: 10 },
    }),
  );
  assert.ok(rate.lifeMonths < cash.lifeMonths);
  assert.match(String(rate.limitReason), /rate below 10/);
  const capped = runCase(
    base({
      forecast: arpsFc(50, 0.5, 0.5),
      loeFixed: 500,
      econLimit: { mode: "none", maxLifeMonths: 36 },
    }),
  );
  assert.ok(capped.rows.length <= 36);
});
test("a case-level severance rate distinguishes oil from gas", () => {
  const r = row(
    runCase(base({ sevTaxOilPct: 0.1, sevTaxGasPct: 0, months: 2 })),
    0,
  );
  const expected =
    (r.oil * r.oilPrice * 0.1 + r.ngl * r.nglPrice * 0.1) * r.nri +
    r.grossRev * 0.02;
  near(r.taxes, expected, 1e-6);
});
test("a state incentive applies until its end month, then the statutory rate returns", () => {
  const choice = {
    source: "state" as const,
    state: "LA",
    incentive: "horizontal",
    incentiveUntil: "2027-06",
  };
  const during = severanceFor(choice, market, "2027-03", STATE_SEVERANCE);
  const after = severanceFor(choice, market, "2027-07", STATE_SEVERANCE);
  assert.equal(during.oil, 0);
  assert.match(during.basis, /Horizontal/);
  assert.equal(after.oil, STATE_SEVERANCE.LA?.base.oil);
  assert.match(after.basis, /statutory/);
  const unknown = severanceFor(
    { source: "state", state: "ZZ" },
    market,
    "2027-01",
    STATE_SEVERANCE,
  );
  assert.equal(unknown.basis, "market");
  const e = runCase(
    base({
      severance: { ...choice, incentiveUntil: "2027-02" },
      severanceTable: STATE_SEVERANCE,
      months: 12,
    }),
  );
  assert.equal(row(e, 0).sevBasis.includes("Horizontal"), true);
  assert.equal(row(e, 11).sevBasis, "LA statutory");
  assert.ok(row(e, 11).taxes > row(e, 0).taxes * 1.5);
});

// ---------- income tax ----------

test("after-tax cash flow is lower, depletion is taken, and IDC is expensed in the year spent", () => {
  // Defect 21: capital in October, the first forecast month, so it is on taxDetail[0].
  const e = runCase(
    base({
      forecast: arpsFc(200, 0.3, 0.7),
      capex: [{ month: "2026-10", usd: 1_000_000 }],
      tax: { ...DEFAULT_INCOME_TAX, leaseholdCostUsd: 200_000 },
      months: 240,
    }),
  );
  assert.ok(e.incomeTax > 0);
  assert.ok(e.atNetCf < e.netCf);
  assert.ok((e.atPv["10"] as number) < (e.pv["10"] as number));
  const t0 = e.taxDetail[0] as (typeof e.taxDetail)[number];
  near(t0.idcExpense, 350_000, 1e-6);
  assert.ok(e.taxDetail.some((t) => t.depletion > 0));
  assert.equal(t0.incomeTax, 0);
  assert.ok(e.taxDetail.some((t) => t.carryforwardUsed > 0));
  assert.ok((e.taxDetail[14] as (typeof e.taxDetail)[number]).depreciation > 0);
});
test("with tax disabled, after-tax equals pre-tax", () => {
  const e = runCase(
    base({ tax: { ...DEFAULT_INCOME_TAX, enabled: false }, months: 24 }),
  );
  assert.equal(e.incomeTax, 0);
  assert.equal(e.atNetCf, e.netCf);
});
test("percentage depletion is capped at the property's net income", () => {
  const rows = [
    {
      grossRev: 1000,
      taxes: 50,
      loe: 900,
      overhead: 0,
      capex: 0,
      aro: 0,
      netCf: 50,
      oil: 10,
      gas: 0,
      netOil: 8,
      netGas: 0,
    },
  ];
  const t = incomeTaxRows(
    rows,
    { ...DEFAULT_INCOME_TAX, depletionMethod: "percentage" },
    { remainingBoeAtStart: 100, boeGas: 6 },
  );
  near((t[0] as (typeof t)[number]).depletion, 50, 1e-9);
});

// ---------- categories ----------

test("vendor spellings of reserve categories are recognised and unknowns are refused", () => {
  assert.equal(normalizeCategory("Probable"), "PROB");
  assert.equal(normalizeCategory("2P"), "PROB");
  assert.equal(normalizeCategory("possible"), "POSS");
  assert.equal(normalizeCategory("PDNP"), "PDNP");
  assert.equal(normalizeCategory("behind pipe"), "PDNP");
  assert.equal(normalizeCategory("Proved Undeveloped"), "PUD");
  assert.equal(normalizeCategory("XYZ"), null);
  assert.equal(normalizeCategory(""), null);
});
test("classes are cumulative: 1P is inside 2P is inside 3P", () => {
  const mk = (cat: string, q: number) =>
    runCase(
      base({
        id: cat,
        category: cat,
        forecast: arpsFc(q, 0.3, 0.7),
        startMonth: "2027-01",
        months: 60,
      }),
    );
  const a = aggregate([
    mk("PDP", 100),
    mk("PUD", 80),
    mk("PROB", 60),
    mk("POSS", 40),
  ]);
  assert.equal(classOf("PUD"), "1P");
  assert.equal(classOf("PROB"), "2P");
  assert.equal(classOf("POSS"), "3P");
  assert.equal(a.byClass["1P"].cases, 2);
  assert.equal(a.byClass["2P"].cases, 3);
  assert.equal(a.byClass["3P"].cases, 4);
  assert.ok(a.byClass["1P"].netOil < a.byClass["2P"].netOil);
  assert.ok(a.byClass["2P"].netOil < a.byClass["3P"].netOil);
  near(a.byClass["3P"].netOil, a.totals.netOil, 1e-6);
  assert.ok(a.byCategory.PROB && a.byCategory.POSS);
});
test("aggregation by an arbitrary key groups correctly", () => {
  const cases = ["a", "b", "c"].map((id) => runCase(base({ id })));
  const a = aggregate(cases, (r) => (r.id === "c" ? "Lease Two" : "Lease One"));
  assert.equal(a.byGroup?.["Lease One"]?.cases, 2);
  assert.equal(a.byGroup?.["Lease Two"]?.cases, 1);
});
test("aggregate rolls cases up by category and by year", () => {
  const a = aggregate([
    runCase(base()),
    runCase(base({ category: "PUD", startMonth: "2027-06" })),
  ]);
  assert.equal(a.cases, 2);
  assert.equal(a.byCategory.PDP?.cases, 1);
  near(
    a.totals.pv["10"] as number,
    (a.byCategory.PDP?.pv["10"] as number) +
      (a.byCategory.PUD?.pv["10"] as number),
    1,
  );
  assert.ok(a.annual.length > 5);
  near((a.annual.at(-1) as (typeof a.annual)[number]).cumCf, a.totals.netCf, 1);
});
test("coordinate helpers", () => {
  assert.equal(validLatLon(31.9, -102.1), true);
  assert.equal(validLatLon(0, 0), false);
  assert.equal(validLatLon("abc", -102), false);
  assert.equal(validLatLon(31.9, 102.1), false);
  near(
    distanceMiles({ lat: 31.9, lon: -102.1 }, { lat: 32.9, lon: -102.1 }),
    69,
    2,
  );
});

// ---------- projects ----------

const job = (arrestPct: number, firstProdMonth = "2027-09") => ({
  id: "p",
  name: "lift",
  kind: "artificial_lift",
  firstProdMonth,
  risk: 1,
  oil: { qi: 0, di: 1, b: 0, dmin: 0.06 },
  gas: { qi: 0, di: 1, b: 0, dmin: 0.06 },
  capex: [],
  loeDeltaMonth: 0,
  aroDeltaUsd: 0,
  arrestPct,
});
test("decline arrest is bounded by the base rate at the job and resumes declining", () => {
  const fc = arpsFc(100, 0.5, 0.5);
  const noJob = runCase(base({ forecast: fc, months: 120 }));
  const held = runCase(base({ forecast: fc, months: 120, adds: [job(1)] }));
  const at = held.rows.findIndex((r) => r.month === "2027-09");
  const baseAtJob = row(noJob, at).oil;
  // Ruling 58: volumes use calendar days, so the bound is on the rate per day, not the month's volume.
  const perDay = (r: CaseEcon["rows"][number]) => r.oil / daysInMonth(r.month);
  for (let i = at; i < at + 60; i++) {
    assert.ok(
      perDay(row(held, i)) <= perDay(row(noJob, at)) + 1e-6,
      `month ${i}`,
    );
    assert.ok(row(held, i).oil >= row(noJob, i).oil - 1e-9);
  }
  const half = runCase(base({ forecast: fc, months: 120, adds: [job(0.5)] }));
  const k = at + 24;
  assert.ok(
    row(half, k).oil > row(noJob, k).oil && row(half, k).oil < row(held, k).oil,
  );
  assert.ok(Math.abs(row(held, k).oil - baseAtJob) < baseAtJob * 0.02);
});
test("an undeveloped case with a project keeps consistent time coordinates", () => {
  const e = runCase(
    base({
      category: "PUD",
      startMonth: "2027-06",
      forecast: arpsFc(100, 0.5, 0.5),
      months: 60,
      adds: [job(1, "2028-01")],
    }),
  );
  assert.equal(rowAt(e, "2027-05").oil, 0);
  const first = rowAt(e, "2027-06").oil;
  for (const r of e.rows.filter((x) => x.month >= "2028-01"))
    assert.ok(r.oil <= first + 1e-6);
});
const projBase = (over: Partial<CaseEconInput> = {}): CaseEconInput =>
  base({
    wi: 1,
    nri: 0.78,
    months: 240,
    loeFixed: 6000,
    loeVarBoe: 3,
    overheadPerMonth: 0,
    aroUsd: 60_000,
    forecast: {
      oil: { qi: 50, di: 0.35, b: 0.9, dmin: 0.06 },
      gas: { qi: 100, di: 0.35, b: 0.9, dmin: 0.06 },
      tStart: 24,
      firstProdMonth: "2024-09",
      mode: "auto",
      notes: [],
      hasHistory: true,
    },
    ...over,
  });
test("a project's volumes are incremental: the parent keeps declining underneath", () => {
  const without = runCase(projBase());
  const add = {
    id: "p1",
    name: "Workover",
    kind: "workover",
    firstProdMonth: "2026-11",
    risk: 1,
    oil: { qi: 20, di: 0.8, b: 0.5, dmin: 0.08 },
    gas: { qi: 0, di: 0.8, b: 0.5, dmin: 0.08 },
    capex: [{ month: "2026-10", usd: 100_000 }],
    loeDeltaMonth: 500,
    aroDeltaUsd: 0,
    arrestPct: 0,
  };
  const withJob = runCase(projBase({ adds: [add] }));
  near(rowAt(withJob, "2026-10").oil, rowAt(without, "2026-10").oil, 1e-6);
  const lift = rowAt(withJob, "2026-11").oil - rowAt(without, "2026-11").oil;
  // Ruling 58: the engine uses calendar days; November has 30.
  near(lift, streamRate(add.oil, 0.5) * 30, 0.01);
  assert.ok(lift > 560 && lift < 610);
  assert.equal(rowAt(withJob, "2026-10").capex, 100_000);
  assert.equal(withJob.projects, 1);
  assert.equal(without.projects, 0);
  assert.ok((withJob.pv["10"] as number) > (without.pv["10"] as number));
});
test("risk scales the added volumes, and arresting the decline holds the base up", () => {
  const b = projBase({
    forecast: {
      oil: { qi: 60, di: 0.7, b: 0.9, dmin: 0.06 },
      gas: { qi: 0, di: 0.7, b: 0.9, dmin: 0.06 },
      tStart: 12,
      firstProdMonth: "2025-09",
      mode: "auto",
      notes: [],
      hasHistory: true,
    },
    months: 120,
    loeFixed: 4000,
    aroUsd: 0,
  });
  const mk = (risk: number, arrestPct: number) =>
    runCase({
      ...b,
      adds: [
        {
          id: "p",
          name: "job",
          kind: "refrac",
          firstProdMonth: "2026-10",
          risk,
          oil: { qi: 30, di: 0.8, b: 0.6, dmin: 0.08 },
          gas: { qi: 0, di: 0.8, b: 0.6, dmin: 0.08 },
          capex: [{ month: "2026-10", usd: 50_000 }],
          loeDeltaMonth: 0,
          aroDeltaUsd: 0,
          arrestPct,
        },
      ],
    });
  const sure = mk(1, 0);
  const half = mk(0.5, 0);
  const oilAt = (r: CaseEcon, m: string) => rowAt(r, m).oil;
  const baseOil = oilAt(runCase(b), "2026-10");
  near(
    oilAt(half, "2026-10") - baseOil,
    (oilAt(sure, "2026-10") - baseOil) / 2,
    1e-6,
  );
  assert.ok(oilAt(mk(1, 1), "2028-10") > oilAt(sure, "2028-10"));
});
test("payout waits for the capital to actually go out", () => {
  const flat: Market = {
    ...market,
    oil_diff: 0,
    gas_diff: 0,
    btu_factor: 1,
    ngl_pct_wti: 0,
    ngl_yield_bbl_per_mmcf: 0,
    gathering_per_mcf: 0,
    transport_per_bbl: 0,
    sev_tax_oil_pct: 0,
    sev_tax_gas_pct: 0,
    ad_val_pct: 0,
  };
  const r = runCase(
    base({
      category: "PDNP",
      interestType: "operated_wi",
      wi: 1,
      nri: 1,
      market: flat,
      months: 120,
      loeFixed: 0,
      loeVarBoe: 0,
      overheadPerMonth: 0,
      aroUsd: 0,
      forecast: {
        oil: { qi: 40, di: 0.5, b: 0.9, dmin: 0.06 },
        gas: { qi: 0, di: 0.5, b: 0.9, dmin: 0.06 },
        tStart: 0,
        firstProdMonth: "2027-01",
        mode: "type_curve",
        notes: [],
      },
      capex: [{ month: "2026-12", usd: 400_000 }],
      startMonth: "2027-01",
    }),
  );
  assert.ok((r.payoutMonths ?? 0) > 3, `payout ${r.payoutMonths}`);
  // Defect 21: the first forecast month is October, so only October and November precede the spend.
  assert.ok(r.rows.slice(0, 2).every((x) => x.capex === 0));
});
test("irrMonthly finds the meaningful root, including with a plugging cost at the end", () => {
  assert.equal(irrMonthly([-100, ...new Array(12).fill(100 / 12)]), 0);
  assert.ok((irrMonthly([-100, ...new Array(12).fill(10)]) ?? 0) > 0.3);
  assert.ok((irrMonthly([-100, ...new Array(12).fill(5)]) ?? 0) < 0);
  assert.equal(irrMonthly([100, 100]), null);
  assert.equal(irrMonthly([-100, -100]), null);
  const withAro = irrMonthly([-500, ...new Array(60).fill(30), -400]);
  assert.ok(withAro !== null && withAro > 0 && withAro < 5);
  assert.equal(irrMonthly([-1, ...new Array(120).fill(100)]), IRR_CEILING);
});

// ---------- scenarios ----------

test("scenario multipliers move the right lines and nothing else", () => {
  const r0 = row(runCase(base({ months: 24 })), 0);
  const lo = row(
    runCase(base({ months: 24, adjust: { oilPriceMult: 0.8 } })),
    0,
  );
  near(lo.oilPrice, 70 * 0.8 - 2 - 1, 1e-9);
  assert.equal(lo.gasPrice, r0.gasPrice);
  assert.equal(lo.oil, r0.oil);
  const cost = row(runCase(base({ months: 24, adjust: { loeMult: 1.5 } })), 0);
  near(cost.loe / r0.loe, 1.5, 1e-9);
  assert.equal(cost.overhead, r0.overhead);
  const late = runCase(
    base({
      category: "PUD",
      startMonth: "2027-01",
      capex: [{ month: "2026-12", usd: 100 }],
      months: 24,
      adjust: { delayMonths: 6 },
    }),
  );
  assert.equal(late.rows.find((r) => r.capex > 0)?.month, "2027-06");
  assert.equal(late.rows.find((r) => r.oil > 0)?.month, "2027-07");
});

// ---------- the old reserves.test.ts: runCase, loeStats, forecasts ----------

const monthsFrom = (start: string, n: number) =>
  Array.from({ length: n }, (_, i) => addMonths(start, i));
const arps = (qi: number, di: number, b: number, t: number) =>
  qi / (1 + (b * di * t) / 12) ** (1 / b);

test("loeStats splits fixed and variable cost and reports $/BOE", () => {
  const months = monthsFrom("2024-01", 24);
  const prod = months.map((m, i) => ({ month: m, oil: 1000 - i * 20, gas: 0 }));
  const costs = months.map((m, i) => ({
    month: m,
    loe: 5000 + 2 * (1000 - i * 20),
  }));
  const st = loeStats(costs, prod);
  assert.equal(st.months, 24);
  assert.ok(Math.abs(st.fixed - 5000) < 50, `fixed ${st.fixed}`);
  assert.ok(Math.abs(st.varPerBoe - 2) < 0.1);
  assert.ok(st.r2 > 0.99);
  assert.equal(loeStats([], []).months, 0);
});
test("loeStats falls back to all-fixed when volumes are missing", () => {
  const st = loeStats(
    monthsFrom("2024-01", 12).map((m) => ({ month: m, loe: 4000 })),
    [],
  );
  assert.equal(st.varPerBoe, 0);
  assert.equal(Math.round(st.fixed), 4000);
  assert.equal(Math.round(st.avgMonthly12), 4000);
});
test("the BOE ratio is a knob the run reads, not a module-wide value", () => {
  const prod = [{ month: "2025-01", oil: 100, gas: 600 }];
  const costs = [{ month: "2025-01", loe: 1000 }];
  assert.equal(loeStats(costs, prod).series[0]?.boe, 200);
  assert.equal(
    loeStats(costs, prod, { ...DEFAULT_KNOBS, boeGas: 20 }).series[0]?.boe,
    130,
  );
});
test("buildForecast fits history and anchors the rate to the recent months", () => {
  const months = monthsFrom("2023-01", 30);
  const history = months.map((m, i) => ({
    month: m,
    oil: arps(500, 0.6, 0.9, i) * 30.4375,
    gas: arps(900, 0.6, 0.9, i) * 30.4375,
  }));
  const f = buildForecast({
    history,
    asOf: "2025-07-01",
    mode: "auto",
    firstProdDate: "2023-01-01",
  });
  assert.equal(f.mode, "auto");
  assert.equal(f.firstProdMonth, "2023-01");
  // Defect 21: the first forecast month is the month after the as-of date: August 2025 is t = 31.
  assert.equal(f.tStart, 31);
  const modelled = streamRate(f.oil, f.tStart + 0.5);
  const truth = arps(500, 0.6, 0.9, 31);
  assert.ok(
    Math.abs(modelled - truth) / truth < 0.2,
    `${modelled} vs ${truth}`,
  );
  assert.ok(arpsOf(f.oil).di > 0.1 && arpsOf(f.oil).di < 2);
});
test("an override changes the decline but holds today's rate; a qi override sets it", () => {
  const history = monthsFrom("2023-01", 30).map((m, i) => ({
    month: m,
    oil: arps(500, 0.6, 0.9, i) * 30.4375,
    gas: 0,
  }));
  const common = { history, asOf: "2025-07-01", firstProdDate: "2023-01-01" };
  const auto = buildForecast({ ...common, mode: "auto" });
  const rate0 = streamRate(auto.oil, auto.tStart + 0.5);
  const shallow = buildForecast({
    ...common,
    mode: "manual",
    oilOverride: { di: 0.08 },
  });
  assert.equal(shallow.mode, "manual");
  assert.ok(
    Math.abs(streamRate(shallow.oil, shallow.tStart + 0.5) - rate0) / rate0 <
      0.05,
  );
  assert.equal(arpsOf(shallow.oil).di, 0.08);
  assert.ok(
    streamRate(shallow.oil, shallow.tStart + 12) >
      streamRate(auto.oil, auto.tStart + 12),
  );
  const pinned = buildForecast({
    ...common,
    mode: "manual",
    oilOverride: { qi: 42 },
  });
  assert.ok(Math.abs(streamRate(pinned.oil, pinned.tStart + 0.5) - 42) < 1.5);
});
test("a type curve forecast starts at first production and ignores history", () => {
  const f = buildForecast({
    history: [],
    asOf: "2026-01-01",
    mode: "type_curve",
    typeCurve: {
      oil: { qi: 600, di: 1.5, b: 1.1, dmin: 0.07 },
      gas: { qi: 1200, di: 1.5, b: 1.1, dmin: 0.07 },
    },
    startMonth: "2026-07",
  });
  assert.equal(f.mode, "type_curve");
  assert.equal(f.tStart, 0);
  assert.ok(Math.abs(streamRate(f.oil, 0) - 600) < 1);
  assert.ok(streamRate(f.oil, 12) < 600 * 0.7);
});
const oldCase = (over: Partial<CaseEconInput> = {}) =>
  runCase(
    base({
      name: "TEST 1H",
      wi: 0.25,
      nri: 0.19,
      forecast: {
        oil: { qi: 100, di: 0.3, b: 0.8, dmin: 0.06 },
        gas: { qi: 200, di: 0.3, b: 0.8, dmin: 0.06 },
        tStart: 0,
        firstProdMonth: "2026-09",
        mode: "manual",
        notes: [],
      },
      market: {
        ...market,
        oil_diff: -2.5,
        gas_diff: -1,
        ngl_pct_wti: 0,
        ngl_yield_bbl_per_mmcf: 0,
      },
      months: 480,
      loeFixed: 6000,
      loeVarBoe: 1.5,
      overheadPerMonth: 0,
      aroUsd: 80_000,
      ...over,
    }),
  );
test("runCase produces monthly economics, reserves and PV at every rate", () => {
  const e = oldCase();
  assert.ok(e.rows.length > 12);
  const r0 = row(e, 0);
  assert.ok(r0.oil > 2500 && r0.oil < 3200, `oil ${r0.oil}`);
  near(r0.oilPrice, 70 - 2.5 - 1, 0.01);
  near(r0.grossRev, (r0.oil * r0.oilPrice + r0.gas * r0.gasPrice) * 0.19, 1);
  near(r0.loe, (6000 + 1.5 * (r0.oil + r0.gas / 6)) * 0.25, 1);
  for (const rt of RATES)
    assert.ok(Number.isFinite(e.pv[String(Math.round(rt * 100))]));
  assert.ok((e.pv["0"] as number) > (e.pv["10"] as number));
  assert.ok((e.pv["10"] as number) > (e.pv["20"] as number));
  near(e.pv["0"] as number, e.netCf, 1);
  near(e.net.oil, e.gross.oil * 0.19, 1);
});
test("a working-interest case stops at the economic limit and books plugging cost", () => {
  const e = oldCase({ loeFixed: 40_000 });
  assert.equal(e.economicLimitHit, true);
  near(e.aro, 20_000, 1);
  assert.ok(e.lifeMonths < 240);
  const royalty = oldCase({ wi: 0, nri: 0.02, loeFixed: 40_000 });
  assert.equal(royalty.loe, 0);
  assert.equal(royalty.aro, 0);
});
test("capex lands in its month at our working interest and drives payout", () => {
  const e = oldCase({
    capex: [{ month: "2026-11", usd: 400_000, note: "Recompletion" }],
  });
  near(rowAt(e, "2026-11").capex, 100_000, 1);
  assert.equal(e.capex, 100_000);
});
test("an undeveloped case waits for its start month", () => {
  const e = oldCase({
    category: "PUD",
    startMonth: "2027-09",
    capex: [{ month: "2027-03", usd: 1_000_000 }],
  });
  // Defect 21: the first row is October, not the as-of month of September.
  assert.equal(rowAt(e, "2026-10").oil, 0);
  assert.ok(rowAt(e, "2027-09").oil > 0);
  assert.ok(rowAt(e, "2027-03").capex > 0);
});

// ---------- the price deck ----------

test("priceAt holds flat beyond the deck unless an extension escalates it", () => {
  const d = [
    { month: "2026-01", wti: 60, hh: 3 },
    { month: "2026-02", wti: 61, hh: 3.1 },
  ];
  assert.equal(priceAt(d, "2030-02").wti, 61);
  const p = priceAt(d, "2027-02", { oilPct: 0.1, gasPct: 0 });
  near(p.wti, 61 * 1.1, 1e-9);
  assert.equal(p.hh, 3.1);
  assert.equal(priceAt(d, "2025-06").wti, 60);
});

// ---------- ruling 69's new tests ----------

test("ruling 69: shut-in months do not shift the fit", () => {
  const truth = { qi: 500, di: 0.8, b: 0.9, dmin: 0.06 };
  const months = monthsFrom("2024-01", 30).map((month, t) => ({
    t,
    month,
    vol: rateAt(truth, t + 0.5) * 30,
    daysOn: 30,
  }));
  const whole = fitStream(months, { dmin: 0.06, anchorMonths: 3 });
  // Six months shut in, on their real axis: the same well, with a gap, must give nearly the same curve.
  const gapped = months.filter((m) => m.t < 10 || m.t >= 16);
  const fit = fitStream(gapped, { dmin: 0.06, anchorMonths: 3 });
  assert.ok(!fit.refused && !whole.refused);
  const q = (s: typeof fit, t: number) =>
    rateAt({ ...s, dmin: s.dmin ?? 0.06 }, t);
  assert.ok(Math.abs(q(fit, 29) - q(whole, 29)) / q(whole, 29) < 0.05);
  // The shift by month position it replaces would read the last point as t = 23 and overstate later rates.
});
test("ruling 69: b >= 1 with Dmin 0 is refused", () => {
  assert.ok(
    arpsProblems({ qi: 100, di: 0.5, b: 1, dmin: 0 }, DEFAULT_KNOBS).length > 0,
  );
  assert.ok(
    arpsProblems({ qi: 100, di: 0.5, b: 1.4, dmin: 0 }, DEFAULT_KNOBS).length >
      0,
  );
  assert.equal(
    arpsProblems({ qi: 100, di: 0.5, b: 0.8, dmin: 0.06 }, DEFAULT_KNOBS)
      .length,
    0,
  );
  assert.throws(() =>
    runCase(
      base({
        forecast: {
          ...arpsFc(100),
          oil: { qi: 100, di: 0.5, b: 1.2, dmin: 0 },
        },
      }),
    ),
  );
});
test("ruling 69: a royalty with a capex row pays nothing", () => {
  const e = runCase(
    base({
      interestType: "royalty",
      wi: 0,
      nri: 0.02,
      capex: [{ month: "2026-11", usd: 1_000_000 }],
    }),
  );
  assert.equal(e.capex, 0);
  assert.equal(e.loe, 0);
  assert.equal(e.aro, 0);
});
test("ruling 69: NGL is taxed at its own rate, and says so when it falls back to oil's", () => {
  const own = row(
    runCase(base({ sevTaxNglPct: 0.01, sevTaxOilPct: 0.1, months: 2 })),
    0,
  );
  const fallback = row(runCase(base({ sevTaxOilPct: 0.1, months: 2 })), 0);
  assert.ok(own.taxes < fallback.taxes);
  const noted = runCase(base({ months: 2 }));
  assert.ok(noted.warnings.some((w) => /NGL at the oil rate/.test(w)));
});
test("ruling 69: lease_end on an ORRI ends revenue, and an ORRI with none warns", () => {
  const orri = (steps: CaseEconInput["ownership"]) =>
    runCase(
      base({
        interestType: "orri",
        wi: 0,
        nri: 0.02,
        ownership: steps,
        months: 60,
      }),
    );
  const ended = orri({
    steps: [
      { trigger: "start", wi: 0, nri: 0.02 },
      { trigger: "lease_end", month: "2027-06", wi: 0, nri: 0 },
    ],
  });
  const after = ended.rows.filter((r) => r.month >= "2027-06");
  assert.ok(after.every((r) => r.grossRev === 0));
  assert.ok(ended.rows.some((r) => r.grossRev > 0));
  assert.ok(!ended.warnings.some((w) => /lease end/i.test(w)));
  const open = orri({ steps: [{ trigger: "start", wi: 0, nri: 0.02 }] });
  assert.ok(open.warnings.some((w) => /lease end/i.test(w)));
});
