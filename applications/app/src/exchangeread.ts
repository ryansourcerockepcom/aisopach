// Reading an AIsopach project workbook (exchange.ts) into a new project: an .xlsx, CSV files picked together, or a
// .zip of CSV files. Every cell is checked against its column's type, every row against the well it names, and every
// name a row refers to (a price deck, an area, a tax model, a version) against the lists it must be in. Nothing is
// brought in when there is an error; each problem comes back with its sheet, line and column, and the defaults the
// import filled in come back as notes.

import { DAYS_PER_MONTH, type ArpsParams, type CostStep, type MarketStep, type PriceStep, type Segment, type SegmentedStream, type SeveranceRates, type TaxScale, type Trend } from "./engine/engine.ts";
import { parseMonth } from "./engine/parse.ts";
import { STATE_SEVERANCE } from "./engine/severance.ts";
import { decodeText } from "./importplus.ts";
import { ECON_SECTION, SECTION_FIELDS, SECTIONS, type Section, sectionOf, type Versions } from "./qualifiers.ts";
import {
  colsOf,
  type Col,
  FORMAT_NAME,
  FORMAT_VERSION,
  fromPct,
  INCOME_TAX_TERMS,
  type Kind,
  LIMIT_TERMS,
  MARKET_TERMS,
  PROJECT_KEYS,
  PROJECT_TERMS,
  setPath,
  type SheetSpec,
  SHEETS,
  sectionOfPath,
  STREAM_TERMS,
  type Term,
  WELL_COLS,
  WELL_TERMS,
} from "./exchange.ts";
import type { PriceDeck } from "./decks.ts";
import type { WellProject } from "./wellprojects.ts";
import type { CanadaWell } from "./canada.ts";
import type { DailyProd, GraphNotes, Memo, ProdTest } from "./casedata.ts";
import { type DevProject, LINK_KINDS, type LinkKind, type ParentLink, type ProspectLink, type RiskNode } from "./prospects.ts";
import type { Scenario } from "./scenarios.ts";
import type { DrillSchedule } from "./schedule.ts";
import type { UnitSpec, UnitType } from "./units.ts";
import type { Zone } from "./zones.ts";
import { isZip, readXlsx, readZip } from "./xlsxread.ts";
import { type Book, defaultSettings, type Field, type Investment, type Lease, type MarketArea, type Reversion, type SavedTypeCurve, type Settings, type TaxModel, type WellCase, type WellEcon, withDefaults } from "./workbench.ts";
import type { InvestCat } from "./prefs.ts";

export interface Problem {
  sheet: string;
  /** The line in the sheet or file, counted from 1 as Excel and text editors count; null for the whole sheet. */
  line: number | null;
  col?: string;
  msg: string;
}
export interface RawTable {
  /** The file (and sheet) it came from, for messages. */
  source: string;
  /** The sheet's name, or the CSV file's name. */
  name: string;
  rows: string[][];
}
export interface ReadResult {
  book: Book | null;
  name: string;
  errors: Problem[];
  warnings: Problem[];
  /** What the import filled in or assumed, in a sentence each. */
  notes: string[];
  counts: Record<string, number>;
}

// ---------- files to tables ----------

