// Runs cloudsync.ts against ais-api: every change in this browser goes up to the person's account a moment later,
// and their projects come down at sign-in and whenever the app comes back into view.
import { claim, type Remote, SaveConflict, type SavedProject, type SyncResult, syncAll, syncUp, unsaved } from "../cloudsync.ts";
import { type KV, onProjectsChanged } from "../projects.ts";
import { ApiError, call, me } from "./api.ts";
import type { Session } from "./auth.ts";

export type CloudState =
  | { kind: "saved"; at: number | null }
  | { kind: "saving" }
  | { kind: "offline"; message: string }
  | { kind: "error"; message: string };

const conflictOf = (e: unknown, data: SavedProject | null) => (e instanceof ApiError && e.status === 409 ? new SaveConflict(data) : e);

export function remoteFor(session: Session): Remote {
  const list = () => call<{ projects: SavedProject[] }>(session, "GET", "/v1/projects").then((r) => r.projects);
  const current = (id: string) => list().then((all) => all.find((p) => p.id === id) ?? null, () => null);
  return {
    list,
    async download(id) {
      const r = await call<{ project: SavedProject; url: string }>(session, "GET", `/v1/projects/${id}`);
      let got: Response;
      try {
        got = await fetch(r.url, { cache: "no-store" });
      } catch {
        throw new ApiError(0, "network", "Could not download a project. Check the connection.");
      }
      if (!got.ok) throw new ApiError(got.status, "download_failed", "A project could not be downloaded.");
      return { project: r.project, book: await got.text() };
    },
    async save(id, b) {
      const blob = new Blob([b.book], { type: "application/json" });
      const up = await call<{ url: string; key: string }>(session, "POST", `/v1/projects/${id}/upload`, {
        bytes: blob.size,
        baseVersion: b.baseVersion,
      }).catch(async (e) => {
        throw conflictOf(e, await current(id));
      });
      let put: Response;
      try {
        put = await fetch(up.url, { method: "PUT", body: blob });
      } catch {
        throw new ApiError(0, "network", "The save did not reach the server.");
      }
      if (!put.ok) throw new ApiError(put.status, "upload_failed", "The server refused the save.");
      const done = await call<{ project: SavedProject }>(session, "POST", `/v1/projects/${id}/commit`, {
        name: b.name,
        key: up.key,
        bytes: blob.size,
        baseVersion: b.baseVersion,
        wells: b.wells,
        info: b.info,
      }).catch(async (e) => {
        throw conflictOf(e, await current(id));
      });
      return done.project;
    },
    async remove(id, baseVersion) {
      await call(session, "DELETE", `/v1/projects/${id}`, { baseVersion }).catch(async (e) => {
        throw conflictOf(e, await current(id));
      });
    },
  };
}

/** How long after a change the save starts: changes made together go up as one save. */
const SETTLE_MS = 1500;
const RETRY_MS = [5_000, 15_000, 60_000];

export class Cloud {
  private state: CloudState = { kind: "saved", at: null };
  private watchers = new Set<(s: CloudState) => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> = Promise.resolve();
  private failures = 0;
  /** True while a sync writes projects into this browser: those writes are the server's, not changes to send. */
  private syncing = false;
  private stop: (() => void) | undefined;
  /** Told when projects here were replaced by the server's or copies were made (the open project may need reloading). */
  onReplaced: (r: SyncResult) => void = () => {};

  constructor(
    private readonly kv: KV,
    private readonly remote: Remote,
  ) {}

  get now(): CloudState {
    return this.state;
  }
  watch(f: (s: CloudState) => void): () => void {
    this.watchers.add(f);
    f(this.state);
    return () => this.watchers.delete(f);
  }
  private set(s: CloudState) {
    this.state = s;
    for (const f of this.watchers) f(s);
  }

  /** Signs this browser's projects to `user`, brings the account's projects down and sends up what is only here. */
  async start(user: string): Promise<void> {
    claim(this.kv, user);
    await this.run(true);
    this.stop?.();
    const offChange = onProjectsChanged(() => {
      if (!this.syncing) this.soon();
    });
    const onVisible = () => {
      if (document.visibilityState === "visible") void this.run(true);
    };
    const onLeave = (e: BeforeUnloadEvent) => {
      if (this.state.kind === "saved") return;
      if (!unsaved(this.kv).length) return;
      // The browser asks before closing while a change has not reached the server yet.
      e.preventDefault();
      e.returnValue = "";
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("beforeunload", onLeave);
    this.stop = () => {
      offChange();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("beforeunload", onLeave);
      clearTimeout(this.timer);
    };
  }

  /** Stops following changes (signing out). */
  close(): void {
    this.stop?.();
    this.stop = undefined;
  }

  /** Saves now (and pulls), for a "Save now" or retry button. */
  saveNow(): Promise<void> {
    return this.run(true);
  }

  private soon() {
    clearTimeout(this.timer);
    if (this.state.kind !== "saving") this.set({ kind: "saving" });
    this.timer = setTimeout(() => void this.run(false), SETTLE_MS);
  }

  private run(full: boolean): Promise<void> {
    // One sync at a time; a change during a save is picked up by the next.
    this.running = this.running.then(async () => {
      try {
        const pending = unsaved(this.kv).length > 0;
        if (pending) this.set({ kind: "saving" });
        this.syncing = true;
        const r = await (full ? syncAll(this.kv, this.remote) : syncUp(this.kv, this.remote)).finally(() => {
          this.syncing = false;
        });
        this.failures = 0;
        if (r.replaced.length || r.copies.length) this.onReplaced(r);
        if (unsaved(this.kv).length) this.soon();
        else this.set({ kind: "saved", at: r.sent || pending ? Date.now() : this.state.kind === "saved" ? this.state.at : null });
      } catch (e) {
        const offline = e instanceof ApiError && e.status === 0;
        const message = e instanceof Error ? e.message : String(e);
        this.set(offline ? { kind: "offline", message } : { kind: "error", message });
        clearTimeout(this.timer);
        const wait = RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)]!;
        this.timer = setTimeout(() => void this.run(true), wait);
      }
    });
    return this.running;
  }
}

/** The signed-in person's id, for claiming this browser's projects. */
export const whoAmI = (s: Session) => me(s).then((m) => m.userId);
