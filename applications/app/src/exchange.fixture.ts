// A project that uses every input the project workbook carries (exchange.ts): the demo project with segments, curves
// set by hand, ratios, every kind of reversion, investments, dated costs, market terms and prices, well terms, a net
// profits interest, multipliers, a state and a custom tax model, a differential area, two price decks, a lease limit,
// a well project, ID codes and a version the project runs on. The round-trip tests use it; so can a person, to see
// a full workbook (Portfolio > Workbook out on a project built from it).
import { type Book, demoBook, type WellCase, withDefaults } from "./workbench.ts";
import { snapshotVersion } from "./qualifiers.ts";
import { compileUnit, newUnit } from "./units.ts";
import { addZone } from "./zones.ts";
import { childCase } from "./prospects.ts";

/** The demo project with every input the workbook carries switched on somewhere. */
export function richBook(): Book {
  const b = withDefaults(demoBook("2026-11"));
  const s = b.settings;
  s.costEscPct = 0.025;
  s.capexEscPct = 0.03;
  s.escStart = "2027-06";
  s.conventions = { volumes: "calendar", discount: "continuous", discountDate: "2026-12-01" };
  s.pwRates = [0.12, 0.25];
  s.econLimit = { mode: "both", lossUsd: 500, consecutiveMonths: 2, minRateBoePerDay: 1.5, cut: "max", excludeOverhead: true };
  s.streams = { tax: "nri", adVal: "wi", opex: "wi", capex: "wi" };
  s.market = { ...s.market, shrink_pct: 0.06, processing_per_mcf: 0.22, pop_pct: 0.85, ngl_tf_per_bbl: 4.5, sev_tax_ngl_pct: 0.04, ngl_yield_bbl_per_mmcf: 55 };
  s.priceDecks = [
    {
      id: "strip",
      name: "Strip Dec 2026",
      created: "2026-12-01",
      points: [
        { period: "2026-12", wti: 71.1, hh: 3.61 },
        { period: "2027-01", wti: 70.4, hh: 3.95 },
        { period: "2028", wti: 68.25, hh: 3.7 },
        { period: "2029", wti: 67, hh: 3.8 },
      ],
      oilEscPct: 0.02,
      gasEscPct: 0.025,
      capWti: 90,
      capHh: null,
      notes: "Escalated after 2029",
    },
    { id: "flat60", name: "Flat 60", created: "2026-12-01", points: [{ period: "2026", wti: 60, hh: 3 }], oilEscPct: 0, gasEscPct: 0, capWti: null, capHh: null },
  ];
  s.deckId = "strip";
  s.areas = [{ id: "martin", name: "Martin County", match: { county: "Martin", state: "TX" }, market: { oil_diff: -2.4, gathering_per_mcf: 0.5, shrink_pct: 0.08 } }];
  s.taxModels = [
    {
      id: "tx-local",
      name: "Texas with local tax after severance",
      oil: 0.046,
      gas: 0.075,
      local: 0.025,
      localAfterSev: true,
      oilPerBbl: 0.0014375,
      scales: [{ stream: "gas", by: "rate", kind: "tranche", tiers: [{ upTo: 250, rate: 0.02 }, { upTo: null, rate: 0.075 }] }],
      creditPool: 15000,
      note: "Our own model",
    },
  ];
  s.stateTaxes = { NM: { oil: 0.0709, gas: 0.0709 } };
  s.investCats = [
    { name: "Drilling", intangiblePct: 0.75 },
    { name: "Completion", intangiblePct: 0.85 },
  ];
  b.fields = [{ id: "f1", name: "Spraberry Trend", basin: "Midland Basin", state: "TX", notes: "Core" }];
  b.leases = [{ id: "l1", name: "HENSLEY", fieldId: "f1", number: "L-100", limit: { on: true, consecutiveMonths: 4, sharedFixedPerMonth: 2500, aroUsd: 40000 } }];

  const set = (id: string, f: (c: WellCase) => void) => f(b.cases.find((c) => c.id === id)!);
  set("demo-1", (c) => {
    c.field = "Spraberry Trend";
    c.idCodes = { "Property number": "100234", AFE: "A-17" };
    c.reversion = { trigger: "payout", payoutMultiple: 1.5, payoutBasis: "gross", payoutInvest: true, payoutInterest: 0.08, payoutDisc: 0.1, wi: 0.4, nri: 0.3, nriGas: 0.31 };
    c.capex = [
      { month: "2027-03", usd: 450000, category: "Workover", intangiblePct: 0.6, mult: 0.5, inServiceDays: 45, wi: 0.55, note: "Pump change" },
      { month: "2027-09", usd: 120000, category: "Facilities" },
    ];
    c.econ = {
      overheadPerMonth: 1200,
      aroUsd: 85000,
      salvageUsd: 15000,
      loeOilBbl: 1.1,
      loeGasMcf: 0.15,
      costSteps: [
        { from: "2027-06", loeFixed: 7200, waterPerBbl: 1.05 },
        { from: "2029-01", loeVarBoe: 4.6, overheadPerMonth: 1500 },
      ],
      marketSteps: [
        { from: "2027-01", market: { oil_diff: -4.1, shrink_pct: 0.07 } },
        { from: "2028-07", market: { gas_diff: -0.9 } },
      ],
      priceSteps: [{ from: "2027-01", to: "2027-12", oil: 72.5, gas: 3.4 }],
      market: { transport_per_bbl: 2.1, btu_factor: 1.12, ad_val_pct: 0.018 },
      econLimit: { consecutiveMonths: 6, stopMonth: "2045-12", minOilPerDay: 2 },
      streams: { tax: "gross" },
      tax: { enabled: true, federalRate: 0.21, stateRate: 0.03, depletionMethod: "cost", lossCarryforward: false },
      npi: { pct: 0.05, recoverCapex: true, from: "2027-01" },
      multipliers: { case: 1, oil: 0.98, gas: 1.02 },
      capexEscPct: 0.04,
      escStart: "2027-01",
    };
    c.forecast = { oil: "manual", gas: "ratio", water: "ratio", form: "hyperbolic", fitFrom: "2025-01", ratios: { gor: [{ value: 2.6, endValue: 3.4, months: 36 }, { value: 3.4 }], wor: [{ value: 1.8 }], nglYield: [{ value: 60, endValue: 45, months: 48 }, { value: 45 }] } };
    c.oilOverride = { qi: 312.5, di: 0.55, b: 1.05, dmin: 0.065 };
    c.projects = [
      {
        id: "p1",
        name: "Rod lift",
        kind: "artificial_lift",
        status: "selected",
        include: true,
        startMonth: "2027-08",
        monthsToFirstProd: 1,
        capexUsd: 250000,
        risk: 0.8,
        oil: { qi: 25, di: 0.7, b: 0.6, dmin: 0.08 },
        gas: { qi: 30, di: 0.7, b: 0.6, dmin: 0.08 },
        loeDeltaMonth: 300,
        aroDeltaUsd: 5000,
        arrestPct: 0.5,
        note: "Lift change",
      },
    ];
  });
  set("demo-2", (c) => {
    c.forecast = {
      oil: "segments",
      gas: "segments",
      water: "manual",
      segments: {
        oil: {
          shift: 3,
          segments: [
            { kind: "table", rates: [410, 405.5, 398] },
            { kind: "ramp", months: 4, qEnd: 380 },
            { kind: "arps", months: 30, di: 0.6, b: 0.9, dmin: 0.07, form: "hyperbolic", note: "Main decline" },
            { kind: "linear", months: 12, slope: -1.5 },
            { kind: "arps", di: 0.08, b: 0, dmin: 0.08 },
          ],
        },
        gas: {
          endMonths: 400,
          segments: [
            { kind: "sedm", qi: 1500, months: 60, tau: 14, n: 0.45, dmin: 0.07, t0: 2 },
            { kind: "duong", a: 1.1, m: 1.15, dmin: 0.06 },
          ],
        },
      },
      waterManual: { qi: 600, di: 0.3, b: 0.5, dmin: 0.05 },
    };
    c.econ = { deckId: "flat60", taxModelId: "tx-local", areaId: "none", priceSteps: [{ from: "2028-01", ngl: 24 }] };
    c.reversion = { trigger: "month", month: "2030-06", wi: 0.25, nri: 0.19 };
  });
  set("demo-3", (c) => {
    c.econ = { severance: { state: "TX", incentive: "low_producing_oil", until: "2031-12" }, areaId: "martin" };
    c.reversion = { trigger: "irr", irrHurdle: 0.15, wi: 0.3, nri: 0.225, nriNgl: 0.2 };
    c.nriGas = 0.36;
    c.nriNgl = 0.34;
    c.leaseNri = 0.75;
  });
  set("demo-4", (c) => {
    c.reversion = { trigger: "volume", cumBoe: 50000, wi: 0.35, nri: 0.27 };
    c.econ = { severance: { state: "NM" }, multipliers: { case: 2, water: 0.5 } };
  });
  set("demo-7", (c) => {
    c.typeCurveFactor = 0.9;
    c.typeCurveName = "Wolfcamp A P50";
    c.meta = { bookedMonth: "2026-11", developmentMonth: "2027-08", chanceOfDevelopment: 0.95 };
    c.capex = [
      { month: "2027-06", usd: 3_400_000, category: "Drilling" },
      { month: "2027-07", usd: 4_400_000, category: "Completion" },
    ];
  });
  set("demo-14", (c) => {
    c.netAcres = 48;
    c.majorPhase = "oil";
  });
  // Versions: a year-end forecast and cost case on one well, with the project running on it.
  set("demo-5", (c) => {
    const snap = snapshotVersion(c, "Year-end 2026", null);
    c.versions = { "Year-end 2026": { forecast: snap.versions!["Year-end 2026"]!.forecast, costs: snap.versions!["Year-end 2026"]!.costs } };
    const v = c.versions["Year-end 2026"]!;
    v.forecast!.fields = { ...v.forecast!.fields, forecast: { oil: "manual" }, oilOverride: { qi: 700, di: 0.7, b: 1.1, dmin: 0.07 } };
    v.costs!.fields = { ...v.costs!.fields, loeFixed: 9100, capex: [{ month: "2027-02", usd: 200000, category: "Workover" }] };
    v.costs!.econ = { ...v.costs!.econ, overheadPerMonth: 900, econLimit: { consecutiveMonths: 1 } };
  });
  s.qualifiers = { names: ["Year-end 2026"], use: { forecast: ["Year-end 2026"], costs: ["Year-end 2026"] } };

  // Well facts kept beside the economics: report flags, a location in another system, wellbore, daily data, tests,
  // memos and graph notes.
  set("demo-1", (c) => {
    c.report = { grossOutOfTotals: true };
    c.location = { system: "EPSG:32039", x: 1_812_345.5, y: 10_456_789.25, bhX: 1_812_345.5, bhY: 10_449_000, legalSystem: "Texas", legal: "Sec 12, Blk 37, T-1-S, T&P RR Co Survey, A-123", elevationFt: 2810 };
    c.wellbore = { wellNumber: "1H", status: "Producing", spudDate: "2024-03-02", completionDate: "2024-05-20", firstProdDate: "2024-06-01", totalDepthFt: 19250, tvdFt: 8950, elevationFt: 2835, perfTopFt: 9100, perfBottomFt: 19100, stages: 48, proppantLbs: 22_000_000, fluidBbl: 410_000 };
    c.daily = [
      { date: "2026-11-01", oil: 212, gas: 610, water: 380, hours: 24 },
      { date: "2026-11-02", oil: 208.5, gas: 600, water: 377 },
    ];
    c.tests = [{ id: "t1", date: "2026-10-15", oil: 215, gas: 620, water: 390, hours: 24, choke: "32/64", tubingPsi: 180, casingPsi: 420, note: "After pump change" }];
    c.memos = [{ id: "m1", date: "2026-11-20", text: "Rod lift job approved", onReports: true, by: "Messer" }];
    c.graph = { titles: { top: ["{name}", "{field}"], bottom: ["As of {asOf}"] }, notes: [{ month: "2025-06", rate: 400, text: "Frac hit", stream: "oil" }], refs: [{ rate: 50, label: "Limit", stream: "oil" }] };
  });

  // Prospects: a development project, a case started from it, a risk tree, and a child (incremental) case.
  b.devProjects = [{ id: "dp1", name: "2027 program", start: "2027-03-15" }];
  set("demo-9", (c) => {
    c.prospect = { projectId: "dp1", offsetDays: 45 };
  });
  set("demo-13", (c) => {
    c.riskTree = { id: "root", name: "Prospect", combine: "all", children: [{ id: "src", name: "Source", p: 0.8 }, { id: "trap", name: "Trap and seal", combine: "any", children: [{ id: "t1", name: "Structural", p: 0.5 }, { id: "t2", name: "Stratigraphic", p: 0.3 }] }] };
  });
  const parent = b.cases.find((c) => c.id === "demo-10")!;
  b.cases.push({ ...childCase(parent, ["forecast", "info"], "BLAKE 4H refrac"), id: "child-1", parent: { id: "demo-10", linked: ["forecast", "info"] } });

  // A behind-pipe zone under BLAKE 2H.
  const zoned = addZone(b, b.cases.find((c) => c.id === "demo-6")!, undefined, { recompleteUsd: 350_000, delayMonths: 2 });
  b.cases = zoned.book.cases.map((c) => (c.id === zoned.zone.id ? { ...c, id: "zone-1" } : c));

  // A Canadian well with Crown royalty inputs, and the Canadian settings.
  b.cases.push({ ...structuredClone(b.cases.find((c) => c.id === "demo-8")!), id: "ab-1", name: "AB 14-22 Montney", state: "AB", country: "CA", canada: { province: "AB", crownShare: 1, productType: "Tight oil", tvdM: 2450, tllM: 2100, proppantT: 3200, priorRevenueCad: null } });
  s.canada = { cadPerUsd: 1.38, federalTaxPct: 0.15, provincialTaxPct: { AB: 0.08, BC: 0.12, SK: 0.12, other: 0.11 }, openingPools: { cee: 1_000_000, cde: 2_500_000, cogpe: 0, ucc41: 400_000 } };

  // Group cases: a GEL unit, an income tax group, an aggregate and a waterflood unit, compiled.
  const gel = { ...newUnit(b, "gel", ["demo-3", "demo-4"], "TATUM GEL"), id: "g-gel" };
  gel.unit = { ...gel.unit!, sharedFixedPerMonth: 3000, aroUsd: 60000, consecutiveMonths: 4 };
  const tax = { ...newUnit(b, "incomeTax", ["demo-1", "demo-2"], "HENSLEY tax group"), id: "g-tax" };
  tax.unit = { ...tax.unit!, tax: { federalRate: 0.21, stateRate: 0.02 } };
  const agg = { ...newUnit(b, "aggregate", ["demo-5", "demo-6"], "BLAKE aggregate"), id: "g-agg" };
  agg.unit = { ...agg.unit!, replaceMembers: false };
  const wf = { ...newUnit(b, "waterflood", ["demo-14", "demo-15"], "SMITH flood"), id: "g-wf" };
  b.cases.push(gel, tax, agg, wf);
  for (const id of ["g-gel", "g-tax", "g-agg", "g-wf"]) {
    const i = b.cases.findIndex((c) => c.id === id);
    b.cases[i] = { ...b.cases[i]!, ...compileUnit(b, b.cases[i]!) };
  }

  // Scenarios, the type curve library and the drilling schedule.
  b.scenarios = [
    { id: "low", name: "Low case", deckId: "flat60", maxLifeMonths: 240, caseIds: ["demo-1", "demo-2", "demo-7"], hurdles: { minIrr: 0.1, maxPayoutYears: 5 } },
    { id: "ye", name: "Year-end", asOf: "2026-12", discount: "endMonth", discountDate: "2026-12-31", deckId: "", qualifiers: { names: ["Year-end 2026"], use: { forecast: ["Year-end 2026"] } }, linkCases: "low", notes: "Flat prices" },
  ];
  b.scenarioId = "ye";
  s.hurdles = { minIrr: 0.12, minPv10: 50000 };
  s.idCodes = ["Property number", "AFE"];
  s.reservoirs = ["Wolfcamp A", "Lower Spraberry"];
  s.subcategories = ["Infill", "Step-out"];
  b.typeCurves = [
    {
      id: "wca",
      name: "Wolfcamp A 10k",
      created: "2026-11-30T00:00:00.000Z",
      wells: ["demo-1", "demo-3"],
      lateralFt: 10000,
      source: "analogs",
      notes: "Midland Basin",
      p10: { oil: { qi: 900, di: 0.8, b: 1.1, dmin: 0.07 }, gas: { qi: 2800, di: 0.75, b: 1.1, dmin: 0.07 } },
      p50: { oil: { qi: 700, di: 0.85, b: 1.1, dmin: 0.07, form: "hyperbolic" }, gas: { qi: 2200, di: 0.8, b: 1.1, dmin: 0.07 } },
      p90: { oil: { qi: 500, di: 0.9, b: 1, dmin: 0.07 }, gas: { qi: 1600, di: 0.85, b: 1, dmin: 0.07 } },
    },
  ];
  b.schedule = { name: "2027 plan", rigs: 1, firstSpud: "2027-02-01", daysPerWell: 20, spudToFirstProdDays: 90, order: ["demo-7", "demo-9"] };
  return withDefaults(b);
}

