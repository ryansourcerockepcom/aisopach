// For banks and for year-end: the borrowing base on a lender's price deck, saved bookings, the reserves
// rollforward from one booking to the next (the engine's reconcile()), and the lookback that sets an old
// booking's forecast against what the wells then made. Nothing here changes a case.
import { reconcile, type Roll, type SavedLine } from "./engine/analysis.ts";
import { addMonths, type CaseEcon, PROVED, pvOf, type ResourceCategory, runCase } from "./engine/engine.ts";
import { zoneReady } from "./zones.ts";
import { type Book, type CaseRun, evaluate, inputFor, newId, type Settings } from "./workbench.ts";

// ---------- borrowing base ----------

export interface BankTerms {
  /** The lender's flat price deck, US dollars per bbl and per MMBtu. */
  wti: number;
  hh: number;
  /** The lender's discount rate, as a fraction (PV9 is 0.09). */
  rate: number;
  /** The share of risked value the lender advances. */
  advance: number;
  /** How much of each category's value the lender counts. */
  risk: Partial<Record<ResourceCategory, number>>;
}
export const DEFAULT_BANK: BankTerms = {
  wti: 60,
  hh: 3,
  rate: 0.09,
  advance: 0.6,
  risk: { PDP: 1, PDNP: 0.5, PUD: 0.25, PROB: 0, POSS: 0 },
};
export const BANK_CATEGORIES: ResourceCategory[] = ["PDP", "PDNP", "PUD", "PROB", "POSS"];

export interface BaseLine {
  category: ResourceCategory;
  cases: number;
  netBoe: number;
  pv: number;
  risk: number;
  riskedPv: number;
}
export interface BorrowingBase {
  lines: BaseLine[];
  pv: number;
  riskedPv: number;
  loanValue: number;
  /** PDP's share of the risked value. */
  pdpShare: number;
  /** Net cash flow in the next twelve months, all counted reserves, risked. */
  ntmCf: number;
  /** Proved reserves' remaining life at today's rate, years (reserves over a year of production). */
  reserveLifeYears: number | null;
  failed: string[];
  byCase: { id: string; name: string; category: ResourceCategory; pv: number; riskedPv: number }[];
}

const fromStart = (e: CaseEcon, start: string) => e.rows.filter((r) => r.month >= start);

/** Every reserves case run again on the lender's deck, discounted at the lender's rate and risked by category. */
export function borrowingBase(book: Book, terms: BankTerms): BorrowingBase {
  // The lender's flat deck replaces every price deck, the book's and each well's.
  const s: Settings = { ...book.settings, wti: terms.wti, hh: terms.hh, costEscPct: 0, deckId: null, priceDecks: [] };
  const start = addMonths(s.asOf, 1);
  const lines = new Map<ResourceCategory, BaseLine>();
  const failed: string[] = [];
  const byCase: BorrowingBase["byCase"] = [];
  let ntm = 0;
  let provedBoe = 0;
  let provedYear = 0;
  // Behind-pipe zones keep their base-case start (zones.ts).
  for (const c of zoneReady(book).book.cases) {
    if (!BANK_CATEGORIES.includes(c.category)) continue;
    let e: CaseEcon;
    try {
      e = runCase(inputFor(c, s));
    } catch {
      failed.push(c.name);
      continue;
    }
    const rows = fromStart(e, start);
    const pv = pvOf(
      rows.map((r) => r.netCf),
      terms.rate,
    );
    const w = terms.risk[c.category] ?? 0;
    const l = lines.get(c.category) ?? { category: c.category, cases: 0, netBoe: 0, pv: 0, risk: w, riskedPv: 0 };
    l.cases++;
    l.netBoe += e.net.boe;
    l.pv += pv;
    l.riskedPv += pv * w;
    lines.set(c.category, l);
    byCase.push({ id: c.id, name: c.name, category: c.category, pv, riskedPv: pv * w });
    ntm += rows.slice(0, 12).reduce((a, r) => a + r.netCf, 0) * w;
    if ((PROVED as string[]).includes(c.category)) {
      provedBoe += e.net.boe;
      provedYear += rows.slice(0, 12).reduce((a, r) => a + r.netOil + r.netGas / 6 + r.netNgl, 0);
    }
  }
  const ordered = BANK_CATEGORIES.flatMap((k) => {
    const l = lines.get(k);
    return l ? [l] : [];
  });
  const pv = ordered.reduce((a, l) => a + l.pv, 0);
  const riskedPv = ordered.reduce((a, l) => a + l.riskedPv, 0);
  return {
    lines: ordered,
    pv,
    riskedPv,
    loanValue: riskedPv * terms.advance,
    pdpShare: riskedPv > 0 ? (lines.get("PDP")?.riskedPv ?? 0) / riskedPv : 0,
    ntmCf: ntm,
    reserveLifeYears: provedYear > 0 ? provedBoe / provedYear : null,
    failed,
    byCase: byCase.sort((a, b) => b.riskedPv - a.riskedPv),
  };
}

