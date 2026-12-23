// A holder's own page: what is put on it, and taking in what the holder did there.
//
// A page is only ever made from that one holder's record. It never carries another holder's name or figures, a tax number,
// or the company's private notes.

import { today } from "./dates.ts";
import { capTable, replay } from "./ledger.ts";
import { fill, values } from "./messages.ts";
import { INTEREST, interestsOf } from "./interests.ts";
import { docOfFile, docsFor, type PageDoc } from "./library.ts";
import { type Choice, type Holder, type Ledgerbook, newId, type Room, type SentFile } from "./model.ts";
import { type SignEvent, takeSign } from "./resolutions.ts";
import { isOpenService, newService, papersMissing, serviceOf, STATUS } from "./services.ts";
import { type Line, statementLines } from "./output.ts";

export interface Packet {
  company: { name: string; contact: string; email: string; phone: string };
  name: string;
  on: string;
  lines: Line[];
  /** Percent of the company fully diluted, and of the votes. */
  percent: number;
  votes: number;
  messages: { id: string; date: string; subject: string; body: string; ack: boolean }[];
  ballots: { id: string; title: string; closes: string; votes: number; proposals: { id: string; title: string; text: string }[]; mine: Record<string, Choice> | null }[];
  payments: { date: string; name: string; gross: number; withheld: number; net: number; status: string }[];
  questions: { date: string; text: string; replies: { date: string; text: string }[] }[];
  emailOk: boolean;
  documents: PageDoc[];
  /** Oil and gas interests, in percent, before payout and after. */
  interests: { property: string; place: string; kind: string; cost: number; revenue: number; profit: number; costAfter: number; revenueAfter: number; profitAfter: number; payout: string }[];
  /** What each month's production paid them. */
  months: { month: string; property: string; kind: string; revenue: number; costs: number; net: number }[];
  requests: { id: string; no: number; title: string; date: string; status: string; open: boolean; needs: string[]; outcome: string; words: { date: string; us: boolean; text: string }[] }[];
}
export function packetFor(book: Ledgerbook, h: Holder, on: string): Packet {
  const cap = capTable(book, replay(book, on));
  const r = cap.rows.find((x) => x.holderId === h.id);
  const messages = book.messages
    .filter((m) => m.deliveries.some((d) => d.holderId === h.id))
    .slice(-12)
    .map((m) => {
      const v = values(book, h, { on: m.created.slice(0, 10), meeting: book.meetings.find((x) => x.id === m.meetingId), distribution: book.distributions.find((x) => x.id === m.distributionId) });
      return { id: m.id, date: m.created.slice(0, 10), subject: fill(m.subject, v), body: fill(m.body, v), ack: m.ack };
    });
  return {
    company: { name: book.company.name, contact: book.company.contact, email: book.company.contactEmail, phone: book.company.contactPhone },
    name: h.name,
    on,
    lines: statementLines(book, h.id, on),
    percent: cap.full ? (100 * (r?.full ?? 0)) / cap.full : 0,
    votes: cap.votes ? (100 * (r?.votes ?? 0)) / cap.votes : 0,
    messages: messages.reverse(),
    ballots: book.meetings
      .filter((m) => !m.closed && m.record <= on && m.date >= on)
      .flatMap((m) => {
        const votes = capTable(book, replay(book, m.record)).rows.find((x) => x.holderId === h.id)?.votes ?? 0;
        return votes > 0 ? [{ id: m.id, title: m.title, closes: m.date, votes, proposals: m.proposals.map(({ id, title, text }) => ({ id, title, text })), mine: m.ballots[h.id]?.choices ?? null }] : [];
      }),
    payments: book.distributions
      .filter((d) => d.declared)
      .flatMap((d) => d.payments.filter((p) => p.holderId === h.id).map((p) => ({ date: d.pay, name: d.name, gross: p.gross, withheld: p.withheld, net: p.net, status: p.status })))
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 40),
    questions: book.inquiries.filter((q) => q.holderId === h.id).slice(-10).reverse().map((q) => ({ date: q.received, text: q.text, replies: q.replies.map((x) => ({ date: x.at.slice(0, 10), text: x.text })) })),
    emailOk: h.eConsent,
    documents: docsFor(book, h).slice(0, 200),
    interests: interestsOf(book, replay(book, on).divisions, h.id).map((x) => ({
      property: x.property.name,
      place: x.property.place,
      kind: INTEREST[x.kind],
      cost: x.before.cost,
      revenue: x.before.revenue,
      profit: x.before.profit,
      costAfter: x.after.cost,
      revenueAfter: x.after.revenue,
      profitAfter: x.after.profit,
      payout: x.payout,
    })),
    months: (book.properties ?? [])
      .flatMap((p) => p.statements.flatMap((m) => m.lines.filter((l) => l.holderId === h.id).map((l) => ({ month: m.month, property: p.name, kind: INTEREST[l.kind], revenue: l.revenue + l.profit, costs: l.costs, net: l.net }))))
      .sort((a, b) => b.month.localeCompare(a.month))
      .slice(0, 60),
    requests: (book.service ?? [])
      .filter((r) => r.holderId === h.id)
      .slice(-30)
      .reverse()
      .map((r) => ({
        id: r.id,
        no: r.no,
        title: serviceOf(r.kind).title,
        date: r.received,
        status: r.status === "waiting" ? "Waiting for you" : r.status === "received" ? "Received" : STATUS[r.status],
        open: isOpenService(r),
        needs: isOpenService(r) ? papersMissing(r).map((p) => p.label) : [],
        outcome: r.outcome,
        // Notes inside the desk stay inside it.
        words: r.thread.filter((t) => !t.inside).map((t) => ({ date: t.at.slice(0, 10), us: t.from === "holder", text: t.text })),
      })),
  };
}
/** Everyone with a login, or who has been sent a link, and so has a page to keep up to date. */
export const pageHolders = (book: Ledgerbook) => {
  const ids = new Set(book.messages.flatMap((m) => m.deliveries.filter((d) => d.channel === "email" && ["sent", "opened", "answered"].includes(d.state)).map((d) => d.holderId)));
  for (const id of book.logins ?? []) ids.add(id);
  return book.holders.filter((h) => ids.has(h.id));
};

