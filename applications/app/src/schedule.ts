/**
 * Release 5: the drilling schedule. Rigs drill the undeveloped wells in the order given, each well taking the rig
 * days set, and the next well goes to whichever rig is free first. From spud to first production takes the days
 * set (completion, facilities, tie-in). Applying the schedule sets each well's first production month and moves its
 * capital so the first dollar lands in its spud month, keeping the spacing between its capital lines.
 */
import { addMonths, monthIndex } from "./engine/engine.ts";
import type { Book, WellCase } from "./workbench.ts";

export interface DrillSchedule {
  rigs: number;
  /** YYYY-MM-DD the first rig spuds its first well. */
  firstSpud: string;
  /** Rig days a well, spud to rig release (moving included). */
  daysPerWell: number;
  /** Days from spud to first production. */
  spudToFirstProdDays: number;
  /** Well ids in drilling order; wells left out are not scheduled. */
  order: string[];
  /** Name of the schedule, for reports. */
  name?: string;
}

export interface ScheduledWell {
  wellId: string;
  name: string;
  rig: number;
  spud: string;
  rigRelease: string;
  firstProdDate: string;
  firstProd: string;
  /** The well's first production month now, before applying. */
  current: string | null;
  grossCapex: number;
  netCapex: number;
}

export interface SchedulePlan {
  wells: ScheduledWell[];
  /** Net capital by calendar year, as the schedule would place it. */
  capexByYear: { year: string; gross: number; net: number; wells: number }[];
  lastRelease: string | null;
}

const DAY = 86_400_000;
const parse = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
const fmt = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Wells that can be scheduled: no production history yet. */
export const undrilled = (c: WellCase) => c.history.length === 0;

export function defaultSchedule(book: Book): DrillSchedule {
  const asOf = book.settings.asOf;
  const order = book.cases
    .filter(undrilled)
    .sort((a, b) => (a.startMonth ?? "9999").localeCompare(b.startMonth ?? "9999") || a.name.localeCompare(b.name))
    .map((c) => c.id);
  return { rigs: 1, firstSpud: `${addMonths(asOf, 1)}-01`, daysPerWell: 20, spudToFirstProdDays: 90, order };
}

export function planOf(book: Book, sch: DrillSchedule): SchedulePlan {
  const byId = new Map(book.cases.map((c) => [c.id, c]));
  const rigs = Math.max(1, Math.round(sch.rigs || 1));
  const days = Math.max(1, sch.daysPerWell || 1);
  const start = parse(sch.firstSpud);
  const free = Array.from({ length: rigs }, () => (Number.isFinite(start) ? start : Date.now()));
  const wells: ScheduledWell[] = [];
  for (const id of sch.order) {
    const c = byId.get(id);
    if (!c || !undrilled(c)) continue;
    let rig = 0;
    for (let i = 1; i < rigs; i++) if ((free[i] ?? 0) < (free[rig] ?? 0)) rig = i;
    const spud = free[rig] ?? start;
    const release = spud + days * DAY;
    free[rig] = release;
    const fp = spud + Math.max(0, sch.spudToFirstProdDays) * DAY;
    const gross = c.capex.reduce((a, k) => a + k.usd, 0);
    wells.push({
      wellId: c.id,
      name: c.name,
      rig: rig + 1,
      spud: fmt(spud),
      rigRelease: fmt(release),
      firstProdDate: fmt(fp),
      firstProd: fmt(fp).slice(0, 7),
      current: c.startMonth ?? null,
      grossCapex: gross,
      netCapex: gross * c.wi,
    });
  }
  const years = new Map<string, { gross: number; net: number; wells: number }>();
  for (const w of wells) {
    const c = byId.get(w.wellId)!;
    const shift = shiftOf(c, w.spud.slice(0, 7));
    for (const k of c.capex) {
      const y = addMonths(k.month.slice(0, 7), shift).slice(0, 4);
      const t = years.get(y) ?? { gross: 0, net: 0, wells: 0 };
      t.gross += k.usd;
      t.net += k.usd * c.wi;
      years.set(y, t);
    }
    const y = w.spud.slice(0, 4);
    const t = years.get(y) ?? { gross: 0, net: 0, wells: 0 };
    t.wells += 1;
    years.set(y, t);
  }
  return {
    wells,
    capexByYear: [...years].sort(([a], [b]) => a.localeCompare(b)).map(([year, t]) => ({ year, ...t })),
    lastRelease: wells.length ? wells.map((w) => w.rigRelease).sort().at(-1)! : null,
  };
}

/** Months to move a well's capital so its first line lands in the spud month. */
function shiftOf(c: WellCase, spudMonth: string): number {
  const first = c.capex.map((k) => k.month.slice(0, 7)).filter(Boolean).sort()[0];
  return first ? monthIndex(first, spudMonth) : 0;
}

/** The wells with the schedule's dates: first production month set, capital moved to the spud month. */
export function applySchedule(book: Book, plan: SchedulePlan): WellCase[] {
  const at = new Map(plan.wells.map((w) => [w.wellId, w]));
  return book.cases.map((c) => {
    const w = at.get(c.id);
    if (!w) return c;
    const shift = shiftOf(c, w.spud.slice(0, 7));
    return {
      ...c,
      startMonth: w.firstProd,
      capex: c.capex.map((k) => (k.month ? { ...k, month: addMonths(k.month.slice(0, 7), shift) } : k)),
    };
  });
}
