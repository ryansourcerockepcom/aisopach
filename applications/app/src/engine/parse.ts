// Inbox reading and the export files (rulings 66, 67). Ported read-only from the old app's
// src/reserves/{parse,xlsx,vendor-export}.ts: CSV and TSV are parsed for real; XLSX is described, not
// read, offline, since no spreadsheet library is added to the app (the Rust reads it with calamine,
// ruling 67). XLSX is a Microsoft format; no Microsoft product is used to make or read it. PDF and
// `pdftotext` are not ported: ruling 66's formats do not include them. Files are data; nothing is executed.
import {
  arpsOf,
  type CaseEcon,
  type CaseEconInput,
  EngineRefused,
  effectiveAnnualDecline,
  isSegmented,
  normalizeCategory,
  rateInSegment,
  type StreamFit,
  type StreamModel,
  streamRate,
} from "./engine.ts";

const at = <T>(xs: readonly T[], i: number) => xs[i] as T;

export const REFUSAL_HEADING = "Company analysis. Not a reserve estimate.";

// ---------- CSV ----------

export function parseCsv(text: string, delimiter?: string): string[][] {
  const t = text.replace(/^﻿/, "");
  const first = t.split("\n")[0] ?? "";
  const d =
    delimiter ??
    (first.split("\t").length > 2
      ? "\t"
      : first.split(";").length > 2 && first.split(",").length < 2
        ? ";"
        : ",");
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
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

// ---------- column detection ----------

export type Field =
  | "api"
  | "well"
  | "lease"
  | "lease_no"
  | "operator"
  | "month"
  | "oil"
  | "gas"
  | "water"
  | "ngl"
  | "days"
  | "loe"
  | "gross_rev"
  | "oil_rev"
  | "gas_rev"
  | "ngl_rev"
  | "taxes"
  | "net"
  | "capex"
  | "product"
  | "volume"
  | "value"
  | "description"
  | "amount"
  | "lat"
  | "lon"
  | "county"
  | "state"
  | "wi"
  | "nri"
  | "category";
export const FIELD_LABEL: Record<Field, string> = {
  api: "API / UWI",
  well: "Well name",
  lease: "Lease / property",
  lease_no: "Lease number",
  operator: "Operator",
  month: "Production month / date",
  oil: "Oil (bbl)",
  gas: "Gas (mcf)",
  water: "Water (bbl)",
  ngl: "NGL (bbl)",
  days: "Days on",
  loe: "LOE ($)",
  gross_rev: "Gross revenue ($)",
  oil_rev: "Oil revenue ($)",
  gas_rev: "Gas revenue ($)",
  ngl_rev: "NGL revenue ($)",
  taxes: "Production taxes ($)",
  net: "Net ($)",
  capex: "Capex ($)",
  product: "Product (long layout)",
  volume: "Volume (long layout)",
  value: "Value ($, long layout)",
  description: "Line description",
  amount: "Amount ($)",
  lat: "Latitude",
  lon: "Longitude",
  county: "County",
  state: "State",
  wi: "Working interest",
  nri: "Net revenue interest",
  category: "Reserve category",
};
export type Mapping = Partial<Record<Field, number>>;
const SYN: [Field, RegExp][] = [
  ["api", /^(api|uwi|api\s*(#|no|number|10|12|14)|api_?num|well\s*api)$/i],
  ["api", /\bapi\b/i],
  ["api", /\buwi\b/i],
  [
    "lease_no",
    /lease\s*(no|#|number|id|code)|propnum|prop\s*num|property\s*(no|#|id|code)|case\s*(id|no)/i,
  ],
  ["well", /^(well|well\s*name|wellname|well_name|name)$/i],
  ["well", /well\s*name|case\s*name|wellname/i],
  [
    "lease",
    /^(lease|lease\s*name|property|property\s*name|unit|prospect|case)$/i,
  ],
  ["lease", /lease\s*name|property\s*name|lease/i],
  ["operator", /operator|oper\b/i],
  [
    "month",
    /^(p_?date|prod\s*(month|date|period|dt)|production\s*(month|date|period)|month|date|period|yyyymm|prod_?mo|sales\s*(month|date)|service\s*(month|date)|accounting\s*(month|period))$/i,
  ],
  ["month", /prod\w*\s*(month|date|period)|\bmonth\b|\bdate\b|period/i],
  [
    "oil",
    /^(oil|oil\s*\(?bbls?\)?|oil\s*prod\w*|oil\s*vol\w*|crude|gross\s*oil|net\s*oil|oil_?bbl|bbls?)$/i,
  ],
  ["oil", /\boil\b(?!.*(price|rev|\$|value|sales))/i],
  [
    "gas",
    /^(gas|gas\s*\(?mcf\)?|gas\s*prod\w*|gas\s*vol\w*|gross\s*gas|net\s*gas|gas_?mcf|mcf)$/i,
  ],
  ["gas", /\bgas\b(?!.*(price|rev|\$|value|sales|lift))/i],
  ["water", /\b(water|wtr|bw|bbls?\s*water)\b/i],
  ["ngl", /\bngls?\b|plant\s*products?/i],
  ["days", /days\s*(on|prod\w*)?|\bdays\b/i],
  [
    "loe",
    /\b(loe|lease\s*operating|operating\s*(expense|cost)s?|opex|lifting\s*cost|lease\s*op\w*)\b/i,
  ],
  [
    "oil_rev",
    /\b(oil|crude|cond\w*)\b.*\b(rev\w*|value|sales|amount|income|proceeds|\$)\b|\b(rev\w*|value|sales|income)\b.*\boil\b/i,
  ],
  [
    "gas_rev",
    /\b(gas|resid\w*|casinghead)\b.*\b(rev\w*|value|sales|amount|income|proceeds|\$)\b|\b(rev\w*|value|sales|income)\b.*\bgas\b/i,
  ],
  [
    "ngl_rev",
    /\b(ngls?|plant\s*products?|liquids?)\b.*\b(rev\w*|value|sales|amount|income|proceeds|\$)\b/i,
  ],
  [
    "gross_rev",
    /gross\s*(rev\w*|value|sales|amount|\$)|\brevenue\b|sales\s*value|gross\s*proceeds/i,
  ],
  ["taxes", /\b(sev\w*|production|ad\s*val\w*|severance)?\s*tax(es)?\b/i],
  [
    "net",
    /net\s*(rev\w*|value|amount|check|proceeds|\$)|check\s*amount|owner\s*net|net\s*to\s*owner/i,
  ],
  [
    "capex",
    /capex|capital|drilling|workover|afe|completion\s*cost|intangible|tangible/i,
  ],
  ["product", /^(product|prod|commodity|product\s*code|prod\s*code|type)$/i],
  [
    "volume",
    /^(volume|vol|quantity|qty|units|owner\s*volume|gross\s*volume|net\s*volume)$/i,
  ],
  [
    "value",
    /^(value|amount|owner\s*value|net\s*value|gross\s*value|dollars|\$)$/i,
  ],
  [
    "category",
    /reserve\s*(cat|class)|res[_\s]?cat|^(category|class)$|reserves?\s*category/i,
  ],
  [
    "description",
    /descr\w*|line\s*item|expense\s*(type|category)|account\s*(name|desc)|category|memo|detail/i,
  ],
  ["amount", /^(amount|amt|total|charge|expense|cost|dollars)$/i],
  ["lat", /^(lat|latitude|surf\w*\s*lat\w*|lat_?deg)$/i],
  ["lat", /latitude|\blat\b/i],
  ["lon", /^(lon|long|longitude|surf\w*\s*lon\w*|lon_?deg|lng)$/i],
  ["lon", /longitude|\blong?\b/i],
  ["county", /county/i],
  ["state", /^state$|state\s*(code|name)/i],
  ["wi", /^(wi|working\s*interest|w\.i\.)$/i],
  [
    "nri",
    /^(nri|net\s*revenue\s*interest|n\.r\.i\.|royalty\s*interest|decimal\s*interest|owner\s*decimal)$/i,
  ],
];
export type Layout = "wide" | "long_product" | "long_description" | "unknown";
export interface DetectResult {
  headerRow: number;
  headers: string[];
  mapping: Mapping;
  layout: Layout;
  confidence: number;
  signature: string;
  notes: string[];
}
const NUMERIC_FIELDS: Field[] = [
  "oil",
  "gas",
  "water",
  "ngl",
  "loe",
  "gross_rev",
  "taxes",
  "net",
  "capex",
  "amount",
  "volume",
  "value",
  "days",
  "lat",
  "lon",
  "wi",
  "nri",
];
export function detectColumns(rows: string[][]): DetectResult {
  let best: DetectResult = {
    headerRow: 0,
    headers: rows[0] ?? [],
    mapping: {},
    layout: "unknown",
    confidence: 0,
    signature: "",
    notes: [],
  };
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const hdr = at(rows, r).map((h) => (h ?? "").toString().trim());
    if (hdr.filter((h) => h && !/^[-\d.,$%\s()]+$/.test(h)).length < 2)
      continue;
    const mapping: Mapping = {};
    const taken = new Set<number>();
    for (const [field, re] of SYN) {
      if (mapping[field] !== undefined) continue;
      const idx = hdr.findIndex((h, i) => h && !taken.has(i) && re.test(h));
      if (idx >= 0) {
        mapping[field] = idx;
        taken.add(idx);
      }
    }
    const data = rows.slice(r + 1, r + 12);
    const numeric = (i: number | undefined) =>
      i === undefined
        ? false
        : data.filter((d) => d[i] !== undefined && d[i] !== "").length > 0 &&
          data.every(
            (d) =>
              d[i] === undefined ||
              d[i] === "" ||
              /^[-\s$(),.\d%]+$/.test(String(d[i])),
          );
    for (const f of NUMERIC_FIELDS)
      if (mapping[f] !== undefined && !numeric(mapping[f])) delete mapping[f];
    if (
      mapping.description !== undefined &&
      mapping.amount === undefined &&
      mapping.value !== undefined &&
      mapping.product === undefined
    ) {
      mapping.amount = mapping.value;
      delete mapping.value;
    }
    const hasKey =
      mapping.api !== undefined ||
      mapping.well !== undefined ||
      mapping.lease !== undefined ||
      mapping.lease_no !== undefined;
    const monthCol = mapping.month;
    const hasMonth =
      monthCol !== undefined &&
      data.some((d) => parseMonth(d[monthCol]) !== null);
    let layout: Layout = "unknown";
    let conf = 0;
    if (
      hasMonth &&
      (mapping.oil !== undefined ||
        mapping.gas !== undefined ||
        mapping.loe !== undefined ||
        mapping.gross_rev !== undefined ||
        mapping.net !== undefined)
    ) {
      layout = "wide";
      conf =
        0.6 +
        (hasKey ? 0.2 : 0) +
        (mapping.oil !== undefined && mapping.gas !== undefined ? 0.1 : 0) +
        (mapping.loe !== undefined ? 0.1 : 0);
    } else if (
      hasMonth &&
      mapping.product !== undefined &&
      (mapping.volume !== undefined || mapping.value !== undefined)
    ) {
      layout = "long_product";
      conf = 0.7 + (hasKey ? 0.2 : 0);
    } else if (
      hasMonth &&
      mapping.description !== undefined &&
      mapping.amount !== undefined
    ) {
      layout = "long_description";
      conf = 0.65 + (hasKey ? 0.2 : 0);
    } else if (
      hasKey &&
      (mapping.lat !== undefined || mapping.wi !== undefined)
    ) {
      layout = "wide";
      conf = 0.4;
    }
    const notes: string[] = [];
    if (!hasKey)
      notes.push(
        "No API / well / lease column found — rows will attach to the case chosen at import time.",
      );
    if (!hasMonth) notes.push("No production month column recognised.");
    const res: DetectResult = {
      headerRow: r,
      headers: hdr,
      mapping,
      layout,
      confidence: Math.min(1, conf),
      signature: hdr
        .filter(Boolean)
        .map((h) => h.toLowerCase().replace(/\s+/g, " "))
        .join("|"),
      notes,
    };
    if (res.confidence > best.confidence) best = res;
    if (best.confidence >= 0.9) break;
  }
  return best;
}

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const excelSerialToIso = (n: number) =>
  new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000)
    .toISOString()
    .slice(0, 10);
export function parseMonth(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  let s = String(v).trim();
  if (!s) return null;
  if (/^\d{5}(\.\d+)?$/.test(s) && Number(s) > 20000 && Number(s) < 80000)
    s = excelSerialToIso(Number(s));
  let m = s.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?(?:[T\s].*)?$/);
  if (m) return `${m[1]}-${(m[2] as string).padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) return `${m[3]}-${(m[1] as string).padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[-/.](\d{4})$/);
  if (m) return `${m[2]}-${(m[1] as string).padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/);
  if (m) return `20${m[3]}-${(m[1] as string).padStart(2, "0")}`;
  m = s.match(/^(\d{4})(\d{2})$/);
  if (m) return `${m[1]}-${m[2]}`;
  m = s.match(/^([A-Za-z]{3})[A-Za-z]*[-\s/']*(\d{2}|\d{4})$/);
  if (m) {
    const mi = MONTHS.indexOf((m[1] as string).toLowerCase());
    if (mi >= 0)
      return `${(m[2] as string).length === 2 ? `20${m[2]}` : m[2]}-${String(mi + 1).padStart(2, "0")}`;
  }
  m = s.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{2,4})$/);
  if (m) {
    const mi = MONTHS.indexOf((m[2] as string).toLowerCase());
    if (mi >= 0)
      return `${(m[3] as string).length === 2 ? `20${m[3]}` : m[3]}-${String(mi + 1).padStart(2, "0")}`;
  }
  const d = new Date(s);
  if (!Number.isNaN(d.getTime()) && d.getUTCFullYear() > 1950)
    return d.toISOString().slice(0, 7);
  return null;
}
export const num = (v: unknown): number => {
  if (v === undefined || v === null) return 0;
  let s = String(v).trim();
  if (!s || s === "-" || s === "—") return 0;
  const neg = /^\(.*\)$/.test(s) || s.startsWith("-");
  s = s.replace(/[^0-9.]/g, "");
  const n = Number(s);
  return Number.isFinite(n) ? (neg ? -n : n) : 0;
};
export const cleanApi = (v: unknown) => {
  const s = String(v ?? "").replace(/[^0-9]/g, "");
  return s.length >= 10 ? s.slice(0, 14) : s.length >= 8 ? s : "";
};

export interface RecKey {
  api: string;
  well: string;
  lease: string;
  leaseNo: string;
  operator: string;
  lat?: number;
  lon?: number;
  county?: string;
  state?: string;
  wi?: number;
  nri?: number;
  category?: string;
}
export interface ProdRec extends RecKey {
  month: string;
  oil: number;
  gas: number;
  water: number;
  ngl: number;
  days: number;
}
export interface CostRec {
  api: string;
  well: string;
  lease: string;
  leaseNo: string;
  operator: string;
  month: string;
  loe: number;
  grossRev: number;
  taxes: number;
  net: number;
  capex: number;
  oilRev?: number;
  gasRev?: number;
  nglRev?: number;
  otherRev?: number;
  oilVol?: number;
  gasVol?: number;
  nglVol?: number;
  description?: string;
}
export interface Extracted {
  production: ProdRec[];
  costs: CostRec[];
  keys: RecKey[];
  warnings: string[];
}
type LineClass =
  | "loe"
  | "taxes"
  | "oil_rev"
  | "gas_rev"
  | "ngl_rev"
  | "gross_rev"
  | "capex"
  | "skip";
const classifyLine = (desc: string): LineClass => {
  const d = desc.toLowerCase();
  if (/sever|ad val|production tax|conservation|gpt|excise|tax/.test(d))
    return "taxes";
  if (
    /capex|capital|afe|workover|drill|complet|frac|recomplet|plug|abandon|p&a|tangible|intangible|facilit/.test(
      d,
    )
  )
    return "capex";
  if (
    /loe|lease op|operating|pumper|chemical|electric|power|compress|repair|maint|saltwater|swd|disposal|haul|treat|supervision|overhead|copas|insurance|road|rental|contract labor|supplies|fuel|gauge|well service|expense/.test(
      d,
    )
  )
    return "loe";
  if (/\bngls?\b|plant\s*products?|plant\s*liquids?/.test(d)) return "ngl_rev";
  if (/\boil\b|crude|condensate/.test(d)) return "oil_rev";
  if (/\bgas\b|casinghead|residue/.test(d)) return "gas_rev";
  if (/revenue|sales|proceeds/.test(d)) return "gross_rev";
  return "skip";
};
const revFields = (cls: LineClass, amt: number) => ({
  grossRev: amt,
  oilRev: cls === "oil_rev" ? amt : 0,
  gasRev: cls === "gas_rev" ? amt : 0,
  nglRev: cls === "ngl_rev" ? amt : 0,
  otherRev: cls === "gross_rev" ? amt : 0,
});
export function extract(rows: string[][], det: DetectResult): Extracted {
  const m = det.mapping;
  const get = (r: string[], f: Field) => {
    const i = m[f];
    return i === undefined ? "" : String(r[i] ?? "").trim();
  };
  const pct = (s: string) => {
    const n = num(s);
    return n > 1 ? n / 100 : n;
  };
  const production: ProdRec[] = [];
  const costs: CostRec[] = [];
  const warnings: string[] = [];
  const keys = new Map<string, RecKey>();
  const keyOf = (r: string[]): RecKey => {
    const k: RecKey = {
      api: cleanApi(get(r, "api")),
      well: get(r, "well"),
      lease: get(r, "lease"),
      leaseNo: get(r, "lease_no"),
      operator: get(r, "operator"),
      lat: m.lat !== undefined ? num(get(r, "lat")) || undefined : undefined,
      lon: m.lon !== undefined ? num(get(r, "lon")) || undefined : undefined,
      county: get(r, "county") || undefined,
      state: get(r, "state") || undefined,
      wi: m.wi !== undefined ? pct(get(r, "wi")) : undefined,
      nri: m.nri !== undefined ? pct(get(r, "nri")) : undefined,
      category: get(r, "category") || undefined,
    };
    const id = k.api || k.well || k.leaseNo || k.lease || "_";
    const e = keys.get(id);
    if (!e) keys.set(id, k);
    else
      Object.assign(e, {
        ...k,
        ...Object.fromEntries(Object.entries(e).filter(([, v]) => v)),
      });
    return k;
  };
  for (const r of rows.slice(det.headerRow + 1)) {
    if (!r || r.every((c) => !String(c ?? "").trim())) continue;
    if (
      /total|subtotal|grand/i.test(r.join(" ").slice(0, 40)) &&
      !get(r, "month")
    )
      continue;
    const month = parseMonth(get(r, "month"));
    const k = keyOf(r);
    if (!month) {
      if (m.lat !== undefined || m.wi !== undefined) continue;
      warnings.push(`Row skipped (no month): ${r.slice(0, 4).join(" | ")}`);
      continue;
    }
    const base = {
      api: k.api,
      well: k.well,
      lease: k.lease,
      leaseNo: k.leaseNo,
      operator: k.operator,
      month,
    };
    if (det.layout === "wide") {
      if (m.oil !== undefined || m.gas !== undefined || m.water !== undefined)
        production.push({
          ...k,
          ...base,
          oil: num(get(r, "oil")),
          gas: num(get(r, "gas")),
          water: num(get(r, "water")),
          ngl: num(get(r, "ngl")),
          days: num(get(r, "days")),
        });
      const hasMoney = (
        [
          "loe",
          "gross_rev",
          "oil_rev",
          "gas_rev",
          "ngl_rev",
          "taxes",
          "net",
          "capex",
        ] as Field[]
      ).some((f) => m[f] !== undefined);
      if (hasMoney) {
        const oilRev = num(get(r, "oil_rev"));
        const gasRev = num(get(r, "gas_rev"));
        const nglRev = num(get(r, "ngl_rev"));
        const stated = num(get(r, "gross_rev"));
        const grossRev = stated || oilRev + gasRev + nglRev;
        costs.push({
          ...base,
          loe: num(get(r, "loe")),
          grossRev,
          oilRev,
          gasRev,
          nglRev,
          otherRev: Math.max(0, grossRev - oilRev - gasRev - nglRev),
          oilVol: num(get(r, "oil")),
          gasVol: num(get(r, "gas")),
          nglVol: num(get(r, "ngl")),
          taxes: num(get(r, "taxes")),
          net: num(get(r, "net")),
          capex: num(get(r, "capex")),
        });
      }
    } else if (det.layout === "long_product") {
      const p = get(r, "product").toLowerCase();
      const vol = num(get(r, "volume"));
      const val = num(get(r, "value"));
      const rec: ProdRec = {
        ...base,
        oil: 0,
        gas: 0,
        water: 0,
        ngl: 0,
        days: 0,
      };
      if (/oil|crude|cond/.test(p)) rec.oil = vol;
      else if (/gas|mcf|resid/.test(p)) rec.gas = vol;
      else if (/ngl|plant|liquid/.test(p)) rec.ngl = vol;
      else if (/water|wtr/.test(p)) rec.water = vol;
      else if (/loe|expense|opex|operating/.test(p)) {
        costs.push({
          ...base,
          loe: Math.abs(val),
          grossRev: 0,
          taxes: 0,
          net: 0,
          capex: 0,
          description: p,
        });
        continue;
      } else if (/tax/.test(p)) {
        costs.push({
          ...base,
          loe: 0,
          grossRev: 0,
          taxes: Math.abs(val),
          net: 0,
          capex: 0,
          description: p,
        });
        continue;
      }
      if (vol) production.push(rec);
      if (val && (rec.oil || rec.gas || rec.ngl))
        costs.push({
          ...base,
          loe: 0,
          grossRev: val,
          taxes: 0,
          net: 0,
          capex: 0,
          oilRev: rec.oil ? val : 0,
          gasRev: rec.gas ? val : 0,
          nglRev: rec.ngl ? val : 0,
          otherRev: 0,
          oilVol: rec.oil,
          gasVol: rec.gas,
          nglVol: rec.ngl,
          description: p,
        });
    } else if (det.layout === "long_description") {
      const desc = get(r, "description");
      const amt = num(get(r, "amount"));
      const cls = classifyLine(desc);
      if (cls === "skip" || !amt) continue;
      const isRev =
        cls === "oil_rev" ||
        cls === "gas_rev" ||
        cls === "ngl_rev" ||
        cls === "gross_rev";
      costs.push({
        ...base,
        loe: cls === "loe" ? Math.abs(amt) : 0,
        taxes: cls === "taxes" ? Math.abs(amt) : 0,
        net: 0,
        capex: cls === "capex" ? Math.abs(amt) : 0,
        ...(isRev ? revFields(cls, Math.abs(amt)) : { grossRev: 0 }),
        oilVol: num(get(r, "oil")),
        gasVol: num(get(r, "gas")),
        description: desc,
      });
      if (m.oil !== undefined || m.gas !== undefined)
        production.push({
          ...base,
          oil: num(get(r, "oil")),
          gas: num(get(r, "gas")),
          water: num(get(r, "water")),
          ngl: 0,
          days: num(get(r, "days")),
        });
    }
  }
  const agg = <
    T extends {
      api: string;
      well: string;
      lease: string;
      leaseNo: string;
      month: string;
    },
  >(
    list: T[],
    fields: (keyof T)[],
  ) => {
    const mm = new Map<string, T>();
    for (const x of list) {
      const id = `${x.api}|${x.well}|${x.leaseNo}|${x.lease}|${x.month}`;
      const e = mm.get(id);
      if (!e) mm.set(id, { ...x });
      else
        for (const f of fields)
          (e[f] as number) = ((e[f] as number) ?? 0) + ((x[f] as number) ?? 0);
    }
    return [...mm.values()];
  };
  return {
    production: agg(production, ["oil", "gas", "water", "ngl", "days"]),
    costs: agg(costs, [
      "loe",
      "grossRev",
      "oilRev",
      "gasRev",
      "nglRev",
      "otherRev",
      "oilVol",
      "gasVol",
      "nglVol",
      "taxes",
      "net",
      "capex",
    ]),
    keys: [...keys.values()],
    warnings: warnings.slice(0, 50),
  };
}
export function vendorHint(headers: string[]): string | null {
  const h = headers.map((x) => x.toLowerCase());
  if (h.includes("propnum") || h.includes("p_date")) return "ARIES";
  if (h.some((x) => /case\s*name|phdwin|econ\s*id/.test(x))) return "PHDWin";
  if (
    h.some((x) => /owner\s*(decimal|volume|value)|check\s*(no|number)/.test(x))
  )
    return "EnergyLink / revenue statement";
  if (h.some((x) => /afe|jib|joint/.test(x))) return "JIB";
  return null;
}

// ---------- the inbox's decisions (ruling 66) ----------

export type ImportStatus =
  | "pending"
  | "ready"
  | "needs_mapping"
  | "failed"
  | "ignored"
  | "applied";
export const READY_CONFIDENCE = 0.85;
export interface Analyzed {
  status: ImportStatus;
  det: DetectResult | null;
  vendor: string | null;
  rows: string[][];
  extracted: Extracted | null;
  reason: string | null;
}
/** Over the row or byte limit is refused whole, never truncated (ruling 66, defect 27). */
export function analyzeText(
  text: string,
  limits: { maxRows: number; maxBytes: number },
  remembered?: (
    signature: string,
  ) => { mapping: Mapping; layout: Layout; headerRow: number } | null,
): Analyzed {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > limits.maxBytes)
    return {
      status: "failed",
      det: null,
      vendor: null,
      rows: [],
      extracted: null,
      reason: `The file is ${bytes.toLocaleString("en-US")} bytes, over the limit of ${limits.maxBytes.toLocaleString("en-US")}. Refused whole.`,
    };
  const rows = parseCsv(text);
  if (rows.length > limits.maxRows)
    return {
      status: "failed",
      det: null,
      vendor: null,
      rows: [],
      extracted: null,
      reason: `The file has ${rows.length.toLocaleString("en-US")} rows, over the limit of ${limits.maxRows.toLocaleString("en-US")}. Refused whole, not truncated.`,
    };
  if (!rows.length)
    return {
      status: "failed",
      det: null,
      vendor: null,
      rows: [],
      extracted: null,
      reason: "The file has no rows.",
    };
  let det = detectColumns(rows);
  const known = remembered?.(det.signature);
  if (known)
    det = {
      ...det,
      mapping: known.mapping,
      layout: known.layout,
      headerRow: known.headerRow,
      confidence: 1,
      notes: [...det.notes, "Mapping remembered from this file layout."],
    };
  const ready = det.confidence >= READY_CONFIDENCE && det.layout !== "unknown";
  return {
    status: ready ? "ready" : "needs_mapping",
    det,
    vendor: vendorHint(det.headers),
    rows,
    extracted: ready ? extract(rows, det) : null,
    reason: null,
  };
}
/** Ruling 66: match by API, then lease number, then name. */
export function matchCase<
  T extends {
    id: string;
    api: string | null;
    leaseNo?: string | null;
    name: string;
  },
>(
  k: { api: string; leaseNo: string; well: string; lease: string },
  cases: T[],
): T | null {
  if (k.api) {
    const m = cases.find((c) => c.api && cleanApi(c.api) === k.api);
    if (m) return m;
  }
  if (k.leaseNo) {
    const m = cases.find((c) => c.leaseNo === k.leaseNo);
    if (m) return m;
  }
  const name = (k.well || k.lease).toLowerCase();
  if (name) {
    const m = cases.find((c) => c.name.toLowerCase() === name);
    if (m) return m;
  }
  return null;
}
/** Ruling 66, defect 27: a new case with no NRI is unusable with a warning, and a missing category needs a choice. */
export function newCaseProblems(
  k: RecKey,
  chosenCategory?: string | null,
): string[] {
  const out: string[] = [];
  if (k.nri == null || !(k.nri > 0))
    out.push(
      `${k.well || k.lease || k.api}: no NRI in the file, so the new case is unusable until one is entered.`,
    );
  if (!normalizeCategory(chosenCategory ?? k.category))
    out.push(
      `${k.well || k.lease || k.api}: the reserve category "${k.category ?? ""}" is missing or not recognised, and needs a choice.`,
    );
  return out;
}
/** The third party's forecast parameters from the PHDWin flat table in ruling 67's form, marked as theirs. */
export function readThirdPartyForecast(rows: string[][]): {
  name: string;
  qiOil: number;
  diOil: number;
  bOil: number;
  dminOil: number;
  flattened: boolean;
}[] {
  const h = (rows[0] ?? []).map((x) => x.trim());
  const col = (n: string) => h.indexOf(n);
  if (col("Case Name") < 0 || col("Oil Qi (bbl/d)") < 0)
    throw new EngineRefused(
      "not_a_forecast_table",
      "This is not a forecast table in the form the export writes.",
    );
  const cell = (r: string[], n: string) => r[col(n)] ?? "";
  return rows.slice(1).map((r) => ({
    name: cell(r, "Case Name"),
    qiOil: num(cell(r, "Oil Qi (bbl/d)")),
    diOil: num(cell(r, "Oil Di Nominal")),
    bOil: num(cell(r, "Oil b")),
    dminOil: num(cell(r, "Oil Dmin (%/yr)")) / 100,
    flattened: cell(r, "FLATTENED") === "Y",
  }));
}

// ---------- exports (ruling 67) ----------

/** Ruling 67, defect 28: a text cell beginning =, +, -, @ is escaped; a negative number stays a number. */
export function csvCell(v: unknown): string {
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csvRow = (vals: unknown[]) => vals.map(csvCell).join(",");
const n = (v: number | null | undefined, d = 4): number | string =>
  v == null || !Number.isFinite(v) ? "" : Number(v.toFixed(d));
const mmYYYY = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;

export interface ExportCase {
  propnum: string;
  name: string;
  lease: string;
  api: string;
  state: string;
  county: string;
  basin: string;
  category: string;
  interest: string;
  input: CaseEconInput;
  econ: CaseEcon;
}
const flattened = (c: ExportCase) =>
  isSegmented(c.input.forecast.oil) ||
  isSegmented(c.input.forecast.gas) ||
  (c.input.ownership?.steps.length ?? 0) > 1;
const ARIES_MONTHLY_CAP = 600;
const ariesDe = (s: StreamFit, rate: number) =>
  n(effectiveAnnualDecline({ ...s, qi: rate }, 0) * 100, 2);
/** The decline over the next year from the forecast start, not from first production: the line starts at today's rate. */
const ariesDeNow = (s: StreamFit, t: number) =>
  n(effectiveAnnualDecline(s, t + 0.5) * 100, 2);
function ariesLines(
  kw: "OIL" | "GAS",
  s: StreamModel,
  t: number,
  unit: string,
): string[] {
  // Ruling 67, defect 28: segments leave as sequential forecast lines, never as their last Arps.
  if (isSegmented(s)) {
    let carry = streamRate(s, t + 0.5);
    return s.segments.flatMap((seg) => {
      const qi = seg.qi ?? carry;
      const life = seg.months ? `${seg.months} MO` : "LIFE";
      carry = seg.qEnd ?? qi;
      // ARIES has no line for a stretched exponential, a Duong curve or a typed table: they leave as one flat
      // line a month for their length (at most 50 years), which ARIES reads back to the same volumes.
      if (seg.kind === "sedm" || seg.kind === "duong" || seg.kind === "table") {
        const len = Math.min(ARIES_MONTHLY_CAP, seg.months ?? (seg.kind === "table" && seg.rates?.length ? seg.rates.length : ARIES_MONTHLY_CAP));
        const lines: string[] = [];
        for (let k = 0; k < len; k++) lines.push(`${kw} ${n(rateInSegment(seg, qi, k + 0.5), 3)} X ${unit} 1 MO FLAT 0`);
        carry = rateInSegment(seg, qi, len);
        return lines;
      }
      if (seg.kind === "flat")
        return `${kw} ${n(qi, 3)} X ${unit} ${life} FLAT 0`;
      if (seg.kind === "ramp")
        return `${kw} ${n(qi, 3)} ${n(seg.qEnd ?? qi, 3)} ${unit} ${life} LIN`;
      if (seg.kind === "linear")
        return `${kw} ${n(qi, 3)} X ${unit} ${life} LIN ${n(seg.slope ?? 0, 3)}`;
      const a = {
        qi,
        di: seg.di ?? 0.3,
        b: seg.b ?? 0.8,
        dmin: seg.dmin ?? 0.06,
        form: seg.form,
      };
      return `${kw} ${n(qi, 3)} X ${unit} ${life} B/${n(a.b, 2)} ${ariesDe(a, qi)} EXP ${n(a.dmin * 100, 2)}`;
    });
  }
  const rate = streamRate(s, t + 0.5);
  if (rate <= 0) return [];
  return [
    s.b === 0
      ? `${kw} ${n(rate, 3)} X ${unit} TO LIFE EXP ${ariesDeNow(s, t)}`
      : `${kw} ${n(rate, 3)} X ${unit} TO LIFE B/${n(s.b, 2)} ${ariesDeNow(s, t)} EXP ${n((s.dmin ?? 0.06) * 100, 2)}`,
  ];
}
export function ariesExport(
  cases: ExportCase[],
  asOf: string,
  deck: string,
): { property: string; economic: string; readme: string } {
  const prop = [
    REFUSAL_HEADING,
    csvRow([
      "PROPNUM",
      "PROPNAME",
      "LEASE",
      "API",
      "STATE",
      "COUNTY",
      "BASIN",
      "RSV_CAT",
      "INTEREST",
      "WI",
      "NRI",
      "START",
      "PV10_COMPANY_ANALYSIS",
    ]),
  ];
  const econ = [
    REFUSAL_HEADING,
    csvRow([
      "PROPNUM",
      "SECTION",
      "SEQUENCE",
      "QUALIFIER",
      "KEYWORD",
      "EXPRESSION",
    ]),
  ];
  for (const c of cases) {
    const m = c.input.market;
    const start = c.econ.firstMonth;
    prop.push(
      csvRow([
        c.propnum,
        c.name,
        c.lease,
        c.api,
        c.state,
        c.county,
        c.basin,
        c.category,
        c.interest,
        n(c.input.wi, 6),
        n(c.input.nri, 6),
        mmYYYY(start),
        n(c.econ.pv["10"] ?? 0, 0),
      ]),
    );
    let seq = 0;
    const line = (section: number, keyword: string, expr: string) => {
      seq++;
      econ.push(csvRow([c.propnum, section, seq, "FME", keyword, expr]));
    };
    line(2, "START", mmYYYY(start));
    const t = c.input.forecast.tStart;
    for (const [kw, s, unit] of [
      ["OIL", c.input.forecast.oil, "B/D"],
      ["GAS", c.input.forecast.gas, "M/D"],
    ] as const)
      for (const l of ariesLines(kw, s, t, unit)) line(2, kw, l.slice(4));
    if (m.ngl_yield_bbl_per_mmcf > 0)
      line(
        2,
        "NGL/GAS",
        `${n(m.ngl_yield_bbl_per_mmcf / 1000, 4)} X B/M TO LIFE FLAT`,
      );
    line(4, "PRI/OIL", `${n(m.oil_diff, 2)} X $/B TO LIFE PC 0`);
    line(4, "PAJ/GAS", `${n(m.gas_diff, 2)} X $/M TO LIFE PC 0`);
    line(4, "BTU", `${n(m.btu_factor, 3)} X FRAC TO LIFE FLAT`);
    // Ruling 67, defect 28: every ownership step leaves as a dated NET line.
    const steps = c.input.ownership?.steps?.length
      ? c.input.ownership.steps
      : [
          {
            trigger: "start" as const,
            wi: c.input.wi,
            nri: c.input.nri,
            month: null,
          },
        ];
    for (const s of steps) {
      if (s.trigger === "lease_end") {
        line(
          5,
          "NET",
          `0 0 X FRAC ${s.month ? mmYYYY(s.month) : "AD"} LEASE END`,
        );
        continue;
      }
      const when =
        s.trigger === "start"
          ? "TO LIFE"
          : s.trigger === "month" && s.month
            ? `${mmYYYY(s.month)} TO LIFE`
            : `AFTER PAYOUT ${c.econ.reversionMonth ? mmYYYY(c.econ.reversionMonth) : ""}`.trim();
      line(
        5,
        "NET",
        `${n(s.wi, 6)} ${n(s.nri ?? c.input.nri, 6)} X FRAC ${when}`,
      );
    }
    const esc = n((c.input.costEscPct ?? 0) * 100, 2);
    line(6, "STX/OIL", `${n(m.sev_tax_oil_pct * 100, 3)} X % TO LIFE`);
    line(6, "STX/GAS", `${n(m.sev_tax_gas_pct * 100, 3)} X % TO LIFE`);
    if (m.ad_val_pct) line(6, "ATX", `${n(m.ad_val_pct * 100, 3)} X % TO LIFE`);
    if (c.input.loeFixed)
      line(6, "OPC/T", `${n(c.input.loeFixed, 2)} X $/M TO LIFE PC ${esc}`);
    if (c.input.loeVarBoe)
      line(6, "OPC/BOE", `${n(c.input.loeVarBoe, 3)} X $/B TO LIFE PC ${esc}`);
    if (c.input.overheadPerMonth)
      line(
        6,
        "OPC/OH",
        `${n(c.input.overheadPerMonth, 2)} X $/M TO LIFE PC ${esc}`,
      );
    for (const k of c.input.capex)
      line(
        8,
        "INV",
        `${n(k.usd / 1000, 3)} X M$ ${mmYYYY(k.month)} ${k.note ?? ""}`.trim(),
      );
    if (c.input.aroUsd)
      line(9, "ABAN", `${n(c.input.aroUsd / 1000, 3)} X M$ TO LIFE`);
  }
  const readme = [
    REFUSAL_HEADING,
    "",
    `Reserves workbench export for ARIES, as of ${asOf}, deck ${deck}, ${cases.length} cases.`,
    "AC_PROPERTY.csv: one row per case (PROPNUM is the API number where one exists).",
    "AC_ECONOMIC.csv: keyword lines by section (2 production, 4 pricing, 5 ownership, 6 expense, 8 investment, 9 abandonment).",
    "Segments are sequential forecast lines and ownership steps are dated NET lines.",
    "Load the price deck separately. Check the first case against the engineer's ARIES version before a bulk load.",
  ].join("\n");
  return { property: prop.join("\r\n"), economic: econ.join("\r\n"), readme };
}
export function phdwinExport(cases: ExportCase[]): {
  table: string;
  readme: string;
} {
  const lines = [
    REFUSAL_HEADING,
    csvRow([
      "Case Name",
      "Lease",
      "API",
      "State",
      "County",
      "Basin",
      "Reserve Category",
      "Interest Type",
      "WI",
      "NRI",
      "Forecast Start",
      "Oil Qi (bbl/d)",
      "Oil Di Nominal",
      "Oil b",
      "Oil Dmin (%/yr)",
      "Gas Qi (mcf/d)",
      "Gas Di Nominal",
      "Gas b",
      "Gas Dmin (%/yr)",
      "Oil Diff ($/bbl)",
      "Gas Diff ($/MMBtu)",
      "BTU Factor",
      "Fixed LOE ($/mo)",
      "Variable LOE ($/BOE)",
      "Overhead ($/mo)",
      "Capex Total ($)",
      "ARO ($)",
      "PV10_COMPANY_ANALYSIS",
      "FLATTENED",
    ]),
  ];
  let flat = 0;
  for (const c of cases) {
    const t = c.input.forecast.tStart;
    const o = arpsOf(c.input.forecast.oil);
    const g = arpsOf(c.input.forecast.gas);
    const f = flattened(c);
    if (f) flat++;
    lines.push(
      csvRow([
        c.name,
        c.lease,
        c.api,
        c.state,
        c.county,
        c.basin,
        c.category,
        c.interest,
        n(c.input.wi, 6),
        n(c.input.nri, 6),
        c.econ.firstMonth,
        n(streamRate(c.input.forecast.oil, t + 0.5), 3),
        n(o.di, 4),
        n(o.b, 3),
        n((o.dmin ?? 0.06) * 100, 2),
        n(streamRate(c.input.forecast.gas, t + 0.5), 2),
        n(g.di, 4),
        n(g.b, 3),
        n((g.dmin ?? 0.06) * 100, 2),
        n(c.input.market.oil_diff, 2),
        n(c.input.market.gas_diff, 2),
        n(c.input.market.btu_factor, 3),
        n(c.input.loeFixed, 2),
        n(c.input.loeVarBoe, 3),
        n(c.input.overheadPerMonth, 2),
        n(
          c.input.capex.reduce((a, k) => a + k.usd, 0),
          0,
        ),
        n(c.input.aroUsd, 0),
        n(c.econ.pv["10"] ?? 0, 0),
        f ? "Y" : "N",
      ]),
    );
  }
  const readme = [
    REFUSAL_HEADING,
    "",
    `Reserves workbench export for PHDWin, ${cases.length} cases.`,
    flat
      ? `WARNING: ${flat} case(s) have segments or ownership steps this flat table cannot hold. They export their current stream and interest with FLATTENED = Y. Use the ARIES export for those.`
      : "No case was flattened.",
  ].join("\n");
  return { table: lines.join("\r\n"), readme };
}
/** A plain CSV of a report's cases. */
export function reportCsv(cases: ExportCase[]): string {
  return [
    REFUSAL_HEADING,
    csvRow([
      "Case",
      "Lease",
      "Category",
      "Net oil (bbl)",
      "Net gas (mcf)",
      "Net BOE",
      "Net cash ($)",
      "PV10_COMPANY_ANALYSIS",
      "After-tax PV-10 ($)",
    ]),
    ...cases.map((c) =>
      csvRow([
        c.name,
        c.lease,
        c.category,
        n(c.econ.net.oil, 1),
        n(c.econ.net.gas, 1),
        n(c.econ.net.boe, 1),
        n(c.econ.netCf, 2),
        n(c.econ.pv["10"] ?? 0, 2),
        n(c.econ.atPv["10"] ?? 0, 2),
      ]),
    ),
  ].join("\r\n");
}
