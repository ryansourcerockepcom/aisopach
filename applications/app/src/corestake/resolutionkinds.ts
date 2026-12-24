// Every kind of resolution a private company usually needs: what to ask, who has to approve it, how it reads, and what
// has to be done afterwards. One list drives the box people type in, the form, the document and the to-do list.
//
// The wording is a starting point for the company's own counsel, not advice. Deadlines were checked in December 2026
// against the IRS, the SEC and the Delaware and Texas codes; where a day depends on something this list cannot know, the
// to-do says so instead of giving one.

import type { Role } from "./model.ts";
import type { Say } from "./resolutionwords.ts";

export const GROUPS = ["Formation and governing documents", "State filings", "Directors and officers", "Shares and ownership", "Shareholder meetings", "Banking and loans", "Contracts and property", "Oil and gas", "Tax", "People and benefits", "Subsidiaries, mergers and closing", "Other"] as const;
export type Group = (typeof GROUPS)[number];
/** What the box reads out of a sentence for a field. */
export type Read = "person" | "title" | "money" | "price" | "qty" | "date" | "state" | "newname" | "bank" | "party" | "address" | "ratio" | "percent" | "all";
export interface Field {
  id: string;
  label: string;
  type?: "text" | "long" | "money" | "count" | "date" | "pick" | "role";
  need?: boolean;
  hint?: string;
  options?: string[];
  read?: Read;
}
export type Does = "officer" | "director" | "leave" | "name" | "address" | "none";
export interface Kind {
  id: string;
  group: Group;
  title: string;
  what: string;
  /** What people call it: the first is what it is always called, the rest count for less. */
  find: RegExp[];
  by: "board" | "holders" | "both";
  /** fundamental: changes the charter or ends the company, where some states ask for two thirds or everyone. */
  vote?: "ordinary" | "fundamental";
  asks: Field[];
  text: (s: Say) => string[];
  /** Ids from TODOS, with days after signing when they differ from the usual. */
  todos: string[];
  /** What it changes in this company's record here, at the press of a button. */
  does?: Does;
  /** Something to think about before sending it. */
  care?: string;
}

const f = (id: string, label: string, more: Partial<Field> = {}): Field => ({ id, label, need: true, ...more });
const o = (id: string, label: string, more: Partial<Field> = {}): Field => ({ id, label, ...more });
const WHO = f("who", "Name", { read: "person" });
const AMOUNT = (label = "Amount") => f("amount", label, { type: "money", read: "money" });
const PARTY = (label: string) => f("party", label, { read: "party" });
const ABOUT = (label: string, hint?: string) => f("about", label, { type: "long", hint });

/** What follows a decision. `days` counts from signing; null: no fixed day, and the hint says what sets it. */
export interface TodoKind {
  title: string;
  hint: string;
  days: number | null;
  paper?: string;
}
export const TODOS: Record<string, TodoKind> = {
  record: { title: "Update this company's record here", hint: "One press, in this list", days: 0 },
  cert: { title: "Secretary's certificate", hint: "For a bank, buyer or agency that asks for proof", days: null, paper: "secretary" },
  incumbency: { title: "Incumbency certificate", hint: "Who the officers are, with their signatures", days: null, paper: "incumbency" },
  amend: { title: "File the amendment with the state", hint: "It takes effect when the state accepts it, not when it is signed", days: 10, paper: "amendment" },
  restate: { title: "File the restated charter with the state", hint: "The whole text goes in, with the changes made", days: 10, paper: "amendment" },
  agentform: { title: "File the change of registered agent", hint: "With every state where the company is registered", days: 10, paper: "agentchange" },
  agentyes: { title: "Get the new agent's written consent", hint: "Before the state filing", days: 0, paper: "agentconsent" },
  dba: { title: "File the assumed name", hint: "With the state, the county, or both: it depends on the state", days: 10, paper: "assumedname" },
  foreign: { title: "Update every other state where the company is registered", hint: "Each has its own amendment form, and most ask for a certified copy of the home state's filing", days: 30, paper: "foreign" },
  goodstanding: { title: "Order a certificate of good standing", hint: "From the home state; most agencies want one from the last 60 or 90 days", days: 5 },
  irsname: { title: "Tell the IRS about the new name", hint: "On the next return, or by letter where the last return was filed", days: 30, paper: "irsname" },
  irs8822: { title: "Send IRS Form 8822-B", hint: "Due within 60 days when the responsible party changes. The form also covers a new address", days: 60, paper: "irs8822" },
  statetax: { title: "Update state tax, payroll and licence accounts", hint: "Comptroller or revenue department, workforce agency, sales tax, permits", days: 30 },
  bank: { title: "Tell the bank", hint: "Banks usually want the resolution, a secretary's certificate and ID for new signers", days: 10, paper: "bankletter" },
  insurer: { title: "Tell the insurers", hint: "General liability, D&O, well control, workers' compensation", days: 15, paper: "insurer" },
  partners: { title: "Tell customers, vendors and counterparties", hint: "Check each contract for a notice or consent clause", days: 30, paper: "notice" },
  counties: { title: "Record the change in each county where the company owns leases or minerals", hint: "A certified copy, so title runs from the old name to the new one", days: 30, paper: "countyname" },
  regulator: { title: "Update the oil and gas regulator", hint: "Operator registration, bonds and well records. In Texas, the Railroad Commission's organization report (Form P-5)", days: 30, paper: "operator" },
  accept: { title: "Get their signed acceptance", hint: "Confirms they agreed to serve", days: 5, paper: "acceptance" },
  resignation: { title: "Get the signed resignation", hint: "If they are leaving by choice", days: 0, paper: "resignation" },
  indemnity: { title: "Sign an indemnification agreement", hint: "If the company gives them to its directors and officers", days: 30, paper: "indemnity" },
  access: { title: "End their access", hint: "Bank accounts, email, software, keys and company cards", days: 1 },
  finalpay: { title: "Pay final wages", hint: "The deadline is set by state law and can be the last day worked", days: 1 },
  statereport: { title: "Update officers and directors with the state", hint: "On the next annual report, or sooner where the state asks", days: null },
  minutes: { title: "Put the updated document in the records", hint: "Store the new version under Documents", days: 5 },
  ledger: { title: "Put it on the ledger", hint: "Under Securities, with the date it was approved", days: 5 },
  formd: { title: "File Form D with the SEC, and state notices", hint: "Within 15 days after the first sale, when relying on Rule 506", days: null },
  subscribe: { title: "Signed subscription from each buyer", hint: "With their accredited investor status and tax form", days: 0, paper: "subscription" },
  holdercert: { title: "Send certificates or statements", hint: "To every holder whose shares changed", days: 10 },
  b83: { title: "Remind them of the 83(b) election", hint: "They have 30 days from the transfer to send it to the IRS. It cannot be late", days: 30 },
  v409: { title: "Check the 409A valuation is current", hint: "Less than 12 months old, with nothing big since", days: 0 },
  grantpapers: { title: "Send the award agreement and the plan", hint: "Signed by both sides", days: 15 },
  planvote: { title: "Have shareholders approve the plan", hint: "Within 12 months, for incentive stock options", days: 365 },
  dissent: { title: "Notice to holders who did not sign", hint: "Delaware and Texas both ask for it promptly", days: 10, paper: "holdernotice" },
  rights: { title: "Check preemptive rights and rights of first refusal", hint: "In the charter, bylaws and shareholder agreements", days: 0 },
  distribute: { title: "Set up the payment", hint: "Under Distributions, with the record date and pay date", days: 5 },
  div1099: { title: "Report it on Form 1099-DIV", hint: "To holders by January 31 of next year", days: null },
  notice: { title: "Send notice of the meeting", hint: "Often 10 to 60 days before; check the bylaws", days: 5, paper: "meetingnotice" },
  waiver: { title: "Waiver of notice, if notice was short", hint: "Signed by everyone entitled to it", days: null, paper: "waiver" },
  minutesafter: { title: "Write up the minutes", hint: "After the meeting", days: null, paper: "minutes" },
  proxy: { title: "Send a proxy form", hint: "For holders who cannot come", days: 5, paper: "proxy" },
  loanpapers: { title: "Sign the loan documents", hint: "Note, loan agreement, security agreement or deed of trust", days: null },
  liens: { title: "Check other loans allow it", hint: "Negative pledges, debt limits and consents", days: 0 },
  loanrecord: { title: "Add it under Banks and loans", hint: "Commitment, rate, covenants and dates", days: 5 },
  sign: { title: "Sign the agreement and store it", hint: "Put the signed copy under Documents", days: null },
  deed: { title: "Record the deed, assignment or lease memorandum", hint: "In the county where the property is", days: 30 },
  titlework: { title: "Finish title and due diligence", hint: "Before closing", days: null },
  consents: { title: "Get the consents the deal needs", hint: "Lenders, landlords, partners, preferential rights", days: null },
  afe: { title: "Send the AFE to the other owners", hint: "The operating agreement sets how long they have to elect", days: 5 },
  orders: { title: "Update division orders", hint: "Send the purchaser the new decimals, and update Oil and gas interests here", days: 30 },
  bond: { title: "Post the bond or letter of credit", hint: "With the state, and the BLM for federal leases", days: null },
  f2553: { title: "File IRS Form 2553", hint: "No later than 2 months and 15 days after the tax year starts. Every shareholder has to sign it", days: null, paper: "scorp" },
  f1128: { title: "File IRS Form 1128, if it is needed", hint: "To change an existing tax year", days: null },
  f966: { title: "File IRS Form 966", hint: "Within 30 days of adopting the plan to dissolve", days: 30, paper: "irs966" },
  engage: { title: "Sign the engagement letter", hint: "Scope, fees and dates", days: 15 },
  plan: { title: "Sign the plan documents", hint: "And give employees the summary they are owed", days: 30 },
  offer: { title: "Send the signed agreement", hint: "With the pay, start date and any equity", days: 5 },
  payroll: { title: "Tell payroll", hint: "New pay, title or benefit, from the effective date", days: 5 },
  ein: { title: "Get an EIN", hint: "Free, from irs.gov", days: 10 },
  formation: { title: "File the formation papers", hint: "In the state you chose", days: 5, paper: "articles" },
  article: { title: "File the certificate of merger or conversion", hint: "With each state involved", days: 5, paper: "mergerfiling" },
  dissolvefile: { title: "File to dissolve with the state", hint: "Some states want tax clearance first", days: 30, paper: "dissolution" },
  creditors: { title: "Notice to creditors", hint: "Starts the clock on claims in most states", days: 10, paper: "creditors" },
  finaltax: { title: "Final tax returns, marked final", hint: "Federal, state, payroll and sales. A corporation's is due the 15th day of the fourth month after it ends; an S corporation's or partnership's, the third", days: null },
  withdraw: { title: "Withdraw from every other state", hint: "Or fees keep building up", days: 60, paper: "withdrawal" },
  closebank: { title: "Close accounts once everything has cleared", hint: "And ask the IRS to close the EIN account", days: null },
  owners: { title: "Pay out what is left to the owners", hint: "After creditors, in the order the charter sets", days: null },
  annual: { title: "File the annual report and pay the franchise tax", hint: "Days for this year are on the yearly list", days: null },
};

