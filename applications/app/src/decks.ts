// Price decks: named price cases kept with the book (a flat case, an escalated case, a futures strip, an
// annual consultant deck, the lender's deck), one of them active for the whole book, any well able to use
// another, and the book's value compared across every deck. The engine reads a monthly deck; this module
// turns a deck's points (by year or by month) into that, escalating past the last point at the deck's rates
// with optional caps. Under the SEC the book keeps its flat twelve-month average prices, as the rules require.
import { addMonths, FORECAST_HORIZON_MONTHS, type PricePoint } from "./engine/engine.ts";
import { newId, runOne, type Settings, type WellCase } from "./workbench.ts";

export interface DeckPoint {
  /** "YYYY" for an annual price or "YYYY-MM" for a monthly one. */
  period: string;
  wti: number;
  hh: number;
}

export interface PriceDeck {
  id: string;
  name: string;
  created: string;
  points: DeckPoint[];
  /** Escalation a year after the last point (0.02 = 2%). */
  oilEscPct: number;
  gasEscPct: number;
  /** Escalation stops at these prices; null for no cap. */
  capWti: number | null;
  capHh: number | null;
  notes?: string;
}

/** Whether the book's active deck applies: the SEC requires flat average prices. */
export const decksApply = (s: Settings) => s.mode !== "sec";

const pointFor = (points: DeckPoint[], month: string): DeckPoint | null =>
  points.find((p) => p.period === month) ?? points.find((p) => p.period === month.slice(0, 4)) ?? null;

/** The deck month by month from `start`, for the engine. */
export function deckPoints(deck: PriceDeck, start: string, months = FORECAST_HORIZON_MONTHS): PricePoint[] {
  const pts = [...deck.points].filter((p) => /^\d{4}(-\d{2})?$/.test(p.period)).sort((a, b) => a.period.localeCompare(b.period));
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) throw new Error(`The deck "${deck.name}" has no prices.`);
  // The last point's own month: December of an annual year, or that month.
  const lastMonth = last.period.length === 4 ? `${last.period}-12` : last.period;
  const out: PricePoint[] = [];
  let prev: DeckPoint = first;
  for (let i = 0; i < months; i++) {
    const month = addMonths(start, i);
    const p = pointFor(pts, month);
    if (p) {
      prev = p;
      out.push({ month, wti: p.wti, hh: p.hh });
      continue;
    }
    if (month > lastMonth) {
      const yrs = monthsBetween(lastMonth, month) / 12;
      const wti = last.wti * (1 + deck.oilEscPct) ** yrs;
      const hh = last.hh * (1 + deck.gasEscPct) ** yrs;
      out.push({
        month,
        wti: deck.capWti != null ? Math.min(wti, Math.max(deck.capWti, last.wti)) : wti,
        hh: deck.capHh != null ? Math.min(hh, Math.max(deck.capHh, last.hh)) : hh,
      });
      continue;
    }
    // A month before the first point, or a gap in a monthly strip: carry the nearest earlier price.
    out.push({ month, wti: prev.wti, hh: prev.hh });
  }
  return out;
}

const monthsBetween = (a: string, b: string) => {
  const [ay, am] = a.split("-").map(Number) as [number, number];
  const [by, bm] = b.split("-").map(Number) as [number, number];
  return (by - ay) * 12 + (bm - am);
};

/** The deck a well runs on: its own choice, else the book's active deck, else null for the flat prices. */
export function deckFor(c: Pick<WellCase, "econ"> | null, s: Settings): PriceDeck | null {
  if (!decksApply(s)) return null;
  const id = c?.econ?.deckId ?? s.deckId;
  if (!id) return null;
  return s.priceDecks?.find((d) => d.id === id) ?? null;
}

/** Average prices by calendar year for the first `years` years, for reports. */
export function deckYears(deck: PriceDeck, asOf: string, years = 10): { year: string; wti: number; hh: number }[] {
  const by = new Map<string, { wti: number; hh: number; n: number }>();
  for (const p of deckPoints(deck, addMonths(asOf, 1), years * 12)) {
    const y = p.month.slice(0, 4);
    const a = by.get(y) ?? { wti: 0, hh: 0, n: 0 };
    by.set(y, { wti: a.wti + p.wti, hh: a.hh + p.hh, n: a.n + 1 });
  }
  return [...by].map(([year, a]) => ({ year, wti: a.wti / a.n, hh: a.hh / a.n }));
}

// ---------- making decks ----------

export function flatDeckOf(name: string, wti: number, hh: number, created: string): PriceDeck {
  return { id: newId(), name, created, points: [{ period: created.slice(0, 4), wti, hh }], oilEscPct: 0, gasEscPct: 0, capWti: null, capHh: null };
}

/** Today's flat prices escalated each year, as many consultants' base decks are. */
export function escalatedDeck(name: string, wti: number, hh: number, escPct: number, startYear: number, years: number, created: string, cap?: { wti: number; hh: number }): PriceDeck {
  const points = Array.from({ length: years }, (_, i) => ({
    period: String(startYear + i),
    wti: Math.min(wti * (1 + escPct) ** i, cap?.wti ?? Number.POSITIVE_INFINITY),
    hh: Math.min(hh * (1 + escPct) ** i, cap?.hh ?? Number.POSITIVE_INFINITY),
  }));
  return { id: newId(), name, created, points, oilEscPct: escPct, gasEscPct: escPct, capWti: cap?.wti ?? null, capHh: cap?.hh ?? null };
}

