// The words a company uses for itself: a corporation has a board, stockholders and a charter; an LLC has managers or
// members and an operating agreement. Resolutions, certificates and filings are all written through these.

import { capTable, replay } from "./ledger.ts";
import { isDate, longDate } from "./dates.ts";
import type { Ledgerbook, Officer } from "./model.ts";

export type Entity = "corporation" | "llc" | "partnership";
export interface Words {
  entity: Entity;
  /** the Corporation, the Company, the Partnership */
  it: string;
  /** Who decides day to day. */
  board: string;
  director: string;
  directors: string;
  holder: string;
  holders: string;
  share: string;
  charter: string;
  bylaws: string;
  /** The law a written consent rests on. */
  boardLaw: string;
  holderLaw: string;
}
const lower = (s: string) => s.trim().toLowerCase();
const LONG: Record<string, string> = { de: "delaware", tx: "texas", ok: "oklahoma", nm: "new mexico", nv: "nevada", co: "colorado", la: "louisiana", wy: "wyoming" };
export const stateOf = (book: Pick<Ledgerbook, "company">) => LONG[lower(book.company.state)] ?? lower(book.company.state);
export function entityOf(book: Pick<Ledgerbook, "company">): Entity {
  const t = lower(book.company.type);
  if (/partner|\bl\.?l?\.?p\b/.test(t)) return "partnership";
  if (/limited liability|\bl\.?l\.?c\b/.test(t)) return "llc";
  return "corporation";
}
/** In office on a day. */
export const serving = (o: Officer, on: string) => (!o.from || o.from <= on) && (!o.until || o.until >= on);
export const officers = (book: Ledgerbook, on: string) => (book.officers ?? []).filter((o) => serving(o, on));
/** An LLC with no managers on record is run by its members. */
export const memberRun = (book: Ledgerbook, on: string) => entityOf(book) === "llc" && !officers(book, on).some((o) => o.role === "manager" || o.role === "director");
export const runs = (o: Officer) => o.role !== "officer";

export function wordsFor(book: Ledgerbook, on: string): Words {
  const e = entityOf(book);
  const s = stateOf(book);
  if (e === "corporation")
    return {
      entity: e, it: "the Corporation", board: "the Board of Directors", director: "director", directors: "directors", holder: s === "texas" ? "shareholder" : "stockholder", holders: s === "texas" ? "shareholders" : "stockholders", share: "shares",
      charter: s === "delaware" ? "certificate of incorporation" : s === "texas" ? "certificate of formation" : "articles of incorporation", bylaws: "bylaws",
      boardLaw: s === "delaware" ? "Section 141(f) of the Delaware General Corporation Law" : s === "texas" ? "Section 6.201 of the Texas Business Organizations Code" : "the corporation law of its state",
      holderLaw: s === "delaware" ? "Section 228 of the Delaware General Corporation Law" : s === "texas" ? "Chapter 6 of the Texas Business Organizations Code" : "the corporation law of its state",
    };
  const charter = s === "texas" ? "certificate of formation" : e === "partnership" ? "certificate of limited partnership" : s === "delaware" ? "certificate of formation" : "articles of organization";
  const law = s === "texas" ? "the Texas Business Organizations Code" : s === "delaware" ? (e === "llc" ? "the Delaware Limited Liability Company Act" : "the Delaware Revised Uniform Limited Partnership Act") : "the law of its state";
  if (e === "partnership") return { entity: e, it: "the Partnership", board: "the General Partner", director: "general partner", directors: "general partners", holder: "partner", holders: "partners", share: "partnership interests", charter, bylaws: "partnership agreement", boardLaw: law, holderLaw: law };
  const m = memberRun(book, on);
  return { entity: e, it: "the Company", board: m ? "the Members" : "the Managers", director: m ? "member" : "manager", directors: m ? "members" : "managers", holder: "member", holders: "members", share: "units", charter, bylaws: s === "texas" ? "company agreement" : "operating agreement", boardLaw: law, holderLaw: law };
}

/** Everyone who holds votes on a day, largest first. */
export function voters(book: Ledgerbook, on: string) {
  const cap = capTable(book, replay(book, on));
  return cap.rows.filter((r) => r.votes > 0).map((r) => ({ holder: book.holders.find((h) => h.id === r.holderId)!, votes: r.votes })).filter((r) => r.holder).sort((a, b) => b.votes - a.votes);
}

export const money = (s: string) => {
  const n = Number(s.replace(/[$,\s]/g, ""));
  return s.trim() && Number.isFinite(n) ? `$${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 6 })}` : s;
};
export const count = (s: string) => {
  const n = Number(s.replace(/[,\s]/g, ""));
  return s.trim() && Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 6 }) : s;
};
export const dated = (s: string) => (isDate(s) ? longDate(s) : s);
export const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What the wording is made from: v gives a field written out, or its name in brackets while it is empty. */
export interface Say {
  w: Words;
  company: string;
  state: string;
  v: (id: string) => string;
  has: (id: string) => boolean;
}
