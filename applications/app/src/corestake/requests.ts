// The transfer desk: what has to be true before a transfer is registered, and how long there is to do it.
//
// The checks follow UCC 8-401 (when an issuer must register a transfer) and the SEC's September 2026 proposal for legends.
// The clock follows that proposal's one business day for a routine item, the stricter of it and today's three.

import { addBusinessDays, businessDaysBetween } from "./dates.ts";
import { nextNo, post, prefixOf, replay } from "./ledger.ts";
import { closeFault, isOpenService } from "./services.ts";
import { type Ledgerbook, newId, type TransferRequest } from "./model.ts";

export const TURNAROUND_DAYS = 1;

export interface Check {
  id: string;
  label: string;
  hint: string;
}
export const CHECKS: Check[] = [
  { id: "person", label: "The right person asked", hint: "The registered holder, or someone with written authority to act for them: executor, trustee, attorney-in-fact, officer" },
  { id: "genuine", label: "The signature is genuine", hint: "A medallion guarantee, a notarized instruction, or an identity check you can show later" },
  { id: "terms", label: "The agreement allows it", hint: "Right of first refusal offered and waived, consents given, lock-ups over, the buyer is eligible" },
  { id: "exempt", label: "The sale is exempt or registered", hint: "Rule 144, Section 4(a)(7), a gift or an estate: with counsel's opinion or your own written reasoning on file" },
  { id: "certificate", label: "The certificate is in hand", hint: "The original certificate was surrendered, or the shares are held in book entry" },
  { id: "tax", label: "Taxes are dealt with", hint: "Any transfer tax is paid, and the new holder's Form W-9 or W-8 is on file" },
  { id: "noclaim", label: "Nobody has objected", hint: "No stop order, adverse claim, court order or demand to refuse the transfer" },
];

export const dueBy = (r: Pick<TransferRequest, "received">) => addBusinessDays(r.received, TURNAROUND_DAYS);
export const isOpen = (r: TransferRequest) => r.status !== "done" && r.status !== "rejected";
/** Business days it took, or has taken so far. */
export const daysTaken = (r: TransferRequest, on: string) => businessDaysBetween(r.received, r.closed || on);
export const isLate = (r: TransferRequest, on: string) => (r.closed || on) > dueBy(r);
export const missing = (r: TransferRequest) => CHECKS.filter((c) => !r.checks[c.id]);

export function newRequest(book: Ledgerbook, r: Pick<TransferRequest, "received" | "secId" | "qty" | "toId" | "reason" | "price" | "notes">): TransferRequest {
  return { ...r, id: newId("t"), no: Math.max(0, ...book.requests.map((x) => x.no)) + 1, status: "received", checks: {}, rejectWhy: "", rejectCure: "", closed: "" };
}

/** Puts an approved transfer on the ledger and closes the request. */
export function complete(book: Ledgerbook, id: string, on: string, by: string, how: { legends: string[]; form: "book" | "cert"; tacks: boolean }): Ledgerbook | { why: string } {
  const r = book.requests.find((x) => x.id === id);
  if (!r || !isOpen(r)) return { why: "That request is closed." };
  const left = missing(r);
  if (left.length) return { why: `Still to check: ${left.map((c) => c.label.toLowerCase()).join("; ")}.` };
  const s = replay(book, on).secs.get(r.secId);
  if (!s) return { why: "That certificate is not on the ledger at this date." };
  const prefix = prefixOf(book, s);
  const part = r.qty < s.qty;
  const done = post(
    book,
    [
      {
        type: "transfer",
        date: on,
        secId: r.secId,
        qty: r.qty,
        to: r.toId,
        sec: { secId: newId("s"), no: nextNo(book, prefix) },
        ...(part ? { balance: { secId: newId("s"), no: nextNo(book, prefix, 1) } } : {}),
        form: how.form,
        reason: r.reason,
        price: r.price,
        legends: how.legends,
        tacks: how.tacks,
        requestId: r.id,
      },
    ],
    by,
  );
  if ("why" in done) return done;
  const entryId = done.entries.at(-1)!.id;
  // The holder's request it came from is finished too, unless a second person still has to close it.
  const service = done.service?.map((x) => (x.transferId === id && isOpenService(x) && !closeFault(done, x, by) ? { ...x, status: "done" as const, closed: on, outcome: "The transfer is registered." } : x));
  return { ...done, ...(service ? { service } : {}), requests: done.requests.map((x) => (x.id === id ? { ...x, status: "done" as const, closed: on, entryId } : x)) };
}
