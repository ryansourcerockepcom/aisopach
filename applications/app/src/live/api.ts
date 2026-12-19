// ais-api (services/lambdas/api) at VITE_API_BASE, e.g. https://api.aisopach.com. With no base the app runs on its
// own: the book in this browser, text files read here, no sign-in (the demo and local use).
import type { ServerSheet } from "../workbench.ts";
import type { Session } from "./auth.ts";

export const API_BASE: string = import.meta.env.VITE_API_BASE ?? "";
export const LIVE = API_BASE !== "";

export interface Plan {
  id: string;
  name: string;
  price_cents: number;
  term: "one_time" | "annual" | "monthly";
  seats: "per_user" | "per_company";
  starter_credit_micros: number;
}
export interface CreditPack {
  id: string;
  price_cents: number;
  credit_micros: number;
}
export interface Me {
  userId: string;
  tenantId: string;
  /** May use /v1/admin/*. */
  isAdmin?: boolean;
  entitled: boolean;
  reason: { code: string; message: string } | null;
  licence: {
    plan: Plan;
    status: "active" | "past_due" | "cancelled" | "refunded";
    starts: string;
    paid_through: string | null;
    seats: number;
  } | null;
  users: number;
  creditMicros: number;
  plan: Plan | null;
  packs: CreditPack[];
}
export interface IntakeReport {
  /** The upload's key, for an AI reading of the same file. */
  key: string;
  file: {
    name: string;
    kind: string;
    route: string;
    bytes: number;
    note: string | null;
  };
  sheets: ServerSheet[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(
  session: Session,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${await session.token()}`,
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  let r: Response;
  try {
    r = await fetch(API_BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new ApiError(
      0,
      "network",
      "Could not reach AIsopach. Check the connection and try again.",
    );
  }
  const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok)
    throw new ApiError(
      r.status,
      typeof data.code === "string" ? data.code : `http_${r.status}`,
      typeof data.message === "string"
        ? data.message
        : `The request failed (${r.status}).`,
    );
  return data as T;
}

export const me = (s: Session) => call<Me>(s, "GET", "/v1/me");

/** Stripe Checkout for the licence or a credit pack; the browser goes there next. */
export const checkout = (s: Session, product: string, seats?: number) =>
  call<{ url: string }>(s, "POST", "/v1/billing/checkout", {
    product,
    ...(seats ? { seats } : {}),
  });

/** A file the browser doesn't read: a presigned PUT into this account's uploads, then the server's reading of it. */
export async function intake(s: Session, file: File): Promise<IntakeReport> {
  const up = await call<{ key: string; url: string }>(
    s,
    "POST",
    "/v1/uploads",
    { name: file.name, bytes: file.size },
  );
  let put: Response;
  try {
    put = await fetch(up.url, { method: "PUT", body: file });
  } catch {
    throw new ApiError(0, "network", "The upload did not finish. Try again.");
  }
  if (!put.ok)
    throw new ApiError(
      put.status,
      "upload_failed",
      "The upload was refused. Try again.",
    );
  const report = await call<Omit<IntakeReport, "key">>(s, "POST", "/v1/intake", { key: up.key });
  return { ...report, key: up.key };
}

/** Money for people: $199.00. */
export const dollars = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

export interface MapProposal {
  headerRow: number;
  layout: "wide" | "long_product" | "long_description";
  mapping: Record<string, number>;
  confidence: number;
  notes: string;
}
export interface ExtractProposal {
  production: ServerSheet["production"];
  dropped: number;
  notes: string;
}
interface JobState<T> {
  status: "pending" | "done" | "failed";
  result: T | null;
  message: string | null;
  chargedMicros: number;
}

/** Waits for an assist job: polls every two seconds, up to six minutes (ais-assist stops at five). */
async function finished<T>(s: Session, jobId: string): Promise<{ result: T; chargedMicros: number }> {
  const until = Date.now() + 6 * 60_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2_000));
    const j = await call<JobState<T>>(s, "GET", `/v1/assist/jobs/${encodeURIComponent(jobId)}`);
    if (j.status === "done" && j.result) return { result: j.result, chargedMicros: j.chargedMicros };
    if (j.status === "failed") throw new ApiError(422, "assist_failed", j.message ?? "The AI could not read it.");
  }
  throw new ApiError(504, "assist_slow", "The AI is taking too long. Try again in a minute.");
}

/** An AI proposal for the columns of a file the parser couldn't map; nothing changes until it is applied. */
export async function proposeMapping(s: Session, rows: string[][]) {
  const { jobId } = await call<{ jobId: string }>(s, "POST", "/v1/assist/map", { rows: rows.slice(0, 25) });
  return finished<MapProposal>(s, jobId);
}

/** An AI reading of a PDF or Word file's production, from its upload; nothing changes until it is applied. */
export async function proposeExtraction(s: Session, key: string) {
  const { jobId } = await call<{ jobId: string }>(s, "POST", "/v1/assist/extract", { key });
  return finished<ExtractProposal>(s, jobId);
}

// ---------- Requests and ideas from inside the app ----------

export type RequestKind = "idea" | "change" | "problem" | "question";
export type RequestStatus = "new" | "planned" | "in-progress" | "live" | "declined";

export interface AppRequest {
  id: string;
  /** Unix seconds. */
  at: number;
  userId: string;
  tenantId: string;
  contact?: string | null;
  kind: RequestKind;
  title: string;
  detail: string;
  screen?: string | null;
  status: RequestStatus;
  reply?: string | null;
  updatedAt: number;
}

export interface NewRequest {
  kind: RequestKind;
  title: string;
  detail: string;
  screen?: string;
  contact?: string;
}

export const sendRequest = (s: Session, r: NewRequest) => call<AppRequest>(s, "POST", "/v1/requests", r);

export const myRequests = (s: Session) =>
  call<{ requests: AppRequest[] }>(s, "GET", "/v1/requests/mine").then((r) => r.requests);

/** Admin only. */
export const allRequests = (s: Session) =>
  call<{ requests: AppRequest[] }>(s, "GET", "/v1/admin/requests").then((r) => r.requests);

/** Admin only: where a request stands, and the reply its sender sees. */
export const updateRequest = (s: Session, id: string, status: RequestStatus, reply: string) =>
  call<AppRequest>(s, "POST", `/v1/admin/requests/${encodeURIComponent(id)}`, { status, reply });