/** Something a holder did on their page. `at` is in seconds. */
export type HolderEvent = { id: string; holder: string; at: number } & (
  | { do: "open" }
  | { do: "ack"; message: string }
  | { do: "vote"; meeting: string; choices: Record<string, Choice> }
  | { do: "write"; kind: string; text: string }
  | { do: "details"; text: string }
  | { do: "consent"; yes: boolean }
  | { do: "doc"; document: string }
  | { do: "submit"; request: string; service: string; fields: Record<string, string>; files: SentFile[] }
  | { do: "reply"; request: string; text: string; files: SentFile[] }
);
/** Something a guest did in a data room. */
export type GuestEvent = { id: string; room: string; guest: string; at: number; do: "enter" | "agree" | "doc" | "ask"; what: string };
export type InboxEvent = HolderEvent | GuestEvent | SignEvent;
const ofGuest = (e: InboxEvent): e is GuestEvent => "room" in e;
const ofSigner = (e: InboxEvent): e is SignEvent => "paper" in e;
const ROOM_LOG = 5000;
const TAKEN = 2000;
export function takeIn(book: Ledgerbook, events: InboxEvent[]): Ledgerbook {
  const had = new Set(book.taken);
  const fresh = events.filter((e) => !had.has(e.id) && (ofSigner(e) ? (book.resolutions ?? []).some((r) => r.id === e.paper) : ofGuest(e) ? (book.rooms ?? []).some((r) => r.id === e.room) : book.holders.some((h) => h.id === e.holder))).sort((a, b) => a.at - b.at);
  if (!fresh.length) return book;
  let b = book;
  const note = (at: string, who: string, about: string, what: string) => (b = { ...b, activity: [...b.activity, { at, by: who, about, what }] });
  for (const e of fresh) {
    const when = new Date(e.at * 1000);
    const at = when.toISOString();
    const day = today(when);
    if (ofSigner(e)) {
      b = takeSign(b, e);
      continue;
    }
    if (ofGuest(e)) {
      b = { ...b, rooms: b.rooms!.map((r) => (r.id !== e.room ? r : guestDid(b, r, e, at, day))) };
      continue;
    }
    const name = b.holders.find((h) => h.id === e.holder)!.name;
    // Anything they do is contact, which keeps their shares from being treated as abandoned.
    b = { ...b, holders: b.holders.map((h) => (h.id === e.holder ? { ...h, lastContact: h.lastContact > day ? h.lastContact : day, undeliverable: false } : h)) };
    if (e.do === "open" || e.do === "ack")
      b = {
        ...b,
        messages: b.messages.map((m) =>
          e.do === "ack" && m.id !== e.message
            ? m
            : {
                ...m,
                deliveries: m.deliveries.map((d) =>
                  d.holderId !== e.holder || m.created > at ? d : { ...d, state: d.state === "sent" ? ("opened" as const) : d.state, opened: d.opened ?? at, ...(e.do === "ack" ? { acknowledged: d.acknowledged ?? at } : {}) },
                ),
              },
        ),
      };
    else if (e.do === "vote") {
      const m = b.meetings.find((x) => x.id === e.meeting);
      if (!m || m.closed) note(at, name, m?.title ?? "Votes", "Voted after voting had closed: not counted");
      else {
        b = { ...b, meetings: b.meetings.map((x) => (x.id === m.id ? { ...x, ballots: { ...x.ballots, [e.holder]: { at, by: "holder", choices: e.choices } } } : x)) };
        note(at, name, m.title, m.ballots[e.holder] ? "Changed their vote on their page" : "Voted on their page");
      }
    } else if (e.do === "write" || e.do === "details") {
      b = { ...b, inquiries: [...b.inquiries, { id: newId("q"), holderId: e.holder, received: day, kind: e.do === "details" ? "address" : e.kind, text: e.text, source: "page", replies: [], closed: "" }] };
      note(at, name, "Questions", e.do === "details" ? "Sent new contact details" : "Sent a question");
    } else if (e.do === "doc") {
      const d = docOfFile(b, e.document);
      if (d && !d.opened[e.holder]) {
        b = { ...b, docs: b.docs!.map((x) => (x.id === d.id ? { ...x, opened: { ...x.opened, [e.holder]: at } } : x)) };
        note(at, name, d.name, "Opened the document on their page");
      }
    } else if (e.do === "submit") {
      const fields = Object.fromEntries(Object.entries(e.fields).filter(([k]) => k !== "words"));
      const words = e.fields.words?.trim();
      const r = newService(b, { id: e.request, kind: e.service, holderId: e.holder, received: day, source: "page", fields, files: e.files, thread: words ? [{ at, by: name, from: "holder", text: words, inside: false }] : [] });
      b = { ...b, service: [...(b.service ?? []), r] };
      note(at, name, `Request R-${r.no}`, `Asked for: ${serviceOf(r.kind).title}`);
    } else if (e.do === "reply") {
      const r = b.service?.find((x) => x.id === e.request);
      if (r) {
        const text = [e.text, e.files.length ? `Sent ${e.files.map((f) => f.file).join(", ")}` : ""].filter(Boolean).join("\n");
        const next = { ...r, files: [...r.files, ...e.files], thread: [...r.thread, { at, by: name, from: "holder" as const, text, inside: false }], status: r.status === "waiting" ? ("review" as const) : r.status };
        b = { ...b, service: b.service!.map((x) => (x.id === r.id ? next : x)) };
        note(at, name, `Request R-${r.no}`, isOpenService(r) ? "Added to their request" : "Wrote about a closed request");
      }
    } else {
      b = { ...b, holders: b.holders.map((h) => (h.id === e.holder ? { ...h, eConsent: e.yes } : h)) };
      note(at, name, name, e.yes ? "Agreed to notices by email" : "Asked for letters instead of email");
    }
  }
  return { ...b, taken: [...(b.taken ?? []), ...fresh.map((e) => e.id)].slice(-TAKEN), updated: new Date().toISOString() };
}

function guestDid(book: Ledgerbook, r: Room, e: GuestEvent, at: string, day: string): Room {
  const what = e.do === "doc" ? (docOfFile(book, e.what)?.name ?? "A document since deleted") : e.do === "ask" ? e.what : "";
  return {
    ...r,
    guests: r.guests.map((g) => (g.id === e.guest ? { ...g, lastIn: day, ...(e.do === "agree" ? { agreed: day } : {}) } : g)),
    questions: e.do === "ask" ? [...r.questions, { id: newId("q"), guestId: e.guest, at, text: e.what, answer: "", everyone: false }] : r.questions,
    log: [...r.log, { at, guestId: e.guest, do: e.do, what }].slice(-ROOM_LOG),
  };
}
