// Company records, holder emails and holders' pages on the server (services/lambdas/api/src/ledgerock.rs).

import { API_BASE, ApiError, call } from "../live/api.ts";
import type { Session } from "../live/auth.ts";
import type { Ledgerbook } from "./model.ts";
import type { HolderEvent, Packet } from "./portal.ts";

export interface ServerBook {
  id: string;
  name: string;
  version: number;
  entries: number;
  savedAt: number;
  deleted: boolean;
}
const R = "/v1/ledgerock";
export const onServer = async (s: Session) => (await call<{ books: ServerBook[] }>(s, "GET", R)).books;
export const fetchBook = (s: Session, id: string) => call<{ book: Ledgerbook; version: number }>(s, "GET", `${R}/${id}`);
export const saveBook = (s: Session, b: Ledgerbook, baseVersion: number) => call<ServerBook>(s, "POST", `${R}/${b.id}`, { baseVersion, book: b });
export const deleteBook = (s: Session, id: string) => call(s, "DELETE", `${R}/${id}`);
export const inbox = async (s: Session, id: string) => (await call<{ events: HolderEvent[] }>(s, "GET", `${R}/${id}/inbox`)).events;
export const clearInbox = (s: Session, id: string, done: string[]) => call(s, "POST", `${R}/${id}/inbox`, { done });
export const pushPages = (s: Session, id: string, pages: { holder: string; packet: Packet }[]) => call(s, "POST", `${R}/${id}/pages`, { pages });
export const revokePage = (s: Session, id: string, holder: string) => call(s, "POST", `${R}/${id}/revoke`, { holder });
/** Emails the server takes in one request (BATCH in ledgerock.rs). */
export const BATCH = 20;
export interface OutEmail {
  holder: string;
  to: string;
  subject: string;
  text: string;
  packet: Packet;
}
export const sendEmails = async (s: Session, id: string, message: string, replyTo: string, emails: OutEmail[]) =>
  (await call<{ emails: { holder: string; sent: boolean }[] }>(s, "POST", `${R}/${id}/send`, { message, replyTo, emails })).emails;

export interface HolderView {
  page: Packet;
  votes: Record<string, Record<string, "for" | "against" | "abstain">>;
  acks: string[];
  wrote: { at: number; text: string }[];
}
/** A holder's page, opened with the token in their link. There is no sign-in; the token travels in the body only. */
export async function holderCall(token: string, act: Record<string, unknown>): Promise<HolderView> {
  let r: Response;
  try {
    r = await fetch(`${API_BASE}/v1/holder`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...act, token }), cache: "no-store" });
  } catch {
    throw new ApiError(0, "network", "Your page could not be reached. Check the connection and try again.");
  }
  const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) throw new ApiError(r.status, String(d.code ?? ""), typeof d.message === "string" ? d.message : `The request failed (${r.status}).`);
  return d as unknown as HolderView;
}
