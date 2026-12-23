// Every report Corestake makes. A report is a table worked out from the ledger as of a date, so any of them can be run
// for any day in the past and come out as it stood. output.ts turns them into PDF, Excel and CSV.

import { subjectOf } from "./messages.ts";
import { INACTIVE_MONTHS, INQUIRY_DAYS, inquiryDue, isInactive, lastSeen, recordHolders, rule144From, rule701 } from "./compliance.ts";
import { addDays, addMonths, businessDaysBetween, daysBetween } from "./dates.ts";
import {
  asCommon,
  type Cap,
  capTable,
  cents,
  expired,
  exercisable,
  holdings,
  interest,
  lineage,
  outstanding,
  poolLeft,
  q6,
  replay,
  type Security,
  type State,
  stock,
  verify,
  vestedOf,
  vestingDates,
} from "./ledger.ts";
import type { Entry, Holder, Ledgerbook, Relationship, TableDef } from "./model.ts";
import { type ProjectValue, nav } from "./modeling.ts";
import { taxYear, totals } from "./money.ts";
import { CHECKS, daysTaken, isLate } from "./requests.ts";
import { result } from "./votes.ts";
import { accrued, available, balance, headroom, kept, limit, LOAN, MOVE } from "./debt.ts";
import { divide, INTEREST, toPayout, whole } from "./interests.ts";
import { interest as roomInterest } from "./library.ts";
import { isOpenService, serviceDays, serviceDue, serviceLate, serviceOf, STATUS } from "./services.ts";

export type ColKind = "decimal" | "text" | "int" | "money" | "price" | "pct" | "date" | "long";
export interface Col {
  head: string;
  kind: ColKind;
  /** Summed in the total row. */
  sum?: boolean;
}
export type Cell = string | number | null;
export interface Table {
  title: string;
  sub: string;
  cols: Col[];
  rows: Cell[][];
  notes: string[];
}
export interface Ask {
  asOf: string;
  /** Start of a period, for reports that cover one. */
  from: string;
  year: number;
  projects: ProjectValue[];
}
export type ReportGroup = "Ownership" | "Oil and gas interests" | "Banks and capital" | "Ledger" | "Options and notes" | "Money and tax" | "Holders and messages" | "Governance" | "Compliance";
export interface Report {
  id: string;
  group: ReportGroup;
  title: string;
  what: string;
  /** What it needs beyond the as-of date. */
  needs?: "period" | "year";
  run: (book: Ledgerbook, ask: Ask) => Omit<Table, "title" | "sub">;
}

const t = (head: string): Col => ({ head, kind: "text" });
const long = (head: string): Col => ({ head, kind: "long" });
const n = (head: string, sum = true): Col => ({ head, kind: "int", ...(sum ? { sum } : {}) });
const m = (head: string, sum = true): Col => ({ head, kind: "money", ...(sum ? { sum } : {}) });
const p = (head: string): Col => ({ head, kind: "price" });
/** An interest, in percent carried to six places. */
const dec = (head: string): Col => ({ head, kind: "decimal" });
const pc = (head: string, sum = false): Col => ({ head, kind: "pct", ...(sum ? { sum } : {}) });
const d = (head: string): Col => ({ head, kind: "date" });

export const RELATION: Record<Relationship, string> = { founder: "Founder", director: "Director", officer: "Officer", employee: "Employee", advisor: "Advisor", investor: "Investor", partner: "Partner", other: "Other" };
export const HOLDER_KIND: Record<Holder["kind"], string> = { individual: "Individual", joint: "Joint", entity: "Company or fund", trust: "Trust", retirement: "Retirement account" };
export const SEC_KIND: Record<Security["kind"], string> = { stock: "Shares", option: "Options", warrant: "Warrant", rsu: "RSUs", safe: "SAFE", note: "Note" };
const TAX: Record<Holder["tax"]["form"], string> = { none: "None", w9: "W-9", w8: "W-8" };
const yes = (b: boolean) => (b ? "Yes" : "No");
const share = (a: number, b: number) => (b ? (a / b) * 100 : 0);

export const nameOf = (book: Ledgerbook, id: string) => book.holders.find((h) => h.id === id)?.name ?? "Unknown holder";
export const propertyName = (book: Ledgerbook, id: string) => book.properties?.find((p) => p.id === id)?.name ?? "a property";
export const className = (book: Ledgerbook, id: string) => book.classes.find((c) => c.id === id)?.name ?? "";
const legendNames = (book: Ledgerbook, ids: string[]) => ids.map((i) => book.legends.find((l) => l.id === i)?.name ?? i).join("; ");
export const addressLine = (h: Pick<Holder, "address">) => {
  const a = h.address;
  return [a.street, a.city, [a.state, a.zip].filter(Boolean).join(" "), a.country && a.country !== "US" ? a.country : ""].filter(Boolean).join(", ");
};
export const secLabel = (book: Ledgerbook, s: Security) => (s.kind === "stock" ? className(book, s.classId) : s.kind === "safe" || s.kind === "note" ? SEC_KIND[s.kind] : `${s.kind === "option" ? (s.iso ? "ISO" : "NSO") : SEC_KIND[s.kind]} on ${className(book, s.classId)}`);

/** An entry in words, for the journal and the screen. */
export function say(book: Ledgerbook, e: Entry, st: State): string {
  const N = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 6 });
  const no = (id: string) => st.secs.get(id)?.no ?? id;
  const who = (id: string) => nameOf(book, id);
  switch (e.type) {
    case "issue":
      return `Issued ${N(e.qty)} ${className(book, e.classId)} to ${who(e.holderId)} as ${e.sec.no}`;
    case "grant":
      return `Granted ${e.kind.toUpperCase()} ${e.sec.no} to ${who(e.holderId)}: ${N(e.qty)} ${className(book, e.classId)} at ${show(e.strike, "price")}`;
    case "note":
      return `Issued ${e.sec.no} to ${who(e.holderId)} for $${N(e.amount)}`;
    case "transfer":
      return `Transferred ${N(e.qty)} from ${no(e.secId)} to ${who(e.to)} as ${e.sec.no}${e.balance ? `, balance to ${e.balance.no}` : ""} (${e.reason.toLowerCase()})`;
    case "cancel":
      return `Cancelled ${N(e.qty)} of ${no(e.secId)}${e.balance ? `, balance to ${e.balance.no}` : ""}: ${e.reason}`;
    case "repurchase":
      return `Bought back ${N(e.qty)} of ${no(e.secId)} at ${show(e.price, "price")}${e.balance ? `, balance to ${e.balance.no}` : ""}`;
    case "convert":
      return `Converted ${N(e.qty)} of ${no(e.secId)} into ${N(e.newQty)} ${className(book, e.classId)} as ${e.sec.no}`;
    case "exercise":
      return `Exercised ${N(e.qty)} of ${no(e.secId)} into ${e.sec.no}`;
    case "replace":
      return `Replaced ${no(e.secId)} with ${e.sec.no}: ${e.reason}`;
    case "split":
      return `Split ${className(book, e.classId)} ${e.num} for ${e.den}`;
    case "authorize":
      return `Authorized ${className(book, e.classId)} set to ${e.authorized == null ? "no limit" : N(e.authorized)}`;
    case "pool":
      return `Plan reserve set to ${N(e.reserved)}`;
    case "legend":
      return `Legends on ${no(e.secId)} set to ${legendNames(book, e.legends) || "none"}, directed by ${e.instructedBy}: ${e.basis}`;
    case "stop":
      return `Stop placed on ${no(e.secId)}: ${e.reason}`;
    case "unstop":
      return `Stop lifted on ${no(e.secId)}: ${e.reason}`;
    case "leave":
      return `Vesting ended on ${no(e.secId)}`;
    case "division":
      return `Set out who owns ${propertyName(book, e.propertyId)}: ${e.interests.length} interest${e.interests.length === 1 ? "" : "s"}${e.reason ? `. ${e.reason}` : ""}`;
    case "payout":
      return `${propertyName(book, e.propertyId)} reached payout${e.basis ? `: ${e.basis}` : ""}`;
    case "void":
      return `Voided entry ${book.entries.find((x) => x.id === e.entryId)?.seq ?? "?"}: ${e.reason}`;
  }
}
export const TYPE: Record<Entry["type"], string> = {
  issue: "Issue", grant: "Grant", note: "SAFE or note", transfer: "Transfer", cancel: "Cancel", repurchase: "Buy back", convert: "Convert", exercise: "Exercise", replace: "Replace",
  split: "Split", authorize: "Authorize", pool: "Plan reserve", legend: "Legend", stop: "Stop", unstop: "Lift stop", leave: "Vesting ends", division: "Interests", payout: "Payout", void: "Void",
};

