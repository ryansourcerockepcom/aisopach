// The ledger itself: writing entries, sealing them, and replaying them into who owns what on any date.

import type { Action, Entry, Form, Interest, Ledgerbook, NewSec, ShareClass, Vesting } from "./model.ts";
import { divisionFault } from "./interests.ts";
import { addMonths, isDate, monthsBetween } from "./dates.ts";
import { cents } from "./cents.ts";
import { sha256 } from "./sha256.ts";

export { cents };
export type SecKind = "stock" | "option" | "warrant" | "rsu" | "safe" | "note";
/** One certificate, book-entry position, option, warrant, SAFE or note. */
export interface Security {
  id: string;
  no: string;
  kind: SecKind;
  holderId: string;
  /** Empty for a SAFE or note. */
  classId: string;
  /** Shares, units or options left; for a SAFE or note, the principal left. */
  qty: number;
  issuedQty: number;
  /** Options, warrants and RSUs: how many have been exercised or settled. */
  exercised: number;
  price: number;
  form: Form;
  issued: string;
  /** When its holding period began. */
  acquired: string;
  /** When it stopped being outstanding; empty while it is. */
  closed: string;
  how: string;
  legends: string[];
  stopped: string;
  exemption: string;
  approved: string;
  planId: string;
  vesting?: Vesting;
  /** Vesting stops here (the person left). */
  left: string;
  expires: string;
  iso: boolean;
  fairValue: number;
  cap: number;
  discount: number;
  rate: number;
  matures: string;
  /** Where it came from: the securities it replaced, back to its first issue. */
  from: string[];
  entryId: string;
}
export interface Control {
  classId: string;
  authorized: number | null;
  /** Everything ever issued, and everything taken back. */
  issued: number;
  retired: number;
}
/** A plan's reserve, and what has been granted under it and not come back. */
export interface Pool {
  classId: string;
  reserved: number;
  granted: number;
}
export interface State {
  asOf: string;
  secs: Map<string, Security>;
  control: Map<string, Control>;
  pools: Map<string, Pool>;
  /** Oil and gas properties: the interests in force, and the day each reached payout. */
  divisions: Map<string, { interests: Interest[]; since: string; payout: string }>;
  /** Entries that could not be applied, with why. A sound ledger has none. */
  faults: { entry: Entry; why: string }[];
  /** Entries in effect, in the order applied. */
  applied: Entry[];
  voided: Set<string>;
}

const Q = 1e6;
/** Quantities are kept to six decimals (LLC units and fund interests have fractions). */
export const q6 = (n: number) => Math.round(n * Q) / Q;

const kindOf: Record<"iso" | "nso" | "warrant" | "rsu", SecKind> = { iso: "option", nso: "option", warrant: "warrant", rsu: "rsu" };
/** Far enough ahead to mean "everything". */
export const EVER = "9999-12-31";

/** The order entries take effect: by date, and as written within a day. */
export const inOrder = (es: readonly Entry[]) => [...es].sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq);

/**
 * Who owns what at the close of `asOf`. The answer is kept while the ledger, classes and plans are the same lists: one
 * screen asks for the same date many times over. Nobody may change what it returns.
 */
export function replay(book: Pick<Ledgerbook, "entries" | "classes" | "plans">, asOf: string = EVER): State {
  let k = kept.get(book.entries);
  if (!k || k.classes !== book.classes || k.plans !== book.plans) kept.set(book.entries, (k = { classes: book.classes, plans: book.plans, days: new Map() }));
  let st = k.days.get(asOf);
  if (!st) {
    if (k.days.size > 60) k.days.clear();
    k.days.set(asOf, (st = replayed(book, asOf)));
  }
  return st;
}
const kept = new WeakMap<readonly Entry[], { classes: unknown; plans: unknown; days: Map<string, State> }>();
function replayed(book: Pick<Ledgerbook, "entries" | "classes" | "plans">, asOf: string): State {
  const st: State = {
    asOf,
    secs: new Map(),
    control: new Map(book.classes.map((c) => [c.id, { classId: c.id, authorized: c.authorized, issued: 0, retired: 0 }])),
    pools: new Map(book.plans.map((p) => [p.id, { classId: p.classId, reserved: p.reserved, granted: 0 }])),
    divisions: new Map(),
    faults: [],
    applied: [],
    voided: new Set(book.entries.flatMap((e) => (e.type === "void" ? [e.entryId] : []))),
  };
  for (const e of inOrder(book.entries)) {
    if (e.date > asOf) break;
    if (e.type === "void" || st.voided.has(e.id)) continue;
    const why = apply(st, e);
    if (why) st.faults.push({ entry: e, why });
    else st.applied.push(e);
  }
  return st;
}

