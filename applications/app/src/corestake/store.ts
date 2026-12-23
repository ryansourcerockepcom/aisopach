// Company records in this browser (server.ts keeps them in the person's account as well). Each person's records are filed
// under their own id, so two people sharing a computer never see each other's.

import type { Ledgerbook } from "./model.ts";

export interface Kept {
  id: string;
  name: string;
  updated: string;
  /** The server's version this copy came from; 0: never saved there. */
  version: number;
  /** Changed here since then. */
  dirty: boolean;
  /** Someone else's company, worked on from their desk. Never kept in this browser. */
  owner?: string;
  desk?: string;
  edits?: boolean;
}
type Box = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const ROOT = "aisopach-forecast/corestake";
const listKey = (who: string) => `${ROOT}/${who || "local"}/list`;
const bookKey = (who: string, id: string) => `${ROOT}/${who || "local"}/book/${id}`;

export function kept(box: Box, who: string): Kept[] {
  try {
    const v = JSON.parse(box.getItem(listKey(who)) ?? "[]") as Kept[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
export function readBook(box: Box, who: string, id: string): Ledgerbook | null {
  try {
    const b = JSON.parse(box.getItem(bookKey(who, id)) ?? "null") as Ledgerbook | null;
    return b?.v === 1 && Array.isArray(b.entries) ? b : null;
  } catch {
    return null;
  }
}
/** False when the browser has no room left. */
export function keep(box: Box, who: string, b: Ledgerbook, how: { version: number; dirty: boolean }): boolean {
  try {
    box.setItem(bookKey(who, b.id), JSON.stringify(b));
    const row: Kept = { id: b.id, name: b.company.name, updated: b.updated, ...how };
    box.setItem(listKey(who), JSON.stringify([row, ...kept(box, who).filter((k) => k.id !== b.id)].sort((x, y) => y.updated.localeCompare(x.updated))));
    return true;
  } catch {
    return false;
  }
}
export function forget(box: Box, who: string, id: string) {
  box.removeItem(bookKey(who, id));
  box.setItem(listKey(who), JSON.stringify(kept(box, who).filter((k) => k.id !== id)));
}
