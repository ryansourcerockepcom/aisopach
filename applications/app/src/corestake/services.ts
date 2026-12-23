// Everything a holder can ask a transfer agent for: what to fill in, which papers go with it, what the desk checks, and
// what it changes. One list drives the holder's form, the back office and the reports.
//
// The papers follow what the large transfer agents ask for (Equiniti's transfer package and shareholder services pages,
// read December 2026). A company or its counsel may ask for more or less, so the lists guide the desk; only the checks
// have to be ticked off.

import { addBusinessDays, businessDaysBetween } from "./dates.ts";
import { type Agent, type Ledgerbook, newId, type ServiceRequest } from "./model.ts";

export type ServiceGroup = "Transfer ownership" | "Change my details" | "Certificates and legends" | "Payments and tax" | "Options and conversions" | "Oil and gas interests" | "Statements and other";
export interface Ask {
  id: string;
  label: string;
  type?: "text" | "long" | "number" | "date" | "email" | "pick";
  options?: string[];
  need?: boolean;
  hint?: string;
}
export interface Paper {
  id: string;
  label: string;
  need?: boolean;
}
/** What the desk does with it once it is checked. */
export type Does = "transfer" | "details" | "name" | "taxform" | "consent" | "lost" | "replace" | "legend" | "exercise" | "convert" | "unstop" | "interest" | "statement" | "other";
export interface Service {
  id: string;
  group: ServiceGroup;
  title: string;
  what: string;
  /** Which of their positions it is about. */
  position?: boolean;
  asks: Ask[];
  papers: Paper[];
  checks: { id: string; label: string }[];
  /** Business days the desk has. */
  days: number;
  does: Does;
  /** The reason written on a transfer. */
  reason?: string;
}

const TO: Ask[] = [
  { id: "to", label: "New owner, exactly as it should be registered", need: true },
  { id: "toAddress", label: "Their address", type: "long", need: true },
  { id: "toEmail", label: "Their email", type: "email" },
  { id: "qty", label: "How many shares or units", type: "number", need: true },
];
const FORM: Paper = { id: "form", label: "Signed transfer form or stock power", need: true };
const MEDALLION: Paper = { id: "medallion", label: "Medallion signature guarantee, or a photo ID if the company waives it", need: true };
const W9: Paper = { id: "w9", label: "New owner's Form W-9 or W-8", need: true };
const CERT: Paper = { id: "cert", label: "Paper certificate, if there is one (mail the original)" };
const ID: Paper = { id: "id", label: "Copy of a photo ID", need: true };
const C = {
  person: { id: "person", label: "The person asking is the registered holder, or has shown authority to act for them" },
  sign: { id: "sign", label: "The signature is guaranteed or was checked against an ID" },
  papers: { id: "papers", label: "Every paper is complete, readable and signed" },
  old: { id: "old", label: "The change was confirmed through the contact details already on file" },
  death: { id: "death", label: "The death certificate and the authority of the executor or heir are on file" },
  stop: { id: "stop", label: "No stop, claim or court order stands in the way" },
  bank: { id: "bank", label: "The bank account belongs to the holder, confirmed by a call to the number on file" },
  counsel: { id: "counsel", label: "Counsel's opinion, or the company's written reasoning, is on file" },
  bond: { id: "bond", label: "The affidavit of loss and the indemnity bond, or a waiver, are on file" },
  board: { id: "board", label: "The company has approved it where its agreements ask for that" },
  title: { id: "title", label: "The chain of title was checked against the recorded assignment" },
};
const move = (id: string, title: string, what: string, reason: string, papers: Paper[] = [], checks: Service["checks"] = [], asks: Ask[] = []): Service => ({
  id, group: "Transfer ownership", title, what, position: true, asks: [...TO, ...asks], papers: [FORM, MEDALLION, W9, ...papers, CERT], checks: [C.person, C.sign, C.papers, ...checks, C.stop], days: 1, does: "transfer", reason,
});

