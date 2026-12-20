// A case's other forms, as PHDWin has them: ID codes, dated memos, daily production, production tests and the
// wellbore. Pure helpers; the forms are in screens/CaseForms.tsx.
import type { Settings, WellCase } from "./workbench.ts";

export interface Memo {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  text: string;
  /** Print this note on reports. */
  onReports?: boolean;
  by?: string;
}
export interface DailyProd {
  /** YYYY-MM-DD. */
  date: string;
  oil: number;
  gas: number;
  water: number;
  hours?: number | null;
}
export interface ProdTest {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  /** Rates over the test, per day. */
  oil: number;
  gas: number;
  water: number;
  hours?: number | null;
  choke?: string | null;
  tubingPsi?: number | null;
  casingPsi?: number | null;
  note?: string;
}
export const WELL_STATUSES = ["Producing", "Shut in", "Temporarily abandoned", "Plugged", "Drilling", "Permitted", "Injecting", "Disposal", "Location"] as const;
export interface Wellbore {
  wellNumber?: string;
  status?: (typeof WELL_STATUSES)[number] | string;
  spudDate?: string | null;
  completionDate?: string | null;
  firstProdDate?: string | null;
  totalDepthFt?: number | null;
  tvdFt?: number | null;
  elevationFt?: number | null;
  perfTopFt?: number | null;
  perfBottomFt?: number | null;
  stages?: number | null;
  proppantLbs?: number | null;
  fluidBbl?: number | null;
}

export const DEFAULT_ID_CODES = ["Property number", "Cost center", "Lease number", "AFE number", "State ID", "Operator well ID"];
export const idCodesOf = (s: Settings) => (s.idCodes?.length ? s.idCodes : DEFAULT_ID_CODES);
/** ID codes a well holds that the project no longer lists (shown so nothing is lost). */
export const unassignedCodes = (c: WellCase, s: Settings) => Object.keys(c.idCodes ?? {}).filter((k) => !idCodesOf(s).includes(k) && c.idCodes?.[k]);

export const memoId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const memosNewestFirst = (c: WellCase) => [...(c.memos ?? [])].sort((a, b) => b.date.localeCompare(a.date));
/** Notes to print on reports: the marked memos, oldest first, as "date: text". */
export const reportNotes = (c: WellCase) =>
  (c.memos ?? [])
    .filter((m) => m.onReports && m.text.trim())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((m) => `${m.date}: ${m.text.trim()}`);

const num = (s: string | undefined) => {
  if (s == null) return Number.NaN;
  const t = s.replace(/[,$\s]/g, "");
  return t === "" ? Number.NaN : Number(t);
};
/** A date typed or pasted as 2026-03-04, 3/4/2026 or 04-Mar-2026, as YYYY-MM-DD; null when unreadable. */
export function readDate(s: string): string | null {
  const t = s.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(t);
  if (m) {
    const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
    return `${y}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
  }
  const d = Date.parse(t);
  return Number.isFinite(d) && /[a-z]/i.test(t) ? new Date(d).toISOString().slice(0, 10) : null;
}

/** Rows pasted from Excel (tab or comma separated): date, oil, gas, water[, hours]. A header row is skipped. */
export function parseDaily(text: string): DailyProd[] {
  const out: DailyProd[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(/\t|,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((x) => x.replace(/^"|"$/g, "").trim());
    const date = readDate(cells[0] ?? "");
    if (!date) continue;
    const [o, g, w, h] = [num(cells[1]), num(cells[2]), num(cells[3]), num(cells[4])];
    out.push({ date, oil: Number.isFinite(o) ? o : 0, gas: Number.isFinite(g) ? g : 0, water: Number.isFinite(w) ? w : 0, ...(Number.isFinite(h) ? { hours: h } : {}) });
  }
  return out;
}
/** Merge daily rows into a well's: a pasted day replaces the same day. Sorted by date. */
export function mergeDaily(old: DailyProd[], add: DailyProd[]): DailyProd[] {
  const m = new Map(old.map((d) => [d.date, d]));
  for (const d of add) m.set(d.date, d);
  return [...m.values()].sort((a, b) => a.date.localeCompare(b.date));
}
/** Daily rows summed to months (volumes), with days on: what the monthly history would hold. */
export function dailyToMonthly(d: DailyProd[]): { month: string; oil: number; gas: number; water: number; days: number }[] {
  const m = new Map<string, { month: string; oil: number; gas: number; water: number; days: number }>();
  for (const x of d) {
    const k = x.date.slice(0, 7);
    const a = m.get(k) ?? { month: k, oil: 0, gas: 0, water: 0, days: 0 };
    a.oil += x.oil;
    a.gas += x.gas;
    a.water += x.water;
    if (x.oil > 0 || x.gas > 0) a.days += 1;
    m.set(k, a);
  }
  return [...m.values()].sort((a, b) => a.month.localeCompare(b.month));
}
/** Gas-oil ratio (scf/bbl) and water cut of a test: PHDWin's formula products. */
export const testGor = (t: ProdTest) => (t.oil > 0 ? (t.gas * 1000) / t.oil : null);
export const testWaterCut = (t: ProdTest) => (t.oil + t.water > 0 ? t.water / (t.oil + t.water) : null);

/** What a well's graph carries besides its curves (PHDWin's Graph Properties): title lines above and below, notes
 * pinned to a month and rate, and horizontal reference lines. Rates per day (bbl, mcf). */
export interface GraphNotes {
  titles?: { top: string[]; bottom: string[] };
  notes?: { month: string; rate: number; text: string; stream?: "oil" | "gas" | "water" }[];
  refs?: { rate: number; label: string; stream?: "oil" | "gas" | "water" }[];
}
/** Title lines with the case's own words filled in: {name}, {field}, {lease}, {operator}, {county}, {state}, {asOf}. */
export function fillTitle(t: string, vals: Record<string, string | null | undefined>): string {
  return t.replace(/\{(\w+)\}/g, (_, k: string) => vals[k] ?? "");
}

/** PHDWin warns when the revenue interest is not the working interest times the lease NRI. */
export function nriWarning(c: Pick<WellCase, "wi" | "nri" | "leaseNri">): string | null {
  if (c.leaseNri == null || !(c.leaseNri > 0)) return null;
  const want = c.wi * c.leaseNri;
  if (Math.abs(want - c.nri) < 5e-7) return null;
  return `The revenue interest (${(c.nri * 100).toFixed(4)}%) is not the working interest times the lease NRI (${(want * 100).toFixed(4)}%).`;
}
