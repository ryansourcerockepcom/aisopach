// Writing to holders: templates, who gets one, the blanks filled in for each person, and what came of it.

import { INACTIVE_MONTHS, isInactive } from "./compliance.ts";
import { longDate } from "./dates.ts";
import { capTable, outstanding, replay, stock } from "./ledger.ts";
import { type Channel, type Company, type Delivery, type Distribution, type Holder, type Ledgerbook, type Meeting, type Message, newId, type Relationship } from "./model.ts";
import { className, nameOf } from "./reports.ts";

export interface Template {
  id: string;
  name: string;
  group: "Routine" | "Ownership" | "Money" | "Meetings" | "News";
  what: string;
  subject: string;
  body: string;
  ack?: boolean;
  statement?: boolean;
  /** Needs a meeting or a distribution picked. */
  needs?: "meeting" | "distribution";
  audience?: Partial<Audience>;
}
export const TEMPLATES: Template[] = [
  { id: "blank", name: "Blank message", group: "Routine", what: "Start from nothing", subject: "", body: "Dear {{first name}},\n\n\n\n{{contact}}\n{{company}}" },
  {
    id: "welcome", name: "Welcome a new holder", group: "Ownership", what: "Confirms the holding and shows them their page", statement: true,
    subject: "Your ownership in {{company}}",
    body: "Dear {{first name}},\n\nThank you for your investment in {{company}}. Our ownership record shows you holding:\n\n{{holdings}}\n\nYour own page has your current statement. You can also use it to update your details and to write to us. Please check that your name and holding are right, and tell us within 30 days if anything is not.\n\n{{contact}}\n{{company}}",
  },
  {
    id: "statement", name: "Statement of holdings", group: "Ownership", what: "A periodic statement to every holder", statement: true,
    subject: "Your {{company}} statement as of {{date}}",
    body: "Dear {{first name}},\n\nYour statement of holdings in {{company}} as of {{date}} is ready:\n\n{{holdings}}\n\nPlease tell us promptly if anything looks wrong, or if your address, email or tax details have changed.\n\n{{contact}}\n{{company}}",
  },
  {
    id: "uncertificated", name: "Notice of shares without a certificate", group: "Ownership", what: "The written notice that goes with book-entry shares", statement: true,
    subject: "Notice about your {{company}} shares held in book entry",
    body: "Dear {{first name}},\n\nThis notice confirms that the following are registered in your name on the books of {{company}} without a paper certificate:\n\n{{holdings}}\n\nRestrictions on transfer:\n{{legends}}\n\nThe company will furnish without charge, to each holder who asks, the powers, designations, preferences and rights of each class, and the limits on them.\n\nThis notice is a record of the holder's rights as of the time it was issued. It gives the holder no rights by itself, and it is neither a negotiable instrument nor a security.\n\n{{contact}}\n{{company}}",
  },
  {
    id: "taxform", name: "Ask for a tax form", group: "Money", what: "Form W-9 or W-8, to anyone without one", audience: { filter: "notax" },
    subject: "{{company}} needs your tax form",
    body: "Dear {{first name}},\n\nWe do not have a tax form on file for you. Please complete IRS Form W-9 (or the right Form W-8 if you are not a US person). Without one we may have to hold back part of any payment to you and send it to the IRS.\n\nPlease do not email the form: it carries your tax number. Write to us from your page and we will arrange a safe way to send it.\n\n{{contact}}\n{{company}}",
  },
  {
    id: "payment", name: "Distribution notice", group: "Money", what: "Tells each holder what they are being paid", needs: "distribution",
    subject: "{{distribution}}: your payment from {{company}}",
    body: "Dear {{first name}},\n\n{{company}} has declared {{distribution}}, payable on {{pay date}} to holders of record on {{record date}}.\n\nYour units or shares: {{paid on}}\nAmount for each: {{per unit}}\nGross amount: {{gross}}\nTax held back: {{withheld}}\nPayment to you: {{net}}\n\nPlease keep this for your tax records.\n\n{{contact}}\n{{company}}",
  },
  {
    id: "yearend", name: "Tax documents are ready", group: "Money", what: "Year-end 1099 or K-1 notice",
    subject: "Your {{company}} tax documents",
    body: "Dear {{first name}},\n\nYour tax documents from {{company}} for last year are ready. Please check that we have your current address, and write to us from your page if you have not received them within ten days.\n\n{{contact}}\n{{company}}",
  },
  {
    id: "meeting", name: "Notice of meeting and ballot", group: "Meetings", what: "The meeting, what is being voted on, and a link to vote", needs: "meeting", audience: { filter: "voters" },
    subject: "Notice of {{meeting}}",
    body: "Dear {{first name}},\n\nYou are invited to {{meeting}} of {{company}} on {{meeting date}}{{meeting place}}. Holders of record on {{meeting record}} may vote. You have {{votes}} votes.\n\nTo be voted on:\n{{proposals}}\n\nYou can vote now on your page. You can change your vote until voting closes.\n\n{{contact}}\n{{company}}",
  },
  {
    id: "consent", name: "Request for written consent", group: "Meetings", what: "Asks holders to approve without a meeting", needs: "meeting", audience: { filter: "voters" },
    subject: "Your consent is requested: {{meeting}}",
    body: "Dear {{first name}},\n\n{{company}} asks for your written consent to the following, in place of a meeting:\n\n{{proposals}}\n\nHolders of record on {{meeting record}} may act. You have {{votes}} votes. Please give your answer on your page by {{meeting date}}.\n\n{{contact}}\n{{company}}",
  },
  {
    id: "reminder", name: "Reminder to vote", group: "Meetings", what: "Goes only to those who have not voted", needs: "meeting", audience: { filter: "notvoted" },
    subject: "Please vote: {{meeting}}",
    body: "Dear {{first name}},\n\nWe have not received your vote on {{meeting}}, which closes on {{meeting date}}. You have {{votes}} votes, and it takes about a minute on your page.\n\n{{contact}}\n{{company}}",
  },
  {
    id: "contact", name: "Keep your shares active", group: "Routine", what: "To holders silent for 18 months, before a state can claim their shares", ack: true, audience: { filter: "inactive" },
    subject: "Action needed to protect your {{company}} shares",
    body: "Dear {{first name}},\n\nWe have not heard from you since {{last contact}}. Your account is therefore inactive.\n\nSome states treat inactive accounts as unclaimed or abandoned property. After a time, they can require us to hand your shares over to the state.\n\nTo keep your account active, open your page and confirm that you received this message. You can also reply to us there, or write or call.\n\n{{holdings}}\n\n{{contact}}\n{{company}}",
  },
  {
    id: "details", name: "Check your details", group: "Routine", what: "Yearly check of address, email and status", ack: true,
    subject: "Please check your details with {{company}}",
    body: "Dear {{first name}},\n\nOnce a year we ask every holder to check what we have on file:\n\nName: {{name}}\nAddress: {{address}}\nEmail: {{email}}\n\nIf this is right, confirm it on your page. If anything has changed, send us the new details from there.\n\n{{contact}}\n{{company}}",
  },
  {
    id: "update", name: "Operations update", group: "News", what: "Drilling, production and money, with headings to fill in",
    subject: "{{company}} update, {{month}}",
    body: "Dear {{first name}},\n\nHighlights\n\n\nProduction\n\n\nDrilling and workovers\n\n\nCash and debt\n\n\nWhat comes next\n\n\nThank you for your support.\n\n{{contact}}\n{{company}}",
  },
  {
    id: "offer", name: "Right to take part in a new issue", group: "News", what: "Offers holders their share of a new round, for counsel to complete", ack: true,
    subject: "Your right to take part in {{company}}'s new issue",
    body: "Dear {{first name}},\n\n{{company}} intends to issue new securities. Under our agreement you may buy your share, which is {{percent}} of the company fully diluted.\n\nTerms:\n\nPrice:\n\nAnswer by:\n\nThis is a notice of your right. It is not an offer to anyone who does not hold that right.\n\n{{contact}}\n{{company}}",
  },
];

