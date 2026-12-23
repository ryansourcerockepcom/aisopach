// Banks and lenders: what is owed, what can still be drawn, interest to date, and covenants.

import { cents } from "./cents.ts";
import { daysBetween } from "./dates.ts";
import { type Covenant, type Ledgerbook, type Loan, type LoanKind, newId } from "./model.ts";

export const LOAN: Record<LoanKind, string> = { rbl: "Reserve-based loan", revolver: "Revolving line", term: "Term loan", mezz: "Mezzanine or second lien", equipment: "Equipment loan", other: "Other debt" };
export const MOVE = { draw: "Drawn", repay: "Principal repaid", interest: "Interest paid", fee: "Fee paid" } as const;

export const newLoan = (more: Partial<Loan> = {}): Loan => ({
  id: newId("l"), lender: "", holderId: "", contact: "", email: "", phone: "", kind: "rbl", rank: 1, commitment: 0, base: null, baseOn: "", nextBase: "", rate: 0, rateText: "", dayCount: 360,
  start: "", matures: "", collateral: "", covenants: [], moves: [], notes: "", ...more,
});

const moves = (l: Loan, on: string) => l.moves.filter((m) => m.date <= on).sort((a, b) => a.date.localeCompare(b.date));
/** Principal owed at the close of `on`. */
export const balance = (l: Loan, on: string) => cents(moves(l, on).reduce((a, m) => a + (m.kind === "draw" ? m.amount : m.kind === "repay" ? -m.amount : 0), 0));
/** What the borrowing base and the commitment allow. */
export const limit = (l: Loan) => (l.base == null ? l.commitment : l.commitment ? Math.min(l.base, l.commitment) : l.base);
/** Below zero: owed more than the borrowing base allows. */
export const available = (l: Loan, on: string) => cents(limit(l) - balance(l, on));

/** Interest built up and not yet paid: simple interest on each day's balance at today's rate, less every payment of interest. */
export function accrued(l: Loan, on: string): number {
  let bal = 0;
  let at = "";
  let sum = 0;
  const step = (to: string) => {
    if (at && to > at) sum += (bal * l.rate * daysBetween(at, to)) / 100 / l.dayCount;
    at = to;
  };
  for (const m of moves(l, on)) {
    step(m.date);
    if (m.kind === "draw") bal += m.amount;
    else if (m.kind === "repay") bal -= m.amount;
    else if (m.kind === "interest") sum -= m.amount;
  }
  step(on);
  return Math.max(0, cents(sum));
}
/** Principal and interest on every loan. */
export const owed = (book: Pick<Ledgerbook, "loans">, on: string) => cents((book.loans ?? []).reduce((a, l) => a + balance(l, on) + accrued(l, on), 0));

export const kept = (c: Covenant): boolean | null => (c.actual == null ? null : c.test === "min" ? c.actual >= c.limit : c.actual <= c.limit);
/** How far inside the limit it is, as a percent of the limit. Below zero: broken. */
export const headroom = (c: Covenant): number | null => (c.actual == null || !c.limit ? null : ((c.test === "min" ? c.actual - c.limit : c.limit - c.actual) / Math.abs(c.limit)) * 100);
/** A move that cannot be: more repaid than owed, or drawn past the limit. */
export function moveFault(l: Loan, kind: keyof typeof MOVE, amount: number, date: string): string | null {
  if (!(amount > 0)) return "Give an amount above zero.";
  const next = { ...l, moves: [...l.moves, { id: "", date, kind, amount, note: "" }] };
  // Later moves count too, so one dated in the past cannot make a later balance wrong.
  for (const d of [date, ...l.moves.map((m) => m.date).filter((x) => x > date)]) {
    if (balance(next, d) < 0) return "That repays more than is owed.";
    if (kind === "draw" && limit(l) > 0 && balance(next, d) > limit(l)) return `That passes what can be drawn: ${available(l, d).toLocaleString("en-US", { style: "currency", currency: "USD" })} is left.`;
  }
  return null;
}