export const SERVICES: Service[] = [
  move("sale", "Sell to someone", "Move shares to a buyer you have agreed a price with", "Sale", [{ id: "agreement", label: "Purchase agreement" }], [C.board, C.counsel], [{ id: "price", label: "Price for each, $", type: "number", need: true }]),
  move("gift", "Give shares away", "A gift to a person or a charity", "Gift", [], [C.board], [{ id: "basis", label: "Your cost and date bought, for their taxes", type: "long" }]),
  move("trust", "Move shares into a trust", "Register them in the name of your trust", "Trust", [{ id: "trust", label: "Trust certificate, or its first and signature pages", need: true }], []),
  move("estate", "An owner has died", "Move the shares to the estate or the heirs", "Estate", [
    { id: "death", label: "Certified death certificate", need: true },
    { id: "authority", label: "Letters testamentary or small estate affidavit, recently certified", need: true },
    { id: "domicile", label: "Notarized affidavit of domicile", need: true },
    { id: "waiver", label: "Inheritance tax waiver, where the state asks for one" },
  ], [C.death], [{ id: "died", label: "Date of death", type: "date", need: true }, { id: "lived", label: "State they lived in", need: true }, { id: "capacity", label: "You are acting as", type: "pick", options: ["Executor or administrator", "Surviving joint owner", "Successor trustee", "Named beneficiary", "Heir under a small estate affidavit"], need: true }]),
  move("joint", "Add or remove a joint owner", "Change who owns the shares together", "Change of joint owners", [{ id: "why", label: "Death certificate, divorce decree or written consent, whichever applies" }], [], [{ id: "how", label: "Owned together as", type: "pick", options: ["Joint tenants with right of survivorship", "Tenants in common", "Community property", "One owner"], need: true }]),
  move("divorce", "Divide shares in a divorce or by court order", "Follow a decree or an order", "Court order", [{ id: "order", label: "Certified copy of the decree or order", need: true }], [C.counsel]),
  move("minor", "A child's account: open it, or hand it over", "Custodian accounts for a minor, and the transfer when they come of age", "Custodian for a minor", [{ id: "birth", label: "Proof of the child's age", need: true }], [], [{ id: "state", label: "State whose minors' act applies", need: true }]),
  move("entity", "Move shares to a company, partnership or IRA", "To an entity you own, or a retirement account custodian", "Transfer to an entity", [{ id: "resolution", label: "Resolution or operating agreement showing who may sign", need: true }], [C.board]),
  move("broker", "Move shares to or from a brokerage account", "Through the direct registration system, where the class is eligible", "Brokerage transfer", [{ id: "brokerform", label: "Brokerage statement, dated within 90 days", need: true }], [], [{ id: "broker", label: "Broker, DTC number and account's last four digits", need: true }]),

  { id: "address", group: "Change my details", title: "New address, email or phone", what: "Keep notices and payments reaching you", asks: [{ id: "street", label: "Street" }, { id: "city", label: "City" }, { id: "state", label: "State" }, { id: "zip", label: "Zip" }, { id: "country", label: "Country, if not the US" }, { id: "email", label: "Email", type: "email" }, { id: "phone", label: "Phone" }], papers: [], checks: [C.person, C.old], days: 1, does: "details" },
  { id: "name", group: "Change my details", title: "New legal name", what: "After a marriage, a divorce or a court order", asks: [{ id: "name", label: "New name, exactly as it should be registered", need: true }, { id: "why", label: "Reason", type: "pick", options: ["Marriage", "Divorce", "Court order", "Company changed its name", "Correcting a mistake"], need: true }], papers: [{ id: "proof", label: "Marriage certificate, divorce decree, court order or filed amendment", need: true }, ID, MEDALLION, { ...W9, label: "Form W-9 or W-8 in the new name" }, CERT], checks: [C.person, C.sign, C.papers], days: 3, does: "name" },
  { id: "trustee", group: "Change my details", title: "New trustee, custodian or officer", what: "Someone else now signs for this holder", asks: [{ id: "who", label: "Who signs now", need: true }, { id: "from", label: "From", type: "date", need: true }], papers: [{ id: "proof", label: "Amendment, appointment or resolution naming them", need: true }, ID], checks: [C.person, C.papers, C.old], days: 3, does: "other" },
  { id: "poa", group: "Change my details", title: "Let someone act for me", what: "Record a power of attorney, or end one", asks: [{ id: "who", label: "Who may act", need: true }, { id: "scope", label: "What they may do", type: "long", need: true }, { id: "until", label: "Until", type: "date" }], papers: [{ id: "poa", label: "Signed and notarized power of attorney", need: true }, { ...ID, label: "Photo ID of the person who may act" }], checks: [C.person, C.sign, C.old], days: 3, does: "other" },
  { id: "tod", group: "Change my details", title: "Name a beneficiary (transfer on death)", what: "Who gets the shares without probate, where state law allows it", position: true, asks: [{ id: "who", label: "Beneficiaries and each one's share", type: "long", need: true }], papers: [{ id: "form", label: "Signed beneficiary form", need: true }, MEDALLION], checks: [C.person, C.sign, C.papers], days: 3, does: "other" },
  { id: "notices", group: "Change my details", title: "How notices reach me", what: "Email or paper", asks: [{ id: "by", label: "Send notices by", type: "pick", options: ["Email", "Letter"], need: true }], papers: [], checks: [C.person], days: 1, does: "consent" },

  { id: "lost", group: "Certificates and legends", title: "Lost, stolen or destroyed certificate", what: "Stop the old one and replace it", position: true, asks: [{ id: "how", label: "What happened, and when", type: "long", need: true }, { id: "police", label: "Police report number, if it was stolen" }], papers: [{ id: "affidavit", label: "Notarized affidavit of loss", need: true }, { id: "bond", label: "Indemnity bond, unless the company waives it" }], checks: [C.person, C.bond], days: 3, does: "lost" },
  { id: "found", group: "Certificates and legends", title: "Found a certificate reported lost", what: "Lift the stop on it", position: true, asks: [{ id: "how", label: "Where it was", type: "long" }], papers: [{ id: "letter", label: "Signed letter asking to lift the stop", need: true }], checks: [C.person, C.sign], days: 3, does: "unstop" },
  { id: "bookentry", group: "Certificates and legends", title: "Swap paper and electronic", what: "Turn a certificate into a book entry, or ask for a paper one", position: true, asks: [{ id: "into", label: "Change it to", type: "pick", options: ["Book entry", "Paper certificate"], need: true }], papers: [CERT], checks: [C.person, C.stop], days: 3, does: "replace" },
  { id: "legend", group: "Certificates and legends", title: "Remove a restriction (legend)", what: "Rule 144, or an agreement that has ended", position: true, asks: [{ id: "basis", label: "Why it can come off", type: "long", need: true }, { id: "selling", label: "Are you an officer, director or large holder?", type: "pick", options: ["No", "Yes"], need: true }], papers: [{ id: "opinion", label: "Counsel's opinion" }, { id: "letter", label: "Signed representation letter", need: true }, CERT], checks: [C.person, C.counsel, C.board], days: 3, does: "legend" },

  { id: "deposit", group: "Payments and tax", title: "Direct deposit", what: "Have payments sent to your bank", asks: [{ id: "bank", label: "Bank name", need: true }, { id: "kind", label: "Account type", type: "pick", options: ["Checking", "Savings"], need: true }, { id: "last4", label: "Last four digits only", need: true, hint: "Put the full number on the form you upload, never here" }], papers: [{ id: "form", label: "Signed direct deposit form with a voided check", need: true }], checks: [C.person, C.bank], days: 3, does: "other" },
  { id: "check", group: "Payments and tax", title: "A payment did not arrive", what: "Trace it, stop it and send it again", asks: [{ id: "which", label: "Which payment, and its amount", need: true }, { id: "what", label: "What happened", type: "pick", options: ["Never came", "Lost", "Out of date", "Wrong name or amount", "Damaged"], need: true }], papers: [], checks: [C.person, { id: "stopped", label: "The first payment was stopped or came back" }], days: 5, does: "other" },
  { id: "taxform", group: "Payments and tax", title: "Send a W-9 or W-8", what: "Stops tax being held back", asks: [{ id: "form", label: "Form", type: "pick", options: ["W-9", "W-8"], need: true }, { id: "signed", label: "Date signed", type: "date", need: true }], papers: [{ id: "form", label: "The signed form", need: true }], checks: [C.person, { id: "match", label: "The name on the form matches the registration" }], days: 1, does: "taxform" },
  { id: "taxcopy", group: "Payments and tax", title: "Copy of a 1099 or K-1", what: "For any year", asks: [{ id: "year", label: "Year", type: "number", need: true }], papers: [], checks: [C.person], days: 5, does: "statement" },
  { id: "basis", group: "Payments and tax", title: "Cost basis", what: "What was paid and when, or a correction to it", position: true, asks: [{ id: "what", label: "What you need, or what is wrong", type: "long", need: true }], papers: [{ id: "proof", label: "Proof, for a correction" }], checks: [C.person], days: 10, does: "statement" },

  { id: "exercise", group: "Options and conversions", title: "Exercise options or a warrant", what: "Buy the shares you have a right to", position: true, asks: [{ id: "qty", label: "How many", type: "number", need: true }, { id: "pay", label: "How you will pay", type: "pick", options: ["Wire", "Check", "Net exercise, if the plan allows it"], need: true }], papers: [{ id: "notice", label: "Signed notice of exercise", need: true }], checks: [C.person, { id: "vested", label: "They have vested and have not run out" }, { id: "paid", label: "The strike price and any tax were received" }], days: 3, does: "exercise" },
  { id: "convert", group: "Options and conversions", title: "Convert preferred, a note or a SAFE", what: "Into common, on its terms", position: true, asks: [{ id: "qty", label: "How many, or how much", type: "number", need: true }], papers: [{ id: "notice", label: "Signed notice of conversion", need: true }, CERT], checks: [C.person, { id: "ratio", label: "The ratio was worked out from the terms in force" }, C.board], days: 3, does: "convert" },

  { id: "assign", group: "Oil and gas interests", title: "Assign a royalty, override or working interest", what: "Move an interest in a well, unit or lease", asks: [{ id: "property", label: "Well, unit or lease", need: true }, { id: "to", label: "New owner, exactly as it should be registered", need: true }, { id: "toAddress", label: "Their address", type: "long", need: true }, { id: "part", label: "How much of your interest", need: true, hint: "All of it, or a percent" }, { id: "effective", label: "Effective date", type: "date", need: true }], papers: [{ id: "assignment", label: "Recorded assignment, with its book and page", need: true }, W9], checks: [C.person, C.title, C.board], days: 5, does: "interest", reason: "Assignment" },
  { id: "divorder", group: "Oil and gas interests", title: "Question or correct my decimal", what: "Your division order, or interest before and after payout", asks: [{ id: "property", label: "Well, unit or lease", need: true }, { id: "decimal", label: "The decimal you believe is right" }, { id: "why", label: "Why", type: "long", need: true }], papers: [{ id: "title", label: "Deed, assignment or title opinion" }], checks: [C.person, C.title], days: 10, does: "interest" },

  { id: "statement", group: "Statements and other", title: "Statement or account history", what: "As of any date, or every change since the start", asks: [{ id: "what", label: "Which", type: "pick", options: ["Statement as of a date", "Full history", "Letter confirming what I own"], need: true }, { id: "date", label: "As of", type: "date" }, { id: "for", label: "Who it is for" }], papers: [], checks: [C.person], days: 5, does: "statement" },
  { id: "document", group: "Statements and other", title: "Send a document", what: "Anything the company asked you for", asks: [{ id: "what", label: "What it is", need: true }], papers: [{ id: "file", label: "The document", need: true }], checks: [{ id: "filed", label: "It was read and filed" }], days: 5, does: "other" },
  { id: "other", group: "Statements and other", title: "Something else", what: "Ask for anything not listed", asks: [{ id: "what", label: "What you need", type: "long", need: true }], papers: [], checks: [C.person], days: 5, does: "other" },
];
export const GROUPS = [...new Set(SERVICES.map((s) => s.group))];
/** A request from a newer or older version of the list still opens. */
export const serviceOf = (id: string): Service => SERVICES.find((s) => s.id === id) ?? { ...SERVICES.at(-1)!, id, title: id };

