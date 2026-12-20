// Import layouts (PHDWin's saved import maps): a mapping kept by column header names, so the next file from the
// same source reads without asking. Also mapping by hand, without AI.

import { type Field, type Layout, type Mapping, parseCsv } from "./engine/parse.ts";
import type { ConfirmedMapping } from "./workbench.ts";

export interface ImportLayout {
  id: string;
  name: string;
  /** Field → the header text of its column (case and spaces ignored when matching). */
  headers: Partial<Record<Field, string>>;
  layout: Layout;
  /** Rows above the header in the files this came from (matching looks at the first 30 rows). */
  headerRow: number;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** A layout from a mapping the person confirmed (by column index) on a file's rows. */
export function layoutFrom(rows: string[][], m: ConfirmedMapping, name: string, id: string): ImportLayout {
  const head = rows[m.headerRow] ?? [];
  const headers: Partial<Record<Field, string>> = {};
  for (const [f, col] of Object.entries(m.mapping) as [Field, number][]) if (col != null && head[col] != null && head[col]!.trim()) headers[f] = head[col]!.trim();
  return { id, name, headers, layout: m.layout, headerRow: m.headerRow };
}

/** The first saved layout whose header names are all on one of the file's first rows, as a mapping for that file. */
export function matchLayout(text: string, layouts: ImportLayout[] | null | undefined): { layout: ImportLayout; confirmed: ConfirmedMapping } | null {
  if (!layouts?.length) return null;
  const rows = parseCsv(text).slice(0, 30);
  for (const l of layouts) {
    const want = Object.entries(l.headers) as [Field, string][];
    if (!want.length) continue;
    for (let r = 0; r < rows.length; r++) {
      const cells = rows[r]!.map(norm);
      const mapping: Mapping = {};
      let ok = true;
      for (const [f, h] of want) {
        const i = cells.indexOf(norm(h));
        if (i < 0) {
          ok = false;
          break;
        }
        mapping[f] = i;
      }
      if (ok) return { layout: l, confirmed: { mapping, layout: l.layout, headerRow: r } };
    }
  }
  return null;
}

/** The fields a person can map by hand, most used first. */
export const HAND_FIELDS: Field[] = ["api", "well", "lease", "operator", "month", "oil", "gas", "water", "ngl", "days", "county", "state", "wi", "nri", "category", "lat", "lon", "product", "volume"];

/** What a merge does with months a well already has. */
export type Overwrite = "months" | "keep" | "all";
export const OVERWRITE_LABEL: Record<Overwrite, string> = {
  months: "Replace the months in the file, keep the rest",
  keep: "Keep months already there, add only new ones",
  all: "Replace each well's whole history with the file's",
};