const blank = (e: Entry, n: NewSec): Security => ({
  id: n.secId,
  no: n.no,
  kind: "stock",
  holderId: "",
  classId: "",
  qty: 0,
  issuedQty: 0,
  exercised: 0,
  price: 0,
  form: "book",
  issued: e.date,
  acquired: e.date,
  closed: "",
  how: "",
  legends: [],
  stopped: "",
  exemption: "",
  approved: "",
  planId: "",
  left: "",
  expires: "",
  iso: false,
  fairValue: 0,
  cap: 0,
  discount: 0,
  rate: 0,
  matures: "",
  from: [],
  entryId: e.id,
});

/** Applies one entry; returns why it cannot be, and then changes nothing. */
function apply(st: State, e: Entry): string | null {
  const add = (s: Security): void => {
    s.qty = q6(s.qty);
    s.issuedQty = s.qty;
    st.secs.set(s.id, s);
  };
  const taken = (...ns: (NewSec | undefined)[]) => {
    for (const n of ns) {
      if (!n) continue;
      if (st.secs.has(n.secId)) return `The record ${n.no} is already on the ledger.`;
      if (!n.no.trim()) return "A certificate or position number is missing.";
      for (const s of st.secs.values()) if (s.no === n.no) return `The number ${n.no} is already used.`;
    }
    return null;
  };
  const live = (id: string, ...kinds: SecKind[]): Security | string => {
    const s = st.secs.get(id);
    if (!s) return "That certificate or position is not on the ledger at this date.";
    if (s.closed) return `${s.no} is no longer outstanding (${s.how.toLowerCase()}).`;
    if (kinds.length && !kinds.includes(s.kind)) return `${s.no} is not the right kind of security for this.`;
    return s;
  };
  const enough = (s: Security, qty: number) =>
    !(qty > 0) ? "Give a quantity above zero." : q6(qty) > s.qty ? `${s.no} has only ${s.qty.toLocaleString("en-US")} left.` : null;
  const partly = (s: Security, qty: number, balance: NewSec | undefined) =>
    q6(s.qty - qty) > 0 && !balance ? `${s.no} is only partly used: the rest needs a new number.` : null;
  /** Closes `s`; whatever is left carries on under the balance number, unchanged in every other way. */
  const close = (s: Security, used: number, how: string, balance: NewSec | undefined) => {
    const rest = q6(s.qty - used);
    s.closed = e.date;
    s.how = how;
    if (rest > 0 && balance) {
      const { vesting, ...plain } = s;
      // Once the person has left, what they keep has vested.
      add({ ...plain, ...(vesting && !s.left ? { vesting } : {}), exercised: 0, id: balance.secId, no: balance.no, qty: rest, issued: e.date, closed: "", how: "", from: [s.id], entryId: e.id, legends: [...s.legends] });
    }
  };
  const room = (classId: string, qty: number) => {
    const c = st.control.get(classId);
    if (!c) return "That class is not set up.";
    if (c.authorized != null && q6(c.issued - c.retired + qty) > c.authorized)
      return `That would put more shares out than the ${c.authorized.toLocaleString("en-US")} authorized.`;
    return null;
  };

  switch (e.type) {
    case "issue": {
      const why = (!(e.qty > 0) && "Give a quantity above zero.") || taken(e.sec) || room(e.classId, e.qty);
      if (why) return why;
      if (e.planId) {
        const short = fromPool(st, e.planId, e.qty);
        if (short) return short;
      }
      st.control.get(e.classId)!.issued += e.qty;
      add({
        ...blank(e, e.sec),
        holderId: e.holderId,
        classId: e.classId,
        qty: e.qty,
        price: e.price,
        form: e.form,
        legends: [...e.legends],
        exemption: e.exemption,
        approved: e.approved,
        planId: e.planId ?? "",
        ...(e.vesting ? { vesting: e.vesting } : {}),
        acquired: e.acquired || e.date,
      });
      return null;
    }
    case "grant": {
      const why = (!(e.qty > 0) && "Give a quantity above zero.") || taken(e.sec) || (!st.control.has(e.classId) && "That class is not set up.");
      if (why) return why;
      if (e.planId) {
        const short = fromPool(st, e.planId, e.qty);
        if (short) return short;
      }
      add({
        ...blank(e, e.sec),
        kind: kindOf[e.kind],
        iso: e.kind === "iso",
        holderId: e.holderId,
        classId: e.classId,
        qty: e.qty,
        price: e.strike,
        expires: e.expires,
        approved: e.approved,
        planId: e.planId ?? "",
        fairValue: e.fairValue ?? 0,
        exemption: e.kind === "warrant" ? "" : "Rule 701",
        ...(e.vesting ? { vesting: e.vesting } : {}),
      });
      return null;
    }
    case "note": {
      const why = (!(e.amount > 0) && "Give an amount above zero.") || taken(e.sec);
      if (why) return why;
      add({
        ...blank(e, e.sec),
        kind: e.kind,
        holderId: e.holderId,
        qty: e.amount,
        cap: e.cap,
        discount: e.discount,
        rate: e.rate,
        matures: e.matures,
        approved: e.approved,
      });
      return null;
    }
    case "transfer": {
      const s = live(e.secId);
      if (typeof s === "string") return s;
      if (s.stopped) return `${s.no} has a stop on it: ${s.stopped}`;
      if (s.holderId === e.to) return "The new holder is the same as the old one.";
      const why = enough(s, e.qty) || partly(s, e.qty, e.balance) || taken(e.sec, e.balance);
      if (why) return why;
      const before = { ...s };
      close(s, e.qty, "Transferred", e.balance);
      add({
        ...before,
        id: e.sec.secId,
        no: e.sec.no,
        holderId: e.to,
        qty: e.qty,
        exercised: 0,
        form: e.form,
        issued: e.date,
        acquired: e.tacks ? before.acquired : e.date,
        legends: [...e.legends],
        from: [s.id],
        entryId: e.id,
      });
      return null;
    }
    case "cancel":
    case "repurchase": {
      const s = live(e.secId);
      if (typeof s === "string") return s;
      const right = s.kind === "option" || s.kind === "warrant" || s.kind === "rsu";
      const why = enough(s, e.qty) || (!right && partly(s, e.qty, e.balance)) || (!right && taken(e.balance));
      if (why) return why;
      if (s.kind === "stock") st.control.get(s.classId)!.retired += e.qty;
      // What came from a plan and was forfeited, cancelled or bought back goes back to it.
      const pool = st.pools.get(s.planId);
      if (pool) pool.granted = q6(pool.granted - e.qty);
      // A grant keeps its number while part of it lives on, so its vesting still counts from the whole grant.
      if (right && q6(s.qty - e.qty) > 0) {
        s.qty = q6(s.qty - e.qty);
        return null;
      }
      close(s, e.qty, e.type === "cancel" ? "Cancelled" : "Bought back", e.balance);
      return null;
    }
    case "convert": {
      const s = live(e.secId, "stock", "safe", "note");
      if (typeof s === "string") return s;
      const why = enough(s, e.qty) || partly(s, e.qty, e.balance) || taken(e.sec, e.balance) || (!(e.newQty > 0) && "Give how many shares it converts into.");
      if (why) return why;
      const own = s.kind === "stock" && s.classId === e.classId ? e.qty : 0;
      const full = room(e.classId, e.newQty - own);
      if (full) return full;
      if (s.kind === "stock") st.control.get(s.classId)!.retired += e.qty;
      st.control.get(e.classId)!.issued += e.newQty;
      const before = { ...s };
      close(s, e.qty, "Converted", e.balance);
      add({
        ...blank(e, e.sec),
        holderId: before.holderId,
        classId: e.classId,
        qty: e.newQty,
        // What was paid carries over, spread across the new shares.
        price: before.kind === "stock" ? (before.price * e.qty) / e.newQty : e.qty / e.newQty,
        form: e.form,
        acquired: before.acquired,
        legends: [...e.legends],
        exemption: "Section 3(a)(9)",
        approved: before.approved,
        from: [s.id],
      });
      return null;
    }
    case "exercise": {
      const s = live(e.secId, "option", "warrant", "rsu");
      if (typeof s === "string") return s;
      if (s.expires && s.expires < e.date) return `${s.no} expired on ${s.expires}.`;
      const why = enough(s, e.qty) || taken(e.sec) || room(s.classId, e.qty);
      if (why) return why;
      const open = exercisable(s, e.date);
      if (q6(e.qty) > open) return `Only ${open.toLocaleString("en-US")} of ${s.no} have vested by then.`;
      st.control.get(s.classId)!.issued += e.qty;
      s.qty = q6(s.qty - e.qty);
      s.exercised = q6(s.exercised + e.qty);
      if (s.qty === 0) {
        s.closed = e.date;
        s.how = s.kind === "rsu" ? "Settled" : "Exercised";
      }
      add({
        ...blank(e, e.sec),
        holderId: s.holderId,
        classId: s.classId,
        qty: e.qty,
        price: s.kind === "rsu" ? 0 : s.price,
        form: e.form,
        legends: [...e.legends],
        exemption: s.exemption,
        approved: s.approved,
        from: [s.id],
      });
      return null;
    }
    case "replace": {
      const s = live(e.secId, "stock");
      if (typeof s === "string") return s;
      const why = taken(e.sec);
      if (why) return why;
      const before = { ...s };
      s.closed = e.date;
      s.how = "Replaced";
      add({ ...before, id: e.sec.secId, no: e.sec.no, form: e.form, issued: e.date, from: [s.id], entryId: e.id, legends: [...before.legends] });
      return null;
    }
    case "split": {
      const c = st.control.get(e.classId);
      if (!c) return "That class is not set up.";
      if (!(e.num > 0) || !(e.den > 0)) return "Give the split as two numbers above zero.";
      const r = e.num / e.den;
      let out = 0;
      for (const s of st.secs.values()) {
        if (s.classId !== e.classId || s.closed) continue;
        // Part shares are dropped, as most split resolutions say (the company pays cash for them).
        const was = s.qty;
        s.qty = Number.isInteger(was) ? Math.floor(q6(was * r)) : q6(was * r);
        s.issuedQty = q6(s.issuedQty * r);
        s.exercised = q6(s.exercised * r);
        s.price = s.price / r;
        s.fairValue = s.fairValue / r;
        if (s.kind === "stock") out += s.qty;
        if (s.qty === 0) {
          s.closed = e.date;
          s.how = "Split away";
        }
      }
      c.issued = q6(c.issued * r);
      c.retired = q6(c.issued - out);
      for (const p of st.pools.values()) {
        if (p.classId !== e.classId) continue;
        p.reserved = Math.floor(q6(p.reserved * r));
        p.granted = q6(p.granted * r);
      }
      return null;
    }
    case "authorize": {
      const c = st.control.get(e.classId);
      if (!c) return "That class is not set up.";
      if (e.authorized != null && e.authorized < q6(c.issued - c.retired)) return "More than that is already outstanding.";
      c.authorized = e.authorized;
      return null;
    }
    case "pool": {
      const p = st.pools.get(e.planId);
      if (!p) return "That plan is not set up.";
      if (e.reserved < p.granted) return `${p.granted.toLocaleString("en-US")} of the plan are already granted.`;
      p.reserved = e.reserved;
      return null;
    }
    case "legend": {
      const s = live(e.secId);
      if (typeof s === "string") return s;
      if (!e.basis.trim() || !e.instructedBy.trim()) return "Say who directed the legend change and on what basis.";
      s.legends = [...e.legends];
      return null;
    }
    case "stop":
    case "unstop": {
      const s = live(e.secId);
      if (typeof s === "string") return s;
      if (e.type === "unstop" && !s.stopped) return `${s.no} has no stop on it.`;
      if (!e.reason.trim()) return "Say why.";
      s.stopped = e.type === "stop" ? e.reason : "";
      return null;
    }
    case "leave": {
      const s = live(e.secId);
      if (typeof s === "string") return s;
      if (!s.vesting) return `${s.no} does not vest.`;
      s.left = e.date;
      return null;
    }
    case "division": {
      const why = divisionFault(e.interests);
      if (why) return why;
      const had = st.divisions.get(e.propertyId);
      st.divisions.set(e.propertyId, { interests: e.interests, since: e.date, payout: had?.payout ?? "" });
      return null;
    }
    case "payout": {
      const x = st.divisions.get(e.propertyId);
      if (!x) return "Set out who owns the property first.";
      if (x.payout) return `Payout was already recorded, on ${x.payout}.`;
      st.divisions.set(e.propertyId, { ...x, payout: e.date });
      return null;
    }
    case "void":
      return null;
  }
}

