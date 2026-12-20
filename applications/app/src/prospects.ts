// PHDWin's Prospect Case Creator and Project Manager, incremental child cases, and the Risk Tree.
//
// Prospect cases: copy an undrilled template case N times, each starting a number of days after the one before,
// all tied to a development project with a start date. Each case keeps its offset in days from the project start,
// so moving the project start moves every case (and its capital) with it.
//
// Incremental child cases: a case made from a parent, created as Probable, that keeps chosen kinds of data linked to
// the parent (forecast, ownership, costs, prices, well information). A linked kind is copied from the parent every
// time the book changes; the rest is the child's own.
//
// Risk tree: a nested set of chance factors. "All of" multiplies its children; "any of" is one less the product of
// their failures. The result can set the case's chance of discovery or of development.
import { addMonths } from "./engine/engine.ts";
import { ECON_SECTION, SECTION_FIELDS, type Section } from "./qualifiers.ts";
import { type Book, newId, type WellCase, type WellEcon } from "./workbench.ts";

// ---------- development projects and prospect cases ----------

export interface DevProject {
  id: string;
  name: string;
  /** Project start, YYYY-MM-DD. */
  start: string;
}
export interface ProspectLink {
  projectId: string;
  /** Days after the project start that this case starts. */
  offsetDays: number;
}

const toDate = (d: string) => new Date(`${d.length === 7 ? `${d}-01` : d}T00:00:00Z`);
export const addDays = (d: string, n: number) => {
  const x = toDate(d);
  x.setUTCDate(x.getUTCDate() + Math.round(n));
  return x.toISOString().slice(0, 10);
};
const monthOf = (d: string) => d.slice(0, 7);
const monthsBetween = (a: string, b: string) => {
  const [ay, am] = a.split("-").map(Number) as [number, number];
  const [by, bm] = b.split("-").map(Number) as [number, number];
  return (by - ay) * 12 + (bm - am);
};

/** A case moved to start in another month: its first production and its capital move with it. */
export function moveCase(c: WellCase, start: string): WellCase {
  const from = c.startMonth ?? c.capex[0]?.month ?? start;
  const shift = monthsBetween(from, start);
  return { ...c, startMonth: start, capex: shift ? c.capex.map((k) => ({ ...k, month: addMonths(k.month, shift) })) : c.capex };
}

export interface ProspectSpec {
  templateId: string;
  count: number;
  /** The project the cases belong to; a new one is made from `projectName` and `start` when missing. */
  projectId?: string | null;
  projectName?: string;
  /** Project start, YYYY-MM-DD. */
  start: string;
  /** Days from the project start to the first case. */
  firstOffsetDays?: number;
  /** Days between one case and the next. */
  spacingDays: number;
  /** "{template} {n}" by default; {n} is the number, {template} the template's name. */
  namePattern?: string;
  category?: WellCase["category"];
}

/** Copy the template case N times at the spacing asked, tied to the project. */
export function createProspects(book: Book, s: ProspectSpec): { book: Book; ids: string[] } {
  const t = book.cases.find((c) => c.id === s.templateId);
  if (!t || s.count < 1) return { book, ids: [] };
  const projects = [...(book.devProjects ?? [])];
  let pid = s.projectId ?? null;
  if (!pid || !projects.some((p) => p.id === pid)) {
    pid = newId();
    projects.push({ id: pid, name: s.projectName?.trim() || `${t.name} program`, start: s.start });
  }
  const start = projects.find((p) => p.id === pid)!.start;
  const pattern = s.namePattern?.trim() || "{template} {n}";
  const added: WellCase[] = [];
  for (let i = 0; i < Math.min(500, Math.floor(s.count)); i++) {
    const offsetDays = (s.firstOffsetDays ?? 0) + i * s.spacingDays;
    const base: WellCase = {
      ...structuredClone(t),
      id: newId(),
      name: pattern.replace(/\{n\}/g, String(i + 1)).replace(/\{template\}/g, t.name),
      history: [],
      daily: undefined,
      tests: undefined,
      memos: undefined,
      review: null,
      api: "",
      category: s.category ?? t.category,
      prospect: { projectId: pid, offsetDays },
      source: `Prospect from ${t.name}`,
    };
    added.push(moveCase(base, monthOf(addDays(start, offsetDays))));
  }
  return { book: { ...book, devProjects: projects, cases: [...book.cases, ...added] }, ids: added.map((c) => c.id) };
}

/** Move a project's start: every case tied to it moves by the same days (PHDWin's Project Manager). */
export function moveProject(book: Book, projectId: string, start: string): Book {
  const p = (book.devProjects ?? []).find((x) => x.id === projectId);
  if (!p) return book;
  return {
    ...book,
    devProjects: (book.devProjects ?? []).map((x) => (x.id === projectId ? { ...x, start } : x)),
    cases: book.cases.map((c) => (c.prospect?.projectId === projectId ? moveCase(c, monthOf(addDays(start, c.prospect.offsetDays))) : c)),
  };
}

