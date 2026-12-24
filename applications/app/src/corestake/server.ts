// Company records, holder emails and holders' pages on the server (services/lambdas/api/src/corestake.rs).

import { API_BASE, ApiError, call } from "../live/api.ts";
import type { Session } from "../live/auth.ts";
import type { Ledgerbook } from "./model.ts";
import type { PageDoc, roomFor } from "./library.ts";
import type { InboxEvent, Packet } from "./portal.ts";
import type { QueueRow } from "./services.ts";

export interface ServerBook {
  id: string;
  name: string;
  version: number;
  entries: number;
  savedAt: number;
  deleted: boolean;
  /** Set on a company of someone else's whose desk this person is on. */
  owner?: string;
  desk?: string;
  edits?: boolean;
}
/** How the server knows a company: by its id, or `<owner>.<id>` when it is someone else's. */
export const serverId = (b: { id: string; owner?: string }) => (b.owner ? `${b.owner}.${b.id}` : b.id);
const R = "/v1/corestake";
export const onServer = async (s: Session) => (await call<{ books: ServerBook[] }>(s, "GET", R)).books;
export const fetchBook = (s: Session, id: string) => call<{ book: Ledgerbook; version: number }>(s, "GET", `${R}/${id}`);
export const saveBook = (s: Session, id: string, b: Ledgerbook, baseVersion: number, queue: QueueRow[]) => call<ServerBook>(s, "POST", `${R}/${id}`, { baseVersion, book: b, queue });
export const deleteBook = (s: Session, id: string) => call(s, "DELETE", `${R}/${id}`);
export const inbox = (s: Session, id: string) => call<{ events: InboxEvent[]; version: number }>(s, "GET", `${R}/${id}/inbox`);
export const clearInbox = (s: Session, id: string, done: string[]) => call(s, "POST", `${R}/${id}/inbox`, { done });
export const pushPages = (s: Session, id: string, pages: { holder: string; packet: Packet; login: string }[]) => call(s, "POST", `${R}/${id}/pages`, { pages });
export const revokePage = (s: Session, id: string, holder: string) => call(s, "POST", `${R}/${id}/revoke`, { holder });
/** Emails the server takes in one request (BATCH in corestake.rs). */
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

// ---------- documents and data rooms ----------

export const FILE_MAX = 100 * 1024 * 1024;
export const SENT_MAX = 25 * 1024 * 1024;
async function send(url: string, f: Blob) {
  let r: Response;
  try {
    r = await fetch(url, { method: "PUT", body: f });
  } catch {
    throw new ApiError(0, "network", "The file did not finish uploading. Try again.");
  }
  if (!r.ok) throw new ApiError(r.status, "upload_failed", "The upload was refused. Try again.");
}
export async function putFile(s: Session, id: string, fileId: string, f: File) {
  const { url } = await call<{ url: string }>(s, "POST", `${R}/${id}/files`, { id: fileId, name: f.name, kind: f.type || "application/octet-stream", bytes: f.size });
  await send(url, f);
}
export const fileLink = async (s: Session, id: string, fileId: string) => (await call<{ url: string }>(s, "GET", `${R}/${id}/files/${fileId}`)).url;
/** The file itself, for a download that holds several. */
export async function getFile(s: Session, id: string, fileId: string): Promise<Uint8Array> {
  const r = await fetch(await fileLink(s, id, fileId), { cache: "no-store" });
  if (!r.ok) throw new ApiError(r.status, "download_failed", "That file could not be fetched. Try again.");
  return new Uint8Array(await r.arrayBuffer());
}
export const dropFile = (s: Session, id: string, fileId: string) => call(s, "DELETE", `${R}/${id}/files/${fileId}`);
export const pushRooms = (s: Session, id: string, rooms: ReturnType<typeof roomFor>[]) => call(s, "POST", `${R}/${id}/rooms`, { rooms });
/** Emails with the sign-in address in them, to people who already have a login or a place in a data room. */
export const inviteAll = async (s: Session, id: string, replyTo: string, emails: { to: string; subject: string; text: string }[]) =>
  (await call<{ emails: { to: string; sent: boolean }[] }>(s, "POST", `${R}/${id}/invite`, { replyTo, emails })).emails;

// ---------- signing ----------

/** Emails each signer their own link. The link itself is never given to the company. */
export const askToSign = async (s: Session, id: string, d: { paper: string; title: string; text: string; seal: string; replyTo: string; note: string; signers: { id: string; name: string; email: string; role: string }[] }) =>
  (await call<{ signers: { id: string; sent: boolean }[] }>(s, "POST", `${R}/${id}/sign`, { do: "send", ...d })).signers;
/** Ends every signing link to one document. */
export const callBack = (s: Session, id: string, paper: string) => call(s, "POST", `${R}/${id}/sign`, { do: "cancel", paper });
export interface SignView {
  company: string;
  replyTo: string;
  title: string;
  text: string;
  seal: string;
  name: string;
  role: string;
  /** Unix seconds; 0: not yet. */
  signed: number;
  signedAs: string;
  declined: number;
}

// ---------- the back office ----------

export interface Waiting {
  id: string;
  name: string;
  rows: QueueRow[];
  /** Sent in by holders since the company was last opened, so not numbered or assigned yet. */
  waiting: { id: string; service: string; holder: string; at: number }[];
  owner?: string;
  desk?: string;
  edits?: boolean;
}
export interface DeskAgent {
  id: string;
  email: string;
  role: "agent" | "viewer";
  joined: number;
}
export const queueAll = async (s: Session) => (await call<{ books: Waiting[] }>(s, "GET", `${R}/queue`)).books;
export const myDesk = (s: Session) => call<{ agents: DeskAgent[]; desks: { owner: string; desk: string; edits: boolean }[] }>(s, "GET", `${R}/desk`);
export const deskDo = <T,>(s: Session, act: Record<string, unknown>) => call<T>(s, "POST", `${R}/desk`, act);

// ---------- what a holder or a guest sees ----------

export interface HolderView {
  page: Packet;
  votes: Record<string, Record<string, "for" | "against" | "abstain">>;
  acks: string[];
  wrote: { at: number; text: string }[];
  /** Requests sent, some of them not on the page yet. */
  asked?: { id: string; at: number; service: string }[];
}
export interface RoomView {
  name: string;
  company: string;
  terms: string;
  agreed: boolean;
  download: boolean;
  until: string;
  welcome?: string;
  documents?: PageDoc[];
  questions?: { date: string; text: string; answer: string; mine: boolean }[];
}
export interface Everything {
  email: string;
  pages: (HolderView & { key: string })[];
  rooms: (RoomView & { key: string })[];
}
/** A holder's page, opened with the token in their link. There is no sign-in; the token travels in the body only. */
export async function holderCall<T = HolderView>(token: string, act: Record<string, unknown>): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${API_BASE}/v1/holder`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(token ? { ...act, token } : act), cache: "no-store" });
  } catch {
    throw new ApiError(0, "network", "Your page could not be reached. Check the connection and try again.");
  }
  const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) throw new ApiError(r.status, String(d.code ?? ""), typeof d.message === "string" ? d.message : `The request failed (${r.status}).`);
  return d as T;
}
/** Sends a holder's own file in, and returns what to name it by. */
export async function holderUpload(token: string, page: string | undefined, f: File): Promise<string> {
  const up = await holderCall<{ id: string; url: string }>(token, { do: "upload", ...(page ? { page } : {}), name: f.name, kind: f.type || "application/octet-stream", bytes: f.size });
  await send(up.url, f);
  return up.id;
}
