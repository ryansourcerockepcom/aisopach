// The platform's modules. One account signs in to all of them; each is an add-on with its own licence, judged by
// ais-api (GET /v1/me). Forecast includes PayZone.
import type { Me, Plan } from "./live/api.ts";

export type ModuleId = "reserves" | "payzone" | "corestake";
export const MODULES: { id: ModuleId; name: string; what: string }[] = [
  { id: "reserves", name: "Forecast", what: "Reserves and economics: import production, forecast wells, run prices and print the reports." },
  { id: "payzone", name: "PayZone", what: "Drop in a data room and get an evaluation of what to pay, with the price of each run shown first." },
  { id: "corestake", name: "Corestake", what: "Cap tables, a transfer desk, holders, votes and data rooms for every company you look after." },
];
export const moduleName = (id: ModuleId) => MODULES.find((m) => m.id === id)!.name;

/** Not open to anyone yet. */
export const COMING = [
  { name: "Landman", what: "Title, ownership and leases, worked up for you." },
  { name: "Discover", what: "Finding the reserves left behind in old fields." },
];

/** A module as this account has it. */
export interface ModuleState {
  id: ModuleId;
  /** "grace": its licence ended, with until `until` to renew. "locked": never had it, or that time has passed. */
  state: "open" | "grace" | "locked";
  until: string | null;
  entitled: boolean;
  reason: { code: string; message: string } | null;
  licence: Me["licence"];
}
type Standing = Pick<Me, "entitled" | "reason" | "licence" | "access" | "modules" | "desks">;

/** Every module's standing. A server from before modules opens or shuts them all together. */
export const moduleStates = (m: Standing): ModuleState[] =>
  m.modules ??
  MODULES.map(({ id }) => ({
    id,
    state: m.access?.state ?? "open",
    until: m.access?.until ?? null,
    entitled: m.entitled,
    reason: m.reason,
    licence: m.licence,
  }));

/** Invited to work on another company's Corestake desk, without a Corestake licence of their own. */
export const invited = (m: Standing, s: ModuleState) => s.id === "corestake" && s.state === "locked" && !!m.desks;

/** The modules this person can go into. */
export const usable = (m: Standing): ModuleId[] =>
  moduleStates(m)
    .filter((s) => s.state !== "locked" || invited(m, s))
    .map((s) => s.id);

/** The plans that sell one module. */
export const plansFor = (plans: Plan[], id: ModuleId) => plans.filter((p) => (p.product ?? "reserves") === id);