/** Rows of a CSV text, blank lines kept so line numbers match the file. */
export function csvRows(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, "");
  const first = t.split(/\r?\n/)[0] ?? "";
  const d = first.split("\t").length > 2 ? "\t" : first.split(";").length > 2 && first.split(",").length < 2 ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"') {
        if (t[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') q = true;
    else if (ch === d) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && t[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** The tables in the files a person picked: an .xlsx's sheets, CSV files, or the CSV files in a .zip. */
export async function readWorkbookFiles(files: { name: string; bytes: Uint8Array }[]): Promise<RawTable[]> {
  const out: RawTable[] = [];
  for (const f of files) {
    const b = f.bytes;
    if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0)
      throw new Error(`${f.name} is an old-style Excel file (.xls). Save it as .xlsx (Excel Workbook) or CSV and pick it again.`);
    if (isZip(b)) {
      const entries = await readZip(b);
      if (entries.has("xl/workbook.xml")) {
        for (const s of await readXlsx(b)) out.push({ source: `${f.name} · ${s.name}`, name: s.name, rows: s.rows });
        continue;
      }
      for (const [path, data] of entries) {
        if (path.startsWith("__MACOSX/") || !/\.(csv|txt|tsv)$/i.test(path)) continue;
        out.push({ source: `${f.name} · ${baseName(path)}`, name: baseName(path).replace(/\.[^.]+$/, ""), rows: csvRows(decodeText(data)) });
      }
      continue;
    }
    out.push({ source: f.name, name: baseName(f.name).replace(/\.[^.]+$/, ""), rows: csvRows(decodeText(b)) });
  }
  return out;
}

// ---------- cells ----------

const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
export const normHeader = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[\s\-/]+/g, "_")
    .replace(/[^a-z0-9_$%]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
const HEADER_ALIAS: Record<string, string> = { uwi: "api", api_number: "api", api_no: "api", api14: "api", well: "well_name", name: "well_name", wellname: "well_name", id: "well_id" };
const SKIP_SHEETS = new Set(["readme", "disclaimer", "columns", "notes"]);

/** The sheet spec a table is for: its exact name, else the longest sheet name it ends with ("2026 - wells.csv" → Wells),
 * else the longest it contains. */
export function specFor(name: string): SheetSpec | null {
  const n = normName(name);
  const longest = (ok: (k: string) => boolean) => {
    let best: SheetSpec | null = null;
    for (const s of SHEETS) if (ok(normName(s.name)) && (!best || normName(s.name).length > normName(best.name).length)) best = s;
    return best;
  };
  return longest((k) => k === n) ?? longest((k) => n.endsWith(k)) ?? longest((k) => n.includes(k));
}

type Val = string | number | boolean | string[] | number[];
type Parsed = { v?: Val; err?: string };

/** A number as people type it: 1,234.5 · $1,234 · (500) · 12% · 1.2e3. */
export function readNumber(s: string): number | null {
  let t = s.trim().replace(/[,$\s]/g, "").replace(/%$/, "");
  let neg = false;
  if (/^\(.*\)$/.test(t)) {
    neg = true;
    t = t.slice(1, -1);
  }
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

const TRUE = new Set(["yes", "y", "true", "t", "1", "x", "on"]);
const FALSE = new Set(["no", "n", "false", "f", "0", "off"]);

export function parseCell(kind: Kind, raw: string, col: Pick<Col, "opts" | "aliases"> = {}): Parsed {
  const s = raw.trim();
  if (s === "") return {};
  switch (kind) {
    case "text":
      return { v: s };
    case "num":
    case "int":
    case "dec":
    case "pct": {
      const n = readNumber(s);
      if (n == null) return { err: `"${s}" is not a number` };
      if (kind === "int" && !Number.isInteger(n)) return { err: `"${s}" is not a whole number` };
      if (kind === "dec") {
        if (s.endsWith("%")) return { v: fromPct(n) };
        if (n < 0 || n > 1) return { err: `${s} is not a decimal from 0 to 1 (write 0.375 for 37.5%)` };
      }
      return { v: kind === "pct" ? fromPct(n) : n };
    }
    case "month": {
      const m = parseMonth(s);
      return m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? { v: m } : { err: `"${s}" is not a month (YYYY-MM)` };
    }
    case "date": {
      const n = readNumber(s);
      if (n != null && n > 20000 && n < 80000) return { v: new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000).toISOString().slice(0, 10) };
      const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/) ?? null;
      if (m) return { v: `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}` };
      const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (us) return { v: `${us[3]}-${us[1]!.padStart(2, "0")}-${us[2]!.padStart(2, "0")}` };
      return { err: `"${s}" is not a date (YYYY-MM-DD)` };
    }
    case "period": {
      const n = readNumber(s);
      if (n != null && Number.isInteger(n) && n >= 1900 && n <= 2300) return { v: String(n) };
      const m = parseMonth(s);
      return m ? { v: m } : { err: `"${s}" is not a year (2027) or a month (2027-03)` };
    }
    case "bool": {
      const k = s.toLowerCase();
      if (TRUE.has(k)) return { v: true };
      if (FALSE.has(k)) return { v: false };
      return { err: `"${s}" is not yes or no` };
    }
    case "enum": {
      const k = s.toLowerCase();
      const hit = col.opts?.find((o) => o.toLowerCase() === k) ?? col.aliases?.[k] ?? col.opts?.find((o) => o.toLowerCase() === k.replace(/\s+/g, "_"));
      return hit ? { v: hit } : { err: `"${s}" is not one of ${col.opts?.join(", ")}` };
    }
    case "list":
    case "plist": {
      const parts = s.split(/[;|]/).map((x) => x.trim()).filter(Boolean);
      const ns = parts.map(readNumber);
      const bad = parts.find((_, i) => ns[i] == null);
      if (bad != null) return { err: `"${bad}" in the list is not a number` };
      return { v: (ns as number[]).map((n) => (kind === "plist" ? fromPct(n) : n)) };
    }
    case "names":
      return { v: s.split(/[;|]/).map((x) => x.trim()).filter(Boolean) };
  }
}

// ---------- tables to typed rows ----------

interface Row {
  line: number;
  v: Record<string, Val>;
  sheet: string;
  /** Columns whose cell could not be read (already reported, so not "required" again). */
  bad: Set<string>;
}

function typedRows(t: RawTable, spec: SheetSpec, errors: Problem[], warnings: Problem[]): Row[] {
  const cols = colsOf(spec);
  const anchors = spec.perWell ? ["well_id", "api", "well_name"] : [cols.find((c) => c.req)?.h ?? cols[0]!.h];
  const headerAt = t.rows.slice(0, 40).findIndex((r) => r.some((x) => anchors.includes(HEADER_ALIAS[normHeader(x)] ?? normHeader(x))));
  if (headerAt < 0) {
    if (t.rows.some((r) => r.some((x) => x.trim()))) errors.push({ sheet: t.source, line: null, msg: `No header row found: it needs ${anchors.length > 1 ? `one of ${anchors.join(", ")}` : anchors[0]} as a column header.` });
    return [];
  }
  const head = t.rows[headerAt]!.map((x) => {
    const h = normHeader(x);
    return HEADER_ALIAS[h] && !cols.some((c) => c.h === h) ? HEADER_ALIAS[h]! : h;
  });
  const byName = new Map(cols.map((c) => [c.h, c]));
  const at = new Map<string, number>();
  const unknown: string[] = [];
  head.forEach((h, i) => {
    if (!h) return;
    if (!byName.has(h)) unknown.push(t.rows[headerAt]![i]!.trim());
    else if (at.has(h)) errors.push({ sheet: t.source, line: headerAt + 1, col: h, msg: `The column ${h} is there twice.` });
    else at.set(h, i);
  });
  if (unknown.length) warnings.push({ sheet: t.source, line: headerAt + 1, msg: `Columns skipped (not in the layout): ${unknown.join(", ")}.` });
  for (const c of cols) if (c.req && !at.has(c.h)) errors.push({ sheet: t.source, line: headerAt + 1, col: c.h, msg: `The required column ${c.h} is missing.` });
  const rows: Row[] = [];
  for (let r = headerAt + 1; r < t.rows.length; r++) {
    const cells = t.rows[r]!;
    if (!cells.some((x) => x.trim())) continue;
    const v: Record<string, Val> = {};
    const bad = new Set<string>();
    for (const [h, i] of at) {
      const col = byName.get(h)!;
      const p = parseCell(col.kind, cells[i] ?? "", col);
      if (p.err) {
        errors.push({ sheet: t.source, line: r + 1, col: h, msg: p.err });
        bad.add(h);
      } else if (p.v !== undefined) v[h] = p.v;
    }
    for (const c of cols) if (c.req && at.has(c.h) && v[c.h] === undefined && !bad.has(c.h)) errors.push({ sheet: t.source, line: r + 1, col: c.h, msg: `${c.h} is required.` });
    rows.push({ line: r + 1, v, sheet: t.source, bad });
  }
  return rows;
}

// ---------- the reader ----------

const digits = (s: string) => s.replace(/\D/g, "");
const num = (x: Val | undefined) => (typeof x === "number" ? x : undefined);
const str = (x: Val | undefined) => (typeof x === "string" ? x : undefined);

/** Nominal decline a year from what the file gives (a percent, in the file's decline type). */
export function nominalDecline(pct: number, type: string, b: number | undefined, form: string | undefined): { v?: number; err?: string } {
  if (type === "nominal") return { v: fromPct(pct) };
  const de = pct / 100;
  if (!(de >= 0 && de < 1)) return { err: `an effective decline must be from 0 to under 100 percent (got ${pct})` };
  if (type === "tangent") return { v: -Math.log(1 - de) };
  const bb = form === "exponential" ? 0 : form === "harmonic" ? 1 : b;
  if (bb == null) return { err: "a secant effective decline needs b (or form) on the row to convert" };
  return { v: bb > 1e-9 ? ((1 - de) ** -bb - 1) / bb : -Math.log(1 - de) };
}
/** A terminal decline as nominal: effective declines convert as exponential. */
export function nominalDmin(pct: number, type: string): { v?: number; err?: string } {
  if (type === "nominal") return { v: fromPct(pct) };
  const de = pct / 100;
  if (!(de >= 0 && de < 1)) return { err: `an effective decline must be from 0 to under 100 percent (got ${pct})` };
  return { v: -Math.log(1 - de) };
}

const AMOUNT_FACTOR: Record<string, number> = { $: 1, $K: 1_000, $MM: 1_000_000 };

/** Read the tables into a new project. `fileName` is kept on each well as where it came from. */
export function readProjectWorkbook(tables: RawTable[], fileName = "project workbook"): ReadResult {
  const errors: Problem[] = [];
  const warnings: Problem[] = [];
  const notes: string[] = [];
  const counts: Record<string, number> = {};
  const fail = (sheet: string, line: number | null, msg: string, col?: string) => errors.push({ sheet, line, msg, ...(col ? { col } : {}) });
  const warn = (sheet: string, line: number | null, msg: string, col?: string) => warnings.push({ sheet, line, msg, ...(col ? { col } : {}) });

  // Tables to sheets.
  const bySheet = new Map<string, Row[]>();
  for (const t of tables) {
    if (SKIP_SHEETS.has(normName(t.name))) continue;
    const spec = specFor(t.name);
    if (!spec) {
      if (t.rows.some((r) => r.some((x) => x.trim()))) warn(t.source, null, `Skipped: "${t.name}" is not a sheet of the ${FORMAT_NAME} (see Read me for the sheet names).`);
      continue;
    }
    bySheet.set(spec.name, [...(bySheet.get(spec.name) ?? []), ...typedRows(t, spec, errors, warnings)]);
  }
  const rowsOf = (name: string) => bySheet.get(name) ?? [];
  if (!bySheet.has("Wells")) fail("Wells", null, "There is no Wells sheet (or wells.csv): the project needs its wells.");

  // ----- Project -----
  let name = "";
  const kv = new Map<string, { term: Term; v: Val; line: number; sheet: string }>();
  for (const r of rowsOf("Project")) {
    const key = normHeader(str(r.v.key) ?? "");
    const term = PROJECT_TERMS.find((t) => t.term === key);
    if (!term) {
      warn(r.sheet, r.line, `Skipped: "${r.v.key}" is not a Project key.`, "key");
      continue;
    }
    if (kv.has(term.term)) {
      fail(r.sheet, r.line, `${term.term} is given twice.`, "key");
      continue;
    }
    const raw = r.v.value;
    if (raw === undefined) continue;
    const p = parseCell(term.kind, String(raw), term);
    if (p.err) fail(r.sheet, r.line, `${term.term}: ${p.err}`, "value");
    else if (p.v !== undefined) kv.set(term.term, { term, v: p.v, line: r.line, sheet: r.sheet });
  }
  const fv = kv.get("format_version")?.v;
  if (typeof fv === "number" && fv > FORMAT_VERSION) warn("Project", kv.get("format_version")!.line, `This workbook is format version ${fv}; this app reads version ${FORMAT_VERSION}. Newer columns are skipped.`);
  name = (str(kv.get("project_name")?.v) ?? "").trim() || fileName.replace(/\.[^.]+$/, "");
  const asOf = str(kv.get("effective_month")?.v);
  if (!asOf) fail("Project", null, "effective_month is required (the month the evaluation is as of, YYYY-MM).", "effective_month");
  const settings: Settings = defaultSettings(asOf ?? "2000-01");
  const bookExtra: Record<string, unknown> = {};
  for (const t of PROJECT_KEYS.slice(3)) {
    const e = kv.get(t.term);
    if (!e || !t.key) continue;
    if (t.key.startsWith("@")) setPath(bookExtra, t.key.slice(1), e.v);
    else setPath(settings as unknown as Record<string, unknown>, t.key, e.v);
  }
  const defaulted: string[] = [];
  for (const t of MARKET_TERMS) {
    const e = kv.get(t.term);
    if (e) (settings.market as unknown as Record<string, unknown>)[t.key] = e.v;
    else if ((settings.market as unknown as Record<string, unknown>)[t.key] != null) defaulted.push(t.term);
  }
  if (bySheet.has("Project") && defaulted.length)
    notes.push(`The project's market terms not in the workbook take the app's defaults: ${defaulted.map((k) => `${k} ${shown(MARKET_TERMS.find((t) => t.term === k)!, (settings.market as unknown as Record<string, unknown>)[MARKET_TERMS.find((t) => t.term === k)!.key])}`).join(", ")}.`);
  for (const [terms, target] of [
    [LIMIT_TERMS, "econLimit"],
    [STREAM_TERMS, "streams"],
  ] as const) {
    const got = terms.filter((t) => kv.has(t.term));
    if (got.length) (settings as unknown as Record<string, unknown>)[target] = Object.fromEntries(got.map((t) => [t.key, kv.get(t.term)!.v]));
  }
  if (!kv.has("oil_price") && !kv.has("price_deck") && bySheet.has("Project")) notes.push(`No oil_price or price_deck: flat prices of $${settings.wti}/bbl and $${settings.hh}/MMBtu are used.`);

  // ----- project-wide lists -----
  const decks: PriceDeck[] = [];
  for (const r of rowsOf("Price decks")) {
    const id = str(r.v.deck_id)!;
    if (!id) continue;
    if (decks.some((d) => d.id === id)) fail(r.sheet, r.line, `The deck ${id} is listed twice.`, "deck_id");
    decks.push({
      id,
      name: str(r.v.deck_name) ?? id,
      created: new Date().toISOString(),
      points: [],
      oilEscPct: num(r.v.oil_escalation_pct) ?? 0,
      gasEscPct: num(r.v.gas_escalation_pct) ?? 0,
      capWti: num(r.v.oil_cap) ?? null,
      capHh: num(r.v.gas_cap) ?? null,
      ...(str(r.v.notes) ? { notes: str(r.v.notes) } : {}),
    });
  }
  const findBy = <T extends { id: string; name: string }>(xs: T[], key: string) => xs.find((x) => x.id === key) ?? xs.find((x) => x.name.toLowerCase() === key.toLowerCase());
  for (const r of rowsOf("Prices")) {
    const key = str(r.v.deck_id);
    if (!key) continue;
    let d = findBy(decks, key);
    if (!d) {
      // A deck with prices and no Price decks row: made with no escalation.
      d = { id: key, name: key, created: new Date().toISOString(), points: [], oilEscPct: 0, gasEscPct: 0, capWti: null, capHh: null };
      decks.push(d);
      notes.push(`The deck ${key} has prices but no Price decks row: it has no escalation after its last price.`);
    }
    const period = str(r.v.period)!;
    if (d.points.some((p) => p.period === period)) fail(r.sheet, r.line, `${d.id} has ${period} twice.`, "period");
    else if (num(r.v.oil) != null && num(r.v.gas) != null) d.points.push({ period, wti: num(r.v.oil)!, hh: num(r.v.gas)! });
  }
  for (const d of decks) if (!d.points.length) fail("Price decks", null, `The deck ${d.id} has no prices on Prices.`);
  if (decks.length) settings.priceDecks = decks;
  if (settings.deckId) {
    const d = findBy(decks, settings.deckId);
    if (!d) fail("Project", kv.get("price_deck")?.line ?? null, `price_deck "${settings.deckId}" is not on Price decks.`, "price_deck");
    else settings.deckId = d.id;
  }

  const areas: MarketArea[] = [];
  for (const r of rowsOf("Differential areas")) {
    const id = str(r.v.area_id)!;
    if (!id) continue;
    if (areas.some((a) => a.id === id)) fail(r.sheet, r.line, `The area ${id} is listed twice.`, "area_id");
    const match: MarketArea["match"] = {};
    for (const k of ["basin", "state", "county", "formation", "operator"] as const) if (str(r.v[k])) match[k] = str(r.v[k]);
    const market: Record<string, unknown> = {};
    for (const t of MARKET_TERMS) if (r.v[t.term] !== undefined) market[t.key] = r.v[t.term];
    areas.push({ id, name: str(r.v.area_name) ?? id, match, market });
  }
  if (areas.length) settings.areas = areas;

  const models: TaxModel[] = [];
  const taxOf = (v: Record<string, Val>): Partial<SeveranceRates> => {
    const out: Partial<SeveranceRates> = {};
    const put = <K extends keyof SeveranceRates>(k: K, x: Val | undefined) => {
      if (x !== undefined) (out as Record<string, unknown>)[k] = x;
    };
    put("oil", v.oil_pct);
    put("gas", v.gas_pct);
    put("ngl", v.ngl_pct);
    put("oilPerBbl", v.oil_per_bbl);
    put("gasPerMcf", v.gas_per_mcf);
    put("local", v.local_pct);
    put("localAfterSev", v.local_after_severance);
    return out;
  };
  for (const r of rowsOf("Tax models")) {
    const id = str(r.v.model_id)!;
    if (!id) continue;
    if (models.some((m) => m.id === id)) fail(r.sheet, r.line, `The tax model ${id} is listed twice.`, "model_id");
    const t = taxOf(r.v);
    models.push({ id, name: str(r.v.model_name) ?? id, oil: t.oil ?? 0, gas: t.gas ?? 0, ...t, ...(num(r.v.credit_pool) != null ? { creditPool: num(r.v.credit_pool) } : {}), ...(str(r.v.note) ? { note: str(r.v.note) } : {}) });
  }
  const scaleRows = new Map<string, Row[]>();
  for (const r of rowsOf("Tax scales")) {
    const m = findBy(models, str(r.v.model_id) ?? "");
    if (!m) {
      fail(r.sheet, r.line, `The tax model ${r.v.model_id} is not on Tax models.`, "model_id");
      continue;
    }
    const k = `${m.id}|${r.v.stream}|${r.v.by}|${r.v.kind}`;
    scaleRows.set(k, [...(scaleRows.get(k) ?? []), r]);
  }
  for (const [k, rs] of scaleRows) {
    const [id, stream, by, kind] = k.split("|") as [string, TaxScale["stream"], TaxScale["by"], TaxScale["kind"]];
    const m = models.find((x) => x.id === id)!;
    const sorted = ordered(rs);
    (m.scales ??= []).push({ stream, by, kind, tiers: sorted.map((r) => ({ upTo: num(r.v.up_to) ?? null, rate: num(r.v.rate_pct) ?? 0 })) });
  }
  if (models.length) settings.taxModels = models;

  for (const r of rowsOf("State taxes")) {
    const st = (str(r.v.state) ?? "").toUpperCase();
    if (!STATE_SEVERANCE[st]) {
      fail(r.sheet, r.line, `${r.v.state} is not a state in the app's severance table.`, "state");
      continue;
    }
    (settings.stateTaxes ??= {})[st] = taxOf(r.v);
  }
  const cats: InvestCat[] = rowsOf("Investment categories").flatMap((r) => (str(r.v.category) && num(r.v.intangible_pct) != null ? [{ name: str(r.v.category)!, intangiblePct: num(r.v.intangible_pct)! }] : []));
  if (cats.length) settings.investCats = cats;

  let orgSeq = 0;
  const fields: Field[] = [];
  for (const r of rowsOf("Fields")) {
    const n = str(r.v.field_name)!;
    if (fields.some((f) => f.name.toLowerCase() === n.toLowerCase())) {
      fail(r.sheet, r.line, `The field ${n} is listed twice.`, "field_name");
      continue;
    }
    fields.push({ id: `f-wb${++orgSeq}`, name: n, ...pick(r.v, { basin: "basin", state: "state", county: "county", notes: "notes" }) });
  }
  const leases: Lease[] = [];
  for (const r of rowsOf("Leases")) {
    const n = str(r.v.lease_name)!;
    if (leases.some((l) => l.name.toLowerCase() === n.toLowerCase())) {
      fail(r.sheet, r.line, `The lease ${n} is listed twice.`, "lease_name");
      continue;
    }
    let fieldId: string | null = null;
    if (str(r.v.field_name)) {
      let f = fields.find((x) => x.name.toLowerCase() === str(r.v.field_name)!.toLowerCase());
      if (!f) fields.push((f = { id: `f-wb${++orgSeq}`, name: str(r.v.field_name)! }));
      fieldId = f.id;
    }
    const hasLimit = ["limit_on", "limit_months_in_a_row", "shared_cost_per_month", "lease_plugging_cost"].some((k) => r.v[k] !== undefined);
    leases.push({
      id: `l-wb${++orgSeq}`,
      name: n,
      fieldId,
      ...(str(r.v.lease_number) ? { number: str(r.v.lease_number) } : {}),
      ...(str(r.v.notes) ? { notes: str(r.v.notes) } : {}),
      ...(hasLimit
        ? { limit: { on: r.v.limit_on === true, consecutiveMonths: num(r.v.limit_months_in_a_row) ?? 3, sharedFixedPerMonth: num(r.v.shared_cost_per_month) ?? 0, aroUsd: num(r.v.lease_plugging_cost) ?? 0 } }
        : {}),
    });
  }

  // ----- Wells (base rows first; version rows wait for the Versions sheet) -----
  const wells: WellCase[] = [];
  const wellRow = new Map<WellCase, Row>();
  const byId = new Map<string, WellCase>();
  const byApi = new Map<string, WellCase[]>();
  const byName = new Map<string, WellCase[]>();
  const usedIds = new Set<string>();
  let defaultedCategory = 0;
  let wellSeq = 0;
  for (const r of rowsOf("Wells")) {
    if (str(r.v.version)) continue;
    const id = str(r.v.well_id);
    const api = str(r.v.api);
    const wname = str(r.v.well_name);
    if (!id && !api && !wname) {
      fail(r.sheet, r.line, "The row names no well: fill well_id, api or well_name.");
      continue;
    }
    if (id && byId.has(id)) {
      fail(r.sheet, r.line, `well_id ${id} is on Wells twice.`, "well_id");
      continue;
    }
    // A behind-pipe zone or a child case shares its wellbore's API, so a repeated API is fine
    // as long as every row that carries it has its own well_id to tell them apart.
    if (api && digits(api) && byApi.has(digits(api)) && (!id || byApi.get(digits(api))!.some((w) => !str(wellRow.get(w)?.v.well_id)))) {
      fail(r.sheet, r.line, `API ${api} is on Wells twice: give each row with this API its own well_id.`, "api");
      continue;
    }
    let wid = id ?? "";
    if (!wid) {
      do wid = `wb-${++wellSeq}`;
      while (usedIds.has(wid));
    }
    usedIds.add(wid);
    const cs: WellCase = {
      id: wid,
      name: wname ?? api ?? wid,
      api: api ?? "",
      lease: "",
      operator: "",
      category: "PDP",
      wi: 0,
      nri: 0,
      history: [],
      capex: [],
      loeFixed: 0,
      loeVarBoe: 0,
      meta: {},
      source: fileName,
    };
    applyWellCols(cs, r, null, fail, warn);
    if (r.v.category === undefined) defaultedCategory++;
    const costFree = cs.interest === "royalty" || cs.interest === "orri";
    if (r.v.nri === undefined && !r.bad.has("nri")) fail(r.sheet, r.line, "nri is required (the net revenue interest, a decimal).", "nri");
    if (r.v.wi === undefined && !costFree && !r.bad.has("wi")) fail(r.sheet, r.line, "wi is required for a working interest (a decimal; set interest to royalty or orri for a cost-free interest).", "wi");
    if (cs.nri > cs.wi && !costFree && r.v.wi !== undefined) warn(r.sheet, r.line, `nri ${cs.nri} is above wi ${cs.wi}: check that both are decimals of the whole (8/8) well.`, "nri");
    wells.push(cs);
    wellRow.set(cs, r);
    byId.set(cs.id, cs);
    if (digits(cs.api)) byApi.set(digits(cs.api), [...(byApi.get(digits(cs.api)) ?? []), cs]);
    if (cs.name) byName.set(cs.name.toLowerCase(), [...(byName.get(cs.name.toLowerCase()) ?? []), cs]);
  }
  if (defaultedCategory) notes.push(`${defaultedCategory} well(s) had no category and are PDP.`);
  for (const list of byName.values()) if (list.length > 1) warn("Wells", null, `${list.length} wells are named ${list[0]!.name}: rows on other sheets must name them by well_id or api.`);
  counts.wells = wells.length;

  /** The well a row on another sheet is for. */
  const wellOf = (r: Row): WellCase | null => {
    const id = str(r.v.well_id);
    const api = str(r.v.api);
    const wname = str(r.v.well_name);
    if (id) {
      const x = byId.get(id);
      if (x) return x;
      fail(r.sheet, r.line, `No well on Wells has well_id ${id}.`, "well_id");
      return null;
    }
    if (api && digits(api)) {
      const xs = byApi.get(digits(api)) ?? [];
      if (xs.length === 1) return xs[0]!;
      if (xs.length > 1) {
        fail(r.sheet, r.line, `${xs.length} wells share API ${api}: name the well by well_id.`, "api");
        return null;
      }
      if (!wname) {
        fail(r.sheet, r.line, `No well on Wells has API ${api}.`, "api");
        return null;
      }
    }
    if (wname) {
      const list = byName.get(wname.toLowerCase()) ?? [];
      if (list.length === 1) return list[0]!;
      fail(r.sheet, r.line, list.length ? `${list.length} wells are named ${wname}: name the well by well_id or api.` : `No well on Wells is named ${wname}.`, "well_name");
      return null;
    }
    fail(r.sheet, r.line, "The row names no well: fill well_id, api or well_name.");
    return null;
  };

  /** A well named in a cell (well_id, api or name), for links between wells. */
  const wellByRef = (ref: string): WellCase | null => {
    const t = ref.trim();
    const list = byName.get(t.toLowerCase()) ?? [];
    const apis = digits(t).length >= 8 ? byApi.get(digits(t)) ?? [] : [];
    return byId.get(t) ?? (apis.length === 1 ? apis[0]! : undefined) ?? (list.length === 1 ? list[0]! : null);
  };

  // ----- development projects (before wells point at them) -----
  const devProjects: DevProject[] = [];
  for (const r of rowsOf("Development projects")) {
    const id = str(r.v.project_id)!;
    if (devProjects.some((d) => d.id === id)) fail(r.sheet, r.line, `The development project ${id} is listed twice.`, "project_id");
    else devProjects.push({ id, name: str(r.v.project_name) ?? id, start: str(r.v.start_date)! });
  }

  // ----- the links and blocks on each Wells row: zones, Canada, prospects, child cases, location -----
  for (const cs of wells) {
    const r = wellRow.get(cs)!;
    const at = (msg: string, col?: string) => fail(r.sheet, r.line, msg, col);
    if (cs.zone) {
      const z = cs.zone as Partial<Zone>;
      const above = z.parentId ? wellByRef(z.parentId) : null;
      if (!z.parentId) at("A behind-pipe zone needs zone_above (the well of the zone above).", "zone_above");
      else if (!above) at(`zone_above "${z.parentId}" is not a well on Wells (or names more than one).`, "zone_above");
      else if (above === cs) at("A zone cannot be below itself.", "zone_above");
      if (z.start === "date" && !z.month) at("A zone that starts on a date needs zone_start_month.", "zone_start_month");
      cs.zone = { parentId: above?.id ?? "", start: z.start ?? "after", ...(z.month ? { month: z.month } : {}), delayMonths: z.delayMonths ?? 0, recompleteUsd: z.recompleteUsd ?? 0 };
    }
    if (cs.canada) {
      const k = cs.canada as Partial<CanadaWell>;
      const miss = (["province", "crownShare", "productType"] as const).filter((x) => k[x] == null);
      if (miss.length) at(`Canadian Crown royalty inputs need canada_province, crown_share and product_type (missing ${miss.join(", ")}).`, "canada_province");
      cs.canada = { ...k, tvdM: k.tvdM ?? null, tllM: k.tllM ?? null, proppantT: k.proppantT ?? null } as CanadaWell;
    }
    if (cs.prospect) {
      const pr = cs.prospect as Partial<ProspectLink>;
      const d = pr.projectId ? (devProjects.find((x) => x.id === pr.projectId) ?? devProjects.find((x) => x.name.toLowerCase() === pr.projectId!.toLowerCase())) : null;
      if (!d) at(pr.projectId ? `dev_project "${pr.projectId}" is not on Development projects.` : "dev_offset_days needs dev_project.", "dev_project");
      cs.prospect = { projectId: d?.id ?? "", offsetDays: pr.offsetDays ?? 0 };
    }
    if (cs.parent) {
      const pl = cs.parent as Partial<ParentLink>;
      const parent = pl.id ? wellByRef(pl.id) : null;
      if (!parent) at(pl.id ? `parent_well "${pl.id}" is not a well on Wells (or names more than one).` : "parent_linked needs parent_well.", "parent_well");
      const kinds = LINK_KINDS.map((x) => x[0] as string);
      const bad = (pl.linked ?? []).filter((x) => !kinds.includes(x.toLowerCase()));
      if (bad.length) at(`${bad.join(", ")} cannot be linked (${kinds.join(", ")}).`, "parent_linked");
      cs.parent = { id: parent?.id ?? "", linked: (pl.linked ?? []).map((x) => x.toLowerCase()) as LinkKind[] };
    }
    if (cs.location && !cs.location.system) at("A location needs location_system (the coordinate system of x and y).", "location_system");
  }
  // A zone chain must not loop.
  for (const cs of wells) {
    const seen = new Set<WellCase>([cs]);
    let at: WellCase | null = cs;
    while (at?.zone?.parentId) {
      at = byId.get(at.zone.parentId) ?? null;
      if (!at) break;
      if (seen.has(at)) {
        fail("Wells", wellRow.get(cs)!.line, `${cs.name}'s behind-pipe zones loop back on themselves.`, "zone_above");
        break;
      }
      seen.add(at);
    }
  }

  // ----- Production -----
  const seen = new Map<WellCase, Set<string>>();
  let prodMonths = 0;
  for (const r of rowsOf("Production")) {
    const cs = wellOf(r);
    if (!cs) continue;
    const m = str(r.v.month)!;
    const set = seen.get(cs) ?? new Set();
    seen.set(cs, set);
    if (set.has(m)) {
      fail(r.sheet, r.line, `${cs.name} has ${m} twice.`, "month");
      continue;
    }
    set.add(m);
    const neg = ["oil_bbl", "gas_mcf", "water_bbl", "ngl_bbl", "days_on"].find((k) => (num(r.v[k]) ?? 0) < 0);
    if (neg) fail(r.sheet, r.line, `${neg} is negative.`, neg);
    if ((num(r.v.days_on) ?? 0) > 31) fail(r.sheet, r.line, `days_on ${r.v.days_on} is more than a month's days.`, "days_on");
    cs.history.push({
      month: m,
      oil: num(r.v.oil_bbl) ?? 0,
      gas: num(r.v.gas_mcf) ?? 0,
      ...(num(r.v.water_bbl) != null ? { water: num(r.v.water_bbl) } : {}),
      ...(num(r.v.ngl_bbl) != null ? { ngl: num(r.v.ngl_bbl) } : {}),
      ...(num(r.v.days_on) != null ? { days: num(r.v.days_on) } : {}),
    });
    prodMonths++;
  }
  for (const cs of wells) cs.history.sort((a, b) => a.month.localeCompare(b.month));
  counts.productionMonths = prodMonths;

  // ----- rows per well and version, on the sheets that hold sections -----
  const PER_WELL = ["Forecast", "Ratios", "Reversions", "Investments", "Expenses", "Well terms", "Market over time", "Contract prices"];
  const grouped = new Map<WellCase, Map<string, Map<string, Row[]>>>();
  for (const sheet of PER_WELL)
    for (const r of rowsOf(sheet)) {
      const cs = wellOf(r);
      if (!cs) continue;
      const q = str(r.v.version) ?? "";
      const byQ = grouped.get(cs) ?? new Map();
      grouped.set(cs, byQ);
      const bySh = byQ.get(q) ?? new Map();
      byQ.set(q, bySh);
      bySh.set(sheet, [...(bySh.get(sheet) ?? []), r]);
    }
  const rowsFor = (cs: WellCase, q: string, sheet: string) => grouped.get(cs)?.get(q)?.get(sheet) ?? [];
  const ctx: ApplyCtx = { fail, warn, counts, decks, areas, models };
  for (const cs of wells) applySheets(cs, (sheet) => rowsFor(cs, "", sheet), null, ctx);

  // ----- Versions -----
  const versionRows = new Map<WellCase, Map<string, Row>>();
  for (const r of rowsOf("Versions")) {
    const cs = wellOf(r);
    if (!cs) continue;
    const q = str(r.v.version)!;
    const m = versionRows.get(cs) ?? new Map();
    versionRows.set(cs, m);
    if (m.has(q)) {
      fail(r.sheet, r.line, `${cs.name} lists the version ${q} twice.`, "version");
      continue;
    }
    const secs = (r.v.sections as string[] | undefined) ?? [];
    const bad = secs.filter((s) => !SECTIONS.includes(s.toLowerCase() as Section));
    if (bad.length) fail(r.sheet, r.line, `${bad.join(", ")} is not a section (forecast, ownership, costs, prices).`, "sections");
    m.set(q, r);
  }
  const wellVersionRows = new Map<WellCase, Map<string, Row>>();
  for (const r of rowsOf("Wells")) {
    const q = str(r.v.version);
    if (!q) continue;
    const cs = wellOf(r);
    if (!cs) continue;
    const m = wellVersionRows.get(cs) ?? new Map();
    wellVersionRows.set(cs, m);
    if (m.has(q)) fail(r.sheet, r.line, `${cs.name} has two Wells rows for the version ${q}.`, "version");
    else m.set(q, r);
  }
  const versionOrder: string[] = [];
  for (const cs of wells) {
    const listed = versionRows.get(cs) ?? new Map<string, Row>();
    const used = new Set<string>([...(grouped.get(cs)?.keys() ?? [])].filter(Boolean));
    for (const q of wellVersionRows.get(cs)?.keys() ?? []) used.add(q);
    for (const q of used)
      if (!listed.has(q)) fail("Versions", null, `${cs.name} has rows for the version ${q} but no Versions row saying which sections it holds.`);
    if (!listed.size) continue;
    const versions: Versions = {};
    for (const [q, vr] of listed) {
      if (!versionOrder.includes(q)) versionOrder.push(q);
      const secs = [...new Set(((vr.v.sections as string[]) ?? []).map((s) => s.toLowerCase() as Section))].filter((s) => SECTIONS.includes(s));
      const variant: WellCase = structuredClone(cs);
      const econ: WellEcon = { ...(variant.econ ?? {}) };
      for (const s of secs) {
        for (const k of SECTION_FIELDS[s]) delete (variant as Partial<WellCase>)[k];
        for (const k of Object.keys(ECON_SECTION) as (keyof WellEcon)[]) if (ECON_SECTION[k] === s) delete econ[k];
      }
      variant.econ = econ;
      const wr = wellVersionRows.get(cs)?.get(q);
      if (wr) applyWellCols(variant, wr, secs, fail, warn);
      applySheets(variant, (sheet) => rowsFor(cs, q, sheet), secs, ctx);
      // A section is replaced whole: a version that holds costs and lists no investments has none.
      if (secs.includes("costs") && !variant.capex) variant.capex = [];
      versions[q] = Object.fromEntries(secs.map((s) => [s, sectionOf(variant, s)]));
    }
    cs.versions = versions;
  }
  if (versionOrder.length || settings.qualifiers) {
    const names = [...((settings.qualifiers?.names as string[] | undefined) ?? [])];
    const missing = versionOrder.filter((q) => !names.includes(q));
    if (missing.length && kv.has("version_names")) notes.push(`Versions on wells but not in version_names were added: ${missing.join(", ")}.`);
    settings.qualifiers = { names: [...names, ...missing], use: settings.qualifiers?.use ?? {} };
    for (const s of SECTIONS) {
      const use = settings.qualifiers.use[s];
      if (!use) continue;
      const unknown = use.filter((q) => !settings.qualifiers!.names.includes(q));
      if (unknown.length) fail("Project", kv.get(`use_${s}`)?.line ?? null, `use_${s} names ${unknown.join(", ")}, which no well has and version_names does not list.`, `use_${s}`);
    }
  }
  counts.versions = versionOrder.length;

  // ----- Well projects and ID codes -----
  let projSeq = 0;
  for (const r of rowsOf("Well projects")) {
    const cs = wellOf(r);
    if (!cs) continue;
    const arps = (p: "oil" | "gas"): ArpsParams => ({
      qi: num(r.v[`${p}_qi`]) ?? 0,
      di: num(r.v[`${p}_di`]) != null ? fromPct(num(r.v[`${p}_di`])!) : 0,
      b: num(r.v[`${p}_b`]) ?? 0,
      dmin: num(r.v[`${p}_dmin`]) != null ? fromPct(num(r.v[`${p}_dmin`])!) : 0,
    });
    const p: WellProject = {
      id: `wp-${++projSeq}`,
      name: str(r.v.project_name)!,
      kind: str(r.v.kind)!,
      status: (str(r.v.status) ?? "selected") as WellProject["status"],
      include: r.v.include !== false,
      startMonth: str(r.v.start_month)!,
      monthsToFirstProd: num(r.v.months_to_first_prod) ?? 0,
      capexUsd: num(r.v.capital) ?? 0,
      risk: num(r.v.chance_pct) ?? 1,
      oil: arps("oil"),
      gas: arps("gas"),
      loeDeltaMonth: num(r.v.loe_change_per_month) ?? 0,
      aroDeltaUsd: num(r.v.plugging_change) ?? 0,
      arrestPct: num(r.v.arrest_pct) ?? 0,
      ...(str(r.v.note) ? { note: str(r.v.note) } : {}),
    };
    (cs.projects ??= []).push(p);
    counts.wellProjects = (counts.wellProjects ?? 0) + 1;
  }
  for (const r of rowsOf("ID codes")) {
    const cs = wellOf(r);
    if (!cs) continue;
    const code = str(r.v.code)!;
    if (cs.idCodes?.[code] !== undefined) fail(r.sheet, r.line, `${cs.name} has the code ${code} twice.`, "code");
    else if (str(r.v.value)) (cs.idCodes ??= {})[code] = str(r.v.value)!;
  }

  // ----- group cases -----
  for (const r of rowsOf("Groups")) {
    const cs = wellOf(r);
    if (!cs) continue;
    if (cs.unit) {
      fail(r.sheet, r.line, `${cs.name} has two Groups rows.`);
      continue;
    }
    const type = str(r.v.group_type) as UnitType;
    const u: UnitSpec = { type, members: [] };
    const put = (k: keyof UnitSpec, h: string) => {
      if (r.v[h] !== undefined) (u as unknown as Record<string, unknown>)[k] = r.v[h];
    };
    put("replaceMembers", "replace_members");
    put("sharedFixedPerMonth", "shared_cost_per_month");
    put("aroUsd", "plugging_cost");
    put("consecutiveMonths", "months_in_a_row");
    put("allocation", "allocation");
    if (str(r.v.compiled_at)) u.compiled = { at: str(r.v.compiled_at)!, sig: str(r.v.compiled_sig) ?? "" };
    const tax: Record<string, unknown> = {};
    for (const t of INCOME_TAX_TERMS) if (r.v[t.term] !== undefined) tax[t.key] = r.v[t.term];
    if (Object.keys(tax).length) u.tax = tax;
    if (type === "waterflood") {
      const need = ["waterflood_fluid_qi", "waterflood_fluid_di", "waterflood_fluid_b", "waterflood_fluid_dmin"].filter((k) => num(r.v[k]) == null);
      if (need.length) fail(r.sheet, r.line, `A waterflood group needs ${need.join(", ")}.`, need[0]);
      u.waterflood = {
        fluidPerWell: { qi: num(r.v.waterflood_fluid_qi) ?? 0, di: fromPct(num(r.v.waterflood_fluid_di) ?? 0), b: num(r.v.waterflood_fluid_b) ?? 0, dmin: fromPct(num(r.v.waterflood_fluid_dmin) ?? 0) },
        wells: [],
        wor: [],
        ...(num(r.v.waterflood_gor_scf) != null ? { gorScf: num(r.v.waterflood_gor_scf) } : {}),
      };
    }
    cs.unit = u;
  }
  const groupOf = (r: Row) => {
    const g = wellOf(r);
    if (g && !g.unit) {
      fail(r.sheet, r.line, `${g.name} is not a group (it has no Groups row).`);
      return null;
    }
    return g;
  };
  for (const r of rowsOf("Group members")) {
    const g = groupOf(r);
    if (!g) continue;
    const m = wellByRef(str(r.v.member)!);
    if (!m) fail(r.sheet, r.line, `member "${r.v.member}" is not a well on Wells (or names more than one).`, "member");
    else if (m === g) fail(r.sheet, r.line, "A group cannot be its own member.", "member");
    else if (g.unit!.members.includes(m.id)) fail(r.sheet, r.line, `${m.name} is in ${g.name} twice.`, "member");
    else g.unit!.members.push(m.id);
  }
  for (const r of rowsOf("Waterflood wells")) {
    const g = groupOf(r);
    if (!g) continue;
    if (!g.unit!.waterflood) fail(r.sheet, r.line, `${g.name} is not a waterflood group.`);
    else g.unit!.waterflood.wells.push({ month: str(r.v.month)!, count: num(r.v.count)! });
  }
  const worRows = new Map<WellCase, Row[]>();
  for (const r of rowsOf("Waterflood WOR")) {
    const g = groupOf(r);
    if (!g) continue;
    if (!g.unit!.waterflood) fail(r.sheet, r.line, `${g.name} is not a waterflood group.`);
    else worRows.set(g, [...(worRows.get(g) ?? []), r]);
  }
  for (const [g, rs] of worRows)
    g.unit!.waterflood!.wor = ordered(rs).map((r) => ({ value: num(r.v.value)!, ...(num(r.v.end_value) != null ? { endValue: num(r.v.end_value)! } : {}), ...(num(r.v.months) != null ? { months: num(r.v.months)! } : {}) }));
  for (const g of wells) if (g.unit && !g.unit.members.length && g.unit.type !== "waterflood") warn("Groups", wellRow.get(g)?.line ?? null, `The group ${g.name} has no members on Group members.`);
  counts.groups = wells.filter((x) => x.unit).length;

  // ----- risk trees -----
  const treeRows = new Map<WellCase, Row[]>();
  for (const r of rowsOf("Risk trees")) {
    const cs = wellOf(r);
    if (cs) treeRows.set(cs, [...(treeRows.get(cs) ?? []), r]);
  }
  for (const [cs, rs] of treeRows) {
    const nodes = new Map<string, RiskNode>();
    for (const r of rs) {
      const id = str(r.v.node_id)!;
      if (nodes.has(id)) {
        fail(r.sheet, r.line, `${cs.name}'s risk tree has the node ${id} twice.`, "node_id");
        continue;
      }
      const n: RiskNode = { id, name: str(r.v.node_name) ?? id };
      if (num(r.v.chance) != null) n.p = num(r.v.chance);
      if (str(r.v.combine)) n.combine = str(r.v.combine) as RiskNode["combine"];
      nodes.set(id, n);
    }
    const roots: RiskNode[] = [];
    for (const r of rs) {
      const n = nodes.get(str(r.v.node_id)!)!;
      const pid = str(r.v.parent_node);
      if (!pid) roots.push(n);
      else if (!nodes.has(pid)) fail(r.sheet, r.line, `parent_node ${pid} is not a node of ${cs.name}'s tree.`, "parent_node");
      else (nodes.get(pid)!.children ??= []).push(n);
    }
    if (roots.length !== 1) fail(rs[0]!.sheet, rs[0]!.line, `${cs.name}'s risk tree needs exactly one root (a node with no parent_node); it has ${roots.length}.`);
    else cs.riskTree = roots[0];
  }

  // ----- daily production, tests, memos, graph notes -----
  let tagSeq = 0;
  for (const r of rowsOf("Daily production")) {
    const cs = wellOf(r);
    if (!cs) continue;
    const d: DailyProd = { date: str(r.v.date)!, oil: num(r.v.oil_bbl) ?? 0, gas: num(r.v.gas_mcf) ?? 0, water: num(r.v.water_bbl) ?? 0 };
    if (num(r.v.hours) != null) d.hours = num(r.v.hours);
    if ((cs.daily ?? []).some((x) => x.date === d.date)) fail(r.sheet, r.line, `${cs.name} has ${d.date} twice.`, "date");
    else (cs.daily ??= []).push(d);
  }
  for (const r of rowsOf("Well tests")) {
    const cs = wellOf(r);
    if (!cs) continue;
    const t: ProdTest = { id: str(r.v.test_id) ?? `t-wb${++tagSeq}`, date: str(r.v.date)!, oil: num(r.v.oil_bbl_per_day) ?? 0, gas: num(r.v.gas_mcf_per_day) ?? 0, water: num(r.v.water_bbl_per_day) ?? 0 };
    if (num(r.v.hours) != null) t.hours = num(r.v.hours);
    if (str(r.v.choke)) t.choke = str(r.v.choke);
    if (num(r.v.tubing_psi) != null) t.tubingPsi = num(r.v.tubing_psi);
    if (num(r.v.casing_psi) != null) t.casingPsi = num(r.v.casing_psi);
    if (str(r.v.note)) t.note = str(r.v.note);
    (cs.tests ??= []).push(t);
  }
  for (const r of rowsOf("Memos")) {
    const cs = wellOf(r);
    if (!cs) continue;
    const m: Memo = { id: str(r.v.memo_id) ?? `m-wb${++tagSeq}`, date: str(r.v.date)!, text: str(r.v.text)! };
    if (r.v.on_reports !== undefined) m.onReports = r.v.on_reports as boolean;
    if (str(r.v.by)) m.by = str(r.v.by);
    (cs.memos ??= []).push(m);
  }
  for (const r of rowsOf("Graph notes")) {
    const cs = wellOf(r);
    if (!cs) continue;
    const g: GraphNotes = (cs.graph ??= {});
    const kind = str(r.v.kind)!;
    const stream = str(r.v.stream) as "oil" | "gas" | "water" | undefined;
    if (kind === "title_top" || kind === "title_bottom") {
      g.titles ??= { top: [], bottom: [] };
      g.titles[kind === "title_top" ? "top" : "bottom"].push(str(r.v.text) ?? "");
    } else if (kind === "note") {
      if (!str(r.v.month) || num(r.v.rate) == null) fail(r.sheet, r.line, "A note needs month and rate.", "month");
      else (g.notes ??= []).push({ month: str(r.v.month)!, rate: num(r.v.rate)!, text: str(r.v.text) ?? "", ...(stream ? { stream } : {}) });
    } else {
      if (num(r.v.rate) == null) fail(r.sheet, r.line, "A line needs rate.", "rate");
      else (g.refs ??= []).push({ rate: num(r.v.rate)!, label: str(r.v.text) ?? "", ...(stream ? { stream } : {}) });
    }
  }

  // ----- scenarios -----
  const scenarios: Scenario[] = [];
  for (const r of rowsOf("Scenarios")) {
    const id = str(r.v.scenario_id)!;
    if (scenarios.some((x) => x.id === id)) {
      fail(r.sheet, r.line, `The scenario ${id} is listed twice.`, "scenario_id");
      continue;
    }
    const sc: Scenario = { id, name: str(r.v.scenario_name) ?? id };
    const put = (k: keyof Scenario, h: string) => {
      if (r.v[h] !== undefined) (sc as unknown as Record<string, unknown>)[k] = r.v[h];
    };
    put("asOf", "effective_month");
    put("maxLifeMonths", "max_life_months");
    put("discount", "discounting");
    put("discountDate", "discount_date");
    put("linkSettings", "link_settings");
    put("linkCases", "link_cases");
    put("notes", "notes");
    const deck = str(r.v.price_deck);
    if (deck != null) {
      if (deck.toLowerCase() === "flat") sc.deckId = "";
      else {
        const d = findBy(decks, deck);
        if (!d) fail(r.sheet, r.line, `price_deck "${deck}" is not on Price decks.`, "price_deck");
        else sc.deckId = d.id;
      }
    }
    const use: Partial<Record<Section, string[]>> = {};
    for (const sec of SECTIONS) if (r.v[`use_${sec}`] !== undefined) use[sec] = r.v[`use_${sec}`] as string[];
    if (r.v.version_names !== undefined || Object.keys(use).length) sc.qualifiers = { names: (r.v.version_names as string[] | undefined) ?? [], use };
    const h: Record<string, unknown> = {};
    for (const [k, col] of [["minIrr", "min_irr_pct"], ["minPvRatio", "min_pv_ratio"], ["maxPayoutYears", "max_payout_years"], ["minPv10", "min_pv10"]] as const) if (r.v[col] !== undefined) h[k] = r.v[col];
    if (Object.keys(h).length) sc.hurdles = h;
    if (str(r.v.wells) === "listed") sc.caseIds = [];
    scenarios.push(sc);
  }
  const scByRef = (ref: string) => scenarios.find((x) => x.id === ref) ?? scenarios.find((x) => x.name.toLowerCase() === ref.toLowerCase());
  for (const sc of scenarios)
    for (const [k, what] of [["linkSettings", "link_settings"], ["linkCases", "link_cases"]] as const) {
      const v = sc[k];
      if (v == null) continue;
      const hit = scByRef(v);
      if (!hit || hit === sc) fail("Scenarios", null, `${sc.name}: ${what} "${v}" is not another scenario.`, what);
      else sc[k] = hit.id;
    }
  for (const r of rowsOf("Scenario wells")) {
    const cs = wellOf(r);
    const sc = scByRef(str(r.v.scenario_id) ?? "");
    if (!sc) {
      fail(r.sheet, r.line, `The scenario ${r.v.scenario_id} is not on Scenarios.`, "scenario_id");
      continue;
    }
    if (!cs) continue;
    sc.caseIds ??= [];
    if (sc.caseIds.includes(cs.id)) fail(r.sheet, r.line, `${cs.name} is in ${sc.name} twice.`);
    else sc.caseIds.push(cs.id);
  }
  if (bookExtra.scenarioId != null) {
    const sc = scByRef(String(bookExtra.scenarioId));
    if (!sc && String(bookExtra.scenarioId).toLowerCase() !== "default") fail("Project", kv.get("active_scenario")?.line ?? null, `active_scenario "${bookExtra.scenarioId}" is not on Scenarios.`, "active_scenario");
    bookExtra.scenarioId = sc?.id ?? null;
  }
  counts.scenarios = scenarios.length;

  // ----- type curve library -----
  const typeCurves: SavedTypeCurve[] = [];
  for (const r of rowsOf("Type curves")) {
    const id = str(r.v.tc_id)!;
    if (typeCurves.some((x) => x.id === id)) {
      fail(r.sheet, r.line, `The type curve ${id} is listed twice.`, "tc_id");
      continue;
    }
    const z = { qi: 0, di: 0, b: 0, dmin: 0 };
    const t: SavedTypeCurve = { id, name: str(r.v.tc_name) ?? id, created: str(r.v.created) ?? new Date().toISOString(), wells: (r.v.analog_wells as string[] | undefined) ?? [], p10: { oil: { ...z }, gas: { ...z } }, p50: { oil: { ...z }, gas: { ...z } }, p90: { oil: { ...z }, gas: { ...z } } };
    if (num(r.v.lateral_ft) != null) t.lateralFt = num(r.v.lateral_ft);
    if (str(r.v.source)) t.source = str(r.v.source) as SavedTypeCurve["source"];
    if (str(r.v.notes)) t.notes = str(r.v.notes);
    typeCurves.push(t);
  }
  const tcSeen = new Set<string>();
  for (const r of rowsOf("Type curve rates")) {
    const t = findBy(typeCurves, str(r.v.tc_id) ?? "");
    if (!t) {
      fail(r.sheet, r.line, `The type curve ${r.v.tc_id} is not on Type curves.`, "tc_id");
      continue;
    }
    const pc = str(r.v.percentile) as "p10" | "p50" | "p90";
    const st = str(r.v.stream) as "oil" | "gas";
    const k = `${t.id}|${pc}|${st}`;
    if (tcSeen.has(k)) {
      fail(r.sheet, r.line, `${t.name} has ${pc} ${st} twice.`);
      continue;
    }
    tcSeen.add(k);
    t[pc][st] = { qi: num(r.v.qi)!, di: fromPct(num(r.v.di)!), b: num(r.v.b)!, dmin: fromPct(num(r.v.dmin)!), ...(str(r.v.form) ? { form: str(r.v.form) as ArpsParams["form"] } : {}) };
  }
  for (const t of typeCurves) for (const pc of ["p10", "p50", "p90"]) for (const st of ["oil", "gas"]) if (!tcSeen.has(`${t.id}|${pc}|${st}`)) fail("Type curve rates", null, `${t.name} has no ${pc} ${st} row.`);

  // ----- drilling schedule -----
  const order: string[] = [];
  for (const r of rowsOf("Drilling order")) {
    const cs = wellOf(r);
    if (!cs) continue;
    if (order.includes(cs.id)) fail(r.sheet, r.line, `${cs.name} is on Drilling order twice.`);
    else order.push(cs.id);
  }
  const sch = bookExtra.schedule as Partial<DrillSchedule> | undefined;
  if (sch || order.length) {
    const miss = (["rigs", "firstSpud", "daysPerWell", "spudToFirstProdDays"] as const).filter((k) => sch?.[k] == null);
    if (miss.length) fail("Project", null, `The drilling schedule needs schedule_rigs, schedule_first_spud, schedule_days_per_well and schedule_spud_to_first_prod_days.`);
    else bookExtra.schedule = { ...sch, order };
  }

  // ----- checks across the well -----
  for (const cs of wells) {
    const f = cs.forecast ?? {};
    for (const s of ["oil", "gas"] as const)
      if (f[s] === "manual" && !(s === "oil" ? cs.oilOverride : cs.gasOverride)) warn("Forecast", null, `${cs.name}: ${s}_method is manual but there is no by_hand row for ${s}; it will be fitted to history.`);
    if (f.water === "manual" && !f.waterManual) warn("Forecast", null, `${cs.name}: water_method is manual but there is no by_hand row for water.`);
    for (const s of ["oil", "gas", "water"] as const)
      if (f[s] === "segments" && !f.segments?.[s]?.segments.length) fail("Forecast", null, `${cs.name}: ${s}_method is segments but there are no segment rows for ${s}.`);
    if (f.gas === "ratio" && !f.ratios?.gor?.length) fail("Ratios", null, `${cs.name}: gas_method is ratio but there are no gor rows.`);
    if (f.water === "ratio" && !f.ratios?.wor?.length) fail("Ratios", null, `${cs.name}: water_method is ratio but there are no wor rows.`);
    const producing = cs.history.some((h) => h.oil > 0 || h.gas > 0);
    if (!producing && !cs.typeCurve && !f.segments?.oil?.segments.length && !f.segments?.gas?.segments.length && !cs.unit)
      warn("Wells", null, `${cs.name} has no production and no type curve or segments: it will not produce.`);
  }

  if (errors.length) return { book: null, name, errors, warnings, notes, counts };
  const book = withDefaults({
    cases: wells,
    settings,
    fields,
    leases,
    ...(scenarios.length ? { scenarios } : {}),
    ...(bookExtra.scenarioId ? { scenarioId: bookExtra.scenarioId as string } : {}),
    ...(devProjects.length ? { devProjects } : {}),
    ...(typeCurves.length ? { typeCurves } : {}),
    ...(bookExtra.schedule ? { schedule: bookExtra.schedule as DrillSchedule } : {}),
  });
  return { book, name, errors, warnings, notes, counts };
}

const shown = (t: Term, v: unknown) => (t.kind === "pct" && typeof v === "number" ? `${+(v * 100).toPrecision(12)}%` : String(v));

function pick(v: Record<string, Val>, map: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, h] of Object.entries(map)) if (str(v[h])) out[k] = str(v[h])!;
  return out;
}

