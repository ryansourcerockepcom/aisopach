// The figures behind a company's dashboard. Every one is worked out from the same ledger, loans and monthly statements as
// the reports, so a chart and its report cannot disagree.

import { addMonths } from "./dates.ts";
import { accrued, balance } from "./debt.ts";
import { toPayout } from "./interests.ts";
import { asCommon, capTable, cents, expired, interest, outstanding, replay, type State, vestingDates } from "./ledger.ts";
import type { Ledgerbook } from "./model.ts";
import { type Nav, waterfall } from "./modeling.ts";
import { nameOf } from "./reports.ts";

/** One color in every chart. `slot` 0 is the neutral for what nobody holds yet; 1 to 6 are the palette, in order. */
export interface Series {
  key: string;
  label: string;
  slot: number;
  /** The classes counted in it. */
  ids: string[];
}
const CLASS_SLOTS = 4;
/**
 * A class keeps its color whatever else is shown: classes take the first slots in the order they were set up, then options,
 * then notes and SAFEs. Past four classes the later ones share a slot.
 */
export function seriesOf(book: Ledgerbook): Series[] {
  const own = book.classes.length > CLASS_SLOTS ? CLASS_SLOTS - 1 : book.classes.length;
  const out: Series[] = book.classes.slice(0, own).map((c, i) => ({ key: c.id, label: c.name, slot: i + 1, ids: [c.id] }));
  if (book.classes.length > own) out.push({ key: "rest", label: "Other classes", slot: CLASS_SLOTS, ids: book.classes.slice(own).map((c) => c.id) });
  const n = out.length;
  return [...out, { key: "options", label: "Options and warrants", slot: n + 1, ids: [] }, { key: "notes", label: "Notes and SAFEs", slot: n + 2, ids: [] }, { key: "pool", label: "In plans, not granted", slot: 0, ids: [] }];
}
const at = (ss: Series[], classId: string) => ss.findIndex((s) => s.ids.includes(classId));
const place = (ss: Series[], key: string) => ss.findIndex((s) => s.key === key);

export interface Row {
  label: string;
  parts: number[];
}

/** Fully diluted shares on a day, by series, preferred as converted. Notes and SAFEs are not shares until they convert. */
export function dilutedParts(book: Ledgerbook, st: State, ss: Series[]): number[] {
  const cap = capTable(book, st);
  const out = ss.map(() => 0);
  for (const c of book.classes) out[at(ss, c.id)]! += (cap.classTotals.get(c.id) ?? 0) * asCommon(c);
  out[place(ss, "options")] = cap.options;
  out[place(ss, "pool")] = cap.pool;
  return out;
}

const DAYS = 60;
/** The same after each day the ledger changed. A long ledger is read at even steps, always with its first and last day. */
export function overTime(book: Ledgerbook, on: string, ss: Series[]): Row[] {
  const all = [...new Set(book.entries.map((e) => e.date).filter((d) => d <= on))].sort();
  if (!all.length) return [];
  const days = all.length <= DAYS ? all : [...new Set(Array.from({ length: DAYS }, (_, i) => all[Math.round((i * (all.length - 1)) / (DAYS - 1))]!))];
  if (days.at(-1)! < on) days.push(on);
  return days.map((label) => ({ label, parts: dilutedParts(book, replay(book, label), ss) })).filter((r) => r.parts.some((p) => p > 0));
}

/** Money paid in, by calendar year, with the years between that had none. */
export function raisedByYear(st: State, ss: Series[]): Row[] {
  const years = new Map<number, number[]>();
  const add = (date: string, i: number, amount: number) => {
    if (!amount || i < 0) return;
    const y = Number(date.slice(0, 4));
    if (!years.has(y)) years.set(y, ss.map(() => 0));
    years.get(y)![i]! += amount;
  };
  for (const e of st.applied) {
    if (e.type === "issue") add(e.date, at(ss, e.classId), e.qty * e.price);
    else if (e.type === "note") add(e.date, place(ss, "notes"), e.amount);
    else if (e.type === "exercise") add(e.date, place(ss, "options"), e.paid);
  }
  if (!years.size) return [];
  const [a, b] = [Math.min(...years.keys()), Math.max(...years.keys())];
  return Array.from({ length: b - a + 1 }, (_, i) => ({ label: String(a + i), parts: (years.get(a + i) ?? ss.map(() => 0)).map(cents) }));
}

const SALE_POINTS = 40;
/** What each series takes at a sale, from nothing up to well past what the company looks worth. */
export function saleCurve(book: Ledgerbook, st: State, on: string, ss: Series[], worth: number): { value: number; parts: number[] }[] {
  const cap = capTable(book, st);
  if (!cap.full) return [];
  const ahead = waterfall(book, st, 0, on).ahead;
  const last = Math.max(0, ...book.classes.map((c) => c.issuePrice)) * cap.full;
  const top = round2(Math.max(worth, last, ahead) * 1.5);
  if (!(top > 0)) return [];
  const labels = new Map<string, number>([["Options", place(ss, "options")], ["Warrants", place(ss, "options")], ["RSUs", place(ss, "options")], ["Notes", place(ss, "notes")], ["SAFEs", place(ss, "notes")]]);
  for (const c of book.classes) labels.set(c.name, at(ss, c.id));
  return Array.from({ length: SALE_POINTS + 1 }, (_, i) => {
    const value = (top * i) / SALE_POINTS;
    const parts = ss.map(() => 0);
    for (const l of waterfall(book, st, value, on).lines) parts[labels.get(l.label) ?? 0]! += l.amount;
    return { value, parts };
  });
}
/** Up to a number with two significant figures. */
function round2(n: number): number {
  const p = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.ceil(n / p) * p;
}