const bySize = (c: Cap) => c.rows;

export const REPORTS: Report[] = [
  // ---------- oil and gas interests ----------
  {
    id: "doi", group: "Oil and gas interests", title: "Division of interest", what: "Every property and owner: share of costs and revenue, before and after payout",
    run(book, a) {
      const st = replay(book, a.asOf);
      const rows: Cell[][] = [];
      const notes = ["Percent of the whole property. Working interests pay the costs; royalties and overrides do not. A net profits interest is a share of the profit of the working interest it comes out of."];
      for (const p of book.properties ?? []) {
        const x = st.divisions.get(p.id);
        if (!x) continue;
        const [b, f] = [divide(x.interests, false), divide(x.interests, true)];
        x.interests.forEach((i, k) => rows.push([p.name, nameOf(book, i.holderId), INTEREST[i.kind], b.shares[k]!.cost || null, b.shares[k]!.revenue || null, b.shares[k]!.profit || null, f.shares[k]!.cost || null, f.shares[k]!.revenue || null, f.shares[k]!.profit || null, i.doc]));
        if (!whole(b)) notes.push(`${p.name}: the owners listed cover ${b.cost}% of the costs and ${b.revenue}% of the revenue before payout.`);
        if (x.payout) notes.push(`${p.name} reached payout on ${x.payout}, so the after-payout shares apply.`);
      }
      return { cols: [t("Property"), t("Owner"), t("Interest"), dec("Costs, before"), dec("Revenue, before"), dec("Profit, before"), dec("Costs, after"), dec("Revenue, after"), dec("Profit, after"), t("Document")], rows, notes };
    },
  },
  {
    id: "interestby", group: "Oil and gas interests", title: "Interests by owner", what: "Each owner's working, royalty, override, net profits and reversionary interests in every property, as they stand",
    run(book, a) {
      const st = replay(book, a.asOf);
      const rows: Cell[][] = [];
      for (const p of book.properties ?? []) {
        const x = st.divisions.get(p.id);
        if (!x) continue;
        const now = divide(x.interests, !!x.payout);
        for (const s of now.shares) rows.push([nameOf(book, s.interest.holderId), p.name, p.place, INTEREST[s.interest.kind], s.cost || null, s.revenue || null, s.profit || null, x.payout ? "After payout" : "Before payout"]);
      }
      return { cols: [t("Owner"), t("Property"), t("Where"), t("Interest"), dec("Costs now"), dec("Revenue now"), dec("Profit now"), t("Stage")], rows: rows.sort((x, y) => String(x[0]).localeCompare(String(y[0])) || String(x[1]).localeCompare(String(y[1]))), notes: ["Percent of the whole property on the date shown."] };
    },
  },
  {
    id: "payout", group: "Oil and gas interests", title: "Payout status", what: "What each property still has to earn back before reversionary interests begin",
    run(book, a) {
      const st = replay(book, a.asOf);
      return {
        cols: [t("Property"), m("To recover"), m("Recovered"), m("Left"), pc("Recovered %"), d("Payout reached"), t("Who comes in")],
        rows: (book.properties ?? []).filter((p) => p.payout > 0 || st.divisions.get(p.id)?.interests.some((i) => i.kind === "reversion")).map((p) => {
          const x = st.divisions.get(p.id);
          const left = toPayout(p);
          return [p.name, p.payout, cents(p.payout - left), left, share(p.payout - left, p.payout), x?.payout ?? "", x?.interests.filter((i) => i.kind === "reversion").map((i) => `${nameOf(book, i.holderId)} ${i.after}%`).join("; ") ?? ""];
        }),
        notes: ["Recovered counts the working interest's net from each month posted here, plus what was recovered before. Your agreement may define payout differently: check it before recording that it was reached."],
      };
    },
  },
  {
    id: "joint", group: "Oil and gas interests", title: "Monthly revenue and costs by owner", what: "Each month posted, shared out to every owner", needs: "period",
    run: (book, a) => ({
      cols: [t("Month"), t("Property"), t("Owner"), t("Interest"), m("Revenue"), m("Costs"), m("Profits interest"), m("Net")],
      rows: (book.properties ?? []).flatMap((p) => p.statements.filter((s) => `${s.month}-28` >= a.from && `${s.month}-01` <= a.asOf).flatMap((s) => s.lines.map((l): Cell[] => [s.month, p.name, nameOf(book, l.holderId), INTEREST[l.kind], l.revenue, l.costs, l.profit, l.net]))).sort((x, y) => String(y[0]).localeCompare(String(x[0]))),
      notes: ["Severance and ad valorem taxes are part of the costs you enter unless you took them off the revenue."],
    }),
  },
  {
    id: "royalties", group: "Oil and gas interests", title: "Owner income for tax forms", what: "A year's royalties and working interest income for each owner", needs: "year",
    run(book, a) {
      const g = new Map<string, [number, number, number]>();
      for (const p of book.properties ?? []) for (const s of p.statements) if (Number(s.month.slice(0, 4)) === a.year) for (const l of s.lines) {
        const x = g.get(l.holderId) ?? [0, 0, 0];
        if (l.kind === "royalty" || l.kind === "orri" || l.kind === "npi") x[0] += l.revenue + l.profit;
        else {
          x[1] += l.revenue + l.profit;
          x[2] += l.costs;
        }
        g.set(l.holderId, x);
      }
      return {
        cols: [t("Owner"), t("Tax form on file"), m("Royalties"), m("Working interest revenue"), m("Working interest costs"), t("Form 1099-MISC, royalties")],
        rows: [...g].map(([id, x]): Cell[] => [nameOf(book, id), TAX[book.holders.find((h) => h.id === id)?.tax.form ?? "none"], cents(x[0]), cents(x[1]), cents(x[2]), x[0] >= 10 ? "Due" : ""]).sort((x, y) => Number(y[2]) + Number(y[3]) - Number(x[2]) - Number(x[3])),
        notes: ["Royalties of $10 or more in a year are reported on Form 1099-MISC. By the month of production, not the day paid: a figure for the form has to follow the payment dates. Your accountant decides how working interest income is reported."],
      };
    },
  },
  // ---------- banks ----------
  {
    id: "stack", group: "Banks and capital", title: "Capital stack", what: "Everything that has a claim on the company, in the order it is paid: banks, notes, SAFEs, preferred, common",
    run(book, a) {
      const st = replay(book, a.asOf);
      const rows: Cell[][] = [];
      let n1 = 0;
      const put = (kind: string, who: string, amount: number | null, terms: string) => rows.push([++n1, kind, who, amount, terms]);
      for (const l of [...(book.loans ?? [])].sort((x, y) => x.rank - y.rank)) {
        const due = cents(balance(l, a.asOf) + accrued(l, a.asOf));
        if (due) put(LOAN[l.kind], l.lender, due, [l.rateText || (l.rate ? `${l.rate}%` : ""), l.matures ? `matures ${l.matures}` : "", l.collateral ? `secured by ${l.collateral}` : "unsecured"].filter(Boolean).join(", "));
      }
      for (const s of outstanding(st).filter((x) => x.kind === "note")) put("Convertible note", nameOf(book, s.holderId), cents(s.qty + interest(s, a.asOf)), `${s.rate}%${s.matures ? `, matures ${s.matures}` : ""}`);
      for (const s of outstanding(st).filter((x) => x.kind === "safe")) put("SAFE", nameOf(book, s.holderId), s.qty, s.cap ? `cap $${N0.format(s.cap)}` : "no cap");
      const c = capTable(book, st);
      const pref = book.classes.filter((k) => k.kind === "preferred" && c.classTotals.get(k.id)).sort((x, y) => y.seniority - x.seniority);
      for (const k of pref) put("Preferred", k.name, cents((c.classTotals.get(k.id) ?? 0) * k.issuePrice * k.liqMultiple), `${k.liqMultiple}x, ${k.participating ? "participating" : "non-participating"}`);
      for (const k of book.classes.filter((x) => x.kind !== "preferred" && c.classTotals.get(x.id))) put(k.kind === "units" ? "Units" : k.kind === "profits" ? "Profits interests" : "Common", k.name, null, `${N0.format(c.classTotals.get(k.id) ?? 0)} outstanding`);
      return { cols: [n("Order", false), t("Claim"), t("Who"), m("Amount ahead of common"), long("Terms")], rows, notes: ["Loans include interest to the date. Preferred shows its preference; common takes what is left. The loan and intercreditor agreements set the true order."] };
    },
  },
  {
    id: "loans", group: "Banks and capital", title: "Loans and lines", what: "Each lender: commitment, borrowing base, owed, interest, what is left to draw, maturity",
    run: (book, a) => ({
      cols: [t("Lender"), t("Kind"), m("Commitment"), m("Borrowing base", false), m("Principal"), m("Interest to date"), m("Left to draw"), t("Rate"), d("Matures"), d("Next redetermination")],
      rows: (book.loans ?? []).map((l) => [l.lender, LOAN[l.kind], l.commitment, l.base, balance(l, a.asOf), accrued(l, a.asOf), limit(l) ? available(l, a.asOf) : null, l.rateText || `${l.rate}%`, l.matures, l.nextBase]),
      notes: ["Interest is simple interest at the rate now entered, on each day's balance, less interest paid. The lender's statement governs."],
    }),
  },
  {
    id: "covenants", group: "Banks and capital", title: "Covenant compliance", what: "Each covenant, its limit, the latest reading and how much room is left",
    run: (book) => ({
      cols: [t("Lender"), t("Covenant"), t("Limit"), n("Latest", false), d("Tested"), pc("Room"), t("Status")],
      rows: (book.loans ?? []).flatMap((l) => l.covenants.map((c): Cell[] => [l.lender, c.name, `${c.test === "min" ? "At least" : "At most"} ${N0.format(c.limit)}`, c.actual, c.on, headroom(c), kept(c) == null ? "Not tested" : kept(c) ? "Kept" : "Broken"])),
      notes: [],
    }),
  },
  {
    id: "loanmoves", group: "Banks and capital", title: "Loan activity", what: "Draws, repayments, interest and fees in a period", needs: "period",
    run: (book, a) => ({
      cols: [d("Date"), t("Lender"), t("What"), m("Amount"), m("Principal after", false), long("Note")],
      rows: (book.loans ?? []).flatMap((l) => l.moves.filter((x) => x.date >= a.from && x.date <= a.asOf).map((x): Cell[] => [x.date, l.lender, MOVE[x.kind], x.amount, balance(l, x.date), x.note])).sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
      notes: [],
    }),
  },
  {
    id: "cash", group: "Banks and capital", title: "Bank accounts", what: "Balances as last entered",
    run: (book) => ({ cols: [t("Bank"), t("Account"), t("Ends in"), m("Balance"), d("As of")], rows: (book.accounts ?? []).map((x) => [x.bank, x.name, x.last4, x.balance, x.on]), notes: ["Entered by hand. No bank is connected."] }),
  },
  // ---------- the back office ----------
  {
    id: "requests", group: "Ledger", title: "Holder requests", what: "Every transfer and change asked for: who handled it, how long it took, how it ended", needs: "period",
    run: (book, a) => ({
      cols: [t("No."), d("Received"), t("Holder"), t("Request"), t("Agent"), t("Status"), d("Due"), d("Closed"), n("Business days", false), t("On time"), long("Outcome")],
      rows: (book.service ?? []).filter((r) => r.received >= a.from && r.received <= a.asOf).map((r): Cell[] => [`R-${r.no}`, r.received, nameOf(book, r.holderId), serviceOf(r.kind).title, book.desk?.agents.find((x) => x.id === r.agent)?.name ?? "", STATUS[r.status], serviceDue(r), r.closed, serviceDays(r, a.asOf), serviceLate(r, a.asOf) ? "Late" : "Yes", r.outcome]).reverse(),
      notes: ["The clock stops counting as late while the holder has to send something."],
    }),
  },
  {
    id: "agents", group: "Ledger", title: "Back office workload", what: "Each agent's open, closed and late requests", needs: "period",
    run(book, a) {
      const all = (book.service ?? []).filter((r) => r.received <= a.asOf);
      return {
        cols: [t("Agent"), n("Open now"), n("Late now"), n("Closed in the period"), pc("Closed on time"), n("Average days", false)],
        rows: [...(book.desk?.agents ?? []), { id: "", name: "Nobody yet" }].map((x): Cell[] => {
          const mine = all.filter((r) => r.agent === x.id);
          const open = mine.filter(isOpenService);
          const shut = mine.filter((r) => r.closed >= a.from && r.closed <= a.asOf && !!r.closed);
          return [x.name, open.length, open.filter((r) => serviceLate(r, a.asOf)).length, shut.length, shut.length ? share(shut.filter((r) => !serviceLate(r, a.asOf)).length, shut.length) : null, shut.length ? Math.round((shut.reduce((s, r) => s + serviceDays(r, a.asOf), 0) / shut.length) * 10) / 10 : null];
        }),
        notes: [],
      };
    },
  },
  {
    id: "ta2", group: "Compliance", title: "Form TA-2 worksheet", what: "The year's figures a registered transfer agent reports to the SEC, for this company", needs: "year",
    run(book, a) {
      const y = String(a.year);
      const end = `${y}-12-31` < a.asOf ? `${y}-12-31` : a.asOf;
      const st = replay(book, end);
      const inYear = (x: string) => x.startsWith(y);
      const got = book.requests.filter((r) => inYear(r.received));
      const late = got.filter((r) => isLate(r, end));
      const held = new Set(stock(st).map((s) => s.holderId));
      const kinds = new Map<string, number>();
      for (const s of stock(st)) {
        const k = book.classes.find((c) => c.id === s.classId)?.kind;
        kinds.set(k === "units" || k === "profits" ? "Partnership" : "Corporate equity", (kinds.get(k === "units" || k === "profits" ? "Partnership" : "Corporate equity") ?? 0) + 1);
      }
      const all = [...kinds.values()].reduce((x, z) => x + z, 0);
      const paid = book.distributions.filter((x) => x.declared && inYear(x.pay));
      const looked = book.holders.flatMap((h) => (h.searches ?? []).filter((s) => inYear(s.on)));
      const rows: Cell[][] = [
        ["4(a)", "Items received for transfer during the year", String(got.length)],
        ["4(b), 5(a)", "Holder accounts in the master file at year end", String(held.size)],
        ["5(c)", "Accounts held in direct registration (book entry)", String(new Set(stock(st).filter((s) => s.form === "book").map((s) => s.holderId)).size)],
        ...[...kinds].map(([k, v]): Cell[] => ["5(d)", `Share of positions: ${k.toLowerCase()}`, `${share(v, all).toFixed(0)}%`]),
        ["6(a)", "Issues where transfers are received and the master file is kept", String(book.classes.filter((c) => stock(st).some((s) => s.classId === c.id)).length)],
        ["7(c)(i)", "Issues paid a dividend or distribution in the year", String(new Set(paid.flatMap((x) => x.classIds)).size)],
        ["7(c)(ii)", "Dollars paid", show(cents(paid.reduce((x, z) => x + totals(z.payments).gross, 0)), "money")],
        ["8(a)", "Record differences: entries that do not work", String(st.faults.length)],
        ["9(a)", "Transfers past the one-day standard used here", String(late.length)],
        ["9(a)(i)", "Months with a late transfer", String(new Set(late.map((r) => r.received.slice(0, 7))).size)],
        ["11(a)(ii)", "Searches made for lost holders", String(looked.length)],
        ["11(a)(iii)", "New addresses found", String(looked.filter((s) => s.found).length)],
      ];
      return { cols: [t("Question"), long("What it asks"), t("Figure")], rows, notes: ["A worksheet, not a filing. Only a registered transfer agent files Form TA-2. The SEC's own turnaround test counts 90% of routine items within three business days each month; the desk here is stricter."] };
    },
  },
  {
    id: "documents", group: "Holders and messages", title: "Documents and who opened them", what: "The library: where each file is, who it is shared with, who has read it",
    run: (book) => ({
      cols: [t("Folder"), t("Document"), d("Dated"), t("Shared with"), n("Opened by", false), n("Versions", false), t("File")],
      rows: (book.docs ?? []).map((x): Cell[] => [x.folder, x.name, x.date, x.share === "all" ? "Every holder" : x.share === "some" ? `${x.to.length} holder${x.to.length === 1 ? "" : "s"}` : "Nobody", Object.keys(x.opened).length, x.versions.length, x.versions[0]?.file ?? ""]).sort((x, y) => String(x[0]).localeCompare(String(y[0])) || String(x[1]).localeCompare(String(y[1]))),
      notes: [],
    }),
  },
  {
    id: "rooms", group: "Holders and messages", title: "Keystone data room activity", what: "Each guest: visits, files opened, questions, last time in",
    run: (book) => ({
      cols: [t("Room"), t("Guest"), t("Company"), d("Accepted terms"), n("Visits"), n("Files opened"), n("Questions"), d("Last in")],
      rows: (book.rooms ?? []).flatMap((r) => roomInterest(r).map((g): Cell[] => [r.name, g.guest.name || g.guest.email, g.guest.company, g.guest.agreed, g.visits, g.files, g.asked, g.last.slice(0, 10)])),
      notes: [],
    }),
  },
  // ---------- ownership ----------
  {
    id: "cap", group: "Ownership", title: "Cap table by class", what: "Each class: authorized, outstanding, holders, percent and money raised",
    run(book, a) {
      const st = replay(book, a.asOf);
      const c = capTable(book, st);
      const counts = new Map(recordHolders(book, st).map((x) => [x.classId, x.holders]));
      const rows: Cell[][] = book.classes.map((k) => {
        const out = c.classTotals.get(k.id) ?? 0;
        const raised = stock(st).filter((s) => s.classId === k.id).reduce((x, s) => x + s.qty * s.price, 0);
        return [k.name, st.control.get(k.id)?.authorized ?? null, out, counts.get(k.id) ?? 0, out * asCommon(k), share(out * asCommon(k), c.full), cents(raised)];
      });
      if (c.options) rows.push(["Options, warrants and RSUs", null, null, c.rows.filter((r) => r.options > 0).length, c.options, share(c.options, c.full), 0]);
      if (c.pool) rows.push(["Plan reserve not granted", null, null, null, c.pool, share(c.pool, c.full), 0]);
      return {
        cols: [t("Class"), n("Authorized", false), n("Outstanding", false), n("Holders", false), n("As common, fully diluted"), pc("Fully diluted", true), m("Paid in")],
        rows,
        notes: ["Preferred counts at its conversion ratio. SAFEs and notes are not counted until they convert.", "A blank under Authorized means no limit is set."],
      };
    },
  },
  {
    id: "holders", group: "Ownership", title: "Cap table by holder", what: "Every holder across every class, with options, fully diluted share and votes",
    run(book, a) {
      const c = capTable(book, replay(book, a.asOf));
      const used = book.classes.filter((k) => c.classTotals.has(k.id));
      const rows: Cell[][] = bySize(c).map((r) => [nameOf(book, r.holderId), ...used.map((k) => r.byClass.get(k.id) ?? null), r.options || null, r.full, share(r.full, c.full), share(r.votes, c.votes)]);
      if (c.pool) rows.push(["Plan reserve not granted", ...used.map(() => null), null, c.pool, share(c.pool, c.full), 0]);
      return { cols: [t("Holder"), ...used.map((k) => n(k.name)), n("Options and warrants"), n("Fully diluted"), pc("Fully diluted %", true), pc("Votes %", true)], rows, notes: ["Preferred counts at its conversion ratio in the fully diluted columns."] };
    },
  },
  {
    id: "list", group: "Ownership", title: "Holder list for inspection", what: "Names, addresses and shares of record, in alphabetical order, as a stockholder list is kept",
    run(book, a) {
      const st = replay(book, a.asOf);
      const rows: Cell[][] = [];
      for (const [id, by] of holdings(st)) {
        const h = book.holders.find((x) => x.id === id);
        for (const [c, qty] of by) rows.push([h?.name ?? "Unknown holder", h ? addressLine(h) : "", className(book, c), qty, stock(st).filter((s) => s.holderId === id && s.classId === c).map((s) => s.no).join(", ")]);
      }
      return { cols: [t("Holder of record"), long("Address"), t("Class"), n("Shares or units"), long("Certificates and positions")], rows: rows.sort((x, y) => String(x[0]).localeCompare(String(y[0]))), notes: ["Holders of record at the close of the date shown."] };
    },
  },
  {
    id: "top", group: "Ownership", title: "Largest holders", what: "The 25 biggest, with running total and relationship",
    run(book, a) {
      const c = capTable(book, replay(book, a.asOf));
      let run = 0;
      return {
        cols: [n("Rank", false), t("Holder"), t("Relationship"), n("Fully diluted"), pc("Percent", true), pc("Running total")],
        rows: bySize(c).slice(0, 25).map((r, i) => {
          run += share(r.full, c.full);
          return [i + 1, nameOf(book, r.holderId), RELATION[book.holders.find((h) => h.id === r.holderId)?.relationship ?? "other"], r.full, share(r.full, c.full), run];
        }),
        notes: [],
      };
    },
  },
  {
    id: "bands", group: "Ownership", title: "Ownership by size", what: "How many holders fall in each size band and what they own together",
    run(book, a) {
      const c = capTable(book, replay(book, a.asOf));
      const bands: [string, number, number][] = [["25% and over", 25, 101], ["10% to 25%", 10, 25], ["5% to 10%", 5, 10], ["1% to 5%", 1, 5], ["0.1% to 1%", 0.1, 1], ["Under 0.1%", 0, 0.1]];
      return {
        cols: [t("Holding"), n("Holders"), n("Shares or units"), pc("Percent", true)],
        rows: bands.map(([label, lo, hi]) => {
          const rs = c.rows.filter((r) => r.full > 0 && share(r.full, c.full) >= lo && share(r.full, c.full) < hi);
          const q = rs.reduce((x, r) => x + r.full, 0);
          return [label, rs.length, q6(q), share(q, c.full)];
        }),
        notes: ["Percent of the fully diluted total. The plan reserve not yet granted is left out."],
      };
    },
  },
  {
    id: "where", group: "Ownership", title: "Holders by state and country", what: "Where holders live, for state filings, mailings and abandoned property",
    run(book, a) {
      const c = capTable(book, replay(book, a.asOf));
      const g = new Map<string, { n: number; q: number }>();
      for (const r of c.rows) {
        const ad = book.holders.find((h) => h.id === r.holderId)?.address;
        const k = ad && (ad.state || ad.country) ? (ad.country && ad.country !== "US" ? ad.country : ad.state || "US, state not given") : "No address";
        const x = g.get(k) ?? { n: 0, q: 0 };
        g.set(k, { n: x.n + 1, q: x.q + r.full });
      }
      return { cols: [t("State or country"), n("Holders"), n("Fully diluted"), pc("Percent", true)], rows: [...g].sort((x, y) => y[1].n - x[1].n).map(([k, v]) => [k, v.n, q6(v.q), share(v.q, c.full)]), notes: [] };
    },
  },
  {
    id: "votes", group: "Ownership", title: "Voting power", what: "Votes by holder and what it takes to carry a vote",
    run(book, a) {
      const c = capTable(book, replay(book, a.asOf));
      let run = 0;
      return {
        cols: [t("Holder"), n("Votes"), pc("Percent", true), pc("Running total")],
        rows: c.rows.filter((r) => r.votes > 0).sort((x, y) => y.votes - x.votes).map((r) => {
          run += share(r.votes, c.votes);
          return [nameOf(book, r.holderId), r.votes, share(r.votes, c.votes), run];
        }),
        notes: ["The holders down to the first running total over 50% can carry an ordinary vote together."],
      };
    },
  },
  {
    id: "change", group: "Ownership", title: "What changed", what: "Every holder's position at the start and end of a period, and the difference", needs: "period",
    run(book, a) {
      const was = capTable(book, replay(book, addDays(a.from, -1)));
      const now = capTable(book, replay(book, a.asOf));
      const ids = new Set([...was.rows, ...now.rows].map((r) => r.holderId));
      const rows = [...ids].map((id): Cell[] => {
        const x = was.rows.find((r) => r.holderId === id)?.full ?? 0;
        const y = now.rows.find((r) => r.holderId === id)?.full ?? 0;
        return [nameOf(book, id), x, y, q6(y - x), share(x, was.full), share(y, now.full), share(y, now.full) - share(x, was.full)];
      });
      return {
        cols: [t("Holder"), n("At start"), n("At end"), n("Change"), pc("Start %", true), pc("End %", true), pc("Change, points")],
        rows: rows.filter((r) => r[3] !== 0 || Math.abs(r[6] as number) > 0.0001).sort((x, y) => Math.abs(y[3] as number) - Math.abs(x[3] as number)),
        notes: ["Holders whose shares did not change are listed when new issues changed their percent."],
      };
    },
  },
  {
    id: "worth", group: "Ownership", title: "Value by holder", what: "Net asset value from the reserves in AIsopach Forecast, shared out to every holder",
    run(book, a) {
      const st = replay(book, a.asOf);
      const v = nav(book, st, a.projects, a.asOf);
      const cost = new Map<string, number>();
      for (const s of outstanding(st)) if (s.kind === "stock") cost.set(s.holderId, (cost.get(s.holderId) ?? 0) + s.qty * s.price);
        else if (s.kind === "safe" || s.kind === "note") cost.set(s.holderId, (cost.get(s.holderId) ?? 0) + s.qty);
      const c = capTable(book, st);
      const usd = (x: number) => `$${Math.round(x).toLocaleString("en-US")}`;
      return {
        cols: [t("Holder"), n("Fully diluted"), m("Value"), pc("Share of value", true), m("Paid in")],
        rows: [...v.split.byHolder].map(([id, x]) => [nameOf(book, id), c.rows.find((r) => r.holderId === id)?.full ?? null, x, share(x, Math.max(0, v.net)), cents(cost.get(id) ?? 0)]),
        notes: [
          `Reserves ${usd(v.reserves)} (${book.worth.set} PV10 at ${book.worth.weight}%: ${v.projects.map((x) => `${x.name}, valued ${x.at.slice(0, 10)}`).join("; ") || "no project picked"}), plus other assets ${usd(v.other)}, less debt ${usd(v.debt)}: ${usd(v.net)}.`,
          `One share of common: $${v.perCommon.toFixed(4)}. Uses each project's latest value, whatever as-of date is chosen here.`,
          "An indication of value, not an appraisal or a 409A valuation.",
        ],
      };
    },
  },
  // ---------- ledger ----------
  {
    id: "ledger", group: "Ledger", title: "Stock ledger", what: "Every certificate and position ever issued, where it came from and what became of it",
    run(book, a) {
      const st = replay(book, a.asOf);
      return {
        cols: [t("Number"), t("Class"), t("Holder"), n("Quantity", false), p("Price"), d("Issued"), t("Held as"), t("From"), d("Closed"), t("What happened")],
        rows: [...st.secs.values()].filter((s) => s.kind === "stock").map((s) => [s.no, className(book, s.classId), nameOf(book, s.holderId), s.qty, s.price, s.issued, s.form === "cert" ? "Certificate" : "Book entry", s.from.map((f) => st.secs.get(f)?.no).join(", "), s.closed, s.how]),
        notes: ["Quantities are as adjusted for splits up to the date shown."],
      };
    },
  },
  {
    id: "journal", group: "Ledger", title: "Transaction journal", what: "Every entry in the order written, with who wrote it, when, and its seal", needs: "period",
    run(book, a) {
      const st = replay(book);
      const es = book.entries.filter((e) => e.date >= a.from && e.date <= a.asOf);
      return {
        cols: [n("Entry", false), d("Effective"), t("Type"), long("What"), t("Written by"), t("Written at (UTC)"), t("Status"), t("Seal")],
        rows: es.map((e) => [e.seq, e.date, TYPE[e.type], say(book, e, st) + (e.memo ? `. ${e.memo}` : ""), e.by, e.at.slice(0, 16).replace("T", " "), st.voided.has(e.id) ? "Void" : "In effect", e.hash.slice(0, 12)]),
        notes: [verify(book.entries).ok ? "Every seal in the ledger checks out." : "WARNING: the seals do not match. An entry was changed after it was written."],
      };
    },
  },
  {
    id: "control", group: "Ledger", title: "Control book and proof", what: "Authorized, issued and retired by class, proved against the sum of what holders have",
    run(book, a) {
      const st = replay(book, a.asOf);
      return {
        cols: [t("Class"), n("Authorized", false), n("Ever issued", false), n("Retired", false), n("Control total", false), n("Sum of positions", false), n("Difference", false), n("Left to issue", false)],
        rows: book.classes.map((c) => {
          const k = st.control.get(c.id)!;
          const total = q6(k.issued - k.retired);
          const sum = q6(stock(st).filter((s) => s.classId === c.id).reduce((x, s) => x + s.qty, 0));
          return [c.name, k.authorized, q6(k.issued), q6(k.retired), total, sum, q6(total - sum), k.authorized == null ? null : q6(k.authorized - total)];
        }),
        notes: ["A difference other than zero is a record difference and has to be found and fixed.", "Issued and retired are as adjusted for splits."],
      };
    },
  },
  {
    id: "transfers", group: "Ledger", title: "Transfer log and turnaround", what: "Every request: who, how many, how long it took, and why any was refused", needs: "period",
    run(book, a) {
      const st = replay(book);
      const rs = book.requests.filter((r) => r.received >= a.from && r.received <= a.asOf);
      const done = rs.filter((r) => r.closed);
      const quick = done.filter((r) => !isLate(r, a.asOf));
      return {
        cols: [n("No.", false), d("Received"), t("From"), t("To"), t("Position"), n("Quantity"), t("Reason"), t("Status"), d("Closed"), n("Business days", false), t("In time"), n("Checks done", false), long("Why refused")],
        rows: rs.map((r) => [r.no, r.received, nameOf(book, st.secs.get(r.secId)?.holderId ?? ""), nameOf(book, r.toId), st.secs.get(r.secId)?.no ?? "", r.qty, r.reason, r.status === "done" ? "Registered" : r.status === "rejected" ? "Refused" : "Open", r.closed, daysTaken(r, a.asOf), yes(!isLate(r, a.asOf)), CHECKS.filter((c) => r.checks[c.id]).length, r.rejectWhy]),
        notes: [done.length ? `${quick.length} of ${done.length} closed requests (${Math.round((quick.length / done.length) * 100)}%) met the one-business-day standard the SEC proposed in September 2026.` : "No request was closed in this period."],
      };
    },
  },
  {
    id: "trace", group: "Ledger", title: "Share genealogy", what: "Each position outstanding, traced back through every transfer to its first issue",
    run(book, a) {
      const st = replay(book, a.asOf);
      return {
        cols: [t("Position"), t("Holder"), t("Class"), n("Quantity"), long("Traced back through"), d("First issued"), t("First holder"), n("Steps", false)],
        rows: stock(st).map((s) => {
          const l = lineage(st, s.id);
          const first = l.at(-1)!;
          return [s.no, nameOf(book, s.holderId), className(book, s.classId), s.qty, l.map((x) => `${x.no} (${nameOf(book, x.holderId)})`).join(" from "), first.issued, nameOf(book, first.holderId), l.length - 1];
        }),
        notes: [],
      };
    },
  },
  {
    id: "legends", group: "Ledger", title: "Legends, stops and Rule 144 dates", what: "What restricts each position and when its holding period ends",
    run(book, a) {
      const st = replay(book, a.asOf);
      return {
        cols: [t("Position"), t("Holder"), n("Quantity"), long("Legends"), d("Held since"), d("Rule 144 from"), n("Days to go", false), t("Affiliate"), long("Stop")],
        rows: stock(st).filter((s) => s.legends.length || s.stopped).map((s) => {
          const from = rule144From(book, s);
          return [s.no, nameOf(book, s.holderId), s.qty, legendNames(book, s.legends), s.acquired, from, Math.max(0, daysBetween(a.asOf, from)), yes(!!book.holders.find((h) => h.id === s.holderId)?.affiliate), s.stopped];
        }),
        notes: [`Rule 144 holding period: ${book.company.reporting ? "six months (reporting company)" : "one year (company that does not report)"}. The rule has other conditions, more of them for affiliates.`],
      };
    },
  },
  // ---------- options and notes ----------
  {
    id: "options", group: "Options and notes", title: "Options, warrants and RSUs", what: "Every grant outstanding: vested, not vested, exercisable, strike and expiry",
    run(book, a) {
      const st = replay(book, a.asOf);
      return {
        cols: [t("Grant"), t("Holder"), t("Kind"), n("Granted"), n("Vested"), n("Exercised"), n("Outstanding"), n("Can exercise now"), p("Strike"), m("Cost to exercise"), d("Granted on"), d("Expires")],
        rows: outstanding(st).filter((s) => ["option", "warrant", "rsu"].includes(s.kind)).map((s) => [s.no, nameOf(book, s.holderId), secLabel(book, s), s.issuedQty, vestedOf(s, a.asOf), s.exercised, s.qty, exercisable(s, a.asOf), s.price, cents(exercisable(s, a.asOf) * s.price), s.issued, expired(s, a.asOf) ? `${s.expires} (expired)` : s.expires]),
        notes: [],
      };
    },
  },
  {
    id: "vesting", group: "Options and notes", title: "Vesting ahead", what: "What vests each month over the next two years, by holder",
    run(book, a) {
      const st = replay(book, a.asOf);
      const end = addMonths(a.asOf, 24);
      const rows: Cell[][] = [];
      for (const s of outstanding(st)) for (const v of vestingDates(s)) if (v.date > a.asOf && v.date <= end) rows.push([v.date, nameOf(book, s.holderId), s.no, secLabel(book, s), v.qty]);
      return { cols: [d("Date"), t("Holder"), t("Grant"), t("Kind"), n("Vests")], rows: rows.sort((x, y) => String(x[0]).localeCompare(String(y[0]))), notes: [] };
    },
  },
  {
    id: "plan", group: "Options and notes", title: "Equity plan roll-forward", what: "Each plan's reserve, what is granted and what is left",
    run(book, a) {
      const st = replay(book, a.asOf);
      return {
        cols: [t("Plan"), t("Class"), n("Reserved"), n("Granted, net of what came back"), n("Left to grant"), pc("Used")],
        rows: book.plans.map((x) => {
          const k = st.pools.get(x.id)!;
          const left = poolLeft(st, x.id);
          return [x.name, className(book, x.classId), k.reserved, q6(k.reserved - left), left, share(k.reserved - left, k.reserved)];
        }),
        notes: ["Options that were forfeited, cancelled or expired unused go back to the plan."],
      };
    },
  },
  {
    id: "expense", group: "Options and notes", title: "Stock compensation expense", what: "Grant-date fair value spread evenly over vesting, by calendar year (ASC 718)",
    run(book, a) {
      const st = replay(book, a.asOf);
      const grants = [...st.secs.values()].filter((s) => s.fairValue > 0 && !s.from.length);
      const years = new Set<number>();
      const lines = grants.map((s) => {
        const by = new Map<number, number>();
        const months = s.vesting?.months ?? 0;
        // Only what is expected to vest is expensed: forfeited amounts drop out.
        const kept = q6(s.qty + s.exercised);
        const total = kept * s.fairValue;
        if (!months) by.set(Number(s.issued.slice(0, 4)), total);
        else {
          let last = months;
          if (s.left) while (last > 0 && addMonths(s.vesting!.start, last) > s.left) last--;
          for (let i = 1; i <= last; i++) {
            const y = Number(addDays(addMonths(s.vesting!.start, i), -1).slice(0, 4));
            by.set(y, (by.get(y) ?? 0) + total / Math.max(1, last));
          }
        }
        for (const y of by.keys()) years.add(y);
        return { s, total, by };
      });
      const ys = [...years].sort();
      return {
        cols: [t("Grant"), t("Holder"), n("Expected to vest"), p("Fair value each"), m("Total"), ...ys.map((y) => m(String(y)))],
        rows: lines.map((l) => [l.s.no, nameOf(book, l.s.holderId), q6(l.s.qty + l.s.exercised), l.s.fairValue, cents(l.total), ...ys.map((y) => cents(l.by.get(y) ?? 0))]),
        notes: ["Straight-line, with forfeitures taken as they happen. The fair value of each grant is the figure entered with it. Your accountant should confirm the method."],
      };
    },
  },
  {
    id: "notes", group: "Options and notes", title: "SAFEs and convertible notes", what: "Principal, interest to date, caps, discounts and maturity",
    run(book, a) {
      const st = replay(book, a.asOf);
      return {
        cols: [t("Number"), t("Holder"), t("Kind"), m("Principal"), pc("Interest rate"), m("Interest to date"), m("Total owed"), m("Cap", false), pc("Discount"), d("Issued"), d("Matures")],
        rows: outstanding(st).filter((s) => s.kind === "safe" || s.kind === "note").map((s) => {
          const i = interest(s, a.asOf);
          return [s.no, nameOf(book, s.holderId), SEC_KIND[s.kind], s.qty, s.rate, i, cents(s.qty + i), s.cap || null, s.discount, s.issued, s.matures];
        }),
        notes: ["Simple interest on a 365-day year."],
      };
    },
  },
  // ---------- money ----------
  {
    id: "raised", group: "Money and tax", title: "Money raised", what: "Each issue: who paid what, on what date, and the exemption relied on", needs: "period",
    run(book, a) {
      const st = replay(book, a.asOf);
      return {
        cols: [d("Date"), t("Holder"), t("Security"), t("Number"), n("Quantity", false), p("Price"), m("Amount"), t("Exemption"), d("Board approved")],
        rows: st.applied.filter((e) => e.date >= a.from && (e.type === "issue" || e.type === "note" || e.type === "exercise")).map((e): Cell[] => {
          if (e.type === "issue") return [e.date, nameOf(book, e.holderId), className(book, e.classId), e.sec.no, e.qty, e.price, cents(e.qty * e.price), e.exemption, e.approved];
          if (e.type === "note") return [e.date, nameOf(book, e.holderId), SEC_KIND[e.kind], e.sec.no, null, null, e.amount, "", e.approved];
          const s = e.type === "exercise" ? st.secs.get(e.sec.secId) : undefined;
          return [e.date, nameOf(book, s?.holderId ?? ""), `Exercise, ${className(book, s?.classId ?? "")}`, s?.no ?? "", s?.issuedQty ?? null, s?.price ?? null, e.type === "exercise" ? e.paid : 0, s?.exemption ?? "", s?.approved ?? ""];
        }),
        notes: ["A sale under Rule 506 is reported to the SEC on Form D within 15 days of the first sale, and to the states where buyers live."],
      };
    },
  },
  {
    id: "distributions", group: "Money and tax", title: "Distribution register", what: "Every payment to every holder: gross, held back, net and whether it cleared", needs: "period",
    run(book, a) {
      const rows: Cell[][] = [];
      for (const x of book.distributions) {
        if (!x.declared || x.pay < a.from || x.pay > a.asOf) continue;
        for (const y of x.payments) rows.push([x.pay, x.name, x.record, nameOf(book, y.holderId), y.qty, x.perUnit, y.gross, y.withheld, y.net, { due: "Due", sent: "Sent", cleared: "Cleared", returned: "Came back" }[y.status], y.ref]);
      }
      return { cols: [d("Paid"), t("Distribution"), d("Record date"), t("Holder"), n("Shares or units", false), p("Each"), m("Gross"), m("Held back"), m("Net"), t("Status"), t("Reference")], rows, notes: [] };
    },
  },
  {
    id: "declared", group: "Money and tax", title: "Distributions summary", what: "One line for each distribution, with what is still to clear", needs: "period",
    run(book, a) {
      return {
        cols: [d("Pay date"), t("Distribution"), t("Classes"), p("Each"), n("Holders", false), m("Gross"), m("Held back"), m("Net"), m("Not yet cleared")],
        rows: book.distributions.filter((x) => x.declared && x.pay >= a.from && x.pay <= a.asOf).map((x) => {
          const s = totals(x.payments);
          return [x.pay, x.name, x.classIds.map((c) => className(book, c)).join(", "), x.perUnit, x.payments.length, s.gross, s.withheld, s.net, totals(x.payments.filter((y) => y.status !== "cleared")).net];
        }),
        notes: [],
      };
    },
  },
  {
    id: "tax", group: "Money and tax", title: "Year-end tax figures", what: "What each holder was paid in a year and the form it goes on", needs: "year",
    run(book, a) {
      const corp = book.company.tax === "corporation";
      return {
        cols: [t("Holder"), t("Tax form on file"), t("Tax ID ends"), m("Dividends"), m("Return of capital"), m("Partner distributions"), m("Tax held back"), t("Form due")],
        rows: taxYear(book, a.year).map((y) => {
          const h = book.holders.find((x) => x.id === y.holderId);
          return [nameOf(book, y.holderId), TAX[h?.tax.form ?? "none"], h?.tax.last4 ?? "", y.dividends, y.returned, y.partner, y.withheld, h?.tax.form === "w8" && y.dividends > 0 ? "1042-S" : y.form ? "1099-DIV" : corp ? "None" : "Schedule K-1"];
        }),
        notes: corp
          ? ["A 1099-DIV is due from $10 in a year, or for any amount when tax was held back. Your accountant decides how much is a dividend and how much is return of capital."]
          : ["A partnership reports each partner's share of income on Schedule K-1, whatever was paid out. These figures are the distributions to put on it."],
      };
    },
  },
  // ---------- holders and messages ----------
  {
    id: "directory", group: "Holders and messages", title: "Holder directory", what: "Everyone's contact details, status and preferences",
    run: (book) => ({
      cols: [t("Holder"), t("Type"), t("Relationship"), t("Email"), t("Phone"), long("Address"), t("Notices by"), t("Accredited"), t("Tax form"), d("Last contact"), t("Tags")],
      rows: [...book.holders].sort((x, y) => x.name.localeCompare(y.name)).map((h) => [h.name, HOLDER_KIND[h.kind], RELATION[h.relationship], h.email, h.phone, addressLine(h), h.eConsent && h.email ? "Email" : "Letter", h.accredited == null ? "Not known" : yes(h.accredited), TAX[h.tax.form], lastSeen(h), h.tags.join(", ")]),
      notes: ["Contact details are as they stand today, not on the as-of date."],
    }),
  },
  {
    id: "gaps", group: "Holders and messages", title: "What is missing", what: "Holders with a gap in their record, and which",
    run(book, a) {
      const live = new Set(outstanding(replay(book, a.asOf)).map((s) => s.holderId));
      const rows: Cell[][] = [];
      for (const h of book.holders) {
        if (!live.has(h.id)) continue;
        const g = [!h.email && "Email", !(h.address.street && h.address.city) && "Address", h.tax.form === "none" && "Tax form", h.accredited == null && "Accredited status", !h.phone && "Phone", !h.eConsent && "Consent to email", h.undeliverable && "A working address"].filter(Boolean);
        if (g.length) rows.push([h.name, g.length, g.join(", ")]);
      }
      return { cols: [t("Holder"), n("Gaps", false), long("Missing")], rows: rows.sort((x, y) => (y[1] as number) - (x[1] as number)), notes: [] };
    },
  },
  {
    id: "messages", group: "Holders and messages", title: "Message log", what: "Every message to every holder: how it went, when it was opened and confirmed", needs: "period",
    run(book, a) {
      const rows: Cell[][] = [];
      for (const x of book.messages) {
        if (x.created.slice(0, 10) < a.from || x.created.slice(0, 10) > a.asOf) continue;
        for (const y of x.deliveries) rows.push([x.created.slice(0, 10), subjectOf(book, x), nameOf(book, y.holderId), y.channel === "email" ? "Email" : "Letter", STATE[y.state] ?? y.state, (y.opened ?? "").slice(0, 10), x.ack ? (y.acknowledged ?? "").slice(0, 10) || "Not yet" : "Not asked", y.error ?? ""]);
      }
      return { cols: [d("Date"), long("Subject"), t("Holder"), t("Sent by"), t("Status"), d("Opened"), t("Confirmed"), long("Problem")], rows, notes: ["Opened means the holder opened their page from the message. Letters cannot be tracked."] };
    },
  },
  {
    id: "engagement", group: "Holders and messages", title: "Holder engagement", what: "Who opens, confirms, votes and writes back, scored out of 100",
    run(book, a) {
      const c = capTable(book, replay(book, a.asOf));
      return {
        cols: [t("Holder"), pc("Owns"), n("Emails", false), n("Opened", false), n("Votes asked", false), n("Voted", false), n("Questions", false), d("Last contact"), n("Score", false)],
        rows: c.rows.map((r): Cell[] => {
          const e = engagement(book, r.holderId, a.asOf);
          return [nameOf(book, r.holderId), share(r.full, c.full), e.sent, e.opened, e.asked, e.voted, e.wrote, e.last, e.score];
        }).sort((x, y) => ((y[8] as number | null) ?? -1) - ((x[8] as number | null) ?? -1)),
        notes: ["Score: up to 40 for opening emails, 40 for voting and 20 for contact within the last 18 months. Someone who has had only emails, or only votes, is scored on those. No score yet means neither."],
      };
    },
  },
  {
    id: "inquiries", group: "Holders and messages", title: "Questions from holders", what: "What was asked, when an answer was due and when it went", needs: "period",
    run: (book, a) => ({
      cols: [d("Received"), t("Holder"), t("About"), long("Question"), d("Answer due"), d("First answered"), n("Business days", false), t("In time"), t("Status")],
      rows: book.inquiries.filter((q) => q.received >= a.from && q.received <= a.asOf).map((q) => {
        const first = q.replies[0]?.at.slice(0, 10) ?? q.closed;
        return [q.received, nameOf(book, q.holderId), INQUIRY_DAYS[q.kind]?.label ?? q.kind, q.text, inquiryDue(q), first, businessDaysBetween(q.received, first || a.asOf), yes((first || a.asOf) <= inquiryDue(q)), q.closed ? "Closed" : "Open"];
      }),
      notes: ["Due dates follow the times Rule 17Ad-5 gives registered transfer agents."],
    }),
  },
  {
    id: "inactive", group: "Holders and messages", title: "Inactive holders and abandoned property", what: "How long each holder has been silent and when states may step in",
    run(book, a) {
      const c = capTable(book, replay(book, a.asOf));
      return {
        cols: [t("Holder"), t("State"), n("Shares or units"), d("Last contact"), d("Inactive from"), t("Inactive"), d("Three years on"), d("Five years on"), t("Mail came back"), t("Deceased")],
        rows: c.rows.flatMap((r): Cell[][] => {
          const h = book.holders.find((x) => x.id === r.holderId);
          if (!h || !(r.common > 0)) return [];
          const l = lastSeen(h);
          return [[h.name, h.address.country && h.address.country !== "US" ? h.address.country : h.address.state, r.common, l, l ? addMonths(l, INACTIVE_MONTHS) : "", yes(isInactive(h, a.asOf)), l ? addMonths(l, 36) : "", l ? addMonths(l, 60) : "", yes(h.undeliverable), yes(h.deceased)]];
        }).sort((x, y) => String(x[3]).localeCompare(String(y[3]))),
        notes: ["Many states presume property abandoned after three to five years without contact; each state's rule differs. Check the holder's last known state."],
      };
    },
  },
  // ---------- governance ----------
  {
    id: "results", group: "Governance", title: "Voting results", what: "Every meeting and consent: turnout, quorum, the count and what passed", needs: "period",
    run(book, a) {
      const rows: Cell[][] = [];
      for (const x of book.meetings) {
        if (x.date < a.from || x.record > a.asOf) continue;
        const r = result(book, x);
        for (const y of r.tallies) rows.push([x.date, upper(x.title), y.proposal.title, r.turnout, x.kind === "consent" ? "Not needed" : yes(r.quorum), y.for, y.against, y.abstain, y.share, y.passed ? "Passed" : x.closed ? "Failed" : "Open"]);
      }
      return { cols: [d("Date"), t("Meeting"), t("Proposal"), pc("Turnout"), t("Quorum"), n("For", false), n("Against", false), n("Abstain", false), pc("In favor"), t("Result")], rows, notes: [] };
    },
  },
  {
    id: "ballots", group: "Governance", title: "Ballots cast", what: "How each holder voted on each proposal, and who has not", needs: "period",
    run(book, a) {
      const rows: Cell[][] = [];
      for (const x of book.meetings) {
        if (x.date < a.from || x.record > a.asOf) continue;
        for (const v of result(book, x).voters) {
          const b = x.ballots[v.holderId];
          for (const y of x.proposals) rows.push([upper(x.title), y.title, nameOf(book, v.holderId), v.votes, b ? ({ for: "For", against: "Against", abstain: "Abstain" }[b.choices[y.id] ?? "abstain"]) : "Not voted", b ? b.at.slice(0, 16).replace("T", " ") : "", b ? (b.by === "holder" ? "The holder, online" : "Entered by the company") : ""]);
        }
      }
      return { cols: [t("Meeting"), t("Proposal"), t("Holder"), n("Votes", false), t("Vote"), t("When (UTC)"), t("How")], rows, notes: [] };
    },
  },
  {
    id: "activity", group: "Governance", title: "Record changes", what: "Every change to holders, requests, payments and messages: who, what and when", needs: "period",
    run: (book, a) => ({
      cols: [t("When (UTC)"), t("Who"), t("About"), long("What changed")],
      rows: book.activity.filter((x) => x.at.slice(0, 10) >= a.from && x.at.slice(0, 10) <= a.asOf).map((x) => [x.at.slice(0, 16).replace("T", " "), x.by, x.about, x.what]),
      notes: ["Ledger entries are in the transaction journal."],
    }),
  },
  // ---------- compliance ----------
  {
    id: "record", group: "Compliance", title: "Holders of record against the 12(g) limits", what: "Each class counted against 2,000 holders and 500 not accredited",
    run(book, a) {
      return {
        cols: [t("Class"), n("Holders of record", false), n("Accredited", false), n("Not accredited", false), n("Not known", false), n("Room under 2,000", false), n("Room under 500", false)],
        rows: recordHolders(book, replay(book, a.asOf)).map((c) => [c.name, c.holders, c.accredited, c.not, c.unknown, 2000 - c.holders, 500 - c.not - c.unknown]),
        notes: ["The limits bite when the company has more than $10 million in total assets on the last day of its year.", "Not known counts as not accredited. Some holders may be left out of the count, such as those who got shares under an employee plan; ask counsel before relying on that."],
      };
    },
  },
  {
    id: "r701", group: "Compliance", title: "Rule 701 test", what: "Employee grants over the last 12 months against the rule's limits",
    run(book, a) {
      const r = rule701(book, a.asOf);
      return {
        cols: [t("Measure"), m("Amount", false)],
        rows: [[`Granted from ${r.from} to ${a.asOf}`, cents(r.sold)], ...r.tests.map((x): Cell[] => [`Limit: ${x.label}`, cents(x.amount)]), ["The largest limit applies", cents(r.limit)], ["Room left", cents(r.limit - r.sold)], ["Disclosure needed above", 10_000_000]],
        notes: ["Options count at strike price times quantity on the grant date. RSUs count at the fair value entered with them. Total assets is the figure in the company's details."],
      };
    },
  },
  {
    id: "exemptions", group: "Compliance", title: "Issues by exemption", what: "What was sold under each securities exemption and to how many people",
    run(book, a) {
      const st = replay(book, a.asOf);
      const g = new Map<string, { n: Set<string>; q: number; amt: number; no: Set<string>; first: string }>();
      for (const e of st.applied) {
        if (e.type !== "issue") continue;
        const k = e.exemption || "None recorded";
        const x = g.get(k) ?? { n: new Set(), q: 0, amt: 0, no: new Set(), first: e.date };
        x.n.add(e.holderId);
        if (book.holders.find((h) => h.id === e.holderId)?.accredited !== true) x.no.add(e.holderId);
        x.q++;
        x.amt += e.qty * e.price;
        g.set(k, x);
      }
      return { cols: [t("Exemption"), n("Issues"), n("Buyers", false), n("Not shown accredited", false), m("Amount"), d("First sale")], rows: [...g].map(([k, v]) => [k, v.q, v.n.size, v.no.size, cents(v.amt), v.first]), notes: ["Rule 506(b) allows at most 35 buyers who are not accredited in any 90 days."] };
    },
  },
];

