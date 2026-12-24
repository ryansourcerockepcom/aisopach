// The filed corporate records, to take away: the list as a workbook, and every file in one zip with that list inside.

import { zip } from "../xlsx.ts";
import type { Doc, Ledgerbook } from "./model.ts";
import { tablesXlsx } from "./output.ts";
import type { Table } from "./reports.ts";
import { FILED } from "./resolutions.ts";

/** More than this at once is more than a browser tab can be trusted to hold. */
export const ZIP_MAX = 500_000_000;
export const bytesOf = (docs: Doc[]) => docs.reduce((a, d) => a + (d.versions[0]?.size ?? 0), 0);
const typeOf = (d: Doc) => d.folder.slice(FILED.length);
/** A name any computer can keep: no characters Windows refuses, and not too long to unpack. */
const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90).replace(/[. ]+$/, "") || "Record";

/** Where each file goes in the zip: a folder a type, named by date. No two are the same. */
export function pathsFor(docs: Doc[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const d of docs) {
    const ext = /\.[A-Za-z0-9]{1,8}$/.exec(d.versions[0]?.file ?? "")?.[0].toLowerCase() ?? "";
    const stem = `${safe(typeOf(d))}/${safe(`${d.date} ${d.name}`)}`;
    let path = stem + ext;
    for (let n = 2; used.has(path.toLowerCase()); n++) path = `${stem} (${n})${ext}`;
    used.add(path.toLowerCase());
    out.set(d.id, path);
  }
  return out;
}
/** The list, in the order given. With `inZip`, where each file is in the download, or that it could not be fetched. */
export function filedTable(book: Ledgerbook, docs: Doc[], on: string, inZip?: { paths: Map<string, string>; missing: Set<string> }): Table {
  return {
    title: "Filed records",
    sub: `${book.company.name}, as of ${on}: ${docs.length} record${docs.length === 1 ? "" : "s"}`,
    cols: [{ head: "Date", kind: "date" }, { head: "Number", kind: "text" }, { head: "Record", kind: "long" }, { head: "Type", kind: "text" }, { head: "Signed by", kind: "long" }, { head: "File", kind: "long" }],
    rows: docs.map((d) => {
      const r = book.resolutions?.find((x) => x.docId === d.id);
      return [d.date, r?.no ?? "", r?.title ?? d.name, typeOf(d), r ? r.signers.filter((s) => s.signed).map((s) => s.name).join(", ") : d.note, !inZip ? (d.versions[0]?.file ?? "") : inZip.missing.has(d.id) ? "Could not be fetched" : inZip.paths.get(d.id)!];
    }),
    notes: [],
  };
}
export const filedXlsx = (book: Ledgerbook, docs: Doc[], on: string) => tablesXlsx([filedTable(book, docs, on)]);

/** Every file and the list, in one zip. A file that cannot be fetched is left out, and named so the person knows. */
export async function filedZip(book: Ledgerbook, docs: Doc[], on: string, get: (id: string) => Promise<Uint8Array>, step?: (done: number) => void): Promise<{ data: Uint8Array | null; missing: Doc[] }> {
  const paths = pathsFor(docs);
  const files: [string, Uint8Array][] = [];
  const missing: Doc[] = [];
  for (const [i, d] of docs.entries()) {
    try {
      files.push([paths.get(d.id)!, await get(d.versions[0]!.id)]);
    } catch {
      missing.push(d);
    }
    step?.(i + 1);
  }
  if (!files.length) return { data: null, missing };
  const list = tablesXlsx([filedTable(book, docs, on, { paths, missing: new Set(missing.map((d) => d.id)) })]);
  return { data: zip([["Filed records.xlsx", list], ...files]), missing };
}
