// Behind-pipe zones: reserves in another zone of a well that is already producing, waiting to be opened when
// the zone now producing is done. Each zone is its own case (booked PDNP by default, so it books apart from the
// producing zone's PDP) linked to the zone above it. It starts the month after the zone above reaches its
// economic limit, plus a delay for the recompletion, or on a date; the recompletion's cost is charged in the
// month the zone above stops. The well is plugged once, after its last zone: the plugging cost moves down to it.
//
// Every engine run goes through zoneReady(book), which works out each zone's start from the run of the zone
// above, so the dashboard, reports, scenarios, risk and the borrowing base all see the same sequence. Zone starts
// follow the base case; a scenario that shortens the zone above keeps the base-case start (noted on screen).
import { addMonths, type ArpsParams, type CaseEcon, type ResourceCategory } from "./engine/engine.ts";
import { type Book, type CaseRun, newId, runOne, type WellCase } from "./workbench.ts";

export interface Zone {
  /** The case of the zone above: the producing zone, or the previous behind-pipe zone. */
  parentId: string;
  /** Start when the zone above reaches its limit, or on a date. */
  start: "after" | "date";
  /** For a date start, YYYY-MM. */
  month?: string | null;
  /** Months from the zone above stopping to first production from this zone. */
  delayMonths: number;
  /** Recompletion cost, 8/8 US dollars, spent the month the zone above stops (or two months before a date start). */
  recompleteUsd: number;
}

/** The zones below a case, in order (the zone right below first). */
export function zonesBelow(book: Pick<Book, "cases">, id: string): WellCase[] {
  const out: WellCase[] = [];
  let at = id;
  const seen = new Set<string>([id]);
  for (;;) {
    const next = book.cases.find((c) => c.zone?.parentId === at);
    if (!next || seen.has(next.id)) return out;
    out.push(next);
    seen.add(next.id);
    at = next.id;
  }
}

/** The producing well a zone belongs to (the top of its chain). */
export function wellOf(book: Pick<Book, "cases">, c: WellCase): WellCase {
  let cur = c;
  const seen = new Set<string>();
  while (cur.zone && !seen.has(cur.id)) {
    seen.add(cur.id);
    const p = book.cases.find((x) => x.id === cur.zone?.parentId);
    if (!p) return cur;
    cur = p;
  }
  return cur;
}

export interface ZoneOptions {
  name?: string;
  category?: ResourceCategory;
  oil?: ArpsParams;
  gas?: ArpsParams;
  recompleteUsd?: number;
  delayMonths?: number;
}

/**
 * A new behind-pipe zone under the last zone of `well`: same interests, costs and location; its own decline
 * (by default half the producing zone's fitted initial rate, so there is something sensible to edit), booked PDNP.
 */
export function addZone(book: Book, well: WellCase, runs?: Map<string, CaseRun>, opts: ZoneOptions = {}): { book: Book; zone: WellCase } {
  const top = wellOf(book, well);
  const chain = [top, ...zonesBelow(book, top.id)];
  const above = chain[chain.length - 1] ?? top;
  const fc = runs?.get(top.id)?.forecast;
  const fitted = (k: "oil" | "gas"): ArpsParams | null => {
    const m = fc?.[k];
    return m && "qi" in m && m.qi > 0 ? m : null;
  };
  const guess = (k: "oil" | "gas", dflt: number): ArpsParams => {
    const p = fitted(k);
    const peak = Math.max(0, ...top.history.map((h) => (k === "oil" ? h.oil : h.gas) / 30.4375));
    const qi = p ? p.qi * 0.5 : peak > 0 ? peak * 0.5 : dflt;
    return { qi: Math.round(qi), di: 0.6, b: 1, dmin: 0.08 };
  };
  const n = chain.length;
  const zone: WellCase = {
    ...structuredClone(top),
    id: newId(),
    name: opts.name ?? `${top.name} zone ${n + 1}`,
    category: opts.category ?? "PDNP",
    history: [],
    oilOverride: null,
    gasOverride: null,
    forecast: null,
    typeCurve: { oil: opts.oil ?? guess("oil", 50), gas: opts.gas ?? guess("gas", 150) },
    typeCurveName: "Behind-pipe zone decline",
    typeCurveFactor: null,
    reversion: null,
    capex: [],
    startMonth: null,
    // The plugging cost of the well moves to its last zone (zoneReady takes it off the zones above).
    econ: { ...(top.econ ?? {}) },
    zone: {
      parentId: above.id,
      start: "after",
      month: null,
      delayMonths: opts.delayMonths ?? 1,
      recompleteUsd: opts.recompleteUsd ?? 250_000,
    },
    meta: {},
    source: `Behind pipe in ${top.name}`,
  };
  return { book: { ...book, cases: [...book.cases, zone] }, zone };
}

