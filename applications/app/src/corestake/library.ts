// The document library and Keystone data rooms: who sees which file.

import { type Doc, type DocFile, type Guest, type Holder, type Ledgerbook, newId, type Room } from "./model.ts";

export const FOLDERS = ["Formation and bylaws", "Board and shareholder minutes", "Financial statements", "Tax", "Offering and subscription", "Agreements", "Oil and gas: leases and title", "Oil and gas: reserves", "Bank and loans", "Insurance", "Sent in by holders", "Other"];
export const folders = (book: Pick<Ledgerbook, "folders" | "docs">) => [...new Set([...FOLDERS, ...(book.folders ?? []), ...(book.docs ?? []).map((d) => d.folder)])];

/** Every file kept for a document list, including old versions. */
export const newDoc = (name: string, folder: string, v: DocFile, more: Partial<Doc> = {}): Doc => ({ id: newId("d"), name, folder, date: v.at.slice(0, 10), note: "", versions: [v], share: "none", to: [], opened: {}, ...more });
export const sees = (d: Doc, holderId: string) => d.versions.length > 0 && (d.share === "all" || (d.share === "some" && d.to.includes(holderId)));

export interface PageDoc {
  /** The newest version's file: what the server is asked for. */
  id: string;
  name: string;
  folder: string;
  date: string;
  file: string;
  size: number;
}
const page = (d: Doc, folder = d.folder): PageDoc => ({ id: d.versions[0]!.id, name: d.name, folder, date: d.date, file: d.versions[0]!.file, size: d.versions[0]!.size });
export const docsFor = (book: Ledgerbook, h: Pick<Holder, "id">): PageDoc[] => (book.docs ?? []).filter((d) => sees(d, h.id)).sort((a, b) => b.date.localeCompare(a.date)).map((d) => page(d));

// ---------- data rooms ----------

export const TERMS = "Everything in this data room is confidential. By going in you agree to use it only to evaluate a transaction with the company, to share it only with advisers who need it and are bound to keep it confidential, and to destroy your copies when the company asks. Nothing here is an offer to sell securities or a promise that any figure is complete or correct.";
/** Folders a new room starts with, in the order a buyer or lender of an oil and gas company asks for them. */
export const ROOM_FOLDERS = ["1. Company and ownership", "2. Financial statements and tax", "3. Reserves and engineering", "4. Production and operating costs", "5. Land, leases and title", "6. Contracts and marketing", "7. Bank and debt", "8. Legal, environmental and insurance"];
export const newRoom = (name: string): Room => ({ id: newId("k"), name, welcome: "", open: false, terms: TERMS, items: [], guests: [], questions: [], log: [] });
export const newGuest = (more: Partial<Guest>): Guest => ({ id: newId("g"), name: "", email: "", company: "", until: "", download: false, folders: [], invited: "", agreed: "", lastIn: "", ...more });

/** A room as the server keeps it for its guests: no log, no notes, no other company files. */
export function roomFor(book: Ledgerbook, r: Room) {
  const have = new Map((book.docs ?? []).map((d) => [d.id, d]));
  return {
    id: r.id,
    name: r.name,
    company: book.company.name,
    welcome: r.welcome,
    open: r.open,
    terms: r.terms,
    documents: r.items.flatMap((i) => {
      const d = have.get(i.docId);
      return d?.versions.length ? [page(d, i.folder)] : [];
    }),
    questions: r.questions.map((q) => ({ guest: q.guestId, date: q.at.slice(0, 10), text: q.text, answer: q.answer, everyone: q.everyone && !!q.answer })),
    guests: r.guests.map((g) => ({ id: g.id, email: g.email, until: g.until, download: g.download, folders: g.folders })),
  };
}
export const docOfFile = (book: Ledgerbook, fileId: string) => (book.docs ?? []).find((d) => d.versions.some((v) => v.id === fileId));

/** How interested each guest is: visits, files opened, and the last time they were in. */
export function interest(r: Room) {
  return r.guests.map((g) => {
    const mine = r.log.filter((e) => e.guestId === g.id);
    return { guest: g, visits: mine.filter((e) => e.do === "enter").length, files: new Set(mine.filter((e) => e.do === "doc").map((e) => e.what)).size, asked: r.questions.filter((q) => q.guestId === g.id).length, last: mine.at(-1)?.at ?? "" };
  });
}
export const fileSize = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