export interface ParsedDeck {
  points: DeckPoint[];
  problems: string[];
}

/**
 * Prices pasted from a spreadsheet or a futures strip: one row per year or month, "period, oil, gas" in any
 * separator (comma, tab, spaces or semicolons). Month names ("Jan 2027", "Jan-27") and dates are understood.
 * A header row is skipped.
 */
export function parseDeck(text: string): ParsedDeck {
  const points: DeckPoint[] = [];
  const problems: string[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  lines.forEach((line, i) => {
    const cells = line.split(/[\t,;]+|\s{2,}/).map((c) => c.trim()).filter(Boolean);
    const parts = cells.length >= 3 ? cells : line.split(/\s+/);
    // A period may be two words ("Jan 2027"): join them when the line has four cells.
    const [p0, ...rest] = parts.length >= 4 && /^[a-z]{3}/i.test(parts[0] ?? "") && /^\d{2,4}$/.test(parts[1] ?? "")
      ? [`${parts[0]} ${parts[1]}`, ...parts.slice(2)]
      : parts;
    const period = periodOf(p0 ?? "");
    const wti = Number((rest[0] ?? "").replace(/[$,]/g, ""));
    const hh = Number((rest[1] ?? "").replace(/[$,]/g, ""));
    if (!period || !Number.isFinite(wti) || !Number.isFinite(hh) || rest.length < 2) {
      if (i > 0 || period) problems.push(`Line ${i + 1} not read: "${line}"`);
      return;
    }
    points.push({ period, wti, hh });
  });
  const seen = new Set<string>();
  for (const p of points) {
    if (seen.has(p.period)) problems.push(`${p.period} appears twice; the first is used.`);
    seen.add(p.period);
  }
  return { points: points.filter((p, i) => points.findIndex((q) => q.period === p.period) === i), problems };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function periodOf(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  let m = /^(\d{4})$/.exec(s);
  if (m) return m[1] ?? null;
  m = /^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?$/.exec(s);
  if (m) return `${m[1]}-${String(Number(m[2])).padStart(2, "0")}`;
  m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${String(Number(m[1])).padStart(2, "0")}`;
  m = /^(\d{1,2})[-/](\d{4})$/.exec(s);
  if (m) return `${m[2]}-${String(Number(m[1])).padStart(2, "0")}`;
  m = /^([a-z]{3})[a-z]*[\s\-/']*(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const k = MONTHS.indexOf(m[1] ?? "");
    if (k < 0) return null;
    const y = (m[2] ?? "").length === 2 ? `20${m[2]}` : m[2];
    return `${y}-${String(k + 1).padStart(2, "0")}`;
  }
  return null;
}

// ---------- comparing decks ----------

export interface DeckCompareRow {
  id: string | null;
  name: string;
  pv10: number;
  netBoe: number;
  netCf: number;
  wells: number;
  /** Average WTI and Henry Hub over the first five years. */
  wti5: number;
  hh5: number;
}

/** The chosen wells valued on every deck and on the flat prices, all else equal. */
export function compareDecks(cases: WellCase[], s: Settings, boeGas = 6): DeckCompareRow[] {
  const start = addMonths(s.asOf, 1);
  const rows: DeckCompareRow[] = [];
  const cases5 = (deck: PricePoint[]) => {
    const five = deck.slice(0, 60);
    return { wti5: five.reduce((a, p) => a + p.wti, 0) / five.length, hh5: five.reduce((a, p) => a + p.hh, 0) / five.length };
  };
  const run = (id: string | null, name: string, deck: PricePoint[]) => {
    let pv10 = 0;
    let netBoe = 0;
    let netCf = 0;
    let wells = 0;
    // Every well on this deck, whatever deck it would normally use.
    const flat: Settings = { ...s, deckId: null, priceDecks: [] };
    for (const c of cases) {
      const e = runOne({ ...c, econ: { ...(c.econ ?? {}), deckId: null } }, flat, { deck }).econ;
      if (!e) continue;
      pv10 += e.pv["10"] ?? 0;
      netBoe += e.net.oil + e.net.gas / boeGas + e.net.ngl;
      netCf += e.netCf;
      wells++;
    }
    rows.push({ id, name, pv10, netBoe, netCf, wells, ...cases5(deck) });
  };
  run(null, `Flat prices in Settings ($${s.wti.toFixed(2)} / $${s.hh.toFixed(2)})`, Array.from({ length: FORECAST_HORIZON_MONTHS }, (_, i) => ({ month: addMonths(start, i), wti: s.wti, hh: s.hh })));
  for (const d of s.priceDecks ?? []) {
    try {
      run(d.id, d.name, deckPoints(d, start));
    } catch {
      // A deck with no prices is listed on the Price decks screen with its problem.
    }
  }
  return rows;
}
