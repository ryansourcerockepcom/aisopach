// The change history: every change to the book recorded as who changed what, from what to what, and when,
// so a reviewer or auditor can see how the numbers got where they are. Changes come from comparing the book
// before and after each edit, so no screen has to remember to log. Typing into a field makes one entry, not
// one per keystroke: a change to the same thing by the same person within a few minutes updates the last entry.
// Locked bookings keep a full copy of the book as booked and can no longer be renamed or deleted.
import type { Booking } from "./banks.ts";
import type { Book, WellCase } from "./workbench.ts";

export interface AuditEntry {
  at: string;
  who: string;
  /** What changed, in words ("TATUM 4H: WI"). */
  what: string;
  from: string;
  to: string;
  caseId: string | null;
  /** Identifies the thing changed, for merging repeated edits. */
  key: string;
}

export const AUDIT_LIMIT = 5000;
const MERGE_MS = 5 * 60 * 1000;

const show = (v: unknown): string => {
  if (v == null || v === "") return "(blank)";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6);
  if (typeof v === "string" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `${v.length} item${v.length === 1 ? "" : "s"}`;
  return "set";
};
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Well fields, with the words a reviewer reads. Anything else on a well is reported as "other details". */
const WELL_FIELDS: [keyof WellCase, string][] = [
  ["name", "name"],
  ["api", "API/UWI"],
  ["category", "category"],
  ["interest", "interest type"],
  ["wi", "WI"],
  ["nri", "NRI"],
  ["operator", "operator"],
  ["field", "field"],
  ["lease", "lease"],
  ["county", "county"],
  ["state", "state or province"],
  ["basin", "basin"],
  ["formation", "formation"],
  ["lateralFt", "lateral length"],
  ["leaseEnd", "lease end"],
  ["startMonth", "first production"],
  ["loeFixed", "fixed LOE"],
  ["loeVarBoe", "variable LOE"],
  ["typeCurveFactor", "type curve factor"],
  ["typeCurveName", "type curve"],
  ["notes", "notes"],
];
const WELL_BLOBS: [keyof WellCase, string][] = [
  ["history", "production history"],
  ["oilOverride", "oil decline"],
  ["gasOverride", "gas decline"],
  ["typeCurve", "type curve parameters"],
  ["forecast", "forecast method"],
  ["econ", "costs, prices and taxes"],
  ["reversion", "reversion"],
  ["canada", "Crown royalty inputs"],
  ["capex", "capital"],
];
const capexTotal = (c: WellCase) => c.capex.reduce((a, k) => a + k.usd, 0);

type Change = Omit<AuditEntry, "at" | "who">;

const SETTING_LABEL: Record<string, string> = {
  asOf: "effective date",
  mode: "reporting standard",
  ni51: "NI 51-101",
  wti: "oil price (WTI, $/bbl)",
  hh: "gas price (Henry Hub, $/MMBtu)",
  secPrices: "SEC average prices",
  costEscPct: "cost escalation",
  jurisdiction: "jurisdiction",
  checked: "settings checked",
};