export const STATUS: Record<ServiceRequest["status"], string> = { received: "New", review: "In review", waiting: "Waiting for the holder", done: "Done", refused: "Refused" };
export const isOpenService = (r: ServiceRequest) => r.status !== "done" && r.status !== "refused";
export const serviceDue = (r: Pick<ServiceRequest, "kind" | "received">) => addBusinessDays(r.received, serviceOf(r.kind).days);
/** While the holder has to send something, the clock is not the desk's. */
export const serviceLate = (r: ServiceRequest, on: string) => r.status !== "waiting" && (r.closed || on) > serviceDue(r);
export const serviceDays = (r: ServiceRequest, on: string) => businessDaysBetween(r.received, r.closed || on);
export const unchecked = (r: ServiceRequest) => serviceOf(r.kind).checks.filter((c) => !r.checks[c.id]);
export const papersMissing = (r: Pick<ServiceRequest, "kind" | "files">) => serviceOf(r.kind).papers.filter((p) => p.need && !r.files.some((f) => f.paper === p.id));

/** What is still missing from a form, or null. */
export function formFault(s: Service, fields: Record<string, string>, positions: number): string | null {
  if (s.position && positions && !fields.position) return "Pick which position this is about.";
  const gap = s.asks.find((a) => a.need && !fields[a.id]?.trim());
  if (gap) return `Fill in: ${gap.label.toLowerCase()}.`;
  const bad = s.asks.find((a) => a.type === "number" && fields[a.id] && !(Number(fields[a.id]!.replace(/[$,]/g, "")) > 0));
  if (bad) return `Give a number above zero: ${bad.label.toLowerCase()}.`;
  if (fields.last4 && !/^\d{4}$/.test(fields.last4)) return "Give the last four digits only.";
  if (s.id === "address" && !s.asks.some((a) => fields[a.id]?.trim())) return "Fill in what has changed.";
  return null;
}

