// What a new round does to everyone's share, and who gets what at a sale. Also net asset value per share, from the
// reserves AIsopach Forecast has valued.

import { asCommon, cents, interest, outstanding, type Security, type State } from "./ledger.ts";
import { capTable } from "./ledger.ts";
import type { Ledgerbook } from "./model.ts";

// ---------- a sale, or any value to share out ----------

interface Claim {
  holderId: string;
  label: string;
  /** Paid before anything lower, at `floor`; negative seniority: no claim ahead of common. */
  rank: number;
  floor: number;
  /** What this claim takes when a share of common is worth `v`. Never falls as v rises. */
  at: (v: number) => number;
}
export interface Payout {
  holderId: string;
  label: string;
  amount: number;
}
export interface Waterfall {
  value: number;
  /** What one share of common gets. */
  perCommon: number;
  lines: Payout[];
  byHolder: Map<string, number>;
  /** What the claims ahead of common come to. */
  ahead: number;
}

function claims(book: Ledgerbook, st: State, on: string, vestedOnly: (s: Security) => number): Claim[] {
  const cls = new Map(book.classes.map((c) => [c.id, c]));
  const full = capTable(book, st).full;
  const out: Claim[] = [];
  for (const s of outstanding(st)) {
    const c = cls.get(s.classId);
    if (s.kind === "stock" && c) {
      const n = s.qty * asCommon(c);
      if (c.kind === "preferred") {
        const pref = s.qty * c.issuePrice * c.liqMultiple;
        const cap = c.capMultiple > 0 ? s.qty * c.issuePrice * c.capMultiple : Number.POSITIVE_INFINITY;
        // Participating: the preference and a share of the rest, up to any cap; or convert when that pays more.
        const at = c.participating ? (v: number) => Math.max(Math.min(pref + v * n, cap), v * n) : (v: number) => Math.max(pref, v * n);
        out.push({ holderId: s.holderId, label: c.name, rank: c.seniority, floor: pref, at });
      } else if (c.kind === "profits") {
        out.push({ holderId: s.holderId, label: c.name, rank: -1, floor: 0, at: (v) => Math.max(0, v - c.threshold) * n });
      } else out.push({ holderId: s.holderId, label: c.name, rank: -1, floor: 0, at: (v) => v * n });
    } else if (s.kind === "option" || s.kind === "warrant" || s.kind === "rsu") {
      const n = vestedOnly(s) * asCommon(c);
      const strike = s.kind === "rsu" ? 0 : s.price;
      if (n > 0) out.push({ holderId: s.holderId, label: s.kind === "warrant" ? "Warrants" : s.kind === "rsu" ? "RSUs" : "Options", rank: -1, floor: 0, at: (v) => Math.max(0, v - strike) * n });
    } else if (s.kind === "safe" || s.kind === "note") {
      const owed = s.qty + (s.kind === "note" ? interest(s, on) : 0);
      // At its cap the holder is treated as owning amount / cap of the company; without one it is repaid.
      const n = s.cap > 0 && s.cap > owed ? (full * (owed / s.cap)) / (1 - owed / s.cap) : 0;
      out.push({ holderId: s.holderId, label: s.kind === "safe" ? "SAFEs" : "Notes", rank: s.kind === "note" ? 1000 : 999, floor: owed, at: (v) => Math.max(owed, v * n) });
    }
  }
  return out;
}

