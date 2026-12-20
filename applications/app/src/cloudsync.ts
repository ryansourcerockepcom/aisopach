// Keeping each person's projects on the server (api/src/myprojects.rs). The server copy is the master: at sign-in
// every project saved there is brought into this browser, and every change made here is sent up a moment later.
// This file holds the decisions only (what to bring down, what to send, what to do when two computers both saved),
// with the server behind a small interface so it can be tested without one; live/cloud.ts runs it.
import { bookKey, INDEX, type KV, loadIndex, type ProjectIndex, type ProjectInfo, projectId, saveIndex } from "./projects.ts";

/** A project as the server lists it. */
export interface SavedProject {
  id: string;
  name: string;
  version: number;
  bytes: number;
  wells: number;
  savedAt: number;
  info?: Partial<ProjectInfo> | null;
  deleted?: boolean;
}

/** A save or delete refused because another computer saved since; `project` is what the server holds now. */
export class SaveConflict extends Error {
  readonly project: SavedProject | null;
  constructor(project: SavedProject | null) {
    super("This project was saved from another computer since it was opened here.");
    this.project = project;
  }
}

export interface Remote {
  list(): Promise<SavedProject[]>;
  /** The book as saved, as JSON text. */
  download(id: string): Promise<{ project: SavedProject; book: string }>;
  /** Throws SaveConflict when the server is not at `baseVersion`. */
  save(id: string, body: { name: string; book: string; baseVersion: number; wells: number; info: Partial<ProjectInfo> }): Promise<SavedProject>;
  /** Throws SaveConflict when the server is not at `baseVersion`. */
  remove(id: string, baseVersion: number): Promise<void>;
}

/** What this browser last agreed with the server, per project: the version and a fingerprint of what was sent. */
type SyncState = Record<string, { version: number; hash: string }>;
const STATE = "aisopach-forecast/sync/v1";
/** Which signed-in person the projects in this browser belong to. */
export const OWNER = "aisopach-forecast/owner";
const stashIndex = (owner: string) => `aisopach-forecast/stash/${owner}/projects`;
const stashBook = (owner: string, id: string) => `aisopach-forecast/stash/${owner}/book/${id}`;
const stashState = (owner: string) => `aisopach-forecast/stash/${owner}/sync`;

function loadState(kv: KV): SyncState {
  try {
    return (JSON.parse(kv.getItem(STATE) ?? "{}") as SyncState) ?? {};
  } catch {
    return {};
  }
}
const saveState = (kv: KV, s: SyncState) => kv.setItem(STATE, JSON.stringify(s));

/** A quick fingerprint (FNV-1a, 32-bit) of a string. */
export function fingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + ":" + text.length.toString(36);
}

/** The project's details the server keeps for the list, without what changes on its own (the time, the figures). */
const meta = (p: ProjectInfo) => ({ name: p.name, notes: p.notes ?? "", icon: p.icon ?? "", color: p.color ?? "" });
const hashOf = (kv: KV, p: ProjectInfo) => fingerprint((kv.getItem(bookKey(p.id)) ?? "") + "\u0000" + JSON.stringify(meta(p)));
const infoOf = (p: ProjectInfo): Partial<ProjectInfo> => {
  const { id: _id, ...rest } = p;
  return rest;
};

/** Projects with changes here that the server does not have yet. */
export function unsaved(kv: KV): string[] {
  const st = loadState(kv);
  return loadIndex(kv)
    .list.filter((p) => hashOf(kv, p) !== st[p.id]?.hash)
    .map((p) => p.id);
}

/**
 * Makes this browser's projects belong to `user`. The first person to sign in here takes the projects already in
 * it (they are sent up to their account). When someone else signs in, the previous person's projects are put
 * aside in this browser (their account has them) and the new person's own set, if put aside earlier, comes back.
 */
