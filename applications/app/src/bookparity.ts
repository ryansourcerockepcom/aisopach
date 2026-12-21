// The projects and figures that hold the Rust runner (services/lambdas/book, what bots and the API run) to the app.
// Used by services/lambdas/book/fixtures/gen_parity.ts, which writes them, and bookparity.test.ts, which says when
// they are out of date. Not part of the app itself.
import { STATE_SEVERANCE } from "./engine/severance.ts";
import type { CaseEcon } from "./engine/engine.ts";
import { richBook } from "./exchange.fixture.ts";
import { bookCases, runScenarios, runTornado } from "./operators.ts";
import { activeScenario, scenarioBook } from "./scenarios.ts";
import { type Book, demoBook, evaluate, outOfTotals, withDefaults } from "./workbench.ts";

const econOf = (e: CaseEcon) => ({
  rows: e.rows.length,
  lifeMonths: e.lifeMonths,
  firstMonth: e.firstMonth,
  lastMonth: e.lastMonth,
  gross: e.gross,
  net: e.net,
  revenue: e.revenue,
  taxes: e.taxes,
  loe: e.loe,
  capex: e.capex,
  aro: e.aro,
  salvage: e.salvage,
  netCf: e.netCf,
  incomeTax: e.incomeTax,
  pv: e.pv,
  atPv: e.atPv,
  payoutMonths: e.payoutMonths,
  irr: e.irr,
  limitReason: e.limitReason,
  reversionMonth: e.reversionMonth,
  warnings: e.warnings,
});

function figures(saved: Book) {
  const b = scenarioBook(saved, activeScenario(saved), false);
  const ev = evaluate(b);
  const { cases } = bookCases(b, "2P");
  return {
    runs: Object.fromEntries(b.cases.map((c) => [c.id, { error: ev.runs.get(c.id)?.error ?? null, econ: ev.runs.get(c.id)?.econ ? econOf(ev.runs.get(c.id)!.econ!) : null }])),
    leftOut: [...outOfTotals(b, ev.runs)].sort(),
    dashboard: { kpis: ev.dashboard.kpis, sections: ev.dashboard.report.sections, findings: ev.dashboard.report.findings, excluded: ev.dashboard.report.excluded, annual: ev.dashboard.annual },
    scenarios: runScenarios(cases).map(({ what: _w, ...r }) => r),
    tornado: runTornado(cases),
  };
}

const change = (b: Book, f: (b: Book) => void): Book => {
  const c = structuredClone(b);
  f(c);
  return c;
};

/** Times and random ids in a project's compiled groups would change the file every time it is written. */
const steady = (b: Book): Book =>
  change(b, (x) => {
    for (const c of x.cases) if (c.unit?.compiled) c.unit.compiled = { at: "2026-12-21T00:00:00.000Z", sig: "" };
    const ids = new Map<string, string>();
    for (const [k, list] of [["f", x.fields ?? []], ["l", x.leases ?? []]] as const) list.forEach((o, i) => ids.set(o.id, `${k}${i}`));
    for (const o of [...(x.fields ?? []), ...(x.leases ?? [])]) o.id = ids.get(o.id)!;
    for (const l of x.leases ?? []) if (l.fieldId) l.fieldId = ids.get(l.fieldId) ?? null;
    for (const c of x.cases) {
      if (c.leaseId) c.leaseId = ids.get(c.leaseId) ?? null;
      if (c.fieldId) c.fieldId = ids.get(c.fieldId) ?? null;
    }
  });

export function books(): Record<string, Book> {
  const demo = steady(withDefaults(demoBook("2026-11")));
  const rich = steady(richBook());
  return {
    demo,
    demo_sec: change(demo, (b) => {
      b.settings = { ...b.settings, mode: "sec", secPrices: true, wti: 66.41, hh: 3.28 };
    }),
    rich,
    rich_project_settings: change(rich, (b) => {
      b.scenarioId = null;
    }),
    // A lease clause, an override that ends, a well with nothing in it, and a deck that has no prices.
    edges: change(demo, (b) => {
      const at = (i: number) => b.cases[i]!;
      Object.assign(at(0), { interest: "royalty", deductions: "free", nri: 0.03 });
      Object.assign(at(1), { interest: "orri", leaseEnd: "2029-05", nri: 0.02 });
      Object.assign(at(2), { history: [], typeCurve: null });
      b.settings.priceDecks = [{ id: "bare", name: "Bare", created: "2026-12-01", points: [], oilEscPct: 0, gasEscPct: 0, capWti: null, capHh: null }];
      at(3).econ = { deckId: "bare" };
      at(4).leaseEnd = "2028-02";
      at(5).forecast = { fitFrom: "2026-02" };
    }),
  };
}

/** The files, by name, as they should be on disk. */
export function fixtures(): Record<string, string> {
  const out = Object.fromEntries(Object.entries(books()).map(([k, book]) => [k, { book, want: figures(book) }]));
  return { "parity.json": `${JSON.stringify(out)}\n`, "state_severance.json": `${JSON.stringify(STATE_SEVERANCE)}\n` };
}
