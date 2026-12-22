// A holder's own page: what is put on it, and taking in what the holder did there.
//
// A page is only ever made from that one holder's record. It never carries another holder's name or figures, a tax number,
// or the company's private notes.

import { today } from "./dates.ts";
import { capTable, replay } from "./ledger.ts";
import { fill, values } from "./messages.ts";
import { type Choice, type Holder, type Ledgerbook, newId } from "./model.ts";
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
  };
}
/** Everyone who has been sent a link, and so has a page to keep up to date. */
export const pageHolders = (book: Ledgerbook) => {
  const ids = new Set(book.messages.flatMap((m) => m.deliveries.filter((d) => d.channel === "email" && ["sent", "opened", "answered"].includes(d.state)).map((d) => d.holderId)));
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
);
const TAKEN = 2000;
export function takeIn(book: Ledgerbook, events: HolderEvent[]): Ledgerbook {
  const had = new Set(book.taken);
  const fresh = events.filter((e) => !had.has(e.id) && book.holders.some((h) => h.id === e.holder)).sort((a, b) => a.at - b.at);
  if (!fresh.length) return book;
  let b = book;
  const note = (at: string, who: string, about: string, what: string) => (b = { ...b, activity: [...b.activity, { at, by: who, about, what }] });
  for (const e of fresh) {
    const when = new Date(e.at * 1000);
    const at = when.toISOString();
    const day = today(when);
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
    } else {
      b = { ...b, holders: b.holders.map((h) => (h.id === e.holder ? { ...h, eConsent: e.yes } : h)) };
      note(at, name, name, e.yes ? "Agreed to notices by email" : "Asked for letters instead of email");
    }
  }
  return { ...b, taken: [...(b.taken ?? []), ...fresh.map((e) => e.id)].slice(-TAKEN), updated: new Date().toISOString() };
}