function fromPool(st: State, planId: string, qty: number): string | null {
  const p = st.pools.get(planId);
  if (!p) return "That plan is not set up.";
  const free = q6(p.reserved - p.granted);
  if (q6(qty) > free) return `The plan has only ${free.toLocaleString("en-US")} left to grant.`;
  p.granted = q6(p.granted + qty);
  return null;
}
/** What a plan can still grant. Options that expired unused by the state's date are counted as back in it. */
export function poolLeft(st: State, planId: string): number {
  const p = st.pools.get(planId);
  if (!p) return 0;
  let back = 0;
  for (const s of st.secs.values()) if (s.planId === planId && !s.closed && expired(s, st.asOf)) back += s.qty;
  return q6(p.reserved - p.granted + back);
}
export const expired = (s: Security, on: string) => !!s.expires && on !== EVER && s.expires < on;

/** How much of the original amount has vested by `on`. */
export function vestedOf(s: Security, on: string): number {
  if (!s.vesting) return s.issuedQty;
  const v = s.vesting;
  const until = s.left && s.left < on ? s.left : on;
  const m = monthsBetween(v.start, until);
  if (m < v.cliff || (m === 0 && v.months > 0)) return 0;
  if (m >= v.months) return s.issuedQty;
  const steps = Math.floor(m / Math.max(1, v.every)) * Math.max(1, v.every);
  const at = Math.max(v.cliff, steps);
  return Math.floor((s.issuedQty * at) / v.months);
}
/** What can be exercised on `on`: vested, less what was already exercised. */
export function exercisable(s: Security, on: string): number {
  if (s.expires && s.expires < on) return 0;
  return Math.max(0, Math.min(s.qty, q6(vestedOf(s, on) - s.exercised)));
}
/** Every date it vests, with the amount. */
export function vestingDates(s: Security): { date: string; qty: number }[] {
  if (!s.vesting) return [];
  const v = s.vesting;
  const out: { date: string; qty: number }[] = [];
  let had = 0;
  for (let m = 1; m <= v.months; m++) {
    const d = addMonths(v.start, m);
    if (s.left && d > s.left) break;
    const now = vestedOf({ ...s, left: "" }, d);
    if (now > had) out.push({ date: d, qty: q6(now - had) });
    had = Math.max(had, now);
  }
  return out;
}