/** Rounds to cents so that the parts still add up to the whole: the cents left over go to the largest fractions. */
function toTheCent(xs: number[]): number[] {
  const c = xs.map((x) => Math.floor(x * 100 + 1e-6));
  const over = Math.round(xs.reduce((a, b) => a + b, 0) * 100) - c.reduce((a, b) => a + b, 0);
  const next = xs.map((x, i) => [x * 100 - c[i]!, i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of next.slice(0, Math.max(0, over))) c[i]!++;
  return c.map((x) => x / 100);
}

/**
 * Shares out `value`. Every claim's take rises with what a share of common is worth, so there is exactly one price of
 * common at which the takes add up to the value, and everyone's best choice (convert or not, exercise or not) is
 * already in it. Below the total of the preferences, common gets nothing and the claims are paid in order.
 */
export function waterfall(book: Ledgerbook, st: State, value: number, on: string, vested: (s: Security) => number = (s) => s.qty): Waterfall {
  const cs = claims(book, st, on, vested);
  const ahead = cs.reduce((a, c) => a + c.floor, 0);
  let v = 0;
  let pay: number[];
  if (value <= ahead) {
    pay = cs.map(() => 0);
    let left = Math.max(0, value);
    for (const rank of [...new Set(cs.filter((c) => c.rank >= 0).map((c) => c.rank))].sort((a, b) => b - a)) {
      const due = cs.reduce((a, c) => a + (c.rank === rank ? c.floor : 0), 0);
      const part = due > 0 ? Math.min(1, left / due) : 0;
      cs.forEach((c, i) => {
        if (c.rank === rank) pay[i] = c.floor * part;
      });
      left -= due * part;
    }
  } else {
    const total = (x: number) => cs.reduce((a, c) => a + c.at(x), 0);
    let hi = 1;
    while (total(hi) < value && hi < 1e15) hi *= 2;
    let lo = 0;
    for (let i = 0; i < 200 && hi - lo > hi * 1e-14; i++) {
      const mid = (lo + hi) / 2;
      if (total(mid) < value) lo = mid;
      else hi = mid;
    }
    v = total(hi) < value * (1 - 1e-6) ? 0 : hi;
    pay = cs.map((c) => c.at(v));
  }
  pay = toTheCent(pay);
  const lines = new Map<string, Payout>();
  const byHolder = new Map<string, number>();
  cs.forEach((c, i) => {
    const k = `${c.holderId}|${c.label}`;
    const l = lines.get(k) ?? { holderId: c.holderId, label: c.label, amount: 0 };
    l.amount += pay[i]!;
    lines.set(k, l);
    byHolder.set(c.holderId, (byHolder.get(c.holderId) ?? 0) + pay[i]!);
  });
  return {
    value,
    perCommon: v,
    ahead,
    lines: [...lines.values()].map((l) => ({ ...l, amount: cents(l.amount) })).sort((a, b) => b.amount - a.amount),
    byHolder: new Map([...byHolder].map(([k, x]) => [k, cents(x)] as const).sort((a, b) => b[1] - a[1])),
  };
}

// ---------- a new round ----------

export interface Round {
  /** Value agreed before the new money. */
  pre: number;
  money: number;
  /** Unused plan reserve wanted after the round, percent of the company. */
  pool: number;
  /** Convert SAFEs and notes in this round. */
  convert: boolean;
}
export interface RoundResult {
  price: number;
  post: number;
  newShares: number;
  poolAdded: number;
  converted: { secId: string; no: string; holderId: string; amount: number; price: number; shares: number }[];
  before: number;
  after: number;
  rows: { holderId: string; before: number; after: number; beforePct: number; afterPct: number }[];
}
/**
 * The price per share is the pre-money value over everything outstanding before the new money: all shares, options, the
 * whole plan reserve (topped up as asked) and the shares SAFEs and notes turn into. Those depend on each other, so it is
 * worked round until it settles. SAFE caps are read as post-money caps, the standard form since 2018.
 */
export function round(book: Ledgerbook, st: State, r: Round, on: string): RoundResult | { why: string } {
  if (!(r.pre > 0) || !(r.money >= 0)) return { why: "Give the pre-money value and the new money." };
  if (r.pool < 0 || r.pool >= 60) return { why: "Give a plan reserve between 0% and 60%." };
  const cap = capTable(book, st);
  if (!(cap.full > 0)) return { why: "Nothing has been issued yet." };
  const paper = r.convert ? outstanding(st).filter((s) => s.kind === "safe" || s.kind === "note") : [];
  const owed = paper.map((s) => s.qty + (s.kind === "note" ? interest(s, on) : 0));
  const post = r.pre + r.money;
  let price = r.pre / cap.full;
  let shares = paper.map(() => 0);
  let added = 0;
  let settled = false;
  for (let i = 0; i < 500; i++) {
    const converting = shares.reduce((a, b) => a + b, 0);
    const base = cap.full + added + converting;
    const next = r.pre / base;
    shares = paper.map((s, k) => {
      // Post-money cap: the cap over the company before the new money, conversions included, new reserve not.
      const atCap = s.cap > 0 ? (s.kind === "safe" ? s.cap / (cap.full + converting) : s.cap / cap.full) : Number.POSITIVE_INFINITY;
      return owed[k]! / Math.min(next * (1 - s.discount / 100), atCap);
    });
    const now = shares.reduce((a, b) => a + b, 0);
    const fresh = r.money / next;
    // pool% of everything after the round.
    const others = cap.full - cap.pool + now + fresh;
    added = Math.max(0, (others * r.pool) / 100 / (1 - r.pool / 100) - cap.pool);
    if (Math.abs(next - price) < price * 1e-13 && i > 5) {
      price = next;
      settled = true;
      break;
    }
    price = next;
  }
  if (!settled || !Number.isFinite(price) || !(price > 0)) return { why: "These terms do not work together: the SAFEs, notes and reserve take more than the whole company." };
  const whole = shares.map(Math.floor);
  const newShares = Math.floor(r.money / price);
  const poolAdded = Math.ceil(added - 1e-6);
  const after = cap.full + poolAdded + newShares + whole.reduce((a, b) => a + b, 0);
  const gain = new Map<string, number>();
  paper.forEach((s, k) => gain.set(s.holderId, (gain.get(s.holderId) ?? 0) + whole[k]!));
  const ids = new Set([...cap.rows.map((x) => x.holderId), ...gain.keys()]);
  const rows = [...ids].map((holderId) => {
    const before = cap.rows.find((x) => x.holderId === holderId)?.full ?? 0;
    const n = before + (gain.get(holderId) ?? 0);
    return { holderId, before, after: n, beforePct: (before / cap.full) * 100, afterPct: (n / after) * 100 };
  });
  return {
    price,
    post,
    newShares,
    poolAdded,
    converted: paper.map((s, k) => ({ secId: s.id, no: s.no, holderId: s.holderId, amount: cents(owed[k]!), price: owed[k]! / shares[k]!, shares: whole[k]! })),
    before: cap.full,
    after,
    rows: rows.sort((a, b) => b.after - a.after),
  };
}

// ---------- what a share is worth ----------

export interface ProjectValue {
  id: string;
  name: string;
  pv1p: number;
  pv2p: number;
  at: string;
}
export interface Nav {
  reserves: number;
  other: number;
  debt: number;
  net: number;
  projects: { id: string; name: string; value: number; at: string }[];
  /** Projects picked here that are not in this browser, or have not been valued. */
  missing: string[];
  perCommon: number;
  split: Waterfall;
}
/** Net asset value: the reserves' PV10 (as weighted), plus other assets, less debt, shared out as a sale would be. */
export function nav(book: Ledgerbook, st: State, projects: ProjectValue[], on: string): Nav {
  const w = book.worth;
  const have = new Map(projects.map((p) => [p.id, p]));
  const list = w.projectIds.flatMap((id) => {
    const p = have.get(id);
    return p ? [{ id, name: p.name, at: p.at, value: ((w.set === "1P" ? p.pv1p : p.pv2p) * w.weight) / 100 }] : [];
  });
  const reserves = cents(list.reduce((a, p) => a + p.value, 0));
  const net = cents(reserves + w.otherAssets - w.debt);
  const split = waterfall(book, st, Math.max(0, net), on);
  return { reserves, other: w.otherAssets, debt: w.debt, net, projects: list, missing: w.projectIds.filter((id) => !have.has(id)), perCommon: split.perCommon, split };
}
