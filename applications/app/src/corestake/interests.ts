// Oil and gas interests: what each owner of a well, unit or lease pays and is paid, before and after payout.
//
// All in percent of the whole property (8/8ths). Working interests pay the costs. Royalties and overrides come off the
// top of the revenue and pay no costs; each working interest keeps its share of what is left, less any override carved
// out of it alone. A reversion takes nothing until payout, then becomes a working interest taken from the ones it was
// carved out of. A net profits interest is a share of the profit of the working interest it comes out of, so it is no
// part of the division of revenue: it is paid by those owners.

import { cents, toTheCent } from "./cents.ts";
import { type Interest, type InterestKind, type JointStatement, type Ledgerbook, newId, type Property } from "./model.ts";

export const INTEREST: Record<InterestKind, string> = { wi: "Working interest", royalty: "Royalty", orri: "Overriding royalty", npi: "Net profits interest", reversion: "Reversionary interest" };
export const SHORT: Record<InterestKind, string> = { wi: "WI", royalty: "RI", orri: "ORRI", npi: "NPI", reversion: "BIAPO" };

/** Decimals of interest are carried to eight places, as division orders are. */
const r8 = (n: number) => Math.round(n * 1e6) / 1e6;
const NEAR = 0.0001;

export interface Share {
  interest: Interest;
  /** Percent of the costs, and of the revenue. */
  cost: number;
  revenue: number;
  /** Percent of the profit it is paid from. */
  profit: number;
}
export interface Division {
  shares: Share[];
  cost: number;
  revenue: number;
}

/** What every interest comes to, before payout or after it. */
export function divide(interests: readonly Interest[], afterPayout: boolean): Division {
  const own = (i: Interest) => (afterPayout ? (i.after ?? i.before) : i.before);
  const cost = new Map<string, number>();
  const wi = interests.filter((i) => i.kind === "wi");
  for (const i of wi) cost.set(i.id, own(i));
  if (afterPayout) {
    const back = interests.filter((i) => i.kind === "reversion");
    for (const i of back) cost.set(i.id, i.after ?? 0);
    for (const i of wi) if (i.after == null) cost.set(i.id, cost.get(i.id)! - back.filter((b) => b.from === i.id).reduce((a, b) => a + (b.after ?? 0), 0));
    // A reversion out of everyone is given up in proportion by the working interests whose own share is not fixed.
    const all = back.filter((b) => !b.from).reduce((a, b) => a + (b.after ?? 0), 0);
    const givers = wi.filter((i) => i.after == null);
    const have = givers.reduce((a, i) => a + cost.get(i.id)!, 0);
    if (all > 0 && have > 0) for (const i of givers) cost.set(i.id, cost.get(i.id)! * (1 - all / have));
  }
  const burdens = interests.filter((i) => i.kind === "royalty" || i.kind === "orri");
  const common = burdens.filter((i) => !i.from).reduce((a, i) => a + own(i), 0);
  const shares = interests.map((i): Share => {
    if (i.kind === "royalty" || i.kind === "orri") return { interest: i, cost: 0, revenue: r8(own(i)), profit: 0 };
    if (i.kind === "npi") return { interest: i, cost: 0, revenue: 0, profit: r8(own(i)) };
    const c = cost.get(i.id) ?? 0;
    const fixed = afterPayout ? (i.nriAfter ?? (i.after == null && !(c < i.before - NEAR) ? i.nri : null)) : i.nri;
    const mine = burdens.filter((b) => b.from === i.id).reduce((a, b) => a + own(b), 0);
    return { interest: i, cost: r8(c), revenue: r8(fixed ?? (c * (100 - common)) / 100 - mine), profit: 0 };
  });
  return { shares, cost: r8(shares.reduce((a, s) => a + s.cost, 0)), revenue: r8(shares.reduce((a, s) => a + s.revenue, 0)) };
}

/** Why these interests cannot stand, or null. Fewer than all the owners may be listed; more than 100% never can be. */
export function divisionFault(interests: readonly Interest[]): string | null {
  if (!interests.length) return "Add at least one owner.";
  const ids = new Set(interests.map((i) => i.id));
  for (const i of interests) {
    if (!i.holderId) return "Every interest needs an owner.";
    for (const x of [i.before, i.after, i.nri, i.nriAfter]) if (x != null && !(x >= 0 && x <= 100)) return "Interests run from 0 to 100 percent.";
    if (i.kind === "reversion" && !((i.after ?? 0) > 0)) return "Give the reversionary interest its share after payout.";
    if (i.kind === "reversion" && i.before) return "A reversionary interest has nothing before payout. Enter what they hold until then as its own line.";
    if (i.from && (!ids.has(i.from) || interests.find((x) => x.id === i.from)!.kind !== "wi")) return "The working interest one of these comes out of is not in the list.";
  }
  for (const after of [false, true]) {
    const d = divide(interests, after);
    const when = after ? "after payout" : "before payout";
    if (d.shares.some((s) => s.cost < -NEAR || s.revenue < -NEAR)) return `One owner's share goes below zero ${when}: more has been carved out than they have.`;
    if (d.cost > 100 + NEAR) return `Working interests add up to ${d.cost}% ${when}. They cannot pass 100%.`;
    if (d.revenue > 100 + NEAR) return `Revenue adds up to ${d.revenue}% ${when}. It cannot pass 100%.`;
    if (interests.filter((i) => i.kind === "npi" && !i.from).reduce((a, i) => a + (after ? (i.after ?? i.before) : i.before), 0) > 100) return "Net profits interests cannot pass 100% of the profit.";
  }
  return null;
}
/** Every owner is listed: costs and revenue both come to 100%. */
export const whole = (d: Division) => Math.abs(d.cost - 100) < NEAR && Math.abs(d.revenue - 100) < NEAR;

