// What needs attention: limits getting close, dates coming up, and gaps in the record. Each item says what it is, why it
// matters and what to do. They are reminders for the company and its counsel, not legal advice.

import { available, balance, kept, limit } from "./debt.ts";
import { toPayout } from "./interests.ts";
import { openTodos } from "./resolutions.ts";
import { isOpenService, serviceLate } from "./services.ts";
import { addBusinessDays, addDays, addMonths, daysBetween } from "./dates.ts";
import { expired, outstanding, replay, type Security, type State, stock, verify } from "./ledger.ts";
import type { Holder, Inquiry, Ledgerbook } from "./model.ts";
import { dueBy, isOpen } from "./requests.ts";

/** Section 12(g): a class held by this many people, at a company with this much in assets, must register. */
export const HOLDERS_MAX = 2000;
export const NON_ACCREDITED_MAX = 500;
export const ASSETS_12G = 10_000_000;
/** Rule 701: in any 12 months, the most of these; above the disclosure figure, financial statements go to the buyers. */
export const R701_BASE = 1_000_000;
export const R701_DISCLOSE = 10_000_000;
/** The SEC's 2026 proposal: a holder silent this long is inactive and is written to twice. */
export const INACTIVE_MONTHS = 18;
/** The shortest common dormancy period before a state may claim shares. */
export const DORMANT_MONTHS = 36;

/** Rule 144: when restricted shares may first be resold under it. */
export const rule144From = (book: Ledgerbook, s: Security) => addMonths(s.acquired, book.company.reporting ? 6 : 12);

/** Business days to answer each kind of question (Rule 17Ad-5, which registered agents must meet). */
export const INQUIRY_DAYS: Record<string, { label: string; days: number }> = {
  transfer: { label: "Status of a transfer", days: 5 },
  certificate: { label: "Whether a certificate was received", days: 10 },
  payment: { label: "A recent payment", days: 10 },
  oldpayment: { label: "A payment over six months old", days: 20 },
  history: { label: "Account history", days: 20 },
  address: { label: "Change of address or details", days: 5 },
  other: { label: "Something else", days: 10 },
};
export const inquiryDue = (q: Inquiry) => addBusinessDays(q.received, INQUIRY_DAYS[q.kind]?.days ?? 10);

export interface ClassCount {
  classId: string;
  name: string;
  holders: number;
  accredited: number;
  not: number;
  unknown: number;
}
/** Holders of record of each class, counted the way Section 12(g) counts them; unknown counts as not accredited. */
export function recordHolders(book: Ledgerbook, st: State): ClassCount[] {
  const people = new Map(book.holders.map((h) => [h.id, h]));
  return book.classes.map((c) => {
    const ids = new Set(stock(st).filter((s) => s.classId === c.id).map((s) => s.holderId));
    const n = { accredited: 0, not: 0, unknown: 0 };
    for (const id of ids) {
      const a = people.get(id)?.accredited;
      n[a === true ? "accredited" : a === false ? "not" : "unknown"]++;
    }
    return { classId: c.id, name: c.name, holders: ids.size, ...n };
  });
}

export interface R701 {
  from: string;
  sold: number;
  limit: number;
  tests: { label: string; amount: number }[];
  disclose: boolean;
}
/** Rule 701 over the 12 months to `on`: options count at their strike when granted, shares at their price. */
export function rule701(book: Ledgerbook, on: string): R701 {
  const from = addDays(addMonths(on, -12), 1);
  const st = replay(book, on);
  let sold = 0;
  for (const e of st.applied) {
    if (e.date < from) continue;
    if (e.type === "grant" && e.kind !== "warrant") sold += e.qty * (e.kind === "rsu" ? (e.fairValue ?? 0) : e.strike);
    else if (e.type === "issue" && /701/.test(e.exemption)) sold += e.qty * e.price;
  }
  // 15% of the class, valued at the latest strike or price put on it.
  let price = 0;
  for (const e of st.applied) if (e.type === "grant" && e.kind !== "warrant" && e.kind !== "rsu") price = e.strike;
  const planned = new Set(book.plans.map((p) => p.classId));
  const shares = stock(st).filter((s) => planned.has(s.classId)).reduce((a, s) => a + s.qty, 0);
  const tests = [
    { label: "$1,000,000", amount: R701_BASE },
    { label: "15% of total assets", amount: book.company.totalAssets * 0.15 },
    { label: "15% of the class outstanding", amount: shares * price * 0.15 },
  ];
  return { from, sold, limit: Math.max(...tests.map((t) => t.amount)), tests, disclose: sold > R701_DISCLOSE };
}

