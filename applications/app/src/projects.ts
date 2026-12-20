// Projects, as in PHDWin: separate books (an acquisition, a year-end, a client) that each hold their own fields,
// leases, wells, prices and reports. Each project's book is stored on its own; a short list of the projects
// says which one is open. A book from before projects becomes the first project, unchanged.
import { type Book, emptyBook } from "./workbench.ts";
import type { ProjectSummary } from "./portfolio.ts";

/** The settings that make a project what it is, in words: its reporting standard, currency and units. */
export function settingsSummary(book: Book): Pick<ProjectInfo, "standard" | "currency" | "units"> {
  const s = book.settings;
  return {
    standard: s?.ni51 ? "NI 51-101" : s?.mode === "sec" ? "SEC" : "SPE-PRMS",
    currency: s?.display?.currency ?? "USD",
    units: s?.display?.units === "metric" ? "Metric" : "Field (bbl, mcf)",
  };
}

/**
 * A new project with no wells that starts from another's settings: reporting standard, effective date, prices and
 * price decks, differentials and areas, currency and units, Canadian settings, bank terms and report branding.
 * Its sections start unchecked: the new project gets checked on its own.
 */
export function withSettingsOf(book: Book): Book {
  const fresh = emptyBook(book.settings.asOf);
  return JSON.parse(
    JSON.stringify({ ...fresh, settings: { ...book.settings, checked: {} }, bank: book.bank, brand: book.brand, reports: book.reports, job: book.job }),
  ) as Book;
}

export interface ProjectInfo {
  id: string;
  name: string;
  /** ISO time created and last saved. */
  created: string;
  updated: string;
  /** How many wells it held when last saved, for the list. */
  wells: number;
  notes?: string;
  /** Its picture and colour (projecticons.ts keys); unset shows a pump jack on a colour from its id. */
  icon?: string;
  color?: string;
  /** The project's own reporting standard, currency and units when last saved, for the list. */
  standard?: string;
  currency?: string;
  units?: string;
  /** What it is worth and holds, saved whenever it is open (portfolio.ts). */
  summary?: ProjectSummary;
}
export interface ProjectIndex {
  active: string;
  list: ProjectInfo[];
}

/** Where the single book was kept before projects. */
export const LEGACY_STORE = "aisopach-forecast/book/v1";
export const INDEX = "aisopach-forecast/projects/v1";
export const bookKey = (id: string) => `aisopach-forecast/project/${id}/book`;

/** The few storage calls used, so tests can pass a Map. */
export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

let seq = 0;
// Ids are unique across computers too, now that projects are saved on the server.
export const projectId = () => `p${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Told after every change to the project list or a book, so the server copy can follow (live/cloud.ts). */
const listeners = new Set<() => void>();
export function onProjectsChanged(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
const now = () => new Date().toISOString();

/** The project list, made on first use: the old single book (if any) becomes "My project". */
export function loadIndex(kv: KV): ProjectIndex {
  try {
    const raw = kv.getItem(INDEX);
    if (raw) {
      const ix = JSON.parse(raw) as ProjectIndex;
      if (ix.list?.length) return ix.list.some((p) => p.id === ix.active) ? ix : { ...ix, active: ix.list[0]!.id };
    }
  } catch {
    // a damaged list is rebuilt below
  }
  const id = projectId();
  const legacy = kv.getItem(LEGACY_STORE);
  let wells = 0;
  if (legacy) {
    kv.setItem(bookKey(id), legacy);
    try {
      wells = (JSON.parse(legacy) as Book).cases?.length ?? 0;
    } catch {
      wells = 0;
    }
  }
  const ix: ProjectIndex = { active: id, list: [{ id, name: "My project", created: now(), updated: now(), wells }] };
  kv.setItem(INDEX, JSON.stringify(ix));
  return ix;
}

export function saveIndex(kv: KV, ix: ProjectIndex): void {
  kv.setItem(INDEX, JSON.stringify(ix));
  for (const f of listeners) f();
}

/** A project's book as stored, or null for a new, empty project. */
export function readBook(kv: KV, id: string): Book | null {
  try {
    const raw = kv.getItem(bookKey(id));
    return raw ? (JSON.parse(raw) as Book) : null;
  } catch {
    return null;
  }
}

export function writeBook(kv: KV, id: string, book: Book): void {
  kv.setItem(bookKey(id), JSON.stringify(book));
  const ix = loadIndex(kv);
  saveIndex(kv, {
    ...ix,
    list: ix.list.map((p) => (p.id === id ? { ...p, updated: now(), wells: book.cases.length, ...settingsSummary(book) } : p)),
  });
}

const cleanName = (ix: ProjectIndex, name: string, except?: string) => {
  const base = name.trim() || "New project";
  const taken = new Set(ix.list.filter((p) => p.id !== except).map((p) => p.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} (${n})`.toLowerCase())) return `${base} (${n})`;
};

/** A new project, opened; `book` copies one in (a duplicate), otherwise it starts empty. */
export function createProject(kv: KV, name: string, book?: Book, look?: { icon?: string; color?: string }): ProjectIndex {
  const ix = loadIndex(kv);
  const id = projectId();
  if (book) kv.setItem(bookKey(id), JSON.stringify(book));
  const next: ProjectIndex = {
    active: id,
    list: [
      ...ix.list,
      {
        id,
        name: cleanName(ix, name),
        created: now(),
        updated: now(),
        wells: book?.cases.length ?? 0,
        ...(book ? settingsSummary(book) : {}),
        ...(look?.icon ? { icon: look.icon } : {}),
        ...(look?.color ? { color: look.color } : {}),
      },
    ],
  };
  saveIndex(kv, next);
  return next;
}

export function renameProject(kv: KV, id: string, name: string, notes?: string): ProjectIndex {
  const ix = loadIndex(kv);
  const next = {
    ...ix,
    list: ix.list.map((p) => (p.id === id ? { ...p, name: cleanName(ix, name, id), ...(notes !== undefined ? { notes } : {}) } : p)),
  };
  saveIndex(kv, next);
  return next;
}

/** Sets a project's picture and colour. */
export function setProjectLook(kv: KV, id: string, look: { icon: string; color: string }): ProjectIndex {
  const ix = loadIndex(kv);
  const next = { ...ix, list: ix.list.map((p) => (p.id === id ? { ...p, icon: look.icon, color: look.color } : p)) };
  saveIndex(kv, next);
  return next;
}

export function openProject(kv: KV, id: string): ProjectIndex {
  const ix = loadIndex(kv);
  if (!ix.list.some((p) => p.id === id)) return ix;
  const next = { ...ix, active: id };
  saveIndex(kv, next);
  return next;
}

/** Deletes a project and its book. The last project cannot be deleted (there is always one open). */
export function deleteProject(kv: KV, id: string): ProjectIndex {
  const ix = loadIndex(kv);
  if (ix.list.length <= 1) return ix;
  const list = ix.list.filter((p) => p.id !== id);
  kv.removeItem(bookKey(id));
  const next = { active: ix.active === id ? list[0]!.id : ix.active, list };
  saveIndex(kv, next);
  return next;
}

/** A copy of a project kept as its own project (for a backup before a merge); the open project stays open. */
export function backupProject(kv: KV, id: string, book: Book, label: string): ProjectIndex {
  const ix = loadIndex(kv);
  const name = ix.list.find((p) => p.id === id)?.name ?? "Project";
  const next = createProject(kv, `${name} (${label})`, book);
  const kept = { ...next, active: ix.active };
  saveIndex(kv, kept);
  return kept;
}
