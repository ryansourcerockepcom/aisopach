// The portfolio: every project at once. Each project keeps a short summary of what it is worth (saved whenever the
// project is open), so the first page can total them all without running every project again. Also: copying a
// group of settings from one project to others, and building a project's fields and leases from a pasted list.
import { withAudit } from "./audit.ts";
import { PROVED } from "./engine/engine.ts";
import { addField, addLease } from "./org.ts";
import { type KV, loadIndex, type ProjectIndex, readBook, saveIndex, settingsSummary, writeBook } from "./projects.ts";
import { type Book, type CaseRun, type Settings, withDefaults } from "./workbench.ts";
import type { Dashboard } from "./engine/classification.ts";

/** What a project is worth and holds, when it was last open. Money is US dollars, volumes BOE (as the engine). */
export interface ProjectSummary {
  at: string;
  wells: number;
  fields: number;
  leases: number;
  pv1p: number;
  pv2p: number;
  boe1p: number;
  boe2p: number;
  /** Data checks still to fix or look at. */
  toFix: number;
  /** The price deck the project runs on, in words. */
  deck: string;
  /** The project's fields by proved PV10, biggest first (at most 8). */
  topFields: { id: string; name: string; pv1p: number; wells: number }[];
}

const kpi = (d: Dashboard, k: string) => d.kpis.find((x) => x.key === k)?.value ?? 0;

export const deckName = (s: Settings): string =>
  (s.priceDecks ?? []).find((d) => d.id === s.deckId)?.name ??
  (s.secPrices ? "SEC 12-month average" : `Flat $${s.wti} / $${s.hh}`);

export function summarize(book: Book, runs: Map<string, CaseRun>, dashboard: Dashboard, toFix: number): ProjectSummary {
  const proved = new Set<string>(PROVED);
  const byField = new Map<string, { id: string; name: string; pv1p: number; wells: number }>();
  for (const c of book.cases) {
    if (!c.fieldId) continue;
    const name = (book.fields ?? []).find((f) => f.id === c.fieldId)?.name ?? c.field ?? "";
    const f = byField.get(c.fieldId) ?? { id: c.fieldId, name, pv1p: 0, wells: 0 };
    f.wells++;
    if (proved.has(c.category)) f.pv1p += runs.get(c.id)?.econ?.pv["10"] ?? 0;
    byField.set(c.fieldId, f);
  }
  return {
    at: new Date().toISOString(),
    wells: book.cases.length,
    fields: book.fields?.length ?? 0,
    leases: book.leases?.length ?? 0,
    pv1p: kpi(dashboard, "1p_pv10"),
    pv2p: kpi(dashboard, "2p_pv10"),
    boe1p: kpi(dashboard, "1p_boe"),
    boe2p: kpi(dashboard, "2p_boe"),
    toFix,
    deck: deckName(book.settings),
    topFields: [...byField.values()].sort((a, b) => b.pv1p - a.pv1p).slice(0, 8),
  };
}

/** Keeps a project's summary in the project list. */
export function saveSummary(kv: KV, id: string, summary: ProjectSummary): ProjectIndex {
  const ix = loadIndex(kv);
  const next = { ...ix, list: ix.list.map((p) => (p.id === id ? { ...p, summary } : p)) };
  saveIndex(kv, next);
  return next;
}

export interface PortfolioTotals {
  projects: number;
  wells: number;
  fields: number;
  leases: number;
  pv1p: number;
  pv2p: number;
  boe1p: number;
  /** Projects with something to fix. */
  attention: number;
  /** How many reporting standards the projects use (proved under the SEC and under PRMS are added, but flagged). */
  standards: string[];
  /** Projects with no summary yet (never opened since summaries began). */
  unknown: number;
}

export function totals(ix: ProjectIndex): PortfolioTotals {
  const t: PortfolioTotals = { projects: ix.list.length, wells: 0, fields: 0, leases: 0, pv1p: 0, pv2p: 0, boe1p: 0, attention: 0, standards: [], unknown: 0 };
  const std = new Set<string>();
  for (const p of ix.list) {
    const s = p.summary;
    if (p.standard) std.add(p.standard);
    if (!s) {
      t.unknown++;
      t.wells += p.wells;
      continue;
    }
    t.wells += s.wells;
    t.fields += s.fields;
    t.leases += s.leases;
    t.pv1p += s.pv1p;
    t.pv2p += s.pv2p;
    t.boe1p += s.boe1p;
    if (s.toFix) t.attention++;
  }
  t.standards = [...std].sort();
  return t;
}

/** The biggest fields across every project, by proved PV10. */
export function biggestFields(ix: ProjectIndex, n = 8): { id: string; name: string; project: string; projectId: string; pv1p: number; wells: number }[] {
  return ix.list
    .flatMap((p) => (p.summary?.topFields ?? []).map((f) => ({ ...f, project: p.name, projectId: p.id })))
    .sort((a, b) => b.pv1p - a.pv1p)
    .slice(0, n);
}

// ---------- settings across projects ----------