export const STATE: Record<string, string> = { queued: "Not sent yet", sent: "Sent", failed: "Failed", opened: "Opened", answered: "Answered", printed: "Letter made" };

export function engagement(book: Ledgerbook, holderId: string, on: string) {
  const mail = book.messages.flatMap((x) => x.deliveries.filter((y) => y.holderId === holderId && y.channel === "email" && ["sent", "opened", "answered"].includes(y.state)));
  const opened = mail.filter((y) => y.opened).length;
  const polls = book.meetings.filter((x) => x.record <= on && result(book, x).voters.some((v) => v.holderId === holderId));
  const voted = polls.filter((x) => x.ballots[holderId]).length;
  const wrote = book.inquiries.filter((q) => q.holderId === holderId).length;
  const h = book.holders.find((x) => x.id === holderId);
  const parts: [number, number][] = [[20, h && !isInactive(h, on) && lastSeen(h) ? 1 : 0]];
  if (mail.length) parts.push([40, opened / mail.length]);
  if (polls.length) parts.push([40, voted / polls.length]);
  // Nothing has been asked of them yet, so there is nothing to score.
  const score = !mail.length && !polls.length ? null : Math.round((parts.reduce((a, [w, x]) => a + w * x, 0) / parts.reduce((a, [w]) => a + w, 0)) * 100);
  return { sent: mail.length, opened, asked: polls.length, voted, wrote, last: h ? lastSeen(h) : "", score };
}