export const newInterest = (kind: InterestKind, more: Partial<Interest> = {}): Interest => ({ id: newId("i"), holderId: "", kind, before: 0, after: null, nri: null, nriAfter: null, from: "", doc: "", ...more });
export const newProperty = (name: string, more: Partial<Property> = {}): Property => ({ id: newId("w"), name, kind: "well", place: "", operator: "", projectId: "", payout: 0, recovered: 0, statements: [], notes: "", ...more });

/** Moves `percent` of the whole property (or all of it) from one interest to another owner. */
export function assign(interests: readonly Interest[], id: string, to: string, part: number, doc: string): Interest[] | { why: string } {
  const i = interests.find((x) => x.id === id);
  if (!i) return { why: "Pick the interest being assigned." };
  if (i.holderId === to) return { why: "The new owner is the same as the old one." };
  if (!(part > 0 && part <= 1)) return { why: "Assign more than nothing, and no more than all of it." };
  if (part === 1) return interests.map((x) => (x.id === id ? { ...x, holderId: to, doc } : x));
  if (interests.some((x) => x.from === id)) return { why: "Something is carved out of this working interest alone. Change the owners by hand to say who carries it." };
  const cut = (x: Interest, f: number): Interest => ({ ...x, before: r8(x.before * f), after: x.after == null ? null : r8(x.after * f), nri: x.nri == null ? null : r8(x.nri * f), nriAfter: x.nriAfter == null ? null : r8(x.nriAfter * f) });
  return interests.flatMap((x) => (x.id === id ? [cut(x, 1 - part), { ...cut(x, part), id: newId("i"), holderId: to, doc }] : [x]));
}

/** What the working interest still has to get back. Each posted month counts toward it. */
export function toPayout(p: Property): number {
  return Math.max(0, cents(p.payout - p.recovered - p.statements.filter((s) => !s.afterPayout).reduce((a, s) => a + s.lines.filter((l) => l.kind === "wi").reduce((x, l) => x + l.net, 0), 0)));
}

/** Shares out a month's revenue and costs, to the cent. Profits interests are paid by the working interests they come out of. */
export function shareOut(interests: readonly Interest[], afterPayout: boolean, revenue: number, costs: number): JointStatement["lines"] {
  const d = divide(interests, afterPayout);
  const raw = d.shares.map((s) => ({ s, revenue: (revenue * s.revenue) / 100, costs: (costs * s.cost) / 100, profit: 0 }));
  for (const n of raw.filter((x) => x.s.interest.kind === "npi")) {
    const from = raw.filter((x) => (x.s.interest.kind === "wi" || x.s.interest.kind === "reversion") && (!n.s.interest.from || x.s.interest.id === n.s.interest.from));
    for (const w of from) {
      const cut = (Math.max(0, w.revenue - w.costs) * n.s.profit) / 100;
      w.profit -= cut;
      n.profit += cut;
    }
  }
  const rev = toTheCent(raw.map((x) => x.revenue));
  const cost = toTheCent(raw.map((x) => x.costs));
  const prof = raw.map((x) => cents(x.profit));
  // What the profits interests are paid is exactly what the working interests give up.
  const off = cents(prof.reduce((a, b) => a + b, 0));
  if (off) prof[raw.findIndex((x) => x.profit < 0)]! -= off;
  return raw
    .map((x, i) => ({ holderId: x.s.interest.holderId, kind: x.s.interest.kind, revenue: rev[i]!, costs: cost[i]!, profit: cents(prof[i]!), net: cents(rev[i]! - cost[i]! + prof[i]!) }))
    .filter((l) => l.revenue || l.costs || l.profit);
}

/** The interests one holder has, across every property, as they stand on the state's date. */
export function interestsOf(book: Ledgerbook, divisions: Map<string, { interests: Interest[]; payout: string }>, holderId: string) {
  return (book.properties ?? []).flatMap((p) => {
    const d = divisions.get(p.id);
    if (!d) return [];
    const [before, after] = [divide(d.interests, false), divide(d.interests, true)];
    return d.interests.flatMap((i, k) => (i.holderId === holderId ? [{ property: p, kind: i.kind, before: before.shares[k]!, after: after.shares[k]!, payout: d.payout }] : []));
  });
}