/** Groups of settings that can be copied from one project to others. */
export const SHARED: { key: string; label: string; pick: (s: Settings) => Partial<Settings>; show: (s: Settings) => string }[] = [
  {
    key: "prices",
    label: "Prices and price deck",
    pick: (s) => ({ wti: s.wti, hh: s.hh, secPrices: s.secPrices, priceDecks: s.priceDecks ?? [], deckId: s.deckId ?? null, costEscPct: s.costEscPct }),
    show: deckName,
  },
  { key: "asOf", label: "Effective date", pick: (s) => ({ asOf: s.asOf }), show: (s) => s.asOf },
  {
    key: "standard",
    label: "Reporting standard",
    pick: (s) => ({ mode: s.mode, ni51: !!s.ni51 }),
    show: (s) => (s.ni51 ? "NI 51-101" : s.mode === "sec" ? "SEC" : "SPE-PRMS"),
  },
  {
    key: "market",
    label: "Differentials, gas terms and taxes",
    pick: (s) => ({ market: s.market, areas: s.areas ?? [] }),
    show: (s) => `${(s.areas ?? []).length} area${(s.areas ?? []).length === 1 ? "" : "s"}, oil diff ${s.market.oil_diff}`,
  },
  {
    key: "display",
    label: "Units and currency",
    pick: (s) => ({ display: s.display }),
    show: (s) => `${s.display.currency}, ${s.display.units === "metric" ? "metric" : "field units"}`,
  },
];

/** For each group of settings, what each project has (by project id) and how many different values there are. */
export function settingsAcross(books: { id: string; book: Book }[]) {
  return SHARED.map((g) => {
    const values = new Map<string, string>();
    const sig = new Set<string>();
    for (const { id, book } of books) {
      values.set(id, g.show(book.settings));
      sig.add(JSON.stringify(g.pick(book.settings)));
    }
    return { key: g.key, label: g.label, values, kinds: sig.size };
  });
}

/** Copies a group of settings from one project to others. The targets' checks of that section start over. */
export function copySettings(kv: KV, fromId: string, toIds: string[], key: string, who = "You"): number {
  const g = SHARED.find((x) => x.key === key);
  const src = readBook(kv, fromId);
  if (!g || !src) return 0;
  const part = JSON.parse(JSON.stringify(g.pick(withDefaults(src).settings))) as Partial<Settings>;
  const section = { prices: "evaluation", asOf: "evaluation", standard: "project", market: "market", display: "units" }[key];
  let n = 0;
  for (const id of toIds) {
    if (id === fromId) continue;
    const raw = readBook(kv, id);
    if (!raw) continue;
    const b = withDefaults(raw);
    const checked = { ...(b.settings.checked ?? {}) };
    if (section) delete checked[section];
    // The change goes in the project's History like any other.
    writeBook(kv, id, withAudit(b, { ...b, settings: { ...b.settings, ...part, checked } }, who));
    n++;
  }
  // Keep each project's standard and currency in the list in step.
  const ix = loadIndex(kv);
  saveIndex(kv, {
    ...ix,
    list: ix.list.map((p) => {
      const b = toIds.includes(p.id) ? readBook(kv, p.id) : null;
      return b ? { ...p, ...settingsSummary(withDefaults(b)) } : p;
    }),
  });
  return n;
}

// ---------- fields and leases from a pasted list ----------

export interface FieldPlan {
  field: string;
  leases: string[];
}

/**
 * One field per line; a line that starts with spaces, a tab, ">", "›", "-" or "*" is a lease in the field above.
 * "Field › Lease" (or "Field > Lease", "Field / Lease") on one line also works. Blank lines and repeats are ignored.
 */
export function parseFieldList(text: string): FieldPlan[] {
  const out: FieldPlan[] = [];
  const find = (name: string) => out.find((f) => f.field.toLowerCase() === name.toLowerCase());
  const add = (field: string, lease?: string) => {
    let f = find(field);
    if (!f) out.push((f = { field, leases: [] }));
    if (lease && !f.leases.some((l) => l.toLowerCase() === lease.toLowerCase())) f.leases.push(lease);
  };
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const child = /^(\s+|[>›\-*•]\s*)/.test(raw);
    const line = raw.replace(/^[\s>›\-*•]+/, "").trim();
    if (!line) continue;
    const parts = line.split(/\s*(?:›|>|\/)\s*/).filter(Boolean);
    if (parts.length >= 2) add(parts[0]!, parts.slice(1).join(" "));
    else if (child && out.length) add(out[out.length - 1]!.field, line);
    else add(line);
  }
  return out;
}

/** Adds the planned fields and leases to a book (any already there are kept, not doubled). */
export function applyFieldPlan(book: Book, plan: FieldPlan[]): Book {
  let b = book;
  for (const p of plan) {
    let field = (b.fields ?? []).find((f) => f.name.toLowerCase() === p.field.toLowerCase());
    if (!field) {
      b = addField(b, p.field);
      field = b.fields!.at(-1)!;
    }
    for (const l of p.leases)
      if (!(b.leases ?? []).some((x) => x.name.toLowerCase() === l.toLowerCase())) b = addLease(b, l, field.id);
  }
  return b;
}