/** Change one case's offset from its project's start. */
export function setOffset(book: Book, caseId: string, offsetDays: number): Book {
  return {
    ...book,
    cases: book.cases.map((c) => {
      if (c.id !== caseId || !c.prospect) return c;
      const p = (book.devProjects ?? []).find((x) => x.id === c.prospect!.projectId);
      const next = { ...c, prospect: { ...c.prospect, offsetDays } };
      return p ? moveCase(next, monthOf(addDays(p.start, offsetDays))) : next;
    }),
  };
}

// ---------- incremental child cases ----------

export type LinkKind = Section | "info";
export const LINK_KINDS: [LinkKind, string][] = [
  ["forecast", "Forecast"],
  ["ownership", "Ownership"],
  ["costs", "Costs and capital"],
  ["prices", "Prices and market"],
  ["info", "Well information (location, operator, field, lease)"],
];
const INFO_FIELDS: (keyof WellCase)[] = ["api", "lease", "leaseId", "field", "fieldId", "operator", "county", "state", "country", "basin", "formation", "lat", "lon", "bhLat", "bhLon", "location", "wellbore"];

export interface ParentLink {
  id: string;
  linked: LinkKind[];
}

/** A child case of `parent`: an incremental case, Probable unless said, with the kinds of data asked kept linked. */
export function childCase(parent: WellCase, linked: LinkKind[], name?: string, category: WellCase["category"] = "PROB"): WellCase {
  return {
    ...structuredClone(parent),
    id: newId(),
    name: name?.trim() || `${parent.name} - Incremental`,
    category,
    history: [],
    // The incremental case carries its own capital (the parent's is already spent), unless costs are linked.
    capex: linked.includes("costs") ? structuredClone(parent.capex) : [],
    zone: null,
    daily: undefined,
    tests: undefined,
    memos: undefined,
    versions: undefined,
    review: null,
    parent: { id: parent.id, linked },
    source: `Incremental case of ${parent.name}`,
  };
}

function linkedFields(kind: LinkKind): { fields: (keyof WellCase)[]; econ: (keyof WellEcon)[] } {
  if (kind === "info") return { fields: INFO_FIELDS, econ: [] };
  const econ = (Object.keys(ECON_SECTION) as (keyof WellEcon)[]).filter((k) => ECON_SECTION[k] === kind);
  return { fields: SECTION_FIELDS[kind], econ };
}

/** Copy the linked kinds of data from each child's parent. The same book comes back when nothing changed. */
export function syncChildren(book: Book): Book {
  if (!book.cases.some((c) => c.parent)) return book;
  const byId = new Map(book.cases.map((c) => [c.id, c]));
  let changed = false;
  const cases = book.cases.map((c) => {
    const p = c.parent ? byId.get(c.parent.id) : null;
    if (!p || !c.parent!.linked.length) return c;
    const next: WellCase = { ...c };
    const econ: Partial<WellEcon> = { ...(c.econ ?? {}) };
    let econTouched = false;
    for (const k of c.parent!.linked) {
      const { fields, econ: ek } = linkedFields(k);
      for (const f of fields) {
        if (JSON.stringify(c[f]) !== JSON.stringify(p[f])) {
          (next as unknown as Record<string, unknown>)[f] = structuredClone(p[f]);
          changed = true;
        }
      }
      for (const f of ek) {
        const pv = p.econ?.[f];
        if (JSON.stringify(econ[f]) !== JSON.stringify(pv)) {
          (econ as Record<string, unknown>)[f] = structuredClone(pv);
          econTouched = true;
          changed = true;
        }
      }
    }
    if (econTouched) next.econ = econ as WellEcon;
    return next;
  });
  return changed ? { ...book, cases } : book;
}

/** Is this field of the case kept from its parent? (Forms show it as linked.) */
export function isLinked(c: WellCase, kind: LinkKind): boolean {
  return !!c.parent?.linked.includes(kind);
}

// ---------- risk tree ----------

export interface RiskNode {
  id: string;
  name: string;
  /** A leaf's chance, 0 to 1. */
  p?: number | null;
  /** How the children combine: all must succeed, or any one. */
  combine?: "all" | "any";
  children?: RiskNode[];
}

/** The chance of the whole tree (a branch with no children and no chance counts as certain). */
export function riskOf(n: RiskNode): number {
  const kids = n.children ?? [];
  if (!kids.length) return Math.min(1, Math.max(0, n.p ?? 1));
  const ps = kids.map(riskOf);
  return n.combine === "any" ? 1 - ps.reduce((a, p) => a * (1 - p), 1) : ps.reduce((a, p) => a * p, 1);
}

export const newRiskTree = (): RiskNode => ({
  id: newId(),
  name: "Geologic chance",
  combine: "all",
  children: [
    { id: newId(), name: "Source", p: 0.9 },
    { id: newId(), name: "Reservoir", p: 0.8 },
    { id: newId(), name: "Trap", p: 0.7 },
    { id: newId(), name: "Seal", p: 0.8 },
  ],
});

/** The tree with one node changed (or removed, when `next` is null). */
export function putNode(root: RiskNode, id: string, next: RiskNode | null): RiskNode | null {
  if (root.id === id) return next;
  if (!root.children) return root;
  const kids = root.children.map((k) => putNode(k, id, next)).filter((k): k is RiskNode => !!k);
  return { ...root, children: kids };
}