const officersMay = (s: Say, what: string) => `RESOLVED FURTHER, that the officers of ${s.w.it} are authorized to ${what}.`;
const R = "RESOLVED, that";

export const KINDS: Kind[] = [
  // ---------- formation and governing documents ----------
  { id: "organize", group: "Formation and governing documents", title: "Organize a new company", what: "First actions after formation: governing documents, officers, bank, first shares", by: "board", find: [/\b(organi[sz]ational|organi[sz]e (the|a|our|new)|initial (consent|resolutions?)|first (meeting|consent))\b/i, /\bnew (company|corporation|llc)\b/i],
    asks: [f("president", "President or chief executive", { read: "person" }), f("secretary", "Secretary"), o("treasurer", "Treasurer"), o("bank", "Bank", { read: "bank" }), o("shares", "First shares or units, and who gets them", { type: "long", hint: "Luis Ortega, 1,000,000 shares at $0.001" }), o("year", "Fiscal year ends", { hint: "December 31" })],
    text: (s) => [
      `${R} the ${s.w.charter} of ${s.company}, as filed with the state, is accepted, and a copy is to be kept in the records of ${s.w.it}.`,
      `RESOLVED FURTHER, that the ${s.w.bylaws} presented to ${s.w.board} are adopted as the ${s.w.bylaws} of ${s.w.it}.`,
      `RESOLVED FURTHER, that the following are elected to serve until their successors are chosen: ${s.v("president")}, President; ${s.v("secretary")}, Secretary${s.has("treasurer") ? `; ${s.v("treasurer")}, Treasurer` : ""}.`,
      ...(s.has("shares") ? [`RESOLVED FURTHER, that ${s.w.it} issue the following for the price stated, and that on payment they are validly issued, fully paid and non-assessable: ${s.v("shares")}.`] : []),
      ...(s.has("bank") ? [`RESOLVED FURTHER, that ${s.w.it} open accounts at ${s.v("bank")}, and that the President and the Treasurer, each acting alone, may sign on them.`] : []),
      `RESOLVED FURTHER, that the fiscal year of ${s.w.it} ends on ${s.has("year") ? s.v("year") : "December 31"} of each year, and that the costs of organizing ${s.w.it} be paid by it.`,
    ], todos: ["ein", "minutes", "ledger", "bank", "b83", "f2553", "statetax"] },
  { id: "bylaws", group: "Formation and governing documents", title: "Change the bylaws or operating agreement", what: "Amend one section, or adopt a new version", by: "board", find: [/\b(bylaws?|by-laws?|operating agreement|company agreement|partnership agreement)\b/i], vote: "ordinary",
    asks: [f("section", "Section being changed", { hint: "Section 3.2, or: the whole document" }), f("about", "How it should read now", { type: "long" })],
    text: (s) => [`${R} ${s.v("section")} of the ${s.w.bylaws} of ${s.w.it} is amended to read in full as follows: "${s.v("about")}"`, `RESOLVED FURTHER, that the rest of the ${s.w.bylaws} stays in force without change, and that the Secretary put this amendment with them.`], todos: ["minutes", "cert"],
    care: "Check who may amend it. Many agreements need the owners to approve, and an operating agreement often needs every member." },
  { id: "charter", group: "Formation and governing documents", title: "Amend the charter", what: "Any change to the articles or certificate filed with the state", by: "both", vote: "fundamental", find: [/\bamend(ing|ment)?\b.*\b(charter|articles|certificate of (incorporation|formation|organization))\b/i, /\b(charter|articles of|certificate of (incorporation|formation))\b/i],
    asks: [f("section", "Article being changed", { hint: "Article IV" }), f("about", "How it should read now", { type: "long" })],
    text: (s) => [`${R} it is advisable and in the best interests of ${s.w.it} to amend ${s.v("section")} of its ${s.w.charter} to read in full as follows: "${s.v("about")}"`, `RESOLVED FURTHER, that the amendment is approved and recommended to the ${s.w.holders} for their approval.`, officersMay(s, "sign the amendment and file it with the state, and it takes effect when the state accepts it")], todos: ["amend", "dissent", "foreign", "cert", "minutes"] },
  { id: "restated", group: "Formation and governing documents", title: "Restate the charter", what: "Put every amendment into one clean document", by: "both", vote: "fundamental", find: [/\brestate(d|ment)?\b/i],
    asks: [o("about", "Changes made at the same time, if any", { type: "long" })],
    text: (s) => [`${R} the ${s.w.charter} of ${s.w.it} is restated in full in the form presented to ${s.w.board}${s.has("about") ? `, with these changes: ${s.v("about")}` : ", without further change"}.`, `RESOLVED FURTHER, that the restated ${s.w.charter} is recommended to the ${s.w.holders} and, once approved, replaces the ${s.w.charter} and every amendment to it.`], todos: ["restate", "dissent", "minutes"] },
  { id: "ratify", group: "Formation and governing documents", title: "Ratify past actions", what: "Approve things already done without a resolution", by: "board", find: [/\bratif(y|ied|ication)\b/i, /\b(past|prior|earlier) (acts?|actions?|decisions?)\b/i],
    asks: [ABOUT("What was done, by whom and when"), o("from", "From", { type: "date" }), o("to", "To", { type: "date" })],
    text: (s) => [`WHEREAS, the following was done for ${s.w.it}${s.has("from") ? ` from ${s.v("from")}` : ""}${s.has("to") ? ` to ${s.v("to")}` : ""} without a written resolution: ${s.v("about")};`, `${R} each of those acts is approved, ratified and adopted as the act of ${s.w.it}, with the same effect as if approved before it was done.`], todos: ["cert"],
    care: "Shares issued without proper approval can need a formal ratification and a state filing. Ask counsel before using this for shares." },
  { id: "rescind", group: "Formation and governing documents", title: "Undo an earlier resolution", what: "Cancel or replace something already approved", by: "board", find: [/\b(rescind|revoke|undo|repeal)\b/i],
    asks: [f("which", "Which resolution, and its date"), o("about", "What replaces it", { type: "long" })],
    text: (s) => [`${R} the following resolution is rescinded and has no further effect from the effective date of this action: ${s.v("which")}.`, ...(s.has("about") ? [`RESOLVED FURTHER, that in its place: ${s.v("about")}.`] : []), "RESOLVED FURTHER, that anything properly done under it before that date stays valid."], todos: ["partners"] },

  // ---------- state filings ----------
  { id: "name", group: "State filings", title: "Change the company's name", what: "A new legal name, everywhere it appears", by: "both", vote: "fundamental", does: "name", find: [/\b((change|chang\w+|new|amend)\b.*\bname|rename|name change)\b/i],
    asks: [f("name", "New legal name", { read: "newname", hint: "With its ending: Inc., LLC, L.P." })],
    text: (s) => [`${R} it is advisable to change the name of ${s.w.it} from "${s.company}" to "${s.v("name")}", and the ${s.w.charter} is amended to state that name.`, `RESOLVED FURTHER, that the amendment is approved and recommended to the ${s.w.holders} for their approval.`, officersMay(s, "file the amendment, and to change the name on every registration, licence, permit, bank account, lease, contract and certificate"), "RESOLVED FURTHER, that certificates issued under the old name stay valid until they are exchanged."],
    todos: ["amend", "record", "irsname", "foreign", "bank", "counties", "regulator", "insurer", "statetax", "partners", "holdercert", "dissent"], care: "Check the new name is free with the state, and search trademarks, before this is signed." },
  { id: "dba", group: "State filings", title: "Use an assumed name (DBA)", what: "Do business under another name and keep the legal one", by: "board", find: [/\b(d\.?b\.?a\.?|assumed name|trade name|fictitious name|doing business as)\b/i],
    asks: [f("name", "Assumed name", { read: "newname" }), o("where", "Where it will be used", { hint: "States and counties" })],
    text: (s) => [`${R} ${s.w.it} may do business under the assumed name "${s.v("name")}"${s.has("where") ? ` in ${s.v("where")}` : ""}, and keeps its legal name.`, officersMay(s, "file and renew the assumed name certificates the law asks for")], todos: ["dba", "bank", "statetax"] },
  { id: "agent", group: "State filings", title: "Change the registered agent or office", what: "Who receives legal papers for the company", by: "board", find: [/\bregistered (agent|office)\b/i],
    asks: [f("agent", "New registered agent", { read: "party" }), f("address", "Its street address in the state", { read: "address" })],
    text: (s) => [`${R} ${s.v("agent")}, at ${s.v("address")}, is appointed registered agent of ${s.w.it}, and that address is its registered office, in place of the agent and office now on file.`, officersMay(s, "file the change with the state, and with each other state where the same change applies")], todos: ["agentyes", "agentform", "foreign"] },
  { id: "office", group: "State filings", title: "Move the main office", what: "A new principal or mailing address", by: "board", does: "address", find: [/\b(mov(e|ing)|relocat\w*|new|chang\w+)\b.*\b(office|headquarters|hq|address)\b/i, /\b(principal|main|head) office\b/i],
    asks: [f("street", "Street", { read: "address" }), f("city", "City"), f("st", "State"), f("zip", "Zip")],
    text: (s) => [`${R} the principal office of ${s.w.it} is moved to ${s.v("street")}, ${s.v("city")}, ${s.v("st")} ${s.v("zip")}.`, officersMay(s, "give notice of the new address wherever it is required")], todos: ["record", "irs8822", "statetax", "bank", "regulator", "insurer", "partners", "foreign"] },
  { id: "qualify", group: "State filings", title: "Register to do business in another state", what: "Foreign qualification", by: "board", find: [/\b(foreign qualif\w+|qualify|register(ed)? (to do business )?in)\b/i, /\bdo(ing)? business in\b/i],
    asks: [f("state", "State", { read: "state" }), f("agent", "Registered agent there")],
    text: (s) => [`${R} ${s.w.it} register to do business in ${s.v("state")}, and that ${s.v("agent")} is appointed its registered agent there.`, officersMay(s, "sign and file the application, pay the fees, and file the reports that state asks for")], todos: ["goodstanding", "foreign", "statetax", "insurer"] },
  { id: "withdraw", group: "State filings", title: "Withdraw from another state", what: "Stop being registered there", by: "board", find: [/\bwithdraw(al)?\b.*\b(from|state|registration)\b/i],
    asks: [f("state", "State", { read: "state" })],
    text: (s) => [`${R} ${s.w.it} no longer does business in ${s.v("state")} and is to withdraw its registration there.`, officersMay(s, "file the withdrawal, the final returns and the forwarding address for legal papers")], todos: ["withdraw", "statetax"] },
  { id: "reinstate", group: "State filings", title: "Reinstate the company", what: "Bring it back after the state ended or forfeited it", by: "both", vote: "fundamental", find: [/\b(reinstat\w*|reviv\w*|forfeit\w*)\b/i],
    asks: [o("why", "Why it lapsed", { hint: "An annual report was missed" })],
    text: (s) => [`WHEREAS, the good standing of ${s.w.it} ended${s.has("why") ? ` because ${s.v("why")}` : ""};`, `${R} ${s.w.it} be reinstated, and that acts done for it in the meantime are ratified.`, officersMay(s, "file every late report, pay the taxes, fees and penalties due, and file for reinstatement")], todos: ["annual", "goodstanding", "statetax"] },
  { id: "convert", group: "State filings", title: "Convert or move to another state", what: "An LLC becomes a corporation, or the company moves its home state", by: "both", vote: "fundamental", find: [/\b(conver(t|sion|ting)\b.*\b(corporation|llc|limited|entity|inc)|redomesticat\w*|domesticat\w*|reincorporat\w*)\b/i],
    asks: [f("into", "What it becomes", { hint: "A Texas corporation" }), f("name", "Name afterwards"), f("about", "What each owner's interest becomes", { type: "long", hint: "Each unit becomes one share of common stock" })],
    text: (s) => [`${R} the plan to convert ${s.w.it} into ${s.v("into")} named "${s.v("name")}" is approved, and is recommended to the ${s.w.holders}.`, `RESOLVED FURTHER, that when the conversion takes effect: ${s.v("about")}.`, officersMay(s, "file the certificate of conversion and the new formation papers")], todos: ["article", "dissent", "irs8822", "foreign", "bank", "counties", "regulator", "ledger"], care: "A conversion can be taxed. Talk to the company's tax adviser first." },
  { id: "annualreport", group: "State filings", title: "Approve the annual report and franchise tax", what: "Yearly filing with the state", by: "board", find: [/\b(annual report|franchise tax|public information report)\b/i],
    asks: [f("year", "Report year")],
    text: (s) => [`${R} the annual report of ${s.w.it} for ${s.v("year")} is approved.`, officersMay(s, "sign and file it and pay the franchise tax and fees due")], todos: ["annual"] },

  // ---------- directors and officers ----------
  { id: "officer", group: "Directors and officers", title: "Appoint an officer", what: "CEO, president, CFO, secretary, vice president", by: "board", does: "officer", find: [/\b(appoint|elect|name|hire|promote|make|install)\w*\b.*\b(officer|c[efot]o|coo|president|vp|vice[- ]president|secretary|treasurer|controller|general counsel|manager of)\b/i, /\bnew (officer|c[efot]o|coo|president|secretary|treasurer)\b/i],
    asks: [WHO, f("title", "Office", { read: "title" }), o("email", "Their email", { hint: "To sign their acceptance" }), o("replaces", "In place of")],
    text: (s) => [`${R} ${s.v("who")} is elected ${s.v("title")} of ${s.w.it}${s.has("replaces") ? `, in place of ${s.v("replaces")}` : ""}, to serve until a successor is chosen or until earlier resignation or removal.`, `RESOLVED FURTHER, that ${s.v("who")} has the powers and duties the ${s.w.bylaws} give to that office, and those ${s.w.board} may assign.`], todos: ["record", "accept", "incumbency", "bank", "irs8822", "statereport", "indemnity", "offer"] },
  { id: "removeofficer", group: "Directors and officers", title: "An officer leaves", what: "Accept a resignation, or remove an officer", by: "board", does: "leave", find: [/\b(remov|resign|terminat|fir(e|ing)\b|dismiss|step\w* down|replac)\w*\b.*\b(officer|c[efot]o|coo|president|vp|vice[- ]president|secretary|treasurer|controller)\b/i, /\b(resignation|resigned|remove|terminate)\b/i],
    asks: [WHO, f("title", "Office", { read: "title" }), f("how", "How", { type: "pick", options: ["Resigned", "Removed"] })],
    text: (s) => [s.v("how") === "Removed" ? `${R} ${s.v("who")} is removed as ${s.v("title")} of ${s.w.it}, and from every other office held with it.` : `${R} the resignation of ${s.v("who")} as ${s.v("title")} of ${s.w.it} is accepted.`, `RESOLVED FURTHER, that the authority of ${s.v("who")} to sign for or bind ${s.w.it}, on bank accounts and otherwise, ends on the same day.`], todos: ["record", "resignation", "access", "bank", "finalpay", "irs8822", "statereport", "incumbency"] },
  { id: "director", group: "Directors and officers", title: "Add a director or manager", what: "Fill a vacancy or a new seat", by: "board", does: "director", find: [/\b(appoint|elect|add|name|nominate|put)\w*\b.*\b(director|board|manager)\b/i, /\b(new (director|board member)|fill (a|the) vacancy|board seat)\b/i],
    asks: [WHO, o("email", "Their email"), o("replaces", "In place of"), o("term", "Until", { hint: "The next annual meeting" })],
    text: (s) => [`${R} ${s.v("who")} is elected a ${s.w.entity === "corporation" ? "director" : s.w.entity === "llc" ? "manager" : "general partner"} of ${s.w.it}${s.has("replaces") ? ` to fill the seat of ${s.v("replaces")}` : ""}, to serve until ${s.has("term") ? s.v("term") : "the next annual meeting"} and until a successor is elected and qualified.`], todos: ["record", "accept", "indemnity", "insurer", "statereport", "incumbency"],
    care: "Some bylaws let only the owners elect directors. If yours do, choose the owners as the ones who approve." },
  { id: "removedirector", group: "Directors and officers", title: "Remove a director or manager", what: "By a vote of the owners", by: "holders", does: "leave", find: [/\b(remov|resign|dismiss|oust)\w*\b.*\b(director|board|manager)\b/i],
    asks: [WHO, f("how", "How", { type: "pick", options: ["Removed", "Resigned"] })],
    text: (s) => [s.v("how") === "Resigned" ? `${R} the resignation of ${s.v("who")} from ${s.w.board} is accepted.` : `${R} ${s.v("who")} is removed from ${s.w.board} of ${s.w.it}.`, "RESOLVED FURTHER, that the seat is vacant until it is filled as the governing documents provide."], todos: ["record", "resignation", "statereport", "insurer", "dissent"], care: "Check for a staggered board, cumulative voting or a shareholder agreement that gives someone the right to that seat." },
  { id: "boardsize", group: "Directors and officers", title: "Change the size of the board", what: "How many seats there are", by: "board", find: [/\b(size of the board|board size|number of (directors|managers)|(increase|expand|reduce)\w* the board)\b/i],
    asks: [f("n", "Number of seats", { type: "count" })],
    text: (s) => [`${R}, under the ${s.w.bylaws}, the number of seats on ${s.w.board} is set at ${s.v("n")}.`], todos: ["minutes"] },
  { id: "committee", group: "Directors and officers", title: "Set up a committee", what: "Audit, compensation, reserves or special", by: "board", find: [/\bcommittee\b/i],
    asks: [f("name", "Committee", { hint: "Audit Committee" }), f("members", "Members"), ABOUT("What it may do")],
    text: (s) => [`${R} the ${s.v("name")} is formed, with these members: ${s.v("members")}.`, `RESOLVED FURTHER, that the committee may do the following, and reports to ${s.w.board}: ${s.v("about")}.`], todos: ["minutes"] },
  { id: "signers", group: "Directors and officers", title: "Say who may sign, and up to how much", what: "Signing authority for contracts and spending", by: "board", find: [/\b(sign(ing|ature)? authority|authori[sz]ed? sign(er|ers|atory|atories)|spending (limit|authority)|authority to sign)\b/i],
    asks: [WHO, o("title", "Office", { read: "title" }), AMOUNT("Limit for one commitment"), o("about", "Only for", { type: "long" })],
    text: (s) => [`${R} ${s.v("who")}${s.has("title") ? `, ${s.v("title")},` : ""} may sign contracts and commit ${s.w.it} up to ${s.v("amount")} in any one transaction${s.has("about") ? `, for these purposes only: ${s.v("about")}` : ""}.`, `RESOLVED FURTHER, that anything above that amount needs the approval of ${s.w.board}, and that this authority lasts until ${s.w.board} ends it.`], todos: ["incumbency", "bank"] },
  { id: "indemnify", group: "Directors and officers", title: "Indemnify directors and officers", what: "Agreements and D&O insurance", by: "board", find: [/\b(indemnif\w*|d ?& ?o|hold harmless)\b/i],
    asks: [f("who", "Who it covers", { hint: "Every director and officer" }), o("cover", "Insurance limit", { type: "money", read: "money" })],
    text: (s) => [`${R} ${s.w.it} enter into an indemnification agreement, in the form presented to ${s.w.board}, with: ${s.v("who")}, and pay their defense costs in advance to the fullest extent the law allows.`, ...(s.has("cover") ? [`RESOLVED FURTHER, that ${s.w.it} buy directors' and officers' liability insurance with a limit of at least ${s.v("cover")}.`] : [])], todos: ["indemnity", "insurer"], care: "The people covered are interested in this. Say so, and have disinterested directors or the owners approve it where you can." },

  // ---------- shares ----------
  { id: "issue", group: "Shares and ownership", title: "Issue shares or units", what: "Sell or grant ownership to someone", by: "board", find: [/\b(issue|sell|issuance)\b.*\b(shares?|stock|units|interests?|equity)\b/i],
    asks: [PARTY("Who gets them"), f("qty", "How many", { type: "count", read: "qty" }), f("cls", "Class", { hint: "Common" }), f("price", "Price for each", { type: "money", read: "price" }), o("exempt", "Securities exemption", { type: "pick", options: ["Rule 506(b)", "Rule 506(c)", "Section 4(a)(2)", "Rule 701", "Regulation S"] })],
    text: (s) => [`${R} ${s.w.it} issue ${s.v("qty")} ${s.w.share} of ${s.v("cls")} to ${s.v("party")} for ${s.v("price")} each, which ${s.w.board} finds to be adequate consideration.`, `RESOLVED FURTHER, that on payment those ${s.w.share} are validly issued, fully paid and non-assessable, and carry the restrictive legends that apply.`, `RESOLVED FURTHER, that they are offered under ${s.has("exempt") ? s.v("exempt") : "an exemption"} from registration, and the officers are to make the federal and state filings it needs.`], todos: ["rights", "subscribe", "ledger", "formd", "holdercert", "b83"], care: "Check there are enough authorized shares left for that class, and that nobody has a right to buy first." },
  { id: "authorized", group: "Shares and ownership", title: "Change the authorized shares", what: "Raise or lower how many may be issued", by: "both", vote: "fundamental", find: [/\bauthori[sz]ed (shares|stock|units|capital)\b/i, /\b(increase|raise|more|reduce)\b.*\b(authori[sz]ed)\b/i],
    asks: [f("cls", "Class", { hint: "Common" }), f("qty", "New number authorized", { type: "count", read: "qty" })],
    text: (s) => [`${R} it is advisable to amend the ${s.w.charter} so that ${s.w.it} is authorized to issue ${s.v("qty")} ${s.w.share} of ${s.v("cls")}.`, `RESOLVED FURTHER, that the amendment is approved and recommended to the ${s.w.holders} for their approval.`], todos: ["amend", "ledger", "dissent", "annual"], care: "In Delaware, more authorized shares can mean more franchise tax. The class may also have a vote of its own." },
  { id: "newclass", group: "Shares and ownership", title: "Create a class or series", what: "Preferred stock, a new unit class, or a series", by: "both", vote: "fundamental", find: [/\b(new|create|designate|authori[sz]e)\b.*\b(class|series|preferred)\b/i, /\bcertificate of designation\b/i],
    asks: [f("cls", "Name of the class or series", { hint: "Series C Preferred" }), f("qty", "How many", { type: "count", read: "qty" }), ABOUT("Its rights", "Price, dividends, liquidation preference, conversion, votes")],
    text: (s) => [`${R} a class or series named ${s.v("cls")} is created, of ${s.v("qty")} ${s.w.share}, with these rights and preferences: ${s.v("about")}.`, `RESOLVED FURTHER, that the amendment or certificate of designation stating those terms is approved and, where their vote is required, recommended to the ${s.w.holders}.`], todos: ["amend", "ledger", "rights", "dissent"] },
  { id: "split", group: "Shares and ownership", title: "Split or reverse split", what: "2 for 1, or 1 for 10", by: "both", vote: "fundamental", find: [/\b(reverse|forward|stock|share)?[ -]?split\b/i],
    asks: [f("cls", "Class", { hint: "Common" }), f("ratio", "New shares for old", { read: "ratio", hint: "2 for 1" }), f("frac", "Fractions", { type: "pick", options: ["Paid in cash", "Rounded up", "Kept as fractions"] })],
    text: (s) => [`${R} each outstanding ${s.w.share.replace(/s$/, "")} of ${s.v("cls")} is split ${s.v("ratio")}, and fractions are ${s.v("frac").toLowerCase()}.`, "RESOLVED FURTHER, that every option, warrant, conversion price and plan reserve is adjusted in the same proportion.", `RESOLVED FURTHER, that any amendment of the ${s.w.charter} this needs is approved and recommended to the ${s.w.holders}.`], todos: ["amend", "ledger", "holdercert", "dissent"], care: "Delaware lets a company with a single class do a forward split without a shareholder vote, unless its charter says otherwise. A reverse split needs one." },
  { id: "buyback", group: "Shares and ownership", title: "Buy back shares", what: "Repurchase or redeem from a holder", by: "board", find: [/\b(buy ?back|repurchase|redeem|redemption)\b/i],
    asks: [f("party", "From", { read: "party" }), f("qty", "How many", { type: "count", read: "qty" }), f("cls", "Class", { hint: "Common" }), f("price", "Price for each", { type: "money", read: "price" })],
    text: (s) => [`${R} ${s.w.it} buy ${s.v("qty")} ${s.w.share} of ${s.v("cls")} from ${s.v("party")} at ${s.v("price")} each.`, `RESOLVED FURTHER, that ${s.w.board} finds ${s.w.it} has lawful funds for this and will be able to pay its debts as they come due afterwards.`], todos: ["liens", "sign", "ledger"] },
  { id: "dividend", group: "Shares and ownership", title: "Declare a dividend or distribution", what: "Pay owners out of the company", by: "board", find: [/\b(dividend|distribut(e|ion|ions))\b/i],
    asks: [f("price", "For each share or unit", { type: "money", read: "price" }), f("cls", "Classes", { hint: "Common and preferred as converted" }), f("record", "Record date", { type: "date" }), f("pay", "Pay date", { type: "date", read: "date" })],
    text: (s) => [`${R} a ${s.w.entity === "corporation" ? "cash dividend" : "cash distribution"} of ${s.v("price")} for each of the ${s.w.share} of ${s.v("cls")} is declared, payable on ${s.v("pay")} to ${s.w.holders} of record at the close of business on ${s.v("record")}.`, `RESOLVED FURTHER, that ${s.w.board} finds ${s.w.it} has lawful funds for it and will be able to pay its debts as they come due afterwards.`], todos: ["liens", "distribute", "div1099"] },
  { id: "plan", group: "Shares and ownership", title: "Adopt or enlarge an equity plan", what: "Options and restricted stock for the team", by: "both", vote: "ordinary", find: [/\b(equity|option|stock|incentive) (incentive )?(plan|pool)\b/i],
    asks: [f("name", "Plan", { hint: "2027 Equity Incentive Plan" }), f("qty", "Shares reserved", { type: "count", read: "qty" })],
    text: (s) => [`${R} the ${s.v("name")}, in the form presented to ${s.w.board}, is adopted, and ${s.v("qty")} ${s.w.share} of common equity are reserved for awards under it.`, `RESOLVED FURTHER, that the plan is submitted to the ${s.w.holders} for their approval.`], todos: ["planvote", "v409", "ledger", "minutes"] },
  { id: "grant", group: "Shares and ownership", title: "Grant options or awards", what: "Under a plan already in place", by: "board", find: [/\b(grant|award)\w*\b.*\b(options?|rsus?|restricted|awards?|profits interests?)\b/i, /\boption grants?\b/i],
    asks: [f("party", "Who", { read: "person" }), f("qty", "How many", { type: "count", read: "qty" }), f("price", "Exercise price for each", { type: "money", read: "price" }), f("vest", "Vesting", { hint: "Four years, a quarter after one year, then monthly" }), f("kind", "Kind", { type: "pick", options: ["Incentive stock option", "Nonqualified option", "Restricted stock", "Restricted stock units", "Profits interest"] })],
    text: (s) => [`${R} ${s.v("party")} is granted: ${s.v("kind").toLowerCase()}, ${s.v("qty")} ${s.w.share}, at ${s.v("price")} each, vesting as follows: ${s.v("vest")}.`, `RESOLVED FURTHER, that ${s.w.board} finds that price is not below fair market value on the grant date, based on the valuation presented to it.`], todos: ["v409", "ledger", "grantpapers", "b83"] },
  { id: "transfer", group: "Shares and ownership", title: "Approve a transfer of shares", what: "Consent to a sale, gift or estate transfer", by: "board", find: [/\b(approve|consent)\w*\b.*\btransfer\b/i, /\btransfer (of )?(shares|units|stock|interest)\b/i, /\b(right of first refusal|admit\w*\b.*\bmember|new member)\b/i],
    asks: [f("from", "From"), PARTY("To"), f("qty", "How many", { type: "count", read: "qty" }), f("cls", "Class", { hint: "Common" })],
    text: (s) => [`${R} the transfer of ${s.v("qty")} ${s.w.share} of ${s.v("cls")} from ${s.v("from")} to ${s.v("party")} is approved${s.w.entity === "corporation" ? "" : `, and ${s.v("party")} is admitted as a ${s.w.holder}`}.`, `RESOLVED FURTHER, that ${s.w.it} waives any right of first refusal it has on this transfer, and that the transferee is to be bound by the agreements that bind the ${s.w.share}.`], todos: ["rights", "ledger", "holdercert"] },
  { id: "raise", group: "Shares and ownership", title: "Raise money with SAFEs or convertible notes", what: "Approve the offering and its terms", by: "board", find: [/\b(safes?|convertible notes?|bridge (loan|round|financing)|raise (capital|money|a round|up to))\b/i],
    asks: [AMOUNT("Up to, in total"), f("kind", "Instrument", { type: "pick", options: ["SAFEs", "Convertible notes"] }), ABOUT("Terms", "Cap, discount, interest and maturity"), o("exempt", "Securities exemption", { type: "pick", options: ["Rule 506(b)", "Rule 506(c)", "Section 4(a)(2)"] })],
    text: (s) => [`${R} ${s.w.it} may sell ${s.v("kind")} for up to ${s.v("amount")} in total, on these terms: ${s.v("about")}.`, `RESOLVED FURTHER, that enough ${s.w.share} are to be reserved or authorized for issue when they convert.`, `RESOLVED FURTHER, that they are offered under ${s.has("exempt") ? s.v("exempt") : "an exemption"} from registration, and the officers are to make the filings it needs.`], todos: ["rights", "subscribe", "formd", "ledger"] },

  // ---------- meetings ----------
  { id: "annual", group: "Shareholder meetings", title: "Annual action of the owners", what: "Elect the board and approve the year, without a meeting", by: "holders", find: [/\bannual (consent|action|meeting of (share|stock)holders|election)\b/i, /\b(re-?elect|elect)\b.*\bdirectors\b/i],
    asks: [f("who", "Directors elected", { type: "long" }), o("audit", "Accountants for the year")],
    text: (s) => [`${R} the following are elected ${s.w.entity === "corporation" ? "directors" : "managers"} of ${s.w.it}, to serve until the next annual meeting and until their successors are elected and qualified: ${s.v("who")}.`, ...(s.has("audit") ? [`RESOLVED FURTHER, that the choice of ${s.v("audit")} as accountants for the year is approved.`] : []), `RESOLVED FURTHER, that the acts of the ${s.w.entity === "corporation" ? "directors" : "managers"} and officers for ${s.w.it} since the last annual meeting are ratified.`], todos: ["dissent", "minutes", "statereport"] },
  { id: "annualboard", group: "Shareholder meetings", title: "Annual action of the board", what: "Elect officers and review the year", by: "board", find: [/\bannual (board|directors)\b/i, /\b(elect|re-?elect)\b.*\bofficers\b/i],
    asks: [f("who", "Officers elected, with their titles", { type: "long" }), o("about", "Anything else approved", { type: "long" })],
    text: (s) => [`${R} the following are elected officers of ${s.w.it}, to serve until their successors are chosen: ${s.v("who")}.`, `RESOLVED FURTHER, that the acts of the officers for ${s.w.it} during the past year are ratified.`, ...(s.has("about") ? [`RESOLVED FURTHER, that: ${s.v("about")}.`] : [])], todos: ["incumbency", "statereport"] },
  { id: "meeting", group: "Shareholder meetings", title: "Call a meeting of the owners", what: "Date, place, record date and what is voted on", by: "board", find: [/\b(call|hold|schedule|set)\b.*\bmeeting\b/i, /\b(special|annual) meeting\b/i, /\brecord date\b/i],
    asks: [f("when", "Date of the meeting", { type: "date", read: "date" }), f("place", "Time and place, or how to join"), f("record", "Record date", { type: "date" }), ABOUT("What is voted on")],
    text: (s) => [`${R} a meeting of the ${s.w.holders} of ${s.w.it} is called for ${s.v("when")}, ${s.v("place")}, to act on the following: ${s.v("about")}.`, `RESOLVED FURTHER, that ${s.w.holders} of record at the close of business on ${s.v("record")} are entitled to notice and to vote.`], todos: ["notice", "proxy", "waiver", "minutesafter"] },

  // ---------- banking ----------
  { id: "bank", group: "Banking and loans", title: "Open a bank account", what: "The banking resolution the branch asks for", by: "board", find: [/\b(open|new|set up|start)\w*\b.*\b((bank|checking|savings|operating|escrow|money market) )?accounts?\b/i, /\bbank(ing)? resolution\b/i],
    asks: [f("bank", "Bank", { read: "bank" }), f("signers", "Who may sign", { read: "person", hint: "Names and titles" }), f("rule", "How many signatures", { type: "pick", options: ["Any one of them", "Any two of them"] }), o("over", "Two signatures above", { type: "money" }), o("kinds", "Accounts", { hint: "Operating, payroll" })],
    text: (s) => [`${R} ${s.v("bank")} is named a depository of ${s.w.it}, and that ${s.has("kinds") ? `these accounts: ${s.v("kinds")}` : "one or more accounts"} be opened there in its name.`, `RESOLVED FURTHER, that ${s.v("signers")} may sign checks, wires, transfers and other orders on those accounts. ${s.v("rule").startsWith("[") ? "Any one" : s.v("rule").replace(" of them", "")} of them may act${s.has("over") ? `, but any order above ${s.v("over")} needs two` : ""}.`, "RESOLVED FURTHER, that the bank may rely on this resolution until it receives written notice that it has been changed, and that the bank's own form of resolution is adopted as if set out here."], todos: ["cert", "incumbency", "bank"] },
  { id: "banksigners", group: "Banking and loans", title: "Change who signs at the bank", what: "Add or remove account signers", by: "board", find: [/\b(add|remove|change|update)\w*\b.*\b(signers?|signator(y|ies))\b/i, /\b(check signers?|bank signers?)\b/i],
    asks: [f("bank", "Bank", { read: "bank" }), o("add", "Add", { read: "person" }), o("drop", "Remove")],
    text: (s) => [`${R}, on every account of ${s.w.it} at ${s.v("bank")},${s.has("add") ? ` ${s.v("add")} is added as an authorized signer` : ""}${s.has("add") && s.has("drop") ? " and" : ""}${s.has("drop") ? ` ${s.v("drop")} is removed as an authorized signer` : ""}${!s.has("add") && !s.has("drop") ? " [who is added or removed]" : ""}.`, "RESOLVED FURTHER, that the bank may rely on this resolution until it receives written notice that it has been changed."], todos: ["cert", "incumbency", "bank", "access"] },
  { id: "borrow", group: "Banking and loans", title: "Borrow money", what: "A loan, credit line or reserve-based facility", by: "board", find: [/\b(borrow|loan from|take out a loan|line of credit|credit (facility|line|agreement)|rbl|refinanc\w*|term loan|revolver)\b/i, /\bloan\b/i],
    asks: [f("party", "Lender", { read: "bank" }), AMOUNT("Up to"), o("rate", "Rate", { read: "percent" }), o("due", "Matures"), o("pledge", "Collateral", { type: "long", hint: "First lien on proved reserves" })],
    text: (s) => [`${R} ${s.w.it} borrow up to ${s.v("amount")} from ${s.v("party")}${s.has("rate") ? `, at ${s.v("rate")}` : ""}${s.has("due") ? `, maturing ${s.v("due")}` : ""}, on the terms presented to ${s.w.board}.`, ...(s.has("pledge") ? [`RESOLVED FURTHER, that ${s.w.it} may grant liens on the following to secure it: ${s.v("pledge")}.`] : []), officersMay(s, "sign the loan agreement, notes, mortgages, security agreements, hedges the lender requires, and renewals that do not raise the amount")], todos: ["liens", "loanpapers", "cert", "incumbency", "loanrecord"] },
  { id: "guarantee", group: "Banking and loans", title: "Guarantee someone else's debt", what: "For a subsidiary or affiliate", by: "board", find: [/\bguarant(ee|y|ees)\b/i],
    asks: [PARTY("Whose debt"), f("lender", "Owed to", { read: "bank" }), AMOUNT("Up to")],
    text: (s) => [`${R} ${s.w.it} guarantee the obligations of ${s.v("party")} to ${s.v("lender")}, up to ${s.v("amount")}.`, `RESOLVED FURTHER, that ${s.w.board} finds the guaranty benefits ${s.w.it} and is worth at least what it costs.`], todos: ["liens", "loanpapers", "cert"] },
  { id: "insiderloan", group: "Banking and loans", title: "Loan to or from an owner or officer", what: "On terms set out in writing", by: "board", find: [/\b(shareholder|stockholder|member|officer|director|owner|insider|founder)\w*\b.*\bloan\b/i, /\bloan\b.*\b(to|from) (a |an |the |our )?(shareholder|stockholder|member|officer|director|owner|founder)\b/i],
    asks: [f("way", "Which way", { type: "pick", options: ["To the company", "From the company"] }), f("party", "Who", { read: "person" }), AMOUNT(), f("rate", "Interest rate", { read: "percent", hint: "At least the IRS applicable federal rate" }), f("due", "Repaid by")],
    text: (s) => [`WHEREAS, ${s.v("party")} is an owner, director or officer of ${s.w.it}, and has disclosed that interest;`, s.v("way") === "From the company" ? `${R} ${s.w.it} lend ${s.v("amount")} to ${s.v("party")}, at ${s.v("rate")}, repaid by ${s.v("due")}, under a signed promissory note.` : `${R} ${s.w.it} borrow ${s.v("amount")} from ${s.v("party")}, at ${s.v("rate")}, repaid by ${s.v("due")}, under a signed promissory note.`, `RESOLVED FURTHER, that ${s.w.board} finds the terms fair to ${s.w.it}.`], todos: ["liens", "loanpapers", "loanrecord"], care: "Companies that file with the SEC generally may not lend to their directors and executive officers." },

  // ---------- contracts ----------
  { id: "contract", group: "Contracts and property", title: "Approve a contract", what: "Any agreement large enough to need approval", by: "board", find: [/\b(contract|agreement|engage|vendor|msa)\b/i],
    asks: [PARTY("With"), ABOUT("What it is for"), o("amount", "Value", { type: "money", read: "money" })],
    text: (s) => [`${R} the agreement between ${s.w.it} and ${s.v("party")} is approved${s.has("amount") ? `, for up to ${s.v("amount")}` : ""}, for the following: ${s.v("about")}.`, officersMay(s, "sign it, with changes that are not material")], todos: ["consents", "sign"] },
  { id: "related", group: "Contracts and property", title: "Approve a deal with an insider", what: "A director, officer or owner is on the other side", by: "board", find: [/\b(related[- ]party|interested (director|party)|conflict of interest|affiliate transaction)\b/i],
    asks: [PARTY("With"), f("interest", "Their interest in it", { type: "long" }), ABOUT("The deal and its price")],
    text: (s) => [`WHEREAS, the following interest has been disclosed to ${s.w.board}: ${s.v("interest")};`, `${R} the transaction with ${s.v("party")} is approved by the disinterested ${s.w.directors}, on these terms: ${s.v("about")}.`, `RESOLVED FURTHER, that ${s.w.board} finds it fair to ${s.w.it} and as good as it could get from a stranger.`], todos: ["sign", "minutes"], care: "The people without an interest should be the ones who approve. A written consent still needs every director's signature, so a meeting is often cleaner." },
  { id: "lease", group: "Contracts and property", title: "Sign a lease", what: "Office, yard or equipment", by: "board", find: [/\b(sign|enter|approve|office|equipment|yard)\w*\b.*\blease\b/i],
    asks: [f("what", "What is leased", { hint: "Suite 400, 1200 Main Street, Midland" }), PARTY("Landlord or lessor"), f("rent", "Rent", { read: "money" }), f("term", "Term", { hint: "Five years from March 1, 2027" })],
    text: (s) => [`${R} ${s.w.it} lease ${s.v("what")} from ${s.v("party")}, at ${s.v("rent")}, for ${s.v("term")}.`, officersMay(s, "sign the lease and what goes with it")], todos: ["sign", "insurer"] },
  { id: "buy", group: "Contracts and property", title: "Buy property or a business", what: "Land, equipment, assets or a company", by: "board", find: [/\b(buy|purchase|acquire|acquisition)\b/i],
    asks: [f("what", "What", { type: "long" }), PARTY("Seller"), AMOUNT("Price")],
    text: (s) => [`${R} ${s.w.it} buy the following from ${s.v("party")} for ${s.v("amount")}, subject to the usual closing adjustments: ${s.v("what")}.`, officersMay(s, "sign the purchase agreement, finish due diligence, and close")], todos: ["titlework", "consents", "sign", "deed", "insurer"] },
  { id: "sell", group: "Contracts and property", title: "Sell property", what: "An asset, not the whole business", by: "board", find: [/\b(sell|sale of|dispose|divest)\b/i],
    asks: [f("what", "What", { type: "long" }), PARTY("Buyer"), AMOUNT("Price")],
    text: (s) => [`${R} ${s.w.it} sell the following to ${s.v("party")} for ${s.v("amount")}, subject to the usual closing adjustments: ${s.v("what")}.`, `RESOLVED FURTHER, that ${s.w.board} finds this is not a sale of all or substantially all of the assets of ${s.w.it}.`], todos: ["liens", "consents", "sign", "deed"], care: "A sale of most of the company's assets needs the owners' vote. Use the sale of the business instead." },
  { id: "lawsuit", group: "Contracts and property", title: "Start, defend or settle a lawsuit", what: "And hire counsel", by: "board", find: [/\b(lawsuit|litigat\w*|sue|settle(ment)?|arbitrat\w*)\b/i],
    asks: [f("way", "What to do", { type: "pick", options: ["Start", "Defend", "Settle"] }), PARTY("Other side"), ABOUT("What it is about"), o("amount", "Settlement, or fee budget", { type: "money", read: "money" })],
    text: (s) => [`${R} ${s.w.it} ${s.v("way").startsWith("[") ? s.v("way") : s.v("way").toLowerCase()} its claims or proceedings with ${s.v("party")} about the following: ${s.v("about")}${s.has("amount") ? `, for up to ${s.v("amount")}` : ""}.`, officersMay(s, "hire counsel and direct the matter, and are to report on it to " + s.w.board)], todos: ["insurer", "sign"] },
  { id: "insurance", group: "Contracts and property", title: "Buy or renew insurance", what: "Liability, property, well control", by: "board", find: [/\binsurance\b/i],
    asks: [f("kinds", "Coverage"), o("amount", "Premium, up to", { type: "money", read: "money" })],
    text: (s) => [`${R} ${s.w.it} buy or renew this insurance: ${s.v("kinds")}${s.has("amount") ? `, for a premium of up to ${s.v("amount")}` : ""}.`], todos: ["sign"] },

  // ---------- oil and gas ----------
  { id: "drill", group: "Oil and gas", title: "Approve an AFE: drill, complete or work over a well", what: "Authority for expenditure", by: "board", find: [/\b(afe|drill\w*|recomplet\w*|workover|work over|frac)\b/i, /\bwell\b/i],
    asks: [f("well", "Well"), f("work", "Work", { type: "pick", options: ["Drill and complete", "Complete", "Recomplete", "Work over", "Plug and abandon"] }), AMOUNT("Gross cost"), o("share", "The company's working interest", { read: "percent" }), o("over", "Overrun allowed", { hint: "10%" })],
    text: (s) => [`${R} the authority for expenditure for ${s.v("well")} is approved, to ${s.v("work").startsWith("[") ? s.v("work") : s.v("work").toLowerCase()}, at an estimated gross cost of ${s.v("amount")}${s.has("share") ? `, of which ${s.w.it} bears ${s.v("share")}` : ""}.`, ...(s.has("over") ? [`RESOLVED FURTHER, that the officers may approve costs up to ${s.v("over")} above that estimate, and need ${s.w.board} for more.`] : [])], todos: ["afe", "consents", "insurer"] },
  { id: "acreage", group: "Oil and gas", title: "Buy leases, minerals or royalties", what: "Acreage or producing interests", by: "board", find: [/\b(buy|purchase|acquire|take)\w*\b.*\b(leases?|minerals?|royalt(y|ies)|acreage|acres|working interest)\b/i],
    asks: [f("what", "What, and where", { type: "long" }), PARTY("From"), AMOUNT("Price"), o("bonus", "Lease terms", { hint: "Three years, 25% royalty" })],
    text: (s) => [`${R} ${s.w.it} acquire the following oil and gas interests from ${s.v("party")} for ${s.v("amount")}: ${s.v("what")}${s.has("bonus") ? `, on these terms: ${s.v("bonus")}` : ""}.`, officersMay(s, "examine title, close, and record the leases and assignments")], todos: ["titlework", "sign", "deed", "orders"] },
  { id: "farmout", group: "Oil and gas", title: "Farm out, or sell an interest", what: "Assign acreage, an override or a working interest", by: "board", find: [/\b(farm ?-?outs?|farm ?-?ins?|assign\w*\b.*\b(working interest|override|orri|royalty|acreage|lease)|sell\b.*\b(working interest|acreage|minerals?|royalt(y|ies)|override))\b/i],
    asks: [f("what", "What, and where", { type: "long" }), PARTY("To"), f("about", "Terms", { type: "long", hint: "Drill to earn 75%, back-in for 25% at payout" })],
    text: (s) => [`${R} ${s.w.it} assign or farm out the following to ${s.v("party")}: ${s.v("what")}, on these terms: ${s.v("about")}.`, officersMay(s, "sign the farmout, assignments and operating agreement, and to clear any preferential right or lender's lien")], todos: ["liens", "consents", "sign", "deed", "orders"] },
  { id: "operator", group: "Oil and gas", title: "Name or change the operator", what: "And register with the state", by: "board", find: [/\b(operator|p-?5|p-?4|railroad commission)\b/i],
    asks: [f("party", "Operator", { read: "party" }), f("what", "Wells or leases", { type: "long" })],
    text: (s) => [`${R} ${s.v("party")} is approved as operator of the following: ${s.v("what")}.`, officersMay(s, "sign the change of operator, the operating agreement and the bonds the regulator asks for")], todos: ["regulator", "bond", "consents", "insurer"] },
  { id: "hedge", group: "Oil and gas", title: "Hedge production", what: "Swaps, collars and puts, within limits", by: "board", find: [/\b(hedg\w*|swaps?|collars?)\b/i],
    asks: [f("limit", "Share of forecast production, up to", { read: "percent" }), f("months", "For how many months"), f("who", "Who may place them", { read: "person" })],
    text: (s) => [`${R} ${s.v("who")} may enter into commodity hedges for ${s.w.it}, covering up to ${s.v("limit")} of forecast proved developed production for up to ${s.v("months")} months.`, "RESOLVED FURTHER, that hedges are only to protect the price of production and never to speculate, and are reported at each regular meeting."], todos: ["liens", "sign", "cert"] },

  // ---------- tax ----------
  { id: "scorp", group: "Tax", title: "Elect S corporation status", what: "Taxed through to the owners", by: "both", vote: "ordinary", find: [/\b(s[- ]corp\w*|subchapter s|form 2553|s[- ]election)\b/i],
    asks: [f("from", "First tax year starts", { type: "date", read: "date" })],
    text: (s) => [`${R} ${s.w.it} elect to be taxed as an S corporation under Section 1362 of the Internal Revenue Code, from the tax year that starts ${s.v("from")}.`, `RESOLVED FURTHER, that every ${s.w.holder} is asked to sign the consent on Form 2553.`], todos: ["f2553", "statetax", "payroll"], care: "Every owner has to consent. An S corporation has one class of stock, at most 100 owners, and no partnership, corporate or nonresident alien owners." },
  { id: "fiscalyear", group: "Tax", title: "Set or change the fiscal year", what: "The year end for books and taxes", by: "board", find: [/\b(fiscal year|tax year|year[- ]end)\b/i],
    asks: [f("year", "Year ends on", { hint: "June 30" })],
    text: (s) => [`${R} the fiscal year of ${s.w.it} ends on ${s.v("year")} of each year.`], todos: ["f1128", "bank"] },
  { id: "accountant", group: "Tax", title: "Hire an accountant or auditor", what: "For the books, taxes or an audit", by: "board", find: [/\b(accountants?|auditors?|cpa|audit)\b/i],
    asks: [PARTY("Firm"), f("about", "Work", { hint: "Audit of the 2026 financial statements" }), o("amount", "Fee, up to", { type: "money", read: "money" })],
    text: (s) => [`${R} ${s.v("party")} is engaged for the following: ${s.v("about")}${s.has("amount") ? `, for a fee of up to ${s.v("amount")}` : ""}.`], todos: ["engage"] },
  { id: "taxrep", group: "Tax", title: "Name the partnership representative", what: "Who speaks to the IRS for a partnership or LLC", by: "board", find: [/\b(partnership representative|tax matters)\b/i],
    asks: [WHO],
    text: (s) => [`${R} ${s.v("who")} is named partnership representative of ${s.w.it} for federal tax purposes, and is to keep the ${s.w.holders} told of any audit.`], todos: ["minutes"] },

  // ---------- people ----------
  { id: "pay", group: "People and benefits", title: "Set pay or a bonus", what: "Salary, bonus or director fees", by: "board", find: [/\b(salary|bonus|compensation|raise for|pay (raise|increase)|director fees?|wages?)\b/i],
    asks: [WHO, o("title", "Office", { read: "title" }), AMOUNT("Amount"), f("per", "Paid", { type: "pick", options: ["Each year", "Once, as a bonus", "For each meeting"] })],
    text: (s) => [`${R} the pay of ${s.v("who")}${s.has("title") ? `, ${s.v("title")},` : ""} is set at ${s.v("amount")}, paid ${s.v("per").startsWith("[") ? s.v("per") : s.v("per").toLowerCase()}, less the usual withholding.`, `RESOLVED FURTHER, that ${s.w.board} finds this is reasonable for the work done.`], todos: ["payroll", "offer"] },
  { id: "hire", group: "People and benefits", title: "Approve an employment agreement", what: "For a key hire", by: "board", find: [/\b(employment agreement|offer letter|hire|hiring)\b/i],
    asks: [WHO, f("title", "Position", { read: "title" }), ABOUT("Main terms", "Pay, bonus, equity, severance")],
    text: (s) => [`${R} ${s.w.it} employ ${s.v("who")} as ${s.v("title")}, on these terms: ${s.v("about")}.`], todos: ["offer", "payroll"] },
  { id: "benefits", group: "People and benefits", title: "Adopt a benefit plan", what: "401(k), health, or an accountable expense plan", by: "board", find: [/\b(401 ?\(?k\)?|benefit plan|health (plan|insurance)|retirement plan|accountable plan|cafeteria plan|hsa)\b/i],
    asks: [f("name", "Plan", { hint: "401(k) plan" }), o("party", "Provider")],
    text: (s) => [`${R} ${s.w.it} adopt the ${s.v("name")}${s.has("party") ? ` offered by ${s.v("party")}` : ""}, in the form presented to ${s.w.board}.`, officersMay(s, "sign the plan documents, act as plan administrator and make the filings the plan needs")], todos: ["plan", "payroll"] },

  // ---------- structure ----------
  { id: "subsidiary", group: "Subsidiaries, mergers and closing", title: "Form a subsidiary", what: "A new company owned by this one", by: "board", find: [/\b(subsidiar(y|ies)|form (a|an) (new )?(llc|company|entity|corporation)|spin ?off)\b/i],
    asks: [f("name", "Its name", { read: "newname" }), f("state", "State", { read: "state" }), f("kind", "Kind", { type: "pick", options: ["Limited liability company", "Corporation", "Limited partnership"] }), o("amount", "Put in at the start", { type: "money", read: "money" })],
    text: (s) => [`${R} ${s.w.it} form ${s.v("name")}, a ${s.v("state")} ${s.v("kind").startsWith("[") ? s.v("kind") : s.v("kind").toLowerCase()}, as its subsidiary${s.has("amount") ? `, and put in ${s.v("amount")}` : ""}.`, officersMay(s, "sign its formation papers and act for the owner")], todos: ["formation", "ein", "bank", "insurer"] },
  { id: "merger", group: "Subsidiaries, mergers and closing", title: "Merge with another company", what: "Approve the plan of merger", by: "both", vote: "fundamental", find: [/\bmerge(r|d|s)?\b/i, /\bcombin(e|ation)\b/i],
    asks: [PARTY("With"), f("stays", "Which company survives"), ABOUT("What owners receive")],
    text: (s) => [`${R} the merger of ${s.w.it} with ${s.v("party")}, with ${s.v("stays")} surviving, is advisable and in the best interests of ${s.w.it} and its ${s.w.holders}, and the plan of merger is approved.`, `RESOLVED FURTHER, that in the merger the owners receive: ${s.v("about")}.`, `RESOLVED FURTHER, that the plan is recommended to the ${s.w.holders} for their approval.`], todos: ["article", "dissent", "consents", "ledger", "irs8822", "bank", "counties", "regulator"], care: "Owners who vote no often have appraisal rights, with notices and deadlines of their own. Use counsel for this one." },
  { id: "saleall", group: "Subsidiaries, mergers and closing", title: "Sell the business", what: "All or most of the company's assets", by: "both", vote: "fundamental", find: [/\b(sell (the )?(business|company)|all (or|of|the)\b.*\bassets|substantially all)\b/i],
    asks: [PARTY("Buyer"), AMOUNT("Price"), ABOUT("Main terms")],
    text: (s) => [`${R} the sale of all or substantially all of the assets of ${s.w.it} to ${s.v("party")} for ${s.v("amount")} is advisable, on these terms: ${s.v("about")}.`, `RESOLVED FURTHER, that the sale is recommended to the ${s.w.holders} for their approval.`], todos: ["dissent", "liens", "consents", "sign", "deed", "orders"] },
  { id: "dissolve", group: "Subsidiaries, mergers and closing", title: "Dissolve the company", what: "Wind up, pay creditors and close", by: "both", vote: "fundamental", find: [/\b(dissolv\w*|dissolution|wind(ing)? up|liquidat\w*|close (down )?(the )?(company|business|corporation|llc)|shut down)\b/i],
    asks: [o("why", "Why"), f("who", "Who winds it up", { read: "person" })],
    text: (s) => [`${R} it is advisable that ${s.w.it} be dissolved and wound up${s.has("why") ? ` because ${s.v("why")}` : ""}, and the plan of dissolution is approved and recommended to the ${s.w.holders}.`, `RESOLVED FURTHER, that ${s.v("who")} is to wind up its business: stop taking new work, collect what is owed, notify and pay creditors, and set money aside for claims.`, `RESOLVED FURTHER, that what is left is to be paid to the ${s.w.holders} in the order the ${s.w.charter} and ${s.w.bylaws} set.`], todos: ["f966", "dissolvefile", "creditors", "dissent", "withdraw", "regulator", "finalpay", "owners", "finaltax", "closebank"] },
  { id: "custom", group: "Other", title: "Something else", what: "Write any resolution in your own words", by: "board", find: [],
    asks: [f("title", "Short name", { hint: "Approve the office mural" }), f("about", "What is decided", { type: "long", read: "all" })],
    text: (s) => [`${R} the following is approved: ${s.v("about")}`], todos: ["cert"] },
];
/** A resolution from another version of the list still opens. */
export const kindOf = (id: string): Kind => KINDS.find((k) => k.id === id) ?? KINDS.at(-1)!;
/** Offices people name, and how they are written out. */
export const TITLES: [RegExp, string][] = [
  [/\b(ceo|chief executive( officer)?)\b/i, "Chief Executive Officer"], [/\b(cfo|chief financial( officer)?)\b/i, "Chief Financial Officer"], [/\b(coo|chief operating( officer)?)\b/i, "Chief Operating Officer"], [/\b(cto|chief technology( officer)?)\b/i, "Chief Technology Officer"],
  [/\b(executive vice[- ]president|evp)\b/i, "Executive Vice President"], [/\b(vice[- ]president|vp)\b/i, "Vice President"], [/\bassistant secretary\b/i, "Assistant Secretary"], [/\b(corporate )?secretary\b/i, "Secretary"], [/\bpresident\b/i, "President"], [/\btreasurer\b/i, "Treasurer"], [/\bcontroller\b/i, "Controller"], [/\bgeneral counsel\b/i, "General Counsel"], [/\b(chair(man|woman|person)?)( of the board)?\b/i, "Chair of the Board"],
];
export const ROLES: [Role, string][] = [["director", "Director"], ["manager", "Manager (of an LLC)"], ["partner", "General partner"], ["officer", "Officer"]];