export function claim(kv: KV, user: string): void {
  const owner = kv.getItem(OWNER);
  if (owner === user) return;
  if (owner) {
    const raw = kv.getItem(INDEX);
    if (raw) {
      kv.setItem(stashIndex(owner), raw);
      try {
        for (const p of (JSON.parse(raw) as ProjectIndex).list) {
          const b = kv.getItem(bookKey(p.id));
          if (b !== null) kv.setItem(stashBook(owner, p.id), b);
          kv.removeItem(bookKey(p.id));
        }
      } catch {
        // a damaged list: its books stay where they are
      }
    }
    kv.setItem(stashState(owner), kv.getItem(STATE) ?? "{}");
    kv.removeItem(INDEX);
    kv.removeItem(STATE);
    const back = kv.getItem(stashIndex(user));
    if (back) {
      kv.setItem(INDEX, back);
      try {
        for (const p of (JSON.parse(back) as ProjectIndex).list) {
          const b = kv.getItem(stashBook(user, p.id));
          if (b !== null) kv.setItem(bookKey(p.id), b);
          kv.removeItem(stashBook(user, p.id));
        }
      } catch {
        // nothing to bring back
      }
      kv.setItem(STATE, kv.getItem(stashState(user)) ?? "{}");
      kv.removeItem(stashIndex(user));
      kv.removeItem(stashState(user));
    }
  }
  kv.setItem(OWNER, user);
}

export interface SyncResult {
  /** Projects whose book here was replaced by the server's (an open one must be reloaded). */
  replaced: string[];
  /** Projects kept as a copy because two computers changed them. */
  copies: string[];
  /** Projects sent up. */
  sent: number;
}

/** Brings the server's projects into this browser: new ones, newer versions, deletions. */
async function pull(kv: KV, remote: Remote, out: SyncResult): Promise<SavedProject[]> {
  const server = await remote.list();
  const st = loadState(kv);
  const firstTime = Object.keys(st).length === 0;
  let ix = loadIndex(kv);
  const local = new Map(ix.list.map((p) => [p.id, p]));

  // A browser that never synced may hold only the empty starter project; it gives way to the account's projects.
  if (firstTime && server.some((s) => !s.deleted)) {
    for (const p of ix.list.filter((p) => p.name === "My project" && isEmpty(kv.getItem(bookKey(p.id))))) {
      ix = { ...ix, list: ix.list.filter((x) => x.id !== p.id) };
      kv.removeItem(bookKey(p.id));
      local.delete(p.id);
    }
  }

  for (const s of server) {
    const mine = st[s.id];
    const here = local.get(s.id);
    const editedHere = here ? hashOf(kv, here) !== mine?.hash : false;
    if (s.deleted) {
      if (here && mine && !editedHere) {
        ix = { ...ix, list: ix.list.filter((p) => p.id !== s.id) };
        kv.removeItem(bookKey(s.id));
        local.delete(s.id);
        delete st[s.id];
      } else if (here && mine) {
        // Changed here after it was deleted elsewhere: it is kept, and sent up again.
        st[s.id] = { version: s.version, hash: mine.hash };
      } else if (!here) delete st[s.id];
      continue;
    }
    if (!here) {
      if (mine) continue; // deleted here while offline: the delete is sent below
      const d = await remote.download(s.id);
      kv.setItem(bookKey(s.id), d.book);
      const info: ProjectInfo = { created: new Date(s.savedAt * 1000).toISOString(), updated: "", wells: s.wells, ...(s.info ?? {}), id: s.id, name: s.name };
      ix = { ...ix, list: [...ix.list, info] };
      local.set(s.id, info);
      st[s.id] = { version: s.version, hash: hashOf(kv, info) };
      continue;
    }
    if (mine && s.version <= mine.version) continue;
    if (mine && !editedHere) {
      ix = replaceWith(kv, ix, s, (await remote.download(s.id)).book);
      st[s.id] = { version: s.version, hash: hashOf(kv, ix.list.find((p) => p.id === s.id)!) };
      out.replaced.push(s.id);
      continue;
    }
    // Both changed (or this browser never agreed a version with the server): keep this browser's as a copy.
    ix = keepCopy(kv, ix, here, out);
    ix = replaceWith(kv, ix, s, (await remote.download(s.id)).book);
    st[s.id] = { version: s.version, hash: hashOf(kv, ix.list.find((p) => p.id === s.id)!) };
    out.replaced.push(s.id);
  }
  if (!ix.list.some((p) => p.id === ix.active) && ix.list.length) ix = { ...ix, active: ix.list[0]!.id };
  if (ix.list.length) saveIndex(kv, ix);
  saveState(kv, st);
  return server;
}