/** Rows in their step order (when every row has a step), else as they are. */
function ordered(rs: Row[]): Row[] {
  if (rs.every((r) => num(r.v.step) != null)) return [...rs].sort((a, b) => num(a.v.step)! - num(b.v.step)!);
  return rs;
}

type Fail = (sheet: string, line: number | null, msg: string, col?: string) => void;

/** The Wells row's columns onto the well; for a version, only the columns in the sections it holds. */
function applyWellCols(cs: WellCase, r: Row, secs: Section[] | null, fail: Fail, warn: Fail) {
  const skipped: string[] = [];
  for (const col of WELL_COLS) {
    const v = r.v[col.h];
    if (v === undefined) continue;
    if (secs) {
      const s = sectionOfPath(col.p);
      if (!s || !secs.includes(s)) {
        skipped.push(col.h);
        continue;
      }
    }
    setPath(cs as unknown as Record<string, unknown>, col.p, v);
  }
  if (skipped.length) warn(r.sheet, r.line, `Skipped on this version's row (not in the sections it holds): ${skipped.join(", ")}.`);
  const e = cs.econ;
  if (e?.npi && e.npi.pct == null) fail(r.sheet, r.line, "npi_recovers_capital or npi_from without npi_pct.", "npi_pct");
  if (e?.severance && !e.severance.state) fail(r.sheet, r.line, "severance_incentive without severance_state.", "severance_state");
  if (e?.severance?.state) {
    const st = e.severance.state.toUpperCase();
    if (!STATE_SEVERANCE[st]) fail(r.sheet, r.line, `${e.severance.state} is not a state in the app's severance table.`, "severance_state");
    else e.severance.state = st;
  }
}

