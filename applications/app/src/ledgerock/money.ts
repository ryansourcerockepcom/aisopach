// Distributions: who is owed what on the record date, what is held back for tax, and what goes on each year's forms.

import { cents, holdings, replay } from "./ledger.ts";
import { type Distribution, type Holder, type Ledgerbook, newId, type Payment } from "./model.ts";

/** Backup withholding on a dividend with no Form W-9, and the flat rate on a dividend to a foreign person before any treaty. */
export const BACKUP_RATE = 0.24;
export const FOREIGN_RATE = 0.3;
/** A 1099-DIV goes to anyone paid this much in a year, or anyone tax was held back from. */
export const FORM_1099_DIV_FROM = 10;

export function withholding(kind: Distribution["kind"], h: Holder | undefined, gross: number): { withheld: number; why: string } {
  // A partnership's withholding depends on each partner's share of its income, not on what it pays out, so it is not guessed.
  if (kind !== "dividend") return { withheld: 0, why: "" };
  if (!h || h.tax.form === "none") return { withheld: cents(gross * BACKUP_RATE), why: "No W-9 on file: 24% backup withholding" };
  if (h.tax.form === "w8") return { withheld: cents(gross * FOREIGN_RATE), why: "Foreign holder: 30% unless a treaty rate applies" };
  return { withheld: 0, why: "" };
}

/** Everyone owed on the record date. Record holders at the close of that day are paid. */
export function payees(book: Ledgerbook, d: Pick<Distribution, "record" | "classIds" | "perUnit" | "kind">): Payment[] {
  const out: Payment[] = [];
  const people = new Map(book.holders.map((h) => [h.id, h]));
  for (const [holderId, by] of holdings(replay(book, d.record))) {
    const qty = d.classIds.reduce((a, c) => a + (by.get(c) ?? 0), 0);
    if (!(qty > 0)) continue;
    const gross = cents(qty * d.perUnit);
    const { withheld, why } = withholding(d.kind, people.get(holderId), gross);
    out.push({ holderId, qty, gross, withheld, why, net: cents(gross - withheld), status: "due", ref: "", on: "" });
  }
  const name = (p: Payment) => people.get(p.holderId)?.name ?? "";
  return out.sort((a, b) => b.gross - a.gross || name(a).localeCompare(name(b)));
}
/** The amount a share that pays out `total`, to six decimals. */
export function perUnitFor(book: Ledgerbook, d: Pick<Distribution, "record" | "classIds">, total: number): number {
  let qty = 0;
  for (const by of holdings(replay(book, d.record)).values()) for (const c of d.classIds) qty += by.get(c) ?? 0;
  return qty > 0 ? Math.floor((total / qty) * 1e6) / 1e6 : 0;
}
export const newDistribution = (book: Ledgerbook, on: string): Distribution => ({
  id: newId("d"),
  name: "",
  classIds: [],
  kind: book.company.tax === "corporation" ? "dividend" : "partner",
  record: on,
  pay: on,
  approved: "",
  perUnit: 0,
  payments: [],
  declared: false,
});
/** Fixes who is paid and how much. Later transfers do not change it. */
export const declare = (book: Ledgerbook, d: Distribution): Distribution => ({ ...d, declared: true, payments: payees(book, d) });

export const totals = (ps: readonly Payment[]) => ({
  gross: cents(ps.reduce((a, p) => a + p.gross, 0)),
  withheld: cents(ps.reduce((a, p) => a + p.withheld, 0)),
  net: cents(ps.reduce((a, p) => a + p.net, 0)),
});

export interface YearLine {
  holderId: string;
  dividends: number;
  returned: number;
  partner: number;
  withheld: number;
  /** A 1099-DIV is due. */
  form: boolean;
}
/** What each holder was paid in a calendar year, by pay date. */
export function taxYear(book: Ledgerbook, year: number): YearLine[] {
  const m = new Map<string, YearLine>();
  for (const d of book.distributions) {
    if (!d.declared || Number(d.pay.slice(0, 4)) !== year) continue;
    for (const p of d.payments) {
      const y = m.get(p.holderId) ?? { holderId: p.holderId, dividends: 0, returned: 0, partner: 0, withheld: 0, form: false };
      if (d.kind === "dividend") y.dividends = cents(y.dividends + p.gross);
      else if (d.kind === "return") y.returned = cents(y.returned + p.gross);
      else y.partner = cents(y.partner + p.gross);
      y.withheld = cents(y.withheld + p.withheld);
      m.set(p.holderId, y);
    }
  }
  for (const y of m.values()) y.form = y.dividends + y.returned >= FORM_1099_DIV_FROM || y.withheld > 0;
  return [...m.values()].sort((a, b) => b.dividends + b.returned + b.partner - (a.dividends + a.returned + a.partner));
}