/** A note's simple interest to `on`, on a 365-day year. */
export function interest(s: Security, on: string): number {
  if (!s.rate || on <= s.issued) return 0;
  const days = (Date.parse(on) - Date.parse(s.issued)) / 86_400_000;
  return cents((s.qty * s.rate * days) / 100 / 365);
}

export const outstanding = (st: State) => [...st.secs.values()].filter((s) => !s.closed);
export const stock = (st: State) => outstanding(st).filter((s) => s.kind === "stock");

/** Shares of each class held by each holder. */
export function holdings(st: State): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const s of stock(st)) {
    const h = out.get(s.holderId) ?? new Map<string, number>();
    h.set(s.classId, q6((h.get(s.classId) ?? 0) + s.qty));
    out.set(s.holderId, h);
  }
  return out;
}
/** One share of preferred counts as its conversion ratio of common. */
export const asCommon = (c: ShareClass | undefined) => (c && c.kind === "preferred" && c.convertsTo ? c.ratio || 1 : 1);

export interface Cap {
  rows: { holderId: string; byClass: Map<string, number>; options: number; common: number; full: number; votes: number }[];
  classTotals: Map<string, number>;
  /** Shares out, counting preferred as converted. */
  common: number;
  options: number;
  /** Unused plan reserve. */
  pool: number;
  full: number;
  votes: number;
}
/** The cap table: every holder's shares by class, options, as-converted and fully diluted totals, and votes. */
export function capTable(book: Ledgerbook, st: State): Cap {
  let c = caps.get(st);
  if (!c) caps.set(st, (c = countCap(book, st)));
  return c;
}
const caps = new WeakMap<State, Cap>();
function countCap(book: Ledgerbook, st: State): Cap {
  const cls = new Map(book.classes.map((c) => [c.id, c]));
  const rows = new Map<string, Cap["rows"][number]>();
  const row = (id: string) => {
    let r = rows.get(id);
    if (!r) rows.set(id, (r = { holderId: id, byClass: new Map(), options: 0, common: 0, full: 0, votes: 0 }));
    return r;
  };
  const classTotals = new Map<string, number>();
  for (const s of outstanding(st)) {
    const c = cls.get(s.classId);
    if (s.kind === "stock") {
      const r = row(s.holderId);
      r.byClass.set(s.classId, q6((r.byClass.get(s.classId) ?? 0) + s.qty));
      r.common = q6(r.common + s.qty * asCommon(c));
      r.votes = q6(r.votes + s.qty * (c?.votes ?? 0) * asCommon(c));
      classTotals.set(s.classId, q6((classTotals.get(s.classId) ?? 0) + s.qty));
    } else if (s.kind === "option" || s.kind === "warrant" || s.kind === "rsu") {
      if (expired(s, st.asOf)) continue;
      row(s.holderId).options = q6(row(s.holderId).options + s.qty * asCommon(c));
    }
  }
  let common = 0;
  let options = 0;
  let votes = 0;
  for (const r of rows.values()) {
    r.full = q6(r.common + r.options);
    common += r.common;
    options += r.options;
    votes += r.votes;
  }
  const pool = q6([...st.pools.keys()].reduce((a, p) => a + Math.max(0, poolLeft(st, p)), 0));
  return {
    rows: [...rows.values()].sort((a, b) => b.full - a.full || a.holderId.localeCompare(b.holderId)),
    classTotals,
    common: q6(common),
    options: q6(options),
    pool,
    full: q6(common + options + pool),
    votes: q6(votes),
  };
}