/** Everything paid before common, first to last. */
export function claimsAhead(book: Ledgerbook, st: State, on: string): { label: string; amount: number }[] {
  const cap = capTable(book, st);
  const live = outstanding(st);
  return [
    ...[...(book.loans ?? [])].sort((a, b) => a.rank - b.rank).map((l) => ({ label: l.lender, amount: cents(balance(l, on) + accrued(l, on)) })),
    { label: "Notes", amount: cents(live.filter((s) => s.kind === "note").reduce((a, s) => a + s.qty + interest(s, on), 0)) },
    { label: "SAFEs", amount: cents(live.filter((s) => s.kind === "safe").reduce((a, s) => a + s.qty, 0)) },
    ...book.classes.filter((c) => c.kind === "preferred").sort((a, b) => b.seniority - a.seniority).map((c) => ({ label: c.name, amount: cents((cap.classTotals.get(c.id) ?? 0) * c.issuePrice * c.liqMultiple) })),
  ].filter((x) => x.amount > 0);
}

export interface Step {
  label: string;
  from: number;
  to: number;
  total?: boolean;
}
/** From what the company owns to what is left for common. */
export function bridge(v: Nav): Step[] {
  const assets = v.reserves + v.other;
  const out: Step[] = [];
  if (v.reserves) out.push({ label: "Reserves", from: 0, to: v.reserves });
  if (v.other) out.push({ label: "Other assets", from: v.reserves, to: assets });
  if (v.debt) out.push({ label: "Debt", from: assets, to: v.net });
  out.push({ label: "Net asset value", from: 0, to: v.net, total: true });
  return out;
}

/** Options, warrants and RSUs that vest in each of the next `quarters` calendar quarters, from the day after `on`. */
export function vestingAhead(st: State, on: string, quarters = 12): Row[] {
  const q = (d: string) => `${d.slice(0, 4)} Q${Math.ceil(Number(d.slice(5, 7)) / 3)}`;
  const list = Array.from({ length: quarters }, (_, i) => q(addMonths(`${on.slice(0, 7)}-01`, 3 * i)));
  const sums = new Map(list.map((l) => [l, 0]));
  for (const s of outstanding(st)) {
    if ((s.kind !== "option" && s.kind !== "warrant" && s.kind !== "rsu") || expired(s, on)) continue;
    for (const v of vestingDates(s)) if (v.date > on && sums.has(q(v.date))) sums.set(q(v.date), sums.get(q(v.date))! + v.qty);
  }
  const rows = list.map((label) => ({ label, parts: [Math.round(sums.get(label)!)] }));
  while (rows.length && !rows.at(-1)!.parts[0]) rows.pop();
  return rows;
}

/** Revenue and costs of every property together, by month: the last `months` that have a statement. */
export function propertyMonths(book: Ledgerbook, months = 24): Row[] {
  const by = new Map<string, number[]>();
  for (const s of (book.properties ?? []).flatMap((p) => p.statements)) {
    const x = by.get(s.month) ?? [0, 0];
    by.set(s.month, [x[0]! + s.revenue, x[1]! + s.costs]);
  }
  return [...by].sort(([a], [b]) => a.localeCompare(b)).slice(-months).map(([label, parts]) => ({ label, parts: parts.map(cents) }));
}

/** How far each property with a payout has come, percent. */
export const payouts = (book: Ledgerbook) =>
  (book.properties ?? [])
    .filter((p) => p.payout > 0)
    .map((p) => {
      const left = toPayout(p);
      return { id: p.id, label: p.name, left, percent: Math.max(0, Math.min(100, (100 * (p.payout - left)) / p.payout)) };
    });

/** The largest holders, fully diluted, percent, with everyone else in one line. */
export function largest(book: Ledgerbook, st: State, n = 8): { id: string; label: string; percent: number }[] {
  const cap = capTable(book, st);
  if (!cap.full) return [];
  const p = (x: number) => (100 * x) / cap.full;
  const rows = cap.rows.filter((r) => r.full > 0);
  const out = rows.slice(0, n).map((r) => ({ id: r.holderId, label: nameOf(book, r.holderId), percent: p(r.full) }));
  const rest = rows.slice(n).reduce((a, r) => a + r.full, 0);
  if (rest > 0) out.push({ id: "", label: `${rows.length - n} other${rows.length - n === 1 ? "" : "s"}`, percent: p(rest) });
  return out;
}