/** A book with no wells and no fields (or none saved yet). */
function isEmpty(raw: string | null): boolean {
  if (!raw) return true;
  try {
    const b = JSON.parse(raw) as { cases?: unknown[]; fields?: unknown[] };
    return !b.cases?.length && !b.fields?.length;
  } catch {
    return false;
  }
}

function replaceWith(kv: KV, ix: ProjectIndex, s: SavedProject, book: string): ProjectIndex {
  kv.setItem(bookKey(s.id), book);
  return { ...ix, list: ix.list.map((p) => (p.id === s.id ? { ...p, ...(s.info ?? {}), id: s.id, name: s.name, wells: s.wells } : p)) };
}

function keepCopy(kv: KV, ix: ProjectIndex, here: ProjectInfo, out: SyncResult): ProjectIndex {
  const id = projectId();
  const book = kv.getItem(bookKey(here.id));
  if (book !== null) kv.setItem(bookKey(id), book);
  out.copies.push(id);
  const stamp = new Date().toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return { ...ix, list: [...ix.list, { ...here, id, name: `${here.name} (this computer, ${stamp})` }] };
}

/** Sends up every project changed here, and the deletions made here. */
async function push(kv: KV, remote: Remote, out: SyncResult): Promise<void> {
  const copiesBefore = out.copies.length;
  const st = loadState(kv);
  let ix = loadIndex(kv);
  for (const p of ix.list) {
    const hash = hashOf(kv, p);
    if (hash === st[p.id]?.hash) continue;
    const book = kv.getItem(bookKey(p.id));
    if (book === null) continue; // a project not yet opened has nothing to send
    const body = { name: p.name, book, wells: p.wells, info: infoOf(p) };
    let base = st[p.id]?.version ?? 0;
    for (let tries = 0; ; tries++) {
      try {
        const saved = await remote.save(p.id, { ...body, baseVersion: base });
        st[p.id] = { version: saved.version, hash };
        out.sent++;
        break;
      } catch (e) {
        if (!(e instanceof SaveConflict) || tries > 1) throw e;
        if (!e.project || e.project.deleted) {
          // Deleted on the server (or never there): this browser's copy is saved over it.
          base = e.project?.version ?? 0;
          continue;
        }
        // Another computer saved first: theirs comes down, this browser's is kept as a copy (and sent next time).
        ix = keepCopy(kv, ix, p, out);
        ix = replaceWith(kv, ix, e.project, (await remote.download(p.id)).book);
        st[p.id] = { version: e.project.version, hash: hashOf(kv, ix.list.find((x) => x.id === p.id)!) };
        out.replaced.push(p.id);
        saveIndex(kv, ix);
        break;
      }
    }
    saveState(kv, st);
  }
  const ids = new Set(loadIndex(kv).list.map((p) => p.id));
  for (const id of Object.keys(st)) {
    if (ids.has(id)) continue;
    try {
      await remote.remove(id, st[id]!.version);
    } catch (e) {
      // Changed on another computer since: it is not deleted, and comes back at the next sync.
      if (!(e instanceof SaveConflict)) throw e;
    }
    delete st[id];
    saveState(kv, st);
  }
  // Copies made because of a clash are new projects: they go up too.
  if (out.copies.length > copiesBefore) await push(kv, remote, out);
}

/** A full sync: what the server has comes down, then what changed here goes up. */
export async function syncAll(kv: KV, remote: Remote): Promise<SyncResult> {
  const out: SyncResult = { replaced: [], copies: [], sent: 0 };
  await pull(kv, remote, out);
  await push(kv, remote, out);
  return out;
}

/** Only what changed here goes up (after each change). */
export async function syncUp(kv: KV, remote: Remote): Promise<SyncResult> {
  const out: SyncResult = { replaced: [], copies: [], sent: 0 };
  await push(kv, remote, out);
  return out;
}