// ---------- bookings ----------

/** A booking frozen as it stood: each case's category and net reserves, and its monthly forecast for lookbacks. */
export interface Booking {
  id: string;
  name: string;
  asOf: string;
  created: string;
  mode: "sec" | "prms";
  lines: SavedLine[];
  pv10: Record<string, number>;
  /** Gross oil and gas each case was forecast to make, month by month, for the first 36 months. */
  forecast: Record<string, { month: string; oil: number; gas: number }[]>;
  /** Locked: no renaming or deleting, and a full copy of the book as booked is kept. */
  locked?: { at: string; by: string } | null;
  snapshot?: Book | null;
}

export function makeBooking(book: Book, name: string, created: string, runs?: Map<string, CaseRun>): Booking {
  const r = runs ?? evaluate(book).runs;
  const lines: SavedLine[] = [];
  const pv10: Record<string, number> = {};
  const forecast: Booking["forecast"] = {};
  const start = addMonths(book.settings.asOf, 1);
  for (const c of book.cases) {
    const e = r.get(c.id)?.econ;
    if (!e) continue;
    lines.push({ id: c.id, name: c.name, category: c.category, netOil: e.net.oil, netGas: e.net.gas, nri: c.nri });
    pv10[c.id] = e.pv["10"] ?? 0;
    forecast[c.id] = fromStart(e, start)
      .slice(0, 36)
      .map((x) => ({ month: x.month, oil: x.oil, gas: x.gas }));
  }
  return {
    id: newId(),
    name: name.trim() || `Booking as of ${book.settings.asOf}`,
    asOf: book.settings.asOf,
    created,
    mode: book.settings.mode,
    lines,
    pv10,
    forecast,
  };
}

/** Rollforward from a saved booking to the book as it stands, with each case's production in between. */
export function rollforward(book: Book, from: Booking, runs?: Map<string, CaseRun>): Roll {
  const now = makeBooking(book, "Now", "", runs);
  const byId = new Map(book.cases.map((c) => [c.id, c]));
  const known = new Set(from.lines.map((l) => l.id));
  return reconcile(
    { id: from.id, name: from.name, asOf: from.asOf, lines: from.lines },
    { id: "now", name: `This evaluation (${book.settings.asOf})`, asOf: book.settings.asOf, lines: now.lines },
    {
      productionBetween: (id, first, last) => {
        const h = byId.get(id)?.history ?? [];
        return h
          .filter((m) => m.month >= first && m.month <= last)
          .reduce((a, m) => ({ oil: a.oil + m.oil, gas: a.gas + m.gas }), { oil: 0, gas: 0 });
      },
      caseInfo: (id) => ({ acquiredInPeriod: !known.has(id) && (byId.get(id)?.source ?? "").startsWith("Acquired") }),
    },
  );
}

// ---------- lookback ----------