// ---------- writing ----------

export const GENESIS = "0".repeat(64);
/** The same text for the same entry, whatever order its fields were set in. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.entries(v)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`)
      .join(",")}}`;
  return JSON.stringify(v);
}
export function seal(e: Omit<Entry, "hash">): string {
  const { hash: _drop, ...rest } = e as Entry;
  return sha256(canonical(rest));
}

/**
 * Adds entries to the ledger, all or none. Everything after them is replayed too, so an entry dated in the past
 * cannot break a later one.
 */
export function post(book: Ledgerbook, actions: (Action & { date: string; memo?: string })[], by: string, at = new Date().toISOString()): Ledgerbook | { why: string } {
  const entries = [...book.entries];
  const mine = new Set<string>();
  const before = new Set(replay(book).faults.map((f) => f.entry.id));
  for (const a of actions) {
    if (!isDate(a.date)) return { why: "Give the date it takes effect." };
    if (a.type === "void") {
      const t = entries.find((e) => e.id === a.entryId);
      if (!t) return { why: "That entry is not on the ledger." };
      if (t.type === "void") return { why: "A void cannot itself be voided. Enter the transaction again instead." };
      if (entries.some((e) => e.type === "void" && e.entryId === a.entryId)) return { why: "That entry is already void." };
      if (!a.reason.trim()) return { why: "Say why the entry is being voided." };
    }
    const prev = entries.at(-1)?.hash ?? GENESIS;
    const seq = entries.length + 1;
    const body = { ...a, id: `e-${seq}-${prev.slice(0, 8)}`, seq, at, by, prev } as Omit<Entry, "hash">;
    // Round-trip through JSON: what is sealed is exactly what is stored.
    const clean = JSON.parse(JSON.stringify(body)) as Omit<Entry, "hash">;
    entries.push({ ...clean, hash: seal(clean) } as Entry);
    mine.add(entries.at(-1)!.id);
  }
  const next = { ...book, entries, updated: at };
  const fault = replay(next).faults.find((f) => !before.has(f.entry.id));
  if (fault) return { why: mine.has(fault.entry.id) ? fault.why : `A later entry (${fault.entry.date}, number ${fault.entry.seq}) would no longer work: ${fault.why}` };
  return next;
}
export const failed = (r: Ledgerbook | { why: string }): r is { why: string } => "why" in r;

