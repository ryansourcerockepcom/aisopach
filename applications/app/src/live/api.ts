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
  return call<IntakeReport>(s, "POST", "/v1/intake", { key: up.key });
}

/** Money for people: $199.00. */
export const dollars = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