export interface LookbackWell {
  id: string;
  name: string;
  category: string;
  months: number;
  forecastOil: number;
  actualOil: number;
  forecastGas: number;
  actualGas: number;
  /** Actual over forecast, oil and gas as BOE; 1 is on the money. */
  ratio: number | null;
}
export interface Lookback {
  from: string;
  to: string;
  wells: LookbackWell[];
  forecastBoe: number;
  actualBoe: number;
  ratio: number | null;
  /** Months that had a forecast but no reported production yet. */
  missing: number;
  monthly: { month: string; forecast: number; actual: number | null }[];
}

/** What the booking said each well would make, month by month, against what the history now shows. */
export function lookback(book: Book, b: Booking, boeGas = 6): Lookback {
  const byId = new Map(book.cases.map((c) => [c.id, c]));
  const last = book.settings.asOf;
  const wells: LookbackWell[] = [];
  const monthly = new Map<string, { forecast: number; actual: number; seen: boolean }>();
  let missing = 0;
  for (const [id, fc] of Object.entries(b.forecast)) {
    const c = byId.get(id);
    if (!c) continue;
    const hist = new Map(c.history.map((h) => [h.month, h]));
    const w: LookbackWell = {
      id,
      name: c.name,
      category: b.lines.find((l) => l.id === id)?.category ?? c.category,
      months: 0,
      forecastOil: 0,
      actualOil: 0,
      forecastGas: 0,
      actualGas: 0,
      ratio: null,
    };
    for (const f of fc) {
      if (f.month > last) break;
      if (f.oil <= 0 && f.gas <= 0) continue;
      const h = hist.get(f.month);
      const m = monthly.get(f.month) ?? { forecast: 0, actual: 0, seen: false };
      m.forecast += f.oil + f.gas / boeGas;
      if (!h) {
        missing++;
        monthly.set(f.month, m);
        continue;
      }
      w.months++;
      w.forecastOil += f.oil;
      w.forecastGas += f.gas;
      w.actualOil += h.oil;
      w.actualGas += h.gas;
      m.actual += h.oil + h.gas / boeGas;
      m.seen = true;
      monthly.set(f.month, m);
    }
    if (!w.months) continue;
    const fb = w.forecastOil + w.forecastGas / boeGas;
    w.ratio = fb > 0 ? (w.actualOil + w.actualGas / boeGas) / fb : null;
    wells.push(w);
  }
  const forecastBoe = wells.reduce((a, w) => a + w.forecastOil + w.forecastGas / boeGas, 0);
  const actualBoe = wells.reduce((a, w) => a + w.actualOil + w.actualGas / boeGas, 0);
  return {
    from: b.asOf,
    to: last,
    wells: wells.sort((x, y) => Math.abs(1 - (x.ratio ?? 1)) < Math.abs(1 - (y.ratio ?? 1)) ? 1 : -1),
    forecastBoe,
    actualBoe,
    ratio: forecastBoe > 0 ? actualBoe / forecastBoe : null,
    missing,
    monthly: [...monthly]
      .sort(([a], [z]) => a.localeCompare(z))
      .map(([month, v]) => ({ month, forecast: v.forecast, actual: v.seen ? v.actual : null })),
  };
}

// ---------- the demo's prior-year booking ----------

/**
 * For the demo: the same book as it would have been booked twelve months earlier (history cut there), so the
 * rollforward and lookback have something to show. The real one is whatever the evaluator saved last year.
 */
export function demoPriorBooking(book: Book): Booking {
  const asOf = addMonths(book.settings.asOf, -12);
  const prior: Book = {
    ...book,
    settings: { ...book.settings, asOf },
    cases: book.cases
      .map((c) => ({ ...c, history: c.history.filter((h) => h.month <= asOf) }))
      // A well with under three months of history then had not been booked yet: it arrives as an extension.
      .filter((c) => !(c.category === "PDP" && c.history.length < 3)),
  };
  return makeBooking(prior, `Year-end ${asOf.slice(0, 4)} booking (demo)`, `${asOf}-28`);
}