/** What changed between two versions of the book. */
export function diffBooks(a: Book, b: Book): Change[] {
  const out: Change[] = [];
  const put = (key: string, what: string, from: unknown, to: unknown, caseId: string | null = null) =>
    out.push({ key, what, from: show(from), to: show(to), caseId });

  // A whole new book (an import, a restore or the demo) is one entry, not one per well and setting.
  const ids = new Set(a.cases.map((c) => c.id));
  if (b.cases.length > (a.cases.length ? 0 : 1) && !b.cases.some((c) => ids.has(c.id))) {
    put("book.replace", a.cases.length ? "Book replaced" : "Book loaded", a.cases.length ? `${a.cases.length} wells` : null, `${b.cases.length} wells`);
    return out;
  }
  // Settings, field by field (market terms one level down).
  const sa = a.settings as unknown as Record<string, unknown>;
  const sb = b.settings as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(sa), ...Object.keys(sb)])) {
    if (k === "priceDecks" || same(sa[k], sb[k])) continue;
    if (k === "market" || k === "display" || k === "canada") {
      const ma = (sa[k] ?? {}) as Record<string, unknown>;
      const mb = (sb[k] ?? {}) as Record<string, unknown>;
      for (const f of new Set([...Object.keys(ma), ...Object.keys(mb)]))
        if (!same(ma[f], mb[f])) put(`settings.${k}.${f}`, `Settings: ${k} ${f}`, ma[f], mb[f]);
      continue;
    }
    if (k === "deckId") {
      const name = (s: Record<string, unknown>) =>
        ((s.priceDecks as { id: string; name: string }[] | undefined) ?? []).find((d) => d.id === s.deckId)?.name ?? "flat prices";
      put("settings.deckId", "Price deck in use", name(sa), name(sb));
      continue;
    }
    put(`settings.${k}`, `Settings: ${SETTING_LABEL[k] ?? k}`, sa[k], sb[k]);
  }
  // Decks, type curves, reports: added, removed or edited, by name.
  const named = (label: string, xa: { id: string; name: string }[] = [], xb: { id: string; name: string }[] = []) => {
    const ia = new Map(xa.map((x) => [x.id, x]));
    const ib = new Map(xb.map((x) => [x.id, x]));
    for (const [id, x] of ib) {
      const old = ia.get(id);
      if (!old) put(`${label}.${id}.add`, `${label} added`, null, x.name);
      else if (!same(old, x)) put(`${label}.${id}`, `${label} "${x.name}" edited`, old.name, x.name);
    }
    for (const [id, x] of ia) if (!ib.has(id)) put(`${label}.${id}.del`, `${label} deleted`, x.name, null);
  };
  named("Price deck", a.settings.priceDecks, b.settings.priceDecks);
  named("Type curve", a.typeCurves, b.typeCurves);
  named("Field", a.fields, b.fields);
  named("Lease", a.leases, b.leases);
  named("Report", a.reports as { id: string; name: string }[] | undefined, b.reports as { id: string; name: string }[] | undefined);
  // Bookings: saved, deleted, locked.
  const ba = new Map((a.bookings ?? []).map((x) => [x.id, x]));
  for (const x of b.bookings ?? []) {
    const old = ba.get(x.id);
    if (!old) put(`booking.${x.id}.add`, "Booking saved", null, `${x.name} (effective ${x.asOf})${x.locked ? ", locked" : ""}`);
    else if (!old.locked && x.locked) put(`booking.${x.id}.lock`, `Booking "${x.name}" locked`, "open", "locked");
    else if (old.name !== x.name) put(`booking.${x.id}.name`, "Booking renamed", old.name, x.name);
  }
  for (const [id, x] of ba) if (!(b.bookings ?? []).some((y) => y.id === id)) put(`booking.${id}.del`, "Booking deleted", x.name, null);

  // Wells.
  const wa = new Map(a.cases.map((c) => [c.id, c]));
  const wb = new Map(b.cases.map((c) => [c.id, c]));
  const added = b.cases.filter((c) => !wa.has(c.id));
  const removed = a.cases.filter((c) => !wb.has(c.id));
  if (added.length > 20) put("wells.add", "Wells added", null, `${added.length} wells`);
  else for (const c of added) put(`well.${c.id}.add`, "Well added", null, `${c.name} (${c.category})`, c.id);
  if (removed.length > 20) put("wells.del", "Wells deleted", `${removed.length} wells`, null);
  else for (const c of removed) put(`well.${c.id}.del`, "Well deleted", `${c.name} (${c.category})`, null, c.id);
  for (const [id, cb] of wb) {
    const ca = wa.get(id);
    if (!ca || ca === cb) continue;
    for (const [f, label] of WELL_FIELDS)
      if (!same(ca[f], cb[f])) put(`well.${id}.${String(f)}`, `${cb.name}: ${label}`, ca[f], cb[f], id);
    for (const [f, label] of WELL_BLOBS) {
      if (same(ca[f], cb[f])) continue;
      if (f === "capex") put(`well.${id}.capex`, `${cb.name}: capital`, `$${Math.round(capexTotal(ca)).toLocaleString("en-US")}`, `$${Math.round(capexTotal(cb)).toLocaleString("en-US")}`, id);
      else if (f === "history") put(`well.${id}.history`, `${cb.name}: production history`, `${ca.history.length} months`, `${cb.history.length} months`, id);
      else put(`well.${id}.${String(f)}`, `${cb.name}: ${label}`, "before", "changed", id);
    }
  }
  return out;
}

/** The book's history with a change appended; a repeat edit of the same thing soon after updates the last entry. */
export function record(prev: Book, next: Book, who: string, now: Date = new Date()): AuditEntry[] {
  // A restored backup brings its own history; otherwise the history carries on from the book before.
  const log = [...((next.audit !== prev.audit ? next.audit : prev.audit) ?? [])];
  const at = now.toISOString();
  for (const ch of diffBooks(prev, next)) {
    const last = log[log.length - 1];
    if (last && last.key === ch.key && last.who === who && now.getTime() - Date.parse(last.at) < MERGE_MS) {
      log[log.length - 1] = { ...last, to: ch.to, at };
      // Edited back to where it started: no change after all.
      if (last.from === ch.to) log.pop();
      continue;
    }
    log.push({ ...ch, at, who });
  }
  return log.slice(-AUDIT_LIMIT);
}

/** Applies an edit to the book and records it. Use for every change the person makes. */
export function withAudit(prev: Book, next: Book, who: string): Book {
  if (prev === next) return next;
  return { ...next, audit: record(prev, next, who) };
}

// ---------- locked bookings ----------

/** A copy of the book as booked: everything but its own bookings and history (which would nest). */
export function snapshotOf(book: Book): Book {
  const { bookings: _b, audit: _a, ...rest } = book;
  return JSON.parse(JSON.stringify(rest)) as Book;
}

export function lockBooking(book: Book, id: string, who: string, at: string): Book {
  return {
    ...book,
    bookings: (book.bookings ?? []).map((b) => (b.id === id && !b.locked ? { ...b, locked: { at, by: who }, snapshot: snapshotOf(book) } : b)),
  };
}

/** Deleting or renaming a locked booking is refused. */
export function canChange(b: Booking) {
  return !b.locked;
}

export function auditCsv(log: AuditEntry[]): string {
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return ["When,Who,What,From,To", ...log.map((e) => [e.at, e.who, e.what, e.from, e.to].map(q).join(","))].join("\n");
}
