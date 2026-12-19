/**
 * Release 5: what a project is worth to the well. Runs the well with and without it (the other included projects
 * stay as they are) and takes the difference month by month: added reserves, added PV, the IRR and payout of the
 * difference. The added volumes are multiplied by the chance of success inside the engine, so the difference is the
 * risked value; the same run at a chance of 1 gives the value if it works.
 */
import { type CaseEcon, irrMonthly, runCase } from "./engine/engine.ts";
import { type BudgetRow, type RankBy, capitalBudget } from "./engine/analysis.ts";
import { resolveWell } from "./qualifiers.ts";
import { type Book, type Settings, type WellCase, forecastFor, inputFor } from "./workbench.ts";
import { addOf, runsInside, type WellProject } from "./wellprojects.ts";

export interface Increment {
  id: string;
  /** Working interest share of the capital, US dollars. */
  netCapex: number;
  /** Added net reserves, BOE (risked). */
  netBoe: number;
  /** Added PV-10, risked and if it works. */
  pv10: number;
  pv10IfWorks: number;
  /** IRR and payout of the difference, if it works. */
  irr: number | null;
  payoutMonths: number | null;
  /** Risked PV-10 per dollar of net capital. */
  pir: number | null;
  /** Months the well's life moves by (an extension past the base economic limit). */
  lifeDelta: number;
  /** The difference, by year: net cash flow (risked). */
  annual: { year: string; netCf: number }[];
  error: string | null;
}

const netByMonth = (e: CaseEcon) => new Map(e.rows.map((r) => [r.month, r.netCf]));

function diff(base: CaseEcon, withP: CaseEcon) {
  const a = netByMonth(base);
  const b = netByMonth(withP);
  const months = [...new Set([...a.keys(), ...b.keys()])].sort();
  return months.map((m) => ({ month: m, cf: (b.get(m) ?? 0) - (a.get(m) ?? 0) }));
}

function payoutOf(flow: { cf: number }[]): number | null {
  let cum = 0;
  let spent = false;
  let i = 0;
  for (const f of flow) {
    i++;
    cum += f.cf;
    if (cum < 0) spent = true;
    if (spent && cum >= 0) return i;
  }
  return null;
}

/** The project's worth to the well (one of `c.projects`, or a draft not yet on the well). */
export function incrementOf(well: WellCase, s: Settings, p: WellProject): Increment {
  const c = resolveWell(well, s.qualifiers);
  const others = (c.projects ?? []).filter((x) => x.id !== p.id && runsInside(x)).map(addOf);
  const blank: Increment = { id: p.id, netCapex: 0, netBoe: 0, pv10: 0, pv10IfWorks: 0, irr: null, payoutMonths: null, pir: null, lifeDelta: 0, annual: [], error: null };
  try {
    const fc = forecastFor(c, s);
    const input = inputFor(c, s, fc);
    const base = runCase({ ...input, adds: others });
    const withP = runCase({ ...input, adds: [...others, addOf(p)] });
    const sure = p.risk >= 1 ? withP : runCase({ ...input, adds: [...others, { ...addOf(p), risk: 1 }] });
    const flow = diff(base, withP);
    const sureFlow = diff(base, sure);
    const netCapex = p.capexUsd * input.wi;
    const pv10 = (withP.pv["10"] ?? 0) - (base.pv["10"] ?? 0);
    const byYear = new Map<string, number>();
    for (const f of flow) byYear.set(f.month.slice(0, 4), (byYear.get(f.month.slice(0, 4)) ?? 0) + f.cf);
    return {
      id: p.id,
      netCapex,
      netBoe: withP.net.boe - base.net.boe,
      pv10,
      pv10IfWorks: (sure.pv["10"] ?? 0) - (base.pv["10"] ?? 0),
      irr: irrMonthly(sureFlow.map((f) => f.cf)),
      payoutMonths: payoutOf(sureFlow),
      pir: netCapex > 0 ? pv10 / netCapex : null,
      lifeDelta: withP.lifeMonths - base.lifeMonths,
      annual: [...byYear].map(([year, netCf]) => ({ year, netCf })),
      error: null,
    };
  } catch (e) {
    return { ...blank, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface ProjectLine {
  wellId: string;
  wellName: string;
  project: WellProject;
  inc: Increment;
}

/** Every project in the book that is not dropped, each valued against its well. */
export function projectLines(book: Book): ProjectLine[] {
  const out: ProjectLine[] = [];
  for (const c of book.cases)
    for (const p of c.projects ?? [])
      if (p.status !== "dropped") out.push({ wellId: c.id, wellName: c.name, project: p, inc: incrementOf(c, book.settings, p) });
  return out;
}

/** Rank the book's projects and fund them in that order until the capital runs out (analysis.ts capitalBudget). */
export function budgetOf(lines: ProjectLine[], constraintUsd: number, rankBy: RankBy) {
  const rows: Omit<BudgetRow, "cumCapex" | "funded" | "marginal">[] = lines
    .filter((l) => !l.inc.error)
    .map((l) => ({
      id: `${l.wellId}/${l.project.id}`,
      name: l.project.name,
      kind: l.project.kind,
      status: l.project.status,
      caseName: l.wellName,
      netCapex: l.inc.netCapex,
      pv10: l.inc.pv10IfWorks,
      riskedPv10: l.inc.pv10,
      irr: l.inc.irr,
      pir: l.inc.pir,
      payoutMonths: l.inc.payoutMonths,
      risk: l.project.risk,
    }));
  return capitalBudget(rows, constraintUsd, rankBy);
}
