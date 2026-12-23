// ais-api (services/lambdas/api) at VITE_API_BASE, e.g. https://api.aisopach.com. With no base the app runs on its
// own: the book in this browser, text files read here, no sign-in (the demo and local use).
import type { ModuleId, ModuleState } from "../modules.ts";
import { noteLicence } from "../exportgate.ts";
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
  /** The module it opens; Forecast ("reserves") includes PayZone. Absent on plans from before. */
  product?: ModuleId;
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
  /** Every module we sell, as this account has it (absent from an older server: see moduleStates). */
  modules?: ModuleState[];
  /** Invited to work on another company's Corestake desk. */
  desks?: boolean;
  /** Which of these two the account may run now. */
  products?: { reserves: boolean; payzone: boolean };
  reason: { code: string; message: string } | null;
  /** What the account may do with its saved work (absent from an older server). `until`: the last day to renew. */
  access?: { state: "open" | "grace" | "locked"; until: string | null };
  licence: {
    plan: Plan;
    status: "active" | "past_due" | "cancelled" | "refunded";
    starts: string;
    paid_through: string | null;
    seats: number;
  } | null;
  users: number;
  creditMicros: number;
  /** The plans on sale: monthly and annual, once their prices are set. */
  plans?: Plan[];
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

export async function call<T>(
  session: Session,
  method: "GET" | "POST" | "DELETE",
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

/** The account's standing. Each answer also settles whether the app may export and print. */
export const me = async (s: Session) => {
  const m = await call<Me>(s, "GET", "/v1/me");
  noteLicence(m);
  return m;
};

/** Stripe Checkout for the licence (a plan: monthly or annual) or a credit pack; the browser goes there next. */
export const checkout = (s: Session, product: string, opts: { seats?: number; plan?: string } = {}) =>
  call<{ url: string }>(s, "POST", "/v1/billing/checkout", {
    product,
    ...(opts.seats ? { seats: opts.seats } : {}),
    ...(opts.plan ? { plan: opts.plan } : {}),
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

// ---------- Admin: prices, promo codes, subscribers (the server checks the admin on every call) ----------

export interface PlanInput {
  id: "monthly" | "annual" | "payzone_monthly" | "corestake_monthly";
  name?: string;
  /** 0 or absent: not on sale. */
  priceCents?: number;
  seats?: Plan["seats"];
}
export interface Promo {
  id: string;
  code: string;
  active: boolean;
  months: number | null;
  times_redeemed: number;
  max_redemptions: number | null;
  /** Unix seconds. */
  expires_at: number | null;
  note: string;
  created: number;
}
export interface NewPromo {
  code: string;
  months: number;
  maxRedemptions?: number;
  /** YYYY-MM-DD, the last day it works. */
  expiresOn?: string;
  note?: string;
}
export interface Subscriber {
  id: string;
  email: string | null;
  tenant_id: string;
  plan: string;
  status: string;
  created: number;
  current_period_end: number | null;
  discounted: boolean;
  cancel_at_period_end: boolean;
}

export const adminPlans = (s: Session) =>
  call<{ plans: Plan[]; source: "admin" | "config" | "default" }>(s, "GET", "/v1/admin/plans");
export const saveAdminPlans = (s: Session, plans: PlanInput[]) =>
  call<{ plans: Plan[]; source: "admin" }>(s, "POST", "/v1/admin/plans", { plans });
export const adminPromos = (s: Session) =>
  call<{ promos: Promo[] }>(s, "GET", "/v1/admin/promos").then((r) => r.promos);
export const createPromo = (s: Session, p: NewPromo) =>
  call<{ promo: Promo }>(s, "POST", "/v1/admin/promos", p).then((r) => r.promo);
export const setPromoActive = (s: Session, id: string, active: boolean) =>
  call<{ promo: Promo }>(s, "POST", `/v1/admin/promos/${encodeURIComponent(id)}`, { active }).then((r) => r.promo);
export const adminSubscribers = (s: Session) =>
  call<{ subscribers: Subscriber[] }>(s, "GET", "/v1/admin/subscribers").then((r) => r.subscribers);

/** A free licence given to an email; taken up the first time that person is signed in. */
export interface FreeLicence {
  email: string;
  /** YYYY-MM-DD, the last free day; null: no end. */
  until: string | null;
  modules: ModuleId[];
  project: { id: string; name: string } | null;
  /** Unix seconds. */
  madeAt: number;
  takenAt: number | null;
  projectGiven: boolean;
}
export const adminFree = (s: Session) =>
  call<{ free: FreeLicence[] }>(s, "GET", "/v1/admin/free").then((r) => r.free);
export const giveFree = (s: Session, f: { email: string; modules: ModuleId[]; until?: string; projectId?: string }) =>
  call<{ free: FreeLicence }>(s, "POST", "/v1/admin/free", f).then((r) => r.free);
export const removeFree = (s: Session, email: string) =>
  call<{ removed: string }>(s, "POST", "/v1/admin/free/remove", { email });

/** An account whose licence has ended. `until`: the last day to renew; `locked` once that has passed. */
export interface EndedAccount {
  tenantId: string;
  email: string | null;
  company: boolean;
  plan: string;
  ended: string | null;
  until: string | null;
  locked: boolean;
  erasedAt: number | null;
}
export const adminEnded = (s: Session) =>
  call<{ ended: EndedAccount[] }>(s, "GET", "/v1/admin/ended").then((r) => r.ended);
/** Erases the account's projects and data for good. The server refuses unless its days to renew have passed. */
export const eraseAccount = (s: Session, tenantId: string) =>
  call<{ erasedAt: number; projects: number; evaluations: number }>(s, "POST", "/v1/admin/ended/delete", { tenantId });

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

// ---------- PayZone: AI bid evaluations, charged per evaluation (the owner runs at no charge) ----------

export interface PayzoneQuote {
  files: number;
  bytes: number;
  aiLowMicros: number;
  aiHighMicros: number;
  baseFeeMicros: number;
  perWellQuickMicros: number;
  perWellFullMicros: number;
  markupBps: number;
  /** The caller runs at no charge (owner mode). */
  owner: boolean;
  holdMicros: number;
  priceLowMicros: number;
  priceHighMicros: number;
}
export interface PayzoneResult {
  inputs: unknown;
  wells: number;
  unread: { file: string; why: string }[];
  aiCostMicros: number;
  owner: boolean;
  depth: "quick" | "full";
}

export const payzoneQuote = (s: Session, files: { name: string; bytes: number }[]) =>
  call<PayzoneQuote>(s, "POST", "/v1/payzone/quote", { files });

/** One file into this account's uploads (a presigned PUT); its key for the evaluation. */
/** Uploads one file; `name` (default the file's own) is how it is labelled, e.g. its path inside a dropped folder. */
export async function uploadOnly(s: Session, file: File, name = file.name): Promise<string> {
  const up = await call<{ key: string; url: string }>(s, "POST", "/v1/uploads", { name, bytes: file.size });
  let put: Response;
  try {
    put = await fetch(up.url, { method: "PUT", body: file });
  } catch {
    throw new ApiError(0, "network", `${file.name} did not finish uploading. Try again.`);
  }
  if (!put.ok) throw new ApiError(put.status, "upload_failed", `${file.name} was refused. Try again.`);
  return up.key;
}

export const payzoneStart = (
  s: Session,
  body: { keys: string[]; depth: "quick" | "full"; valuationDate: string; strip: { month: string; hh: number; wti: number }[] | null; note?: string },
) => call<{ jobId: string }>(s, "POST", "/v1/payzone/start", body);

/** Waits for a PayZone run (up to 20 minutes), reporting the server's progress line as it goes. */
export async function payzoneWait(s: Session, jobId: string, onProgress: (line: string) => void): Promise<{ result: PayzoneResult; chargedMicros: number }> {
  const until = Date.now() + 20 * 60_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 3_000));
    const j = await call<JobState<PayzoneResult>>(s, "GET", `/v1/assist/jobs/${encodeURIComponent(jobId)}`);
    if (j.status === "done" && j.result) return { result: j.result, chargedMicros: j.chargedMicros };
    if (j.status === "failed") throw new ApiError(422, "payzone_failed", j.message ?? "The evaluation could not be finished.");
    if (j.message) onProgress(j.message);
  }
  throw new ApiError(504, "payzone_slow", "The evaluation is taking longer than expected. It keeps running; check back here in a few minutes.");
}

// ---------- PayZone evaluations kept on the server, per person ----------

export interface EvalSummary {
  id: string;
  saved: string;
  source?: string;
  title?: string;
}
export const listEvals = (s: Session) => call<{ evaluations: EvalSummary[] }>(s, "GET", "/v1/evaluations").then((r) => r.evaluations);
export const getEval = (s: Session, id: string) =>
  call<{ evaluation: unknown }>(s, "GET", `/v1/evaluations/${encodeURIComponent(id)}`).then((r) => r.evaluation);
export const saveEval = (s: Session, ev: { id: string }) => call<{ evaluation: EvalSummary }>(s, "POST", `/v1/evaluations/${encodeURIComponent(ev.id)}`, ev);
export const deleteEval = (s: Session, id: string) => call<{ deleted: string }>(s, "DELETE", `/v1/evaluations/${encodeURIComponent(id)}`);
