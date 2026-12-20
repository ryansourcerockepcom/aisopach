// Transfer a project out and back in (PHDWin's Transfer Out / Transfer In): one zipped file holding the whole
// project, optionally locked with a password (AES-GCM, key from the password by PBKDF2-SHA256). Reading one in never
// overwrites: a name already in use gets _1, _2 and so on.

import { crc32, zip } from "./xlsx.ts";
import type { Book } from "./workbench.ts";

export const TRANSFER_KIND = "aisopach-forecast/project-transfer";
const ITER = 210_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

interface Meta {
  kind: typeof TRANSFER_KIND;
  version: 1;
  name: string;
  created: string;
  wells: number;
  locked: boolean;
  salt?: string;
  iv?: string;
  iterations?: number;
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function keyFrom(password: string, salt: Uint8Array, iterations: number) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function packProject(name: string, book: Book, password = "", created = new Date().toISOString()): Promise<Uint8Array> {
  const body = enc.encode(JSON.stringify(book));
  const meta: Meta = { kind: TRANSFER_KIND, version: 1, name, created, wells: book.cases.length, locked: !!password };
  if (!password) return zip([["transfer.json", enc.encode(JSON.stringify(meta, null, 1))], ["project.json", body]]);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFrom(password, salt, ITER);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, body as BufferSource));
  const m: Meta = { ...meta, salt: b64(salt), iv: b64(iv), iterations: ITER };
  return zip([["transfer.json", enc.encode(JSON.stringify(m, null, 1))], ["project.bin", sealed]]);
}

/** The entries of a zip written without compression (as packProject and the app's other zips are). */
export function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  while (o + 30 <= bytes.length && v.getUint32(o, true) === 0x04034b50) {
    const method = v.getUint16(o + 8, true);
    const crc = v.getUint32(o + 14, true);
    const size = v.getUint32(o + 18, true);
    const nlen = v.getUint16(o + 26, true);
    const xlen = v.getUint16(o + 28, true);
    const name = dec.decode(bytes.subarray(o + 30, o + 30 + nlen));
    const start = o + 30 + nlen + xlen;
    const data = bytes.subarray(start, start + size);
    if (method !== 0) throw new Error(`${name} is compressed; this file was not written by AIsopach.`);
    if (crc32(data) !== crc) throw new Error(`${name} is damaged (checksum).`);
    out.set(name, data);
    o = start + size;
  }
  return out;
}

export class NeedsPassword extends Error {}

export async function readTransferMeta(bytes: Uint8Array): Promise<Meta> {
  const files = unzip(bytes);
  const m = files.get("transfer.json");
  if (!m) throw new Error("This is not an AIsopach project transfer file.");
  const meta = JSON.parse(dec.decode(m)) as Meta;
  if (meta.kind !== TRANSFER_KIND) throw new Error("This is not an AIsopach project transfer file.");
  return meta;
}

export async function unpackProject(bytes: Uint8Array, password = ""): Promise<{ name: string; book: Book; meta: Meta }> {
  const files = unzip(bytes);
  const meta = await readTransferMeta(bytes);
  let body: Uint8Array;
  if (meta.locked) {
    if (!password) throw new NeedsPassword("This project is locked with a password.");
    const key = await keyFrom(password, unb64(meta.salt ?? ""), meta.iterations ?? ITER);
    try {
      body = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(meta.iv ?? "") as BufferSource }, key, files.get("project.bin")! as BufferSource));
    } catch {
      throw new NeedsPassword("That password does not open this project.");
    }
  } else {
    const p = files.get("project.json");
    if (!p) throw new Error("The project is missing from the file.");
    body = p;
  }
  const book = JSON.parse(dec.decode(body)) as Book;
  if (!Array.isArray(book.cases)) throw new Error("The project in the file has no wells list.");
  return { name: meta.name, book, meta };
}

/** A name not already used: the name itself, else name_1, name_2… */
export function uniqueName(used: string[], name: string): string {
  const taken = new Set(used.map((n) => n.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 1; ; i++) if (!taken.has(`${name}_${i}`.toLowerCase())) return `${name}_${i}`;
}