interface ApplyCtx {
  fail: Fail;
  warn: Fail;
  counts: Record<string, number>;
  decks: PriceDeck[];
  areas: MarketArea[];
  models: TaxModel[];
}

/** The sheets that hold a well's sections, onto the well (or a version of it, for the sections it holds). */
function applySheets(cs: WellCase, rowsOf: (sheet: string) => Row[], secs: Section[] | null, x: ApplyCtx) {
  const { fail, counts } = x;
  const allowed = (sheet: string, s: Section) => {
    if (!secs || secs.includes(s)) return true;
    const rs = rowsOf(sheet);
    if (rs.length) fail(rs[0]!.sheet, rs[0]!.line, `${cs.name}'s version holds ${secs.join(", ")}, not ${s}: add ${s} to its sections on Versions, or move these rows.`);
    return false;
  };

  // References by id or name.
  const e = (cs.econ ??= {});
  const ref = <T extends { id: string; name: string }>(key: "deckId" | "areaId" | "taxModelId", xs: T[], what: string, col: string) => {
    const v = e[key];
    if (v == null) return;
    if (key === "areaId" && v.toLowerCase() === "none") {
      e.areaId = "none";
      return;
    }
    const hit = xs.find((t) => t.id === v) ?? xs.find((t) => t.name.toLowerCase() === v.toLowerCase());
    if (!hit) fail("Wells", null, `${cs.name}: ${col} "${v}" is not on ${what}.`, col);
    else e[key] = hit.id;
  };
  ref("deckId", x.decks, "Price decks", "price_deck");
  ref("areaId", x.areas, "Differential areas", "differential_area");
  ref("taxModelId", x.models, "Tax models", "tax_model");

  if (allowed("Forecast", "forecast")) applyForecast(cs, rowsOf("Forecast"), x);
  if (allowed("Ratios", "forecast")) {
    const by = new Map<string, Row[]>();
    for (const r of rowsOf("Ratios")) by.set(str(r.v.ratio)!, [...(by.get(str(r.v.ratio)!) ?? []), r]);
    for (const [ratio, rs] of by) {
      const trend: Trend = [];
      for (const r of ordered(rs)) {
        const unit = str(r.v.unit) ?? (ratio === "gor" ? "mcf/bbl" : ratio === "wor" ? "bbl/bbl" : "bbl/mmcf");
        const ok = ratio === "gor" ? unit === "mcf/bbl" || unit === "scf/bbl" : ratio === "wor" ? unit === "bbl/bbl" : unit === "bbl/mmcf";
        if (!ok) {
          fail(r.sheet, r.line, `${unit} is not a unit for ${ratio}.`, "unit");
          continue;
        }
        const k = unit === "scf/bbl" ? 1 / 1000 : 1;
        const val = num(r.v.value)!;
        if (val < 0) fail(r.sheet, r.line, "The ratio is negative.", "value");
        trend.push({ value: val * k, ...(num(r.v.end_value) != null ? { endValue: num(r.v.end_value)! * k } : {}), ...(num(r.v.months) != null ? { months: num(r.v.months)! } : {}) });
      }
      const key = ratio === "gor" ? "gor" : ratio === "wor" ? "wor" : "nglYield";
      cs.forecast = { ...(cs.forecast ?? {}), ratios: { ...(cs.forecast?.ratios ?? {}), [key]: trend } };
    }
  }
  if (allowed("Reversions", "ownership")) {
    const rs = rowsOf("Reversions");
    rs.slice(1).forEach((r) => fail(r.sheet, r.line, `${cs.name} has more than one reversion row${secs ? " for this version" : ""}.`));
    const r = rs[0];
    if (r) {
      const t = str(r.v.trigger) as Reversion["trigger"];
      const need = t === "month" ? "reversion_month" : t === "irr" ? "irr_hurdle_pct" : t === "volume" ? "cum_boe" : null;
      if (need && r.v[need] === undefined) fail(r.sheet, r.line, `A ${t} reversion needs ${need}.`, need);
      const rev: Reversion = { trigger: t, wi: num(r.v.wi_after)!, nri: num(r.v.nri_after)! };
      const put = (k: keyof Reversion, h: string) => {
        if (r.v[h] !== undefined) (rev as unknown as Record<string, unknown>)[k] = r.v[h];
      };
      put("payoutMultiple", "payout_multiple");
      put("payoutBasis", "payout_basis");
      put("payoutInvest", "payout_includes_investments");
      put("payoutInterest", "payout_interest_pct");
      put("payoutDisc", "payout_discount_pct");
      put("month", "reversion_month");
      put("irrHurdle", "irr_hurdle_pct");
      put("cumBoe", "cum_boe");
      put("nriGas", "nri_gas_after");
      put("nriNgl", "nri_ngl_after");
      cs.reversion = rev;
    }
  }
  if (allowed("Investments", "costs")) {
    const rs = rowsOf("Investments");
    if (rs.length) cs.capex = [];
    for (const r of rs) {
      const f = AMOUNT_FACTOR[str(r.v.amount_unit) ?? "$"]!;
      const k: Investment = { month: str(r.v.month)!, usd: num(r.v.amount)! * f };
      const put = (key: keyof Investment, h: string) => {
        if (r.v[h] !== undefined) (k as unknown as Record<string, unknown>)[key] = r.v[h];
      };
      put("note", "note");
      put("category", "category");
      put("intangiblePct", "intangible_pct");
      put("mult", "multiplier");
      put("inServiceDays", "in_service_days");
      put("wi", "wi");
      if ((num(r.v.intangible_pct) ?? 0) > 1 || (num(r.v.intangible_pct) ?? 0) < 0) fail(r.sheet, r.line, "intangible_pct must be from 0 to 100.", "intangible_pct");
      cs.capex.push(k);
    }
    counts.investments = (counts.investments ?? 0) + rs.length;
  }
  if (allowed("Expenses", "costs")) {
    const rs = rowsOf("Expenses");
    const steps: CostStep[] = rs.map((r) => {
      const st: CostStep = { from: str(r.v.from_month)! };
      const map: [keyof CostStep, string][] = [
        ["loeFixed", "loe_per_month"],
        ["loeVarBoe", "loe_per_boe"],
        ["loeOilBbl", "loe_per_bbl_oil"],
        ["loeGasMcf", "loe_per_mcf_gas"],
        ["overheadPerMonth", "overhead_per_month"],
        ["waterPerBbl", "water_per_bbl"],
      ];
      for (const [k, h] of map) if (r.v[h] !== undefined) (st as unknown as Record<string, unknown>)[k] = r.v[h];
      return st;
    });
    const dup = steps.find((s, i) => steps.findIndex((t) => t.from === s.from) !== i);
    if (dup) fail(rs[0]!.sheet, null, `${cs.name} has two Expenses rows from ${dup.from}.`);
    if (steps.length) (cs.econ ??= {}).costSteps = steps;
  }
  if (allowed("Market over time", "prices")) {
    const by = new Map<string, MarketStep>();
    for (const r of rowsOf("Market over time")) {
      const t = MARKET_TERMS.find((m) => m.term === normHeader(str(r.v.term) ?? ""));
      if (!t) {
        fail(r.sheet, r.line, `"${r.v.term}" is not a market term.`, "term");
        continue;
      }
      const from = str(r.v.from_month)!;
      const step = by.get(from) ?? { from, market: {} };
      by.set(from, step);
      if (t.key in step.market) {
        fail(r.sheet, r.line, `${cs.name} has ${t.term} from ${from} twice.`, "term");
        continue;
      }
      if (r.v.value === undefined) continue;
      const p = parseCell(t.kind, String(r.v.value), t);
      if (p.err) fail(r.sheet, r.line, `${t.term}: ${p.err}`, "value");
      else (step.market as Record<string, unknown>)[t.key] = p.v;
    }
    if (by.size) (cs.econ ??= {}).marketSteps = [...by.values()];
  }
  if (allowed("Contract prices", "prices")) {
    const steps: PriceStep[] = [];
    for (const r of rowsOf("Contract prices")) {
      const st: PriceStep = { from: str(r.v.from_month)! };
      if (str(r.v.to_month)) {
        st.to = str(r.v.to_month)!;
        if (st.to < st.from) fail(r.sheet, r.line, "to_month is before from_month.", "to_month");
      }
      for (const k of ["oil", "gas", "ngl"] as const) if (num(r.v[k]) != null) st[k] = num(r.v[k])!;
      steps.push(st);
    }
    if (steps.length) (cs.econ ??= {}).priceSteps = steps;
  }
  // Well terms: each term in its own section.
  const seenTerm = new Set<string>();
  for (const r of rowsOf("Well terms")) {
    const t = WELL_TERMS.find((m) => m.term === normHeader(str(r.v.term) ?? ""));
    if (!t) {
      fail(r.sheet, r.line, `"${r.v.term}" is not a well term (see the Columns sheet).`, "term");
      continue;
    }
    if (secs && !secs.includes(t.section)) {
      fail(r.sheet, r.line, `${t.term} is in the ${t.section} section, which this version does not hold.`, "term");
      continue;
    }
    if (seenTerm.has(t.term)) {
      fail(r.sheet, r.line, `${cs.name} has ${t.term} twice.`, "term");
      continue;
    }
    seenTerm.add(t.term);
    if (r.v.value === undefined) continue;
    const p = parseCell(t.kind, String(r.v.value), t);
    if (p.err) {
      fail(r.sheet, r.line, `${t.term}: ${p.err}`, "value");
      continue;
    }
    const econ = (cs.econ ??= {}) as Record<string, Record<string, unknown>>;
    (econ[t.group] ??= {})[t.key] = p.v;
  }
  if (cs.econ && !Object.keys(cs.econ).length) delete cs.econ;
}

