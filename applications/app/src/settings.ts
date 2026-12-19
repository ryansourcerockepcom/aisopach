// Project settings checked off section by section: each tick records who checked it and what the section held,
// so an edit afterwards shows the section needs checking again.
import type { Book, Settings } from "./workbench.ts";

/** What each settings section holds, so a check can tell when it has changed since. */
export const SECTIONS: [string, string, (s: Settings, b: Book) => unknown][] = [
  ["project", "Standard and jurisdiction", (s, b) => [s.mode, s.ni51, s.jurisdiction, b.job]],
  ["evaluation", "Effective date and prices", (s) => [s.asOf, s.wti, s.hh, s.secPrices, s.costEscPct, s.deckId, ...(s.capexEscPct != null || s.escStart ? [s.capexEscPct ?? null, s.escStart ?? null] : []), ...(s.econLimit ? [s.econLimit] : [])]],
  ["units", "Units and currency", (s) => s.display],
  ["market", "Market and taxes", (s) => s.market],
];
export const sigOf = (k: string, b: Book) => JSON.stringify(SECTIONS.find(([x]) => x === k)?.[2](b.settings, b) ?? null);
/** "checked", "changed" (checked, then edited) or "open". */
export function sectionState(b: Book, k: string): "checked" | "changed" | "open" {
  const c = b.settings.checked?.[k];
  return !c ? "open" : c.sig === sigOf(k, b) ? "checked" : "changed";
}