/** Checks every seal in the chain. `badAt` is the first entry that was changed after it was written. */
export function verify(entries: readonly Entry[]): { ok: boolean; badAt?: Entry } {
  let prev = GENESIS;
  for (const [i, e] of entries.entries()) {
    if (e.prev !== prev || e.seq !== i + 1 || seal(e) !== e.hash) return { ok: false, badAt: e };
    prev = e.hash;
  }
  return { ok: true };
}

/** The next free number for a class or kind of security: CS-12. Numbers are never used twice, void or not. */
export function nextNo(book: Ledgerbook, prefix: string, skip = 0): string {
  let max = 0;
  const see = (n: NewSec | undefined) => {
    const m = n && /^(.*)-(\d+)$/.exec(n.no);
    if (m && m[1] === prefix) max = Math.max(max, Number(m[2]));
  };
  for (const e of book.entries) {
    if ("sec" in e) see(e.sec);
    if ("balance" in e) see(e.balance);
  }
  return `${prefix}-${max + 1 + skip}`;
}
export const PREFIX: Record<string, string> = { iso: "OPT", nso: "OPT", warrant: "WAR", rsu: "RSU", safe: "SAFE", note: "NOTE" };
export function prefixOf(book: Ledgerbook, s: Security): string {
  if (s.kind === "stock") return book.classes.find((c) => c.id === s.classId)?.prefix ?? "CS";
  return PREFIX[s.kind === "option" ? "iso" : s.kind] ?? "SEC";
}

/** A certificate's ancestors, newest first, back to its first issue. */
export function lineage(st: State, id: string): Security[] {
  const out: Security[] = [];
  const seen = new Set<string>();
  const walk = (x: string) => {
    const s = st.secs.get(x);
    if (!s || seen.has(x)) return;
    seen.add(x);
    out.push(s);
    s.from.forEach(walk);
  };
  walk(id);
  return out;
}
