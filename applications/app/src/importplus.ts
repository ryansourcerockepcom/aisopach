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

// ---------- text encoding and whole folders ----------

export type TextEncoding = "auto" | "utf-8" | "windows-1252" | "utf-16le";
export const ENCODING_LABEL: Record<TextEncoding, string> = {
  auto: "Find out (UTF-8, else Windows)",
  "utf-8": "UTF-8",
  "windows-1252": "Windows (ANSI, 1252)",
  "utf-16le": "Unicode (UTF-16)",
};

/** A text file's bytes as text. "auto" reads a byte-order mark, then UTF-8, and falls back to Windows-1252. */
export function decodeText(bytes: Uint8Array, enc: TextEncoding = "auto"): string {
  if (enc !== "auto") return new TextDecoder(enc).decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Files in a folder worth reading: no hidden files, Office lock files or system files. */
export function folderFiles<T extends { name: string }>(files: T[]): T[] {
  return files.filter((f) => !/^(\.|~\$)/.test(f.name) && !/^(thumbs\.db|desktop\.ini)$/i.test(f.name));
}