/** Removes a zone; a zone below it moves up to the zone above. */
export function removeZone(book: Book, id: string): Book {
  const z = book.cases.find((c) => c.id === id);
  const parent = z?.zone?.parentId;
  return {
    ...book,
    cases: book.cases
      .filter((c) => c.id !== id)
      .map((c) => (c.zone?.parentId === id && parent ? { ...c, zone: { ...c.zone, parentId: parent } } : c)),
  };
}

export interface ZoneStart {
  /** First production month, or null when the zone above never stops within the forecast. */
  start: string | null;
  /** The month the recompletion is paid. */
  spend: string | null;
  why: string;
}

/** When a zone starts, from the run of the zone above. */
export function zoneStart(z: Zone, above: CaseEcon | null | undefined, asOf: string): ZoneStart {
  if (z.start === "date" && z.month) {
    return { start: z.month, spend: addMonths(z.month, -Math.max(0, z.delayMonths)), why: `on ${z.month}` };
  }
  if (!above) return { start: null, spend: null, why: "the zone above could not be run" };
  const last = above.lastMonth;
  // A zone above that reaches the end of the forecast horizon never makes room.
  const horizonEnd = addMonths(asOf, 600);
  if (!last || !above.economicLimitHit || last >= horizonEnd) return { start: null, spend: null, why: "the zone above never reaches its limit" };
  const stop = addMonths(last, 1);
  return { start: addMonths(stop, Math.max(0, z.delayMonths)), spend: stop, why: `after the zone above stops (${last})` };
}

interface Ready {
  book: Book;
  runs: Map<string, CaseRun>;
  starts: Map<string, ZoneStart>;
}
const cache = new WeakMap<Book, Ready>();

/**
 * The book with every zone's start, recompletion cost and plugging settled from the base-case runs, and those
 * runs. Cached per book, so every screen that asks gets the same answer for free.
 */
export function zoneReady(book: Book): Ready {
  const hit = cache.get(book);
  if (hit) return hit;
  const s = book.settings;
  const byId = new Map(book.cases.map((c) => [c.id, c]));
  const hasBelow = new Set(book.cases.flatMap((c) => (c.zone && byId.has(c.zone.parentId) ? [c.zone.parentId] : [])));
  const patched = new Map<string, WellCase>();
  const runs = new Map<string, CaseRun>();
  const starts = new Map<string, ZoneStart>();
  const visiting = new Set<string>();
  const settle = (c: WellCase): WellCase => {
    const done = patched.get(c.id);
    if (done) return done;
    let out = c;
    // Plugged once, after the last zone: zones with a zone below carry no plugging or salvage.
    if (hasBelow.has(c.id)) out = { ...out, econ: { ...(out.econ ?? {}), aroUsd: 0, salvageUsd: 0 } };
    const parent = c.zone ? byId.get(c.zone.parentId) : undefined;
    if (c.zone && parent && !visiting.has(c.id)) {
      visiting.add(c.id);
      const above = settle(parent);
      const st = zoneStart(c.zone, runs.get(above.id)?.econ, s.asOf);
      starts.set(c.id, st);
      out = {
        ...out,
        // No start within the forecast: the zone waits past the horizon and books nothing.
        startMonth: st.start ?? addMonths(s.asOf, 601),
        capex: [
          ...out.capex,
          ...(st.spend && c.zone.recompleteUsd > 0 ? [{ month: st.spend, usd: c.zone.recompleteUsd, note: "Recompletion" }] : []),
        ],
      };
      visiting.delete(c.id);
    }
    patched.set(c.id, out);
    runs.set(c.id, runOne(out, s));
    return out;
  };
  for (const c of book.cases) settle(c);
  const ready: Ready = { book: { ...book, cases: book.cases.map((c) => patched.get(c.id) ?? c) }, runs, starts };
  cache.set(book, ready);
  return ready;
}