/** Who a new request goes to when they are handed out evenly: whoever has the fewest open. */
export function nextAgent(book: Ledgerbook): string {
  const d = book.desk;
  if (!d?.auto || !d.agents.length) return "";
  const load = (a: Agent) => (book.service ?? []).filter((r) => r.agent === a.id && isOpenService(r)).length;
  return [...d.agents].sort((a, b) => load(a) - load(b))[0]!.id;
}
export function newService(book: Ledgerbook, r: Pick<ServiceRequest, "kind" | "holderId" | "received" | "source" | "fields"> & Partial<ServiceRequest>): ServiceRequest {
  return { id: newId("r"), no: Math.max(0, ...(book.service ?? []).map((x) => x.no)) + 1, files: [], status: "received", agent: nextAgent(book), urgent: false, checks: {}, thread: [], closed: "", outcome: "", ...r };
}
/** Why it cannot be closed as done yet, or null. */
export function closeFault(book: Ledgerbook, r: ServiceRequest, by: string): string | null {
  const left = unchecked(r);
  if (left.length) return `Still to check: ${left.map((c) => c.label.charAt(0).toLowerCase() + c.label.slice(1)).join("; ")}.`;
  const last = Object.values(r.checks).filter((c) => !!c).sort((a, b) => b.at.localeCompare(a.at))[0];
  if (book.desk?.second && last?.by === by) return "A second person has to close this: you made the last check on it.";
  return null;
}

/** A row of the back office queue: enough to sort and assign without opening the company. */
export interface QueueRow {
  id: string;
  no: number;
  kind: string;
  title: string;
  holder: string;
  received: string;
  due: string;
  status: string;
  agent: string;
  agentName: string;
  urgent: boolean;
}
export function queueRows(book: Ledgerbook): QueueRow[] {
  const who = (id: string) => book.holders.find((h) => h.id === id)?.name ?? "";
  return (book.service ?? []).filter(isOpenService).map((r) => ({ id: r.id, no: r.no, kind: r.kind, title: serviceOf(r.kind).title, holder: who(r.holderId), received: r.received, due: serviceDue(r), status: r.status, agent: r.agent, agentName: book.desk?.agents.find((a) => a.id === r.agent)?.name ?? "", urgent: r.urgent }));
}