export type Filter = "all" | "voters" | "notvoted" | "notax" | "inactive" | "unaccredited" | "optionees" | "payees";
export interface Audience {
  filter: Filter;
  classId: string;
  relationship: Relationship | "";
  state: string;
  tag: string;
  /** Fully diluted percent, at least. */
  min: number;
  /** Names picked by hand; when any are, only they get it. */
  only: string[];
  except: string[];
}
export const EVERYONE: Audience = { filter: "all", classId: "", relationship: "", state: "", tag: "", min: 0, only: [], except: [] };
export const FILTERS: Record<Filter, string> = {
  all: "Every current holder",
  voters: "Everyone who can vote",
  notvoted: "Everyone who has not voted yet",
  payees: "Everyone paid by the distribution",
  notax: "Holders with no tax form",
  inactive: `Holders silent for ${INACTIVE_MONTHS} months`,
  unaccredited: "Holders not shown to be accredited",
  optionees: "People with options, warrants or RSUs",
};

export interface Context {
  on: string;
  meeting?: Meeting;
  distribution?: Distribution;
}
export function audience(book: Ledgerbook, a: Audience, c: Context): Holder[] {
  const st = replay(book, c.on);
  const cap = capTable(book, st);
  const live = new Set(outstanding(st).map((s) => s.holderId));
  if (a.only.length) return book.holders.filter((h) => a.only.includes(h.id));
  const votes = c.meeting ? new Map(capTable(book, replay(book, c.meeting.record)).rows.map((r) => [r.holderId, r.votes])) : new Map(cap.rows.map((r) => [r.holderId, r.votes]));
  const paid = new Set(c.distribution?.payments.map((p) => p.holderId));
  return book.holders
    .filter((h) => {
      if (a.except.includes(h.id)) return false;
      // Someone paid, or entitled to vote on the record date, may since have sold.
      const v = votes.get(h.id) ?? 0;
      if (a.filter === "payees") {
        if (!paid.has(h.id)) return false;
      } else if (a.filter === "voters" || a.filter === "notvoted") {
        if (!(v > 0) || (a.filter === "notvoted" && c.meeting?.ballots[h.id])) return false;
      } else if (!live.has(h.id)) return false;
      if (a.filter === "notax" && h.tax.form !== "none") return false;
      if (a.filter === "inactive" && !isInactive(h, c.on)) return false;
      if (a.filter === "unaccredited" && h.accredited === true) return false;
      if (a.filter === "optionees" && !(cap.rows.find((r) => r.holderId === h.id)?.options ?? 0)) return false;
      if (a.classId && !stock(st).some((s) => s.holderId === h.id && s.classId === a.classId)) return false;
      if (a.relationship && h.relationship !== a.relationship) return false;
      if (a.state && h.address.state.toUpperCase() !== a.state.toUpperCase()) return false;
      if (a.tag && !h.tags.includes(a.tag)) return false;
      if (a.min > 0 && ((cap.rows.find((r) => r.holderId === h.id)?.full ?? 0) / (cap.full || 1)) * 100 < a.min) return false;
      return true;
    })
    .sort((x, y) => x.name.localeCompare(y.name));
}
export function describe(book: Ledgerbook, a: Audience): string {
  if (a.only.length) return a.only.length === 1 ? nameOf(book, a.only[0]!) : `${a.only.length} holders picked by hand`;
  return [FILTERS[a.filter], a.classId && `with ${className(book, a.classId)}`, a.relationship && `${a.relationship}s only`, a.state && `in ${a.state}`, a.tag && `tagged ${a.tag}`, a.min > 0 && `owning ${a.min}% or more`, a.except.length && `except ${a.except.length}`].filter(Boolean).join(", ");
}