/** A cap table over some of the classes: each holder's shares of them, and percent of that table. */
export function classTable(book: Ledgerbook, d: Pick<TableDef, "name" | "classIds">, asOf: string): Table {
  const by = holdings(replay(book, asOf));
  const used = book.classes.filter((k) => d.classIds.includes(k.id));
  const rows = [...by].map(([id, h]) => {
    const each = used.map((k) => h.get(k.id) ?? 0);
    return { id, each, all: q6(each.reduce((a, q, i) => a + q * asCommon(used[i]), 0)) };
  }).filter((x) => x.each.some((q) => q > 0));
  const total = rows.reduce((a, x) => a + x.all, 0);
  return {
    title: d.name,
    sub: `${book.company.name} · As of ${asOf}`,
    cols: [t("Holder"), ...used.map((k) => n(k.name)), n("As common"), pc("Share of this table", true)],
    rows: rows.sort((a, b) => b.all - a.all).map((x) => [nameOf(book, x.id), ...x.each.map((q) => q || null), x.all, share(x.all, total)]),
    notes: ["Only shares and units outstanding in these classes. Options, warrants and plan reserves are in the whole-company table."],
  };
}

export function runReport(r: Report, book: Ledgerbook, ask: Ask): Table {
  const out = r.run(book, ask);
  const when = r.needs === "year" ? `Calendar year ${ask.year}` : r.needs === "period" ? `${ask.from} to ${ask.asOf}` : `As of ${ask.asOf}`;
  return { ...out, title: r.title, sub: `${book.company.name} · ${when}` };
}
/** The total row, or null when nothing is summed. */
export function totalRow(x: Table): Cell[] | null {
  if (!x.cols.some((c) => c.sum) || x.rows.length < 2) return null;
  return x.cols.map((c, i) => (c.sum ? q6(x.rows.reduce((a, r) => a + (typeof r[i] === "number" ? (r[i] as number) : 0), 0)) : i === 0 ? "Total" : null));
}
/** Meeting names are kept as they read in a sentence ("the annual meeting"), so a heading or a cell needs the capital. */
export const upper = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);


const N0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
const N2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** A cell as text, the same on screen, in a PDF and in a letter. */
export function show(v: Cell, kind: ColKind): string {
  if (v == null || v === "") return "";
  if (typeof v === "string") return v;
  if (kind === "money") return (v < 0 ? "-$" : "$") + N2.format(Math.abs(v));
  if (kind === "price") return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
  if (kind === "pct") return `${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(v) < 0.01 && v !== 0 ? 4 : 2 })}%`;
  if (kind === "decimal") return `${v.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 6 })}%`;
  return N0.format(v);
}