/** The last time a holder was heard from; the day they were added when never. */
export const lastSeen = (h: Holder) => h.lastContact || h.added;
export const isInactive = (h: Holder, on: string, months = INACTIVE_MONTHS) => !!lastSeen(h) && addMonths(lastSeen(h), months) <= on;

/** Everyone with something now: shares, options, notes, or an interest in a property. */
export const currentOwners = (st: State) => new Set([...outstanding(st).map((s) => s.holderId), ...[...st.divisions.values()].flatMap((d) => d.interests.map((i) => i.holderId))]);

export type Level = "act" | "soon" | "note";
export interface Finding {
  id: string;
  level: Level;
  title: string;
  why: string;
  /** The screen that fixes it, and the people it is about. */
  go: string;
  holders?: string[];
}
const people = (n: number, one = "holder", many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function findings(book: Ledgerbook, on: string): Finding[] {
  const st = replay(book, on);
  const out: Finding[] = [];
  const add = (level: Level, id: string, title: string, why: string, go: string, holders?: string[]) => out.push({ id, level, title, why, go, ...(holders ? { holders } : {}) });
  const todo = openTodos(book).filter(({ t }) => t.due && t.due <= addDays(on, 7));
  const overdue = todo.filter(({ t }) => t.due < on);
  if (todo.length) add(overdue.length ? "act" : "soon", "filings", `${todo.length} step${todo.length === 1 ? "" : "s"} to finish after a resolution${overdue.length ? `, ${overdue.length} late` : ""}`, `${todo.slice(0, 3).map(({ r, t }) => `${t.title} (${r.title}), ${t.due}`).join(". ")}.`, "resolutions");
  const unsigned = (book.resolutions ?? []).filter((r) => r.status === "signing");
  if (unsigned.length) add("soon", "unsigned", unsigned.length === 1 ? "A resolution is waiting for signatures" : `${unsigned.length} resolutions are waiting for signatures`, `${unsigned.slice(0, 3).map((r) => r.title).join("; ")}. In Delaware and Texas, owners' consents have to come in within 60 days of the first.`, "resolutions");
  const v = verify(book.entries);
  if (!v.ok) add("act", "seal", `Ledger entry ${v.badAt!.seq} was changed after it was written`, "The seals no longer match from that entry on. Compare it with your last record package.", "ledger");
  for (const f of st.faults) add("act", `fault-${f.entry.id}`, `Ledger entry ${f.entry.seq} does not work`, f.why, "ledger");
  if (!book.classes.length) add("act", "class", "Set up the first share class", "Nothing can be issued until there is one.", "setup");

  const live = currentOwners(st);
  const active = book.holders.filter((h) => live.has(h.id));
  const pick = (f: (h: Holder) => boolean) => active.filter(f).map((h) => h.id);

  const late = book.requests.filter((r) => isOpen(r) && dueBy(r) < on);
  if (late.length) add("act", "late", `${people(late.length, "transfer")} past the one-day standard`, "Unreasonable delay can make the company liable for the holder's loss (UCC 8-401).", "transfers");
  const open = book.requests.filter((r) => isOpen(r) && dueBy(r) >= on);
  if (open.length) add("soon", "open", `${people(open.length, "transfer")} waiting`, "Finish the checks, or send the holder what is missing.", "transfers");
  const asked = book.inquiries.filter((q) => !q.closed);
  const lateAsk = asked.filter((q) => inquiryDue(q) < on);
  if (lateAsk.length) add("act", "ask-late", `${people(lateAsk.length, "question")} from holders overdue`, "Answer them, then close them.", "messages");
  else if (asked.length) add("soon", "ask", `${people(asked.length, "question")} from holders to answer`, "Each has a date to answer by.", "messages");

  const service = (book.service ?? []).filter(isOpenService);
  const lateService = service.filter((r) => serviceLate(r, on));
  const loose = service.filter((r) => !r.agent);
  if (lateService.length) add("act", "service-late", `${people(lateService.length, "request")} from holders past the date promised`, "Finish them, or ask the holder for what is missing, which stops the clock.", "desk");
  if (loose.length) add("soon", "service-new", `${people(loose.length, "request")} with no agent`, "Give each one to somebody, or have new ones handed out by themselves.", "desk");
  const asking = (book.rooms ?? []).reduce((a, r) => a + r.questions.filter((q) => !q.answer).length, 0);
  if (asking) add("soon", "room-ask", `${people(asking, "question")} in your data rooms to answer`, "Guests are waiting on them.", "rooms");
  for (const p of book.properties ?? []) {
    const d = st.divisions.get(p.id);
    if (!d) add("soon", `prop-${p.id}`, `${p.name} has no owners set out`, "Say who has the working interest, royalties and overrides.", "interests");
    else if (p.payout > 0 && !d.payout && toPayout(p) <= 0) add("act", `payout-${p.id}`, `${p.name} looks to have reached payout`, "Check it against the agreement and record it: reversionary interests start from that date.", "interests");
    else if (p.payout > 0 && !d.payout && toPayout(p) <= p.payout * 0.1) add("soon", `payout-${p.id}`, `${p.name} is within 10% of payout`, "Reversionary interests begin when it is reached.", "interests");
  }
  for (const l of book.loans ?? []) {
    const broken = l.covenants.filter((k) => kept(k) === false);
    if (broken.length) add("act", `cov-${l.id}`, `${l.lender}: ${broken.map((k) => k.name).join(", ")} broken`, "Ask for a waiver before the lender calls a default.", "banks");
    if (limit(l) > 0 && available(l, on) < 0) add("act", `over-${l.id}`, `${l.lender}: more is drawn than the borrowing base allows`, "Repay the difference or cure it as the agreement says.", "banks");
    if (l.matures && balance(l, on) > 0 && l.matures <= addDays(on, 180)) add(l.matures <= on ? "act" : "soon", `loan-${l.id}`, `${l.lender} ${l.matures <= on ? "has matured" : `matures in ${daysBetween(on, l.matures)} days`}`, "Repay it, extend it or refinance it.", "banks");
    if (l.nextBase && l.nextBase <= addDays(on, 45)) add(l.nextBase < on ? "act" : "soon", `base-${l.id}`, `${l.lender}: borrowing base ${l.nextBase < on ? "was due" : "is due"} to be set ${l.nextBase}`, "Send the reserves report and the figures the bank asks for.", "banks");
  }

  for (const c of recordHolders(book, st)) {
    const unproved = c.not + c.unknown;
    const big = book.company.totalAssets > ASSETS_12G;
    if (c.holders >= HOLDERS_MAX || unproved >= NON_ACCREDITED_MAX)
      add(big ? "act" : "soon", `12g-${c.classId}`, `${c.name} is over the Section 12(g) holder limit`, `${c.holders.toLocaleString("en-US")} holders of record, ${unproved.toLocaleString("en-US")} not shown to be accredited. With more than $10 million in assets at year end the class must be registered.`, "holders");
    else if (c.holders >= HOLDERS_MAX * 0.8 || unproved >= NON_ACCREDITED_MAX * 0.8)
      add("soon", `12g-${c.classId}`, `${c.name} is close to the Section 12(g) holder limit`, `${c.holders.toLocaleString("en-US")} of 2,000 holders of record, ${unproved.toLocaleString("en-US")} of 500 not shown to be accredited.`, "holders");
  }
  const r = rule701(book, on);
  if (r.sold > r.limit) add("act", "701", "Option grants are over the Rule 701 limit", "More was granted in 12 months than the rule allows. Talk to counsel before granting more.", "reports");
  else if (r.disclose) add("act", "701d", "Rule 701 disclosure is due", "Over $10 million in 12 months: holders must be given financial statements and risk factors.", "reports");
  else if (r.sold > r.limit * 0.8) add("soon", "701", "Option grants are close to the Rule 701 limit", "Over 80% of what the rule allows in 12 months has been granted.", "reports");

  const noTax = pick((h) => h.tax.form === "none");
  if (noTax.length) add("soon", "tax", `${people(noTax.length)} without a tax form`, book.company.tax === "corporation" ? "24% of any dividend to them has to be held back until a W-9 or W-8 arrives." : "Their Schedule K-1 cannot be finished without it.", "messages", noTax);
  const noWay = pick((h) => !h.email && !(h.address.street && h.address.city));
  if (noWay.length) add("act", "reach", `${people(noWay.length)} with no email and no address`, "They cannot be sent notices, payments or tax forms.", "holders", noWay);
  const back = pick((h) => h.undeliverable);
  if (back.length) add("act", "lost", `${people(back.length)} whose mail came back`, "Search for a new address. Registered agents must search twice.", "holders", back);
  const quiet = pick((h) => !h.deceased && isInactive(h, on));
  const dormant = pick((h) => !h.deceased && isInactive(h, on, DORMANT_MONTHS));
  if (dormant.length) add("act", "dormant", `${people(dormant.length)} silent for three years or more`, "Some states can claim their shares as abandoned. Write to them now, and check each state's rule.", "messages", dormant);
  else if (quiet.length) add("soon", "quiet", `${people(quiet.length)} silent for 18 months or more`, "A reply, a vote or opening their page counts as contact and protects their shares.", "messages", quiet);
  const acc = pick((h) => h.accredited === null);
  if (acc.length) add("note", "accredited", `${people(acc.length)} with accredited status unknown`, "They count as not accredited toward the 500 limit until you record it.", "holders", acc);

  for (const s of outstanding(st)) {
    if (s.matures && s.matures <= addDays(on, 90)) add(s.matures <= on ? "act" : "soon", `mat-${s.id}`, `${s.no} ${s.matures <= on ? "has matured" : `matures in ${daysBetween(on, s.matures)} days`}`, "Repay it, extend it or convert it.", "securities");
    if (s.expires && !expired(s, on) && s.expires <= addDays(on, 60)) add("soon", `exp-${s.id}`, `${s.no} expires in ${daysBetween(on, s.expires)} days`, "Tell the holder: what is vested is lost if it is not exercised.", "securities", [s.holderId]);
  }
  const returned = book.distributions.flatMap((d) => d.payments.filter((p) => p.status === "returned"));
  if (returned.length) add("act", "returned", `${people(returned.length, "payment")} came back`, "Contact the holder and send it again.", "distributions", [...new Set(returned.map((p) => p.holderId))]);
  const owing = book.distributions.filter((d) => d.declared && d.pay < on && d.payments.some((p) => p.status === "due"));
  if (owing.length) add("act", "unpaid", `${people(owing.length, "distribution")} past the pay date with payments not marked sent`, "Mark them sent with their reference, or send them.", "distributions");
  const legend = stock(st).filter((s) => s.legends.length && rule144From(book, s) <= on && !book.holders.find((h) => h.id === s.holderId)?.affiliate);
  if (legend.length) add("note", "144", `${people(legend.length, "position")} past the Rule 144 holding period`, "Their holders may ask for the restricted legend to come off. That takes counsel's opinion or your documented decision.", "securities");
  const rank = { act: 0, soon: 1, note: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}