const money = (x: number) => `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qty = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 6 });
/** What each blank is, for the insert menu. */
export const BLANKS: [string, string][] = [
  ["name", "Full name of record"], ["first name", "First name, or the full name of a company or trust"], ["holdings", "Everything they hold, a line each"], ["shares", "Total shares or units"], ["percent", "Fully diluted percent"], ["votes", "Votes they have"],
  ["legends", "Restrictions on what they hold"], ["address", "Address on file"], ["email", "Email on file"], ["last contact", "When we last heard from them"], ["company", "Company name"], ["contact", "Your contact person"], ["date", "Today"], ["month", "This month"],
];

/** Every blank's value for one holder. */
export function values(book: Ledgerbook, h: Holder, c: Context): Record<string, string> {
  const st = replay(book, c.on);
  const cap = capTable(book, st);
  const r = cap.rows.find((x) => x.holderId === h.id);
  const mine = outstanding(st).filter((s) => s.holderId === h.id);
  const line = (label: string, x: string) => `  ${label}: ${x}`;
  const kinds = new Map<string, number>();
  for (const s of mine) {
    const k = s.kind === "stock" ? className(book, s.classId) : s.kind === "safe" ? "SAFEs" : s.kind === "note" ? "Convertible notes" : s.kind === "warrant" ? `Warrants on ${className(book, s.classId)}` : s.kind === "rsu" ? "RSUs" : `Options on ${className(book, s.classId)}`;
    kinds.set(k, (kinds.get(k) ?? 0) + s.qty);
  }
  const legends = [...new Set(mine.flatMap((s) => s.legends))].map((l) => book.legends.find((x) => x.id === l)?.text ?? l);
  const person = h.kind === "individual";
  const a = h.address;
  const pay = c.distribution?.payments.find((p) => p.holderId === h.id);
  const ballot = c.meeting ? (capTable(book, replay(book, c.meeting.record)).rows.find((x) => x.holderId === h.id)?.votes ?? 0) : (r?.votes ?? 0);
  return {
    name: h.name,
    "first name": person ? (h.name.split(/\s+/)[0] ?? h.name) : h.name,
    holdings: [...kinds].map(([k, x]) => line(k, k === "SAFEs" || k === "Convertible notes" ? money(x) : qty(x))).join("\n") || "  Nothing at this date",
    shares: qty(mine.filter((s) => s.kind === "stock").reduce((x, s) => x + s.qty, 0)),
    percent: `${((100 * (r?.full ?? 0)) / (cap.full || 1)).toFixed(3)}%`,
    votes: qty(ballot),
    legends: legends.join("\n\n") || "None",
    address: [a.street, a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ") || "none on file",
    email: h.email || "none on file",
    "last contact": h.lastContact || h.added ? longDate(h.lastContact || h.added) : "some time ago",
    company: book.company.name,
    contact: book.company.contact || "Investor Relations",
    date: longDate(c.on),
    month: longDate(c.on).replace(/ \d+,/, ""),
    ...(c.meeting
      ? {
          meeting: c.meeting.title,
          "meeting date": longDate(c.meeting.date),
          "meeting place": c.meeting.place ? `, ${c.meeting.place}` : "",
          "meeting record": longDate(c.meeting.record),
          proposals: c.meeting.proposals.map((p, i) => `  ${i + 1}. ${p.title}${p.text ? `\n     ${p.text}` : ""}`).join("\n"),
        }
      : {}),
    ...(c.distribution
      ? {
          distribution: c.distribution.name,
          "pay date": longDate(c.distribution.pay),
          "record date": longDate(c.distribution.record),
          "per unit": `$${c.distribution.perUnit.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`,
          "paid on": qty(pay?.qty ?? 0),
          gross: money(pay?.gross ?? 0),
          withheld: money(pay?.withheld ?? 0),
          net: money(pay?.net ?? 0),
        }
      : {}),
  };
}
const BLANK = /\{\{\s*([^{}]+?)\s*\}\}/g;
export const fill = (text: string, v: Record<string, string>) => text.replace(BLANK, (all, k: string) => v[k.toLowerCase()] ?? all);
/** A sent message's subject for a list or a report: what is the same for everyone is filled in, the rest shows as the name of its blank. */
export function subjectOf(book: Ledgerbook, m: Message): string {
  const meeting = book.meetings.find((x) => x.id === m.meetingId);
  const distribution = book.distributions.find((x) => x.id === m.distributionId);
  const date = longDate(m.created.slice(0, 10));
  const same: Record<string, string> = { company: book.company.name, contact: book.company.contact, date, month: date.replace(/ \d+,/, "") };
  if (meeting) Object.assign(same, { meeting: meeting.title, "meeting date": longDate(meeting.date) });
  if (distribution) Object.assign(same, { distribution: distribution.name, "pay date": longDate(distribution.pay) });
  return m.subject.replace(BLANK, (_, k: string) => same[k.toLowerCase()] ?? `(${k})`);
}
/** Blanks nothing will fill, so a message never goes out with one showing. */
export function unknownBlanks(text: string, v: Record<string, string>): string[] {
  return [...new Set([...text.matchAll(BLANK)].map((x) => x[1]!).filter((k) => !(k.toLowerCase() in v)))];
}

/** Email when they agreed to it and it works; otherwise a letter. */
export const channelFor = (h: Holder): Channel => (h.email && h.eConsent && !h.undeliverable ? "email" : "letter");

export function compose(book: Ledgerbook, m: Pick<Message, "subject" | "body" | "template" | "ack" | "statement"> & { meetingId?: string; distributionId?: string }, a: Audience, c: Context, at: string): Message {
  const deliveries: Delivery[] = audience(book, a, c).map((h) => ({ holderId: h.id, channel: channelFor(h), state: "queued", at }));
  return { ...m, id: newId("m"), created: at, audience: describe(book, a), deliveries };
}
export const problemsWith = (company: Company, subject: string, body: string, to: number): string[] =>
  [!subject.trim() && "Give it a subject.", !body.trim() && "Write the message.", !to && "Nobody matches: change who it goes to.", !company.contactEmail && "Set the company's reply address in Company details, so answers reach you."].filter((x): x is string => !!x);
