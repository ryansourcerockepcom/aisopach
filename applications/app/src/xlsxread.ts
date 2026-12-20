// Reading spreadsheets in the browser, with no dependencies: an Excel workbook (.xlsx, as Excel, LibreOffice, Numbers
// or Google Sheets save it, compressed or not) into its sheets as rows of text, and a .zip of CSV files into its
// files. Cells come back as the text a person sees typed, not the display format: a number is its full value, a
// boolean is TRUE or FALSE, a formula is its last calculated value. Dates stay Excel serial numbers; the reader of a
// date column turns them into months (parseMonth does).

import { crc32 } from "./xlsx.ts";

const dec = new TextDecoder();

/** Bytes inflated from raw deflate (zip method 8), with the platform's own decompressor. */
async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Every file in a zip, by its path inside. Reads the central directory, so data descriptors and compression are fine. */
export async function readZip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let o = bytes.length - 22; o >= Math.max(0, bytes.length - 22 - 65_535); o--) {
    if (v.getUint32(o, true) === 0x06054b50) {
      eocd = o;
      break;
    }
  }
  if (eocd < 0) throw new Error("This is not a zip file (or it is cut short).");
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || v.getUint32(p, true) !== 0x02014b50) throw new Error("The zip file's directory is damaged.");
    const method = v.getUint16(p + 10, true);
    const crc = v.getUint32(p + 16, true);
    const csize = v.getUint32(p + 20, true);
    const nlen = v.getUint16(p + 28, true);
    const xlen = v.getUint16(p + 30, true);
    const clen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith("/")) continue;
    if (v.getUint32(local, true) !== 0x04034b50) throw new Error(`${name} in the zip file is damaged.`);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === 0) data = raw;
    else if (method === 8) data = await inflateRaw(raw);
    else throw new Error(`${name} is packed in a way this reader does not know (method ${method}).`);
    if (crc32(data) !== crc) throw new Error(`${name} in the zip file is damaged (checksum).`);
    out.set(name, data);
  }
  return out;
}

const unesc = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&";
    if (k === "lt") return "<";
    if (k === "gt") return ">";
    if (k === "quot") return '"';
    if (k === "apos") return "'";
    return String.fromCodePoint(k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
  });

/** The text of every <t> in a run of XML (rich text has several), without phonetic runs. */
const textOf = (xml: string) =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map((m) => unesc(m[1] ?? "")).join("");

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? null;

/** A cell reference's column, 0-based: "C7" → 2. */
export function colIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/i)?.[0]?.toUpperCase() ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export interface SheetText {
  name: string;
  rows: string[][];
}

const resolve = (base: string, target: string) => {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
};

/** The sheets of an .xlsx workbook, in the workbook's order. */
export async function readXlsx(bytes: Uint8Array): Promise<SheetText[]> {
  const files = await readZip(bytes);
  const text = (p: string) => {
    const f = files.get(p);
    return f ? dec.decode(f) : null;
  };
  const wb = text("xl/workbook.xml");
  if (!wb) throw new Error("This zip file is not an Excel workbook (no xl/workbook.xml).");
  const rels = new Map<string, string>();
  for (const m of (text("xl/_rels/workbook.xml.rels") ?? "").matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    const target = attr(m[0], "Target");
    if (id && target) rels.set(id, resolve("xl/workbook.xml", target));
  }
  const shared: string[] = [];
  const sst = text("xl/sharedStrings.xml");
  if (sst) for (const m of sst.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(textOf(m[1] ?? ""));
  const out: SheetText[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unesc(attr(m[0], "name") ?? "");
    const rid = attr(m[0], "r:id") ?? attr(m[0], "[a-zA-Z0-9]+:id");
    const path = rid ? rels.get(rid) : null;
    const xml = path ? text(path) : null;
    if (!xml) continue;
    out.push({ name, rows: sheetRows(xml, shared) });
  }
  return out;
}

function sheetRows(xml: string, shared: string[]): string[][] {
  const rows: string[][] = [];
  let next = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const rAttr = attr(rm[1] ?? rm[3] ?? "", "r");
    const at = rAttr ? Number(rAttr) - 1 : next;
    next = at + 1;
    const cells: string[] = [];
    let col = 0;
    for (const cm of (rm[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = cm[1] ?? "";
      const body = cm[2] ?? "";
      const ref = attr(a, "r");
      const ci = ref ? colIndex(ref) : col;
      col = ci + 1;
      const t = attr(a, "t") ?? "n";
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let s = "";
      if (t === "s") s = shared[Number(v)] ?? "";
      else if (t === "inlineStr") s = textOf(body.match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? "");
      else if (t === "b") s = v === "1" ? "TRUE" : v === "0" ? "FALSE" : "";
      else if (t === "e") s = "";
      else s = v != null ? unesc(v) : "";
      while (cells.length < ci) cells.push("");
      cells[ci] = s;
    }
    while (rows.length < at) rows.push([]);
    rows[at] = cells;
  }
  return rows;
}

/** Whether these bytes start like a zip (an .xlsx is one). */
export const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b;
