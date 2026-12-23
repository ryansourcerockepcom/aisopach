// Every way data leaves the app (a file, a printout, a picture on the clipboard), and every file coming in, goes
// through here, so that all of them stop together once the account's licence has ended. The licence itself is judged by
// ais-api (GET /v1/me); this only remembers its last answer:
//   open    a licence, a running trial, or the admin;
//   grace   the licence ended: projects open, edit and save, but nothing comes in or goes out. 30 days to renew;
//   locked  the trial is over, or those 30 days are: only the account page opens (screens/LicenceNotice.tsx).
// Each module has its own licence, so the answer is the one for the module on screen (`inModule`).
//
// Files are made in the browser, so this is the app declining to make them, not the server refusing a request.
import { invited, type ModuleId, moduleStates, usable } from "./modules.ts";

export interface Gate {
  /** For the module in hand; "locked" only when every module is, "shut" when just this one is. */
  state: "open" | "grace" | "shut" | "locked";
  /** The module the words below are about; null while all is well. */
  module: ModuleId | null;
  /** Why, in words for the person; null while open. */
  why: string | null;
  /** In grace: the last day to renew (YYYY-MM-DD), when there is one. */
  until: string | null;
  /** The last day of a running free trial. */
  trialEnds: string | null;
  /** The notice on screen: at sign-in, or because the person just tried to import, export or print. */
  notice: "sign-in" | "stopped" | null;
}
type Standing = Parameters<typeof moduleStates>[0];

const OPEN: Gate = { state: "open", module: null, why: null, until: null, trialEnds: null, notice: null };
let gate = OPEN;
/** The server's last word, and the module on screen (null: none, on the modules and account pages). */
let last: Standing | null = null;
let here: ModuleId | null = "reserves";
let mine: ModuleId[] | null = null;
/** The sign-in notice shows once each time the app opens or someone signs in, not on every later answer. */
let reminded = false;
const listeners = new Set<() => void>();
function set(next: Gate) {
  if ((Object.keys(next) as (keyof Gate)[]).every((k) => next[k] === gate[k])) return;
  gate = next;
  // Read by the print styles, which cover the browser's own Print command (Ctrl+P).
  if (typeof document !== "undefined") document.documentElement.toggleAttribute("data-licence-ended", gate.state !== "open");
  for (const f of listeners) f();
}

export const gateNow = () => gate;
/** The modules the person can go into; null until the server has said (and in the demo, which has no server). */
export const modulesNow = () => mine;
export function onGate(f: () => void) {
  listeners.add(f);
  return () => void listeners.delete(f);
}

/** The gate for the module in hand. A licence that ended in any module is what the notice is about, unless this one's did. */
function settle(notice: Gate["notice"]) {
  if (!last) return set(OPEN);
  const all = moduleStates(last);
  const m = all.find((x) => x.id === here);
  const state: Gate["state"] =
    last.access?.state === "locked" && !usable(last).length ? "locked" : !m || invited(last, m) ? "open" : m.state === "locked" ? "shut" : m.state;
  const about = m && state !== "open" ? m : all.find((x) => x.state === "grace");
  const trial = all.find((x) => x.state === "open" && x.entitled && x.licence?.plan.id === "trial");
  set({
    state,
    module: about?.id ?? null,
    why: about ? (about.reason?.message ?? "Your licence has ended.") : null,
    until: about?.until ?? null,
    trialEnds: trial?.licence?.paid_through ?? null,
    notice: about && state !== "locked" ? notice : null,
  });
}

/** Take the server's latest word on the licences. */
export function noteLicence(m: Standing) {
  last = m;
  const now = usable(m);
  const changed = now.join() !== mine?.join();
  if (changed) mine = now;
  const ended = moduleStates(m).some((x) => x.state === "grace");
  const first = ended && !reminded;
  reminded = ended;
  const was = gate;
  settle(first ? "sign-in" : ended ? gate.notice : null);
  if (changed && gate === was) for (const f of listeners) f();
}
/** The module now on screen: its licence is the one that lets files in and out. */
export function inModule(id: ModuleId | null) {
  if (id === here) return;
  here = id;
  settle(gate.notice === "sign-in" ? "sign-in" : null);
}
/** Signed out: the next person's licence is their own, and signing in again shows the notice again. */
export function forgetLicence() {
  reminded = false;
  last = null;
  const had = mine;
  mine = null;
  const was = gate;
  set(OPEN);
  if (had && gate === was) for (const f of listeners) f();
}
export const closeNotice = () => set({ ...gate, notice: null });

/** May the app bring in a file, make one, or print now? When not, the person is told why. */
export function mayExport(): boolean {
  if (gate.state === "open") return true;
  set({ ...gate, notice: "stopped" });
  return false;
}

/** Whole days from today (UTC, as the server counts) to `day`; 0 on the day itself. */
export const daysTo = (day: string, now = Date.now()) =>
  Math.max(0, Math.round((Date.parse(`${day}T00:00:00Z`) - Math.floor(now / 86_400_000) * 86_400_000) / 86_400_000));

/** January 19, 2027 */
export const longDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" });

/** Stops files coming in anywhere in the app: opening a file picker, and dropping files on a page. */
export function guardImports(doc: Document) {
  const stop = (e: Event) => {
    if (mayExport()) return;
    e.preventDefault();
    e.stopPropagation();
  };
  // Clicking a label clicks its input too, so this catches the styled buttons around file inputs as well.
  const onClick = (e: Event) => {
    if (e.target instanceof HTMLInputElement && e.target.type === "file") stop(e);
  };
  const onDrop = (e: DragEvent) => {
    if (e.dataTransfer?.types.includes("Files")) stop(e);
  };
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("drop", onDrop, true);
  return () => {
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("drop", onDrop, true);
  };
}

/** Hand the browser a file to save. False when the licence has ended and nothing was saved. */
export function download(name: string, data: string | Uint8Array, mime: string): boolean {
  if (!mayExport()) return false;
  const blob = new Blob([data as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return true;
}

/** Shows a file kept in this browser in a tab that is already open. The caller has asked `mayExport` before opening it. */
export function showIn(tab: Window, file: Blob) {
  const url = URL.createObjectURL(file);
  tab.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Print the page as it stands. */
export function printPage() {
  if (mayExport()) window.print();
}
