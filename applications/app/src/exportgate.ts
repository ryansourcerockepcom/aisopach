// Every way data leaves the app (a file, a printout, a picture on the clipboard) goes through here, so that all of
// them stop together once the account's licence has ended. The licence itself is judged by ais-api (GET /v1/me); this
// only remembers its last answer. Opening, editing and saving projects are not affected.
//
// Files are made in the browser, so this is the app declining to make them, not the server refusing a request.
import type { Me } from "./live/api.ts";

/** The answers that mean "had a licence, and it is over": ran past its last day, was cancelled, or was refunded. */
const ENDED = new Set(["licence_expired", "licence_ended"]);

export interface Gate {
  /** Why exports are stopped, in words for the person; null while they are allowed. */
  ended: string | null;
  /** The person just tried to export or print, so the notice is showing. */
  asked: boolean;
}

let gate: Gate = { ended: null, asked: false };
const listeners = new Set<() => void>();
function set(next: Gate) {
  if (next.ended === gate.ended && next.asked === gate.asked) return;
  gate = next;
  // Read by the print styles, which cover the browser's own Print command (Ctrl+P).
  if (typeof document !== "undefined") document.documentElement.toggleAttribute("data-licence-ended", !!gate.ended);
  for (const f of listeners) f();
}

export const gateNow = () => gate;
export function onGate(f: () => void) {
  listeners.add(f);
  return () => void listeners.delete(f);
}

/** Take the server's latest word on the licence. */
export function noteLicence(m: Pick<Me, "entitled" | "reason">) {
  const ended = !m.entitled && m.reason && ENDED.has(m.reason.code) ? m.reason.message : null;
  set({ ended, asked: !!ended && gate.asked });
}
/** Signed out: the next person's licence is their own. */
export const forgetLicence = () => set({ ended: null, asked: false });
export const closeNotice = () => set({ ...gate, asked: false });

/** May the app make a file or a printout now? When not, the person is told why. */
export function mayExport(): boolean {
  if (!gate.ended) return true;
  set({ ...gate, asked: true });
  return false;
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

/** Print the page as it stands. */
export function printPage() {
  if (mayExport()) window.print();
}