/** Forecast rows onto the well: segments, curves set by hand, and the type curve. */
function applyForecast(cs: WellCase, rows: Row[], x: ApplyCtx) {
  const { fail, counts } = x;
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const stream = str(r.v.stream)! as "oil" | "gas" | "water";
    const method = cs.forecast?.[stream];
    const set = str(r.v.set) ?? (method === "manual" ? "by_hand" : "segments");
    if (set === "type_curve" && stream === "water") {
      fail(r.sheet, r.line, "A type curve has oil and gas rows only.", "stream");
      continue;
    }
    groups.set(`${stream}|${set}`, [...(groups.get(`${stream}|${set}`) ?? []), r]);
  }
  const segOf = (r: Row): Segment | null => {
    const kind = (str(r.v.kind) ?? "arps") as Segment["kind"];
    const k = str(r.v.rate_unit) === "per_month" ? 1 / DAYS_PER_MONTH : 1;
    const type = str(r.v.decline_type) ?? "nominal";
    const seg: Segment = { kind };
    let bad = false;
    const put = <K extends keyof Segment>(key: K, v: Segment[K] | undefined) => {
      if (v !== undefined) seg[key] = v;
    };
    put("months", num(r.v.months));
    if (num(r.v.months) != null && num(r.v.months)! < 0) {
      fail(r.sheet, r.line, "months is negative.", "months");
      bad = true;
    }
    put("qi", num(r.v.qi) != null ? num(r.v.qi)! * k : undefined);
    put("qEnd", num(r.v.q_end) != null ? num(r.v.q_end)! * k : undefined);
    put("slope", num(r.v.slope) != null ? num(r.v.slope)! * k : undefined);
    if ((num(r.v.qi) ?? 0) < 0) {
      fail(r.sheet, r.line, "qi is negative.", "qi");
      bad = true;
    }
    if (num(r.v.di) != null) {
      const d = nominalDecline(num(r.v.di)!, type, num(r.v.b), str(r.v.form));
      if (d.err) {
        fail(r.sheet, r.line, d.err, "di");
        bad = true;
      } else seg.di = d.v;
    }
    put("b", num(r.v.b));
    if (num(r.v.b) != null && (num(r.v.b)! < 0 || num(r.v.b)! > 5)) {
      fail(r.sheet, r.line, `b ${r.v.b} is outside 0 to 5.`, "b");
      bad = true;
    }
    if (num(r.v.dmin) != null) {
      const d = nominalDmin(num(r.v.dmin)!, type);
      if (d.err) {
        fail(r.sheet, r.line, d.err, "dmin");
        bad = true;
      } else seg.dmin = d.v;
    }
    put("form", str(r.v.form) as Segment["form"]);
    put("tau", num(r.v.tau));
    put("n", num(r.v.n));
    put("a", num(r.v.a));
    put("m", num(r.v.m));
    put("t0", num(r.v.t0));
    if (Array.isArray(r.v.rates)) seg.rates = (r.v.rates as number[]).map((v) => v * k);
    put("note", str(r.v.note));
    return bad ? null : seg;
  };
  const arpsOf = (r: Row, full: boolean, what: string): Partial<ArpsParams> | null => {
    const kind = str(r.v.kind) ?? "arps";
    if (kind !== "arps") {
      fail(r.sheet, r.line, `${what} must be an arps row (qi, di, b, dmin), not ${kind}.`, "kind");
      return null;
    }
    const s = segOf(r);
    if (!s) return null;
    const p: Partial<ArpsParams> = {};
    if (s.qi !== undefined) p.qi = s.qi;
    if (s.di !== undefined) p.di = s.di;
    if (s.b !== undefined) p.b = s.b;
    if (s.dmin !== undefined) p.dmin = s.dmin;
    if (s.form !== undefined) p.form = s.form;
    if (full) {
      const missing = (["qi", "di", "b", "dmin"] as const).filter((k) => p[k] === undefined);
      if (missing.length) {
        fail(r.sheet, r.line, `${what} needs ${missing.join(", ")}.`, missing[0]);
        return null;
      }
    }
    return p;
  };
  const tc: Partial<Record<"oil" | "gas", ArpsParams>> = {};
  for (const [key, rs] of groups) {
    const [stream, set] = key.split("|") as ["oil" | "gas" | "water", string];
    if (set === "segments") {
      const list = ordered(rs);
      const segs = list.map(segOf).filter((s): s is Segment => !!s);
      const first = list[0]!;
      const ss: SegmentedStream = { segments: segs };
      if (num(first.v.shift_months) != null) ss.shift = num(first.v.shift_months);
      if (num(first.v.end_months) != null) ss.endMonths = num(first.v.end_months);
      list.slice(1).forEach((r) => {
        if (r.v.shift_months !== undefined || r.v.end_months !== undefined) fail(r.sheet, r.line, "shift_months and end_months go on the first segment row only.");
      });
      const f = cs.forecast ?? {};
      cs.forecast = { ...f, segments: { ...(f.segments ?? {}), [stream]: ss } };
      counts.segments = (counts.segments ?? 0) + segs.length;
      continue;
    }
    if (rs.length > 1) rs.slice(1).forEach((r) => fail(r.sheet, r.line, `${cs.name} has more than one ${set} row for ${stream}.`));
    const r = rs[0]!;
    if (set === "by_hand") {
      const p = arpsOf(r, stream === "water", `The ${stream} curve set by hand`);
      if (!p) continue;
      if (stream === "water") cs.forecast = { ...(cs.forecast ?? {}), waterManual: p as ArpsParams };
      else cs[stream === "oil" ? "oilOverride" : "gasOverride"] = p;
    } else {
      const p = arpsOf(r, true, `The ${stream} type curve`);
      if (p) tc[stream as "oil" | "gas"] = p as ArpsParams;
    }
  }
  if (tc.oil || tc.gas) {
    if (!tc.oil || !tc.gas) fail("Forecast", null, `${cs.name}: a type curve needs both an oil and a gas type_curve row.`);
    else cs.typeCurve = { oil: tc.oil, gas: tc.gas };
  }
}

/** One line per problem, for the screen: "Production line 14, month: …". */
export function problemText(p: Problem): string {
  return `${p.sheet}${p.line != null ? ` line ${p.line}` : ""}${p.col ? `, ${p.col}` : ""}: ${p.msg}`;
}

/** Problems with the same message on the same sheet and column as one line: "Production lines 2-25, api: …". */
export function groupedProblems(ps: Problem[]): string[] {
  const groups = new Map<string, Problem[]>();
  for (const p of ps) {
    const k = `${p.sheet}|${p.col ?? ""}|${p.msg}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  return [...groups.values()].map((g) => {
    const p = g[0]!;
    const lines = g.map((x) => x.line).filter((x): x is number => x != null);
    if (lines.length < 2) return problemText(p);
    const runs: string[] = [];
    let start = lines[0]!;
    let prev = start;
    for (const l of [...lines.slice(1), NaN]) {
      if (l === prev + 1) {
        prev = l;
        continue;
      }
      runs.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = prev = l;
    }
    return `${p.sheet} lines ${runs.join(", ")}${p.col ? `, ${p.col}` : ""}: ${p.msg}`;
  });
}
