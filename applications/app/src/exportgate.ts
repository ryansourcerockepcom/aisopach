// Every way data leaves the app (a file, a printout, a picture on the clipboard), and every file coming in, goes
// through here, so that all of them stop together once the account's licence has ended. The licence itself is judged by
// ais-api (GET /v1/me); this only remembers its last answer:
//   open    a licence, a running trial, or the admin;
//   grace   the licence ended: projects open, edit and save, but nothing comes in or goes out. 30 days to renew;
//   locked  the trial is over, or those 30 days are: only the account page opens (screens/LicenceNotice.tsx).
//
// Files are made in the browser, so this is the app declining to make them, not the server refusing a request.
import type { Me } from "./live/api.ts";

export interface Gate {
  state: "open" | "grace" | "locked";
  /** Why, in words for the person; null while open. */
  why: string | null;
  /** In grace: the last day to renew (YYYY-MM-DD), when there is one. */
  until: string | null;
  /** The last day of a running free trial. */
  trialEnds: string | null;
  /** The notice on screen: at sign-in, or because the person just tried to import, export or print. */
  notice: "sign-in" | "stopped" | null;
}

const OPEN: Gate = { state: "open", why: null, until: null, trialEnds: null, notice: null };
let gate = OPEN;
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
export function onGate(f: () => void) {
  listeners.add(f);
  return () => void listeners.delete(f);
}

/** Take the server's latest word on the licence. */
export function noteLicence(m: Pick<Me, "entitled" | "reason" | "licence" | "access">) {
  const state = m.access?.state ?? "open";
  if (state === "open") {
    reminded = false;
    const trialEnds = m.entitled && m.licence?.plan.id === "trial" ? m.licence.paid_through : null;
    return set({ ...OPEN, trialEnds });
  }
  const notice = state === "grace" ? (reminded ? gate.notice : "sign-in") : null;
  reminded = true;
  set({ state, why: m.reason?.message ?? "Your licence has ended.", until: m.access?.until ?? null, trialEnds: null, notice });
}
/** Signed out: the next person's licence is their own, and signing in again shows the notice again. */
export function forgetLicence() {
  reminded = false;
  set(OPEN);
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
