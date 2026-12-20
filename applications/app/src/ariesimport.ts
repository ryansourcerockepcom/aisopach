/**
 * Release 7: reading another program's project, not just its production.
 *
 * ARIES: the economic lines table (AC_ECONOMIC: PROPNUM, SECTION, SEQUENCE, QUALIFIER, KEYWORD, EXPRESSION), with
 * the property table (AC_PROPERTY) and monthly production (AC_PRODUCT) when given. Forecast lines become forecast
 * segments (exponential, hyperbolic with its switch to a terminal decline, harmonic, flat, linear), ownership lines
 * become interests and reversions, and price, tax, cost, capital and abandonment lines become the well's economics.
 * Lines it cannot use are listed, never guessed.
 *
 * Other programs: a case table with one row a well (name, interests, decline parameters, costs), such as
 * a desktop program's case export or this app's own case table export.
 */
import {
  addMonths,
  type ArpsParams,
  type CostStep,
  type Market,
  monthIndex,
  normalizeCategory,
  type PriceStep,
  type ProdMonth,
  rateAt,
  type Segment,
} from "./engine/engine.ts";
import { cleanApi, num as cellNum, parseCsv, parseMonth } from "./engine/parse.ts";
import { type Book, newId, type Reversion, type WellCase } from "./workbench.ts";

export type TableKind = "aries_economic" | "aries_property" | "aries_product" | "case_table";

const norm = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The header row (within the first few) and what the table is. */
export function tableKind(rows: string[][]): { kind: TableKind; header: number } | null {
  for (let i = 0; i < Math.min(6, rows.length); i++) {
    const h = (rows[i] ?? []).map(norm);
    const has = (x: string) => h.includes(x);
    if (has("PROPNUM") && has("KEYWORD") && has("EXPRESSION")) return { kind: "aries_economic", header: i };
    if (has("PROPNUM") && (has("PDATE") || has("PRODDATE")) && (has("OIL") || has("GAS"))) return { kind: "aries_product", header: i };
    if (has("PROPNUM")) return { kind: "aries_property", header: i };
    const name = h.some((x) => ["CASENAME", "WELLNAME", "NAME", "WELL", "LEASENAME", "PROPERTYNAME"].includes(x));
    const qi = h.some((x) => /^(OIL|GAS)QI/.test(x) || /^(OIL|GAS)INITIALRATE/.test(x) || /^QI(OIL|GAS)/.test(x));
    if (name && qi) return { kind: "case_table", header: i };
  }
  return null;
}

export interface Source {
  file: string;
  kind: TableKind;
  rows: string[][];
  header: number;
}
export function readSource(file: string, text: string): Source | null {
  const rows = parseCsv(text);
  const k = tableKind(rows);
  return k ? { file, kind: k.kind, rows, header: k.header } : null;
}

const col = (s: Source, ...names: string[]) => {
  const h = (s.rows[s.header] ?? []).map(norm);
  for (const n of names) {
    const i = h.indexOf(norm(n));
    if (i >= 0) return i;
  }
  return -1;
};
const body = (s: Source) => s.rows.slice(s.header + 1).filter((r) => r.some((x) => x.trim()));

// ---------- ARIES expressions ----------

export interface ImportedWell {
  key: string;
  name: string;
  lease: string;
  api: string;
  state: string;
  county: string;
  field: string;
  operator: string;
  formation: string;
  /** Surface and bottom hole, decimal degrees (as the file gives them; read as WGS84/NAD83). */
  lat: number | null;
  lon: number | null;
  bhLat: number | null;
  bhLon: number | null;
  category: string;
  startMonth: string | null;
  wi: number | null;
  nri: number | null;
  reversion: Reversion | null;
  streams: { oil: Segment[]; gas: Segment[]; water: Segment[] };
  /** A plain decline (case tables): the well's curve, not segments. */
  curves: { oil: ArpsParams | null; gas: ArpsParams | null };
  market: Partial<Market>;
  loeFixed: number | null;
  loeVarBoe: number | null;
  loeOilBbl: number | null;
  loeGasMcf: number | null;
  overhead: number | null;
  costSteps: CostStep[];
  priceSteps: PriceStep[];
  capex: { month: string; usd: number; note?: string }[];
  aro: number | null;
  salvage: number | null;
  history: ProdMonth[];
  used: number;
  skipped: { keyword: string; expression: string; why: string }[];
  notes: string[];
}

const blankWell = (key: string): ImportedWell => ({
  key,
  name: key,
  lease: "",
  api: "",
  state: "",
  county: "",
  field: "",
  operator: "",
  formation: "",
  lat: null,
  lon: null,
  bhLat: null,
  bhLon: null,
  category: "PDP",
  startMonth: null,
  wi: null,
  nri: null,
  reversion: null,
  streams: { oil: [], gas: [], water: [] },
  curves: { oil: null, gas: null },
  market: {},
  loeFixed: null,
  loeVarBoe: null,
  loeOilBbl: null,
  loeGasMcf: null,
  overhead: null,
  costSteps: [],
  priceSteps: [],
  capex: [],
  aro: null,
  salvage: null,
  history: [],
  used: 0,
  skipped: [],
  notes: [],
});

/** "12/2030", "12/01/2030", "2030-12" or "DEC 2030" as a month. */
const dateTok = (t: string): string | null => (/^\d{1,2}\/(\d{1,2}\/)?\d{4}$|^\d{4}-\d{2}/.test(t) ? parseMonth(t) : null);
const DAYS = 30.4375;

interface Expr {
  a: number | null;
  b: number | null;
  unit: string;
  /** How long the line holds: months, to a month, to life, or unknown ("X"). */
  months: number | null;
  until: string | null;
  life: boolean;
  method: string | null;
  param: number | null;
  /** A second method on the same line (a terminal "EXP d" after a hyperbolic). */
  method2: string | null;
  param2: number | null;
  payout: boolean;
  asOf: boolean;
  rest: string[];
}

export function parseExpression(expr: string): Expr {
  // A spreadsheet-safe cell ('-3) loses its guard quote.
  const t = expr.trim().replace(/^'/, "").split(/\s+/).filter(Boolean);
  const out: Expr = { a: null, b: null, unit: "", months: null, until: null, life: false, method: null, param: null, method2: null, param2: null, payout: false, asOf: false, rest: [] };
  const numOr = (x: string | undefined) => (x == null || x.toUpperCase() === "X" ? null : Number.isFinite(Number(x)) ? Number(x) : null);
  let i = 0;
  out.a = numOr(t[i++]);
  // The second token is an end value (or X), unless the unit follows straight away.
  if (t[i] && (t[i]!.toUpperCase() === "X" || Number.isFinite(Number(t[i])))) out.b = numOr(t[i++]);
  if (t[i] && !dateTok(t[i]!)) out.unit = t[i++]!.toUpperCase();
  for (; i < t.length; i++) {
    const w = t[i]!.toUpperCase();
    const next = t[i + 1]?.toUpperCase();
    if (w === "TO" && next === "LIFE") {
      out.life = true;
      i++;
    } else if (w === "LIFE") out.life = true;
    else if (w === "AD") out.asOf = true;
    else if (w === "AFTER" || w === "PAYOUT" || w === "APO") out.payout = true;
    else if (dateTok(t[i]!)) out.until = dateTok(t[i]!);
    else if ((Number.isFinite(Number(w)) || w === "X") && next && /^(I?MOS?|MONTHS?|M|I?YRS?|YEARS?|Y)$/.test(next)) {
      out.months = w === "X" ? null : Number(w) * (/^I?Y/.test(next) ? 12 : 1);
      i++;
    } else if (/^(EXP|HAR|FLAT|LIN|PC|SPD)$/.test(w) || /^B\/[\d.]+$/.test(w)) {
      const p = numOr(t[i + 1]);
      if (p != null) i++;
      if (out.method == null) {
        out.method = w;
        out.param = p;
      } else {
        out.method2 = w;
        out.param2 = p;
      }
    } else out.rest.push(t[i]!);
  }
  return out;
}

/** An effective annual decline (percent) to a nominal one for a curve of exponent b (secant, as ARIES writes it). */
export function nominalFromEffective(dePct: number, b: number): number {
  const de = Math.min(0.999, dePct / 100);
  if (b <= 0.001) return -Math.log(1 - de);
  return ((1 - de) ** -b - 1) / b;
}

const rateUnit = (u: string) => (/\/M$|\/MO$/.test(u) && !/^\$/.test(u) ? 1 / DAYS : 1);
const STREAM: Record<string, "oil" | "gas" | "water"> = { OIL: "oil", GAS: "gas", WTR: "water", WATER: "water" };
const COST: Record<string, keyof CostStep> = {
  "OPC/T": "loeFixed",
  "OPC/WELL": "loeFixed",
  OPC: "loeFixed",
  "OPC/BOE": "loeVarBoe",
  "OPC/OIL": "loeOilBbl",
  "OPC/GAS": "loeGasMcf",
  "OPC/WTR": "waterPerBbl",
  "OPC/OH": "overheadPerMonth",
  OVHD: "overheadPerMonth",
  "OPC/OVHD": "overheadPerMonth",
};
const CAPEX = /^(INV|DRILL|DRL|COMPL|CMPL|TANG|INTG|INTANG|CAPITAL|CAPEX|FAC|FACIL|WRK|WORKOVER|RECOMP)/;
const QUIET = /^(CUMS|TEXT|NOTE|REM|COMMENT|\*|LOSS|RISK|ELOSS|SCHED|LIST|SIDEFILE)/;

function money(e: Expr): number {
  const u = e.unit;
  const k = u === "M$" ? 1000 : u === "MM$" ? 1e6 : 1;
  return (e.a ?? 0) * k;
}
const pctOf = (e: Expr) => (e.unit === "%" ? (e.a ?? 0) / 100 : (e.a ?? 0));
const frac = (v: number | null, unit: string) => (v == null ? null : unit === "%" ? v / 100 : v > 1.0000001 ? v / 100 : v);

/** One well's lines, in section and sequence order, into the well. */
export function readEconomicLines(w: ImportedWell, lines: { keyword: string; expression: string }[], asOf: string, ours: boolean) {
  const cursor: Record<string, string> = {};
  const start = () => w.startMonth ?? addMonths(asOf, 1);
  let last = "";
  const costTimeline: Record<string, { from: string; v: number }[]> = {};
  for (const raw of lines) {
    let kw = raw.keyword.trim().toUpperCase();
    if (kw === '"' || kw === "\\" || kw === "''" || kw === "") kw = last;
    else last = kw;
    const expr = raw.expression.trim();
    const skip = (why: string) => w.skipped.push({ keyword: kw, expression: expr, why });
    if (!kw) continue;
    if (QUIET.test(kw)) continue;
    const e = parseExpression(expr);
    if (kw === "START") {
      const m = dateTok(expr.split(/\s+/)[0] ?? "") ?? parseMonth(expr);
      if (m) {
        w.startMonth = m;
        w.used++;
      } else skip("not a date");
      continue;
    }
    const stream = STREAM[kw];
    if (stream) {
      const from = cursor[stream] ?? start();
      const k = rateUnit(e.unit);
      const qi = e.a == null ? undefined : e.a * k;
      const qEnd = e.b == null ? undefined : e.b * k;
      let months = e.months ?? (e.until ? Math.max(1, monthIndex(from, e.until) + 1) : undefined);
      if (e.life) months = undefined;
      const segs = w.streams[stream];
      const prev = segs.at(-1);
      const m = e.method ?? "FLAT";
      let seg: Segment | null = null;
      if (m === "FLAT") seg = { kind: "flat", qi, months };
      else if (m === "LIN") seg = qEnd != null ? { kind: "ramp", qi, qEnd, months } : { kind: "linear", qi, slope: (e.param ?? 0) * k, months };
      else if (m === "EXP" || m === "HAR" || m.startsWith("B/")) {
        const b = m === "EXP" ? 0 : m === "HAR" ? 1 : Number(m.slice(2));
        const d = e.param ?? 0;
        if (d <= 0) {
          skip("an incline or zero decline is read as flat");
          seg = { kind: "flat", qi, months };
        } else {
          const di = nominalFromEffective(d, b);
          // Our own export writes the terminal decline as nominal; ARIES writes it effective.
          const dmin = e.method2 === "EXP" && e.param2 ? (ours ? e.param2 / 100 : nominalFromEffective(e.param2, 0)) : undefined;
          // An exponential line with no start rate after a hyperbolic one of unknown length is its terminal decline.
          if (m === "EXP" && qi == null && prev?.kind === "arps" && prev.b && prev.months == null && !prev.dmin) {
            prev.dmin = di;
            prev.months = months;
            w.used++;
            cursor[stream] = months != null ? addMonths(from, months) : from;
            continue;
          }
          seg = { kind: "arps", qi, di, b, dmin: dmin ?? (b >= 1 && e.life ? 0.06 : b > 0 ? undefined : 0), months };
          if (b >= 1 && e.life && dmin == null) w.notes.push(`${kw}: no terminal decline given; 6% a year used.`);
        }
      } else {
        skip(`decline method ${m} is not read`);
        continue;
      }
      // An end rate with no length: run the curve until it reaches that rate.
      if (seg && qEnd != null && months == null && seg.kind === "arps") {
        const q0 = qi ?? 0;
        const p: ArpsParams = { qi: q0, di: seg.di ?? 0.3, b: seg.b ?? 0, dmin: seg.dmin ?? 0 };
        let n = 1;
        while (n < 600 && rateAt(p, n) > qEnd) n++;
        seg.months = n;
      }
      segs.push(seg!);
      w.used++;
      cursor[stream] = seg!.months != null ? addMonths(from, seg!.months) : from;
      continue;
    }
    if (kw === "NET" || kw === "WI" || kw === "NRI") {
      const wi = kw === "NRI" ? null : frac(e.a, e.unit);
      const nri = kw === "NET" ? frac(e.b, e.unit) : kw === "NRI" ? frac(e.a, e.unit) : null;
      if (e.payout || e.until) {
        const r: Reversion = w.reversion ?? { trigger: e.payout ? "payout" : "month", wi: w.wi ?? 0, nri: w.nri ?? 0 };
        if (e.until && !e.payout) r.month = e.until;
        if (wi != null) r.wi = wi;
        if (nri != null) r.nri = nri;
        w.reversion = r;
      } else {
        if (wi != null) w.wi = wi;
        if (nri != null) w.nri = nri;
      }
      if (kw === "NET" && e.a === 0 && e.b === 0 && e.rest.includes("LEASE")) {
        w.notes.push("A lease end line was read as the end of the interest.");
      }
      w.used++;
      continue;
    }
    if (/^STX/.test(kw) || kw === "ATX") {
      if (e.unit !== "%" && e.unit !== "FRAC") {
        skip("only percentage taxes are read");
        continue;
      }
      const v = pctOf(e);
      if (kw === "ATX") w.market.ad_val_pct = v;
      else if (kw === "STX/OIL") w.market.sev_tax_oil_pct = v;
      else if (kw === "STX/GAS") w.market.sev_tax_gas_pct = v;
      else if (kw === "STX/NGL") w.market.sev_tax_ngl_pct = v;
      else {
        w.market.sev_tax_oil_pct = v;
        w.market.sev_tax_gas_pct = v;
      }
      w.used++;
      continue;
    }
    if (kw === "PAJ/OIL" || kw === "PAJ/GAS" || ((kw === "PRI/OIL" || kw === "PRI/GAS") && ours)) {
      if (e.a == null || e.unit === "%") {
        skip("only a differential in money is read");
        continue;
      }
      if (kw.endsWith("OIL")) w.market.oil_diff = e.a;
      else w.market.gas_diff = e.a;
      w.used++;
      continue;
    }
    if (kw === "PRI/OIL" || kw === "PRI/GAS" || kw === "PRI/NGL") {
      if (e.a == null) {
        skip("a price deck by name: the project's deck is used");
        continue;
      }
      const from = cursor[kw] ?? start();
      const to = e.until ?? (e.months ? addMonths(from, e.months - 1) : null);
      const p: PriceStep = { from, to };
      if (kw === "PRI/OIL") p.oil = e.a;
      else if (kw === "PRI/GAS") p.gas = e.a;
      else p.ngl = e.a;
      w.priceSteps.push(p);
      if (to) cursor[kw] = addMonths(to, 1);
      w.used++;
      continue;
    }
    if (kw === "BTU") {
      if (e.a != null) w.market.btu_factor = e.a;
      w.used++;
      continue;
    }
    if (kw === "NGL/GAS" || kw === "YLD/NGL") {
      if (e.a != null) w.market.ngl_yield_bbl_per_mmcf = e.unit === "B/M" || e.unit === "B/MCF" ? e.a * 1000 : e.a;
      w.used++;
      continue;
    }
    const cost = COST[kw];
    if (cost) {
      if (e.a == null) {
        skip("no value");
        continue;
      }
      const from = cursor[kw] ?? start();
      (costTimeline[cost] ??= []).push({ from, v: e.a });
      if (e.until) cursor[kw] = addMonths(e.until, 1);
      else if (e.months) cursor[kw] = addMonths(from, e.months);
      w.used++;
      continue;
    }
    if (CAPEX.test(kw)) {
      const month = e.until ?? (e.asOf ? addMonths(asOf, 1) : start());
      w.capex.push({ month, usd: money(e), note: kw });
      w.used++;
      continue;
    }
    if (kw === "ABAN" || kw === "PLUG" || kw === "ABDN") {
      w.aro = money(e);
      w.used++;
      continue;
    }
    if (kw === "SALV") {
      w.salvage = money(e);
      w.used++;
      continue;
    }
    skip("keyword not read");
  }
  // Costs: the first value is the well's; later ones become dated cost changes.
  const steps = new Map<string, CostStep>();
  for (const [k, tl] of Object.entries(costTimeline) as [keyof CostStep, { from: string; v: number }[]][]) {
    const [first, ...later] = tl;
    if (!first) continue;
    if (k === "loeFixed") w.loeFixed = first.v;
    else if (k === "loeVarBoe") w.loeVarBoe = first.v;
    else if (k === "loeOilBbl") w.loeOilBbl = first.v;
    else if (k === "loeGasMcf") w.loeGasMcf = first.v;
    else if (k === "overheadPerMonth") w.overhead = first.v;
    else if (k === "waterPerBbl") w.market.water_disposal_per_bbl = first.v;
    for (const x of later) {
      const st = steps.get(x.from) ?? { from: x.from };
      (st as unknown as Record<string, number>)[k] = x.v;
      steps.set(x.from, st);
    }
  }
  w.costSteps = [...steps.values()].sort((a, b) => a.from.localeCompare(b.from));
}

/** ARIES tables into wells: properties, then economic lines (one qualifier), then production. */
export function readAries(sources: Source[], asOf: string, qualifier?: string | null): { wells: ImportedWell[]; qualifiers: string[] } {
  const wells = new Map<string, ImportedWell>();
  const get = (k: string) => {
    let w = wells.get(k);
    if (!w) {
      w = blankWell(k);
      wells.set(k, w);
    }
    return w;
  };
  for (const s of sources.filter((x) => x.kind === "aries_property")) {
    const ix = {
      p: col(s, "PROPNUM"),
      name: col(s, "PROPNAME", "WELL_NAME", "WELLNAME", "LEASE_NAME", "NAME", "WELL"),
      lease: col(s, "LEASE", "LEASE_NAME"),
      api: col(s, "API", "API14", "API_NUMBER", "UWI", "API10"),
      state: col(s, "STATE"),
      county: col(s, "COUNTY"),
      field: col(s, "FIELD"),
      op: col(s, "OPERATOR", "OPNAME", "OPERATOR_NAME"),
      form: col(s, "RESERVOIR", "FORMATION", "ZONE"),
      lat: col(s, "LATITUDE", "SURFACE_LATITUDE", "SURF_LAT", "SHL_LATITUDE", "LAT"),
      lon: col(s, "LONGITUDE", "SURFACE_LONGITUDE", "SURF_LONG", "SURF_LON", "SHL_LONGITUDE", "LONG", "LON"),
      bhLat: col(s, "BH_LATITUDE", "BHL_LATITUDE", "BOTTOM_HOLE_LATITUDE", "BHL_LAT", "BH_LAT"),
      bhLon: col(s, "BH_LONGITUDE", "BHL_LONGITUDE", "BOTTOM_HOLE_LONGITUDE", "BHL_LONG", "BH_LONG", "BH_LON"),
      cat: col(s, "RSV_CAT", "RES_CAT", "RESCAT", "RSVCAT", "CATEGORY", "RESERVE_CATEGORY"),
      wi: col(s, "WI", "WORKING_INTEREST"),
      nri: col(s, "NRI", "NET_REVENUE_INTEREST"),
    };
    for (const r of body(s)) {
      const key = (r[ix.p] ?? "").trim();
      if (!key) continue;
      const w = get(key);
      const at = (i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");
      w.name = at(ix.name) || at(ix.lease) || key;
      w.lease = at(ix.lease);
      w.api = cleanApi(at(ix.api)) || at(ix.api);
      w.state = at(ix.state);
      w.county = at(ix.county);
      w.field = at(ix.field);
      w.operator = at(ix.op);
      w.formation = at(ix.form);
      readLatLon(w, at(ix.lat), at(ix.lon), at(ix.bhLat), at(ix.bhLon));
      w.category = normalizeCategory(at(ix.cat)) ?? "PDP";
      if (at(ix.wi)) w.wi = frac(cellNum(at(ix.wi)), "");
      if (at(ix.nri)) w.nri = frac(cellNum(at(ix.nri)), "");
    }
  }
  const quals = new Map<string, number>();
  const econ = sources.filter((x) => x.kind === "aries_economic");
  const byWell = new Map<string, { sec: number; seq: number; keyword: string; expression: string; q: string }[]>();
  for (const s of econ) {
    const ix = { p: col(s, "PROPNUM"), sec: col(s, "SECTION"), seq: col(s, "SEQUENCE"), q: col(s, "QUALIFIER"), k: col(s, "KEYWORD"), x: col(s, "EXPRESSION") };
    let order = 0;
    for (const r of body(s)) {
      const key = (r[ix.p] ?? "").trim();
      if (!key) continue;
      const q = ix.q >= 0 ? (r[ix.q] ?? "").trim() : "";
      quals.set(q, (quals.get(q) ?? 0) + 1);
      const list = byWell.get(key) ?? [];
      list.push({ sec: ix.sec >= 0 ? cellNum(r[ix.sec]) : 0, seq: ix.seq >= 0 ? cellNum(r[ix.seq]) : order++, keyword: r[ix.k] ?? "", expression: r[ix.x] ?? "", q });
      byWell.set(key, list);
    }
  }
  const qualifiers = [...quals.entries()].sort((a, b) => b[1] - a[1]).map(([q]) => q);
  const useQ = qualifier ?? qualifiers[0] ?? "";
  for (const [key, list] of byWell) {
    const w = get(key);
    // Lines with no qualifier hold for every qualifier, as in ARIES.
    const mine = list.filter((x) => x.q === useQ || x.q === "").sort((a, b) => a.sec - b.sec || a.seq - b.seq);
    readEconomicLines(w, mine, asOf, useQ === "FME");
  }
  for (const s of sources.filter((x) => x.kind === "aries_product")) {
    const ix = { p: col(s, "PROPNUM"), d: col(s, "P_DATE", "PROD_DATE", "DATE"), o: col(s, "OIL"), g: col(s, "GAS"), wtr: col(s, "WATER", "WTR"), days: col(s, "DAYS", "DAYS_ON") };
    const hist = new Map<string, Map<string, ProdMonth>>();
    for (const r of body(s)) {
      const key = (r[ix.p] ?? "").trim();
      const m = parseMonth(r[ix.d]);
      if (!key || !m) continue;
      const hm = hist.get(key) ?? new Map();
      const cur = hm.get(m) ?? { month: m, oil: 0, gas: 0, water: 0, days: 0 };
      cur.oil += ix.o >= 0 ? cellNum(r[ix.o]) : 0;
      cur.gas += ix.g >= 0 ? cellNum(r[ix.g]) : 0;
      cur.water = (cur.water ?? 0) + (ix.wtr >= 0 ? cellNum(r[ix.wtr]) : 0);
      cur.days = Math.max(cur.days ?? 0, ix.days >= 0 ? cellNum(r[ix.days]) : 0);
      hm.set(m, cur);
      hist.set(key, hm);
    }
    for (const [key, hm] of hist) get(key).history = [...hm.values()].sort((a, b) => a.month.localeCompare(b.month));
  }
  return { wells: [...wells.values()], qualifiers };
}

/** Latitude and longitude cells, when they read as a place on the earth. */
function readLatLon(w: ImportedWell, lat: string, lon: string, bhLat: string, bhLon: string) {
  const pair = (a: string, b: string): [number, number] | null => {
    if (!a || !b) return null;
    const y = Number(a);
    const x = Number(b);
    return Number.isFinite(y) && Number.isFinite(x) && Math.abs(y) <= 90 && Math.abs(x) <= 180 && (x !== 0 || y !== 0) ? [y, x] : null;
  };
  const s = pair(lat, lon);
  if (s) [w.lat, w.lon] = s;
  const b = pair(bhLat, bhLon);
  if (b) [w.bhLat, w.bhLon] = b;
}

/** A case table (one row a well): a desktop program's case export, this app's case table export, or a similar sheet. */
export function readCaseTable(s: Source): ImportedWell[] {
  const c = (...n: string[]) => col(s, ...n);
  const ix = {
    name: c("Case Name", "Well Name", "Name", "Well", "Lease Name", "Property Name"),
    lease: c("Lease", "Lease Name"),
    api: c("API", "API Number", "UWI", "API14"),
    state: c("State"),
    county: c("County"),
    basin: c("Basin"),
    field: c("Field"),
    op: c("Operator"),
    lat: c("Latitude", "Surface Latitude", "Lat"),
    lon: c("Longitude", "Surface Longitude", "Long", "Lon"),
    bhLat: c("Bottom Hole Latitude", "BH Latitude", "BHL Latitude"),
    bhLon: c("Bottom Hole Longitude", "BH Longitude", "BHL Longitude"),
    cat: c("Reserve Category", "Category", "Reserve Cat", "Rsv Cat"),
    interest: c("Interest Type", "Interest"),
    wi: c("WI", "Working Interest"),
    nri: c("NRI", "Net Revenue Interest"),
    start: c("Forecast Start", "Start", "Start Date", "First Production"),
    oqi: c("Oil Qi (bbl/d)", "Oil Qi", "Oil Initial Rate", "Qi Oil"),
    odi: c("Oil Di Nominal", "Oil Di", "Oil Initial Decline", "Di Oil"),
    ob: c("Oil b", "Oil B Factor", "b Oil"),
    odm: c("Oil Dmin (%/yr)", "Oil Dmin", "Oil Final Decline"),
    gqi: c("Gas Qi (mcf/d)", "Gas Qi", "Gas Initial Rate", "Qi Gas"),
    gdi: c("Gas Di Nominal", "Gas Di", "Gas Initial Decline", "Di Gas"),
    gb: c("Gas b", "Gas B Factor", "b Gas"),
    gdm: c("Gas Dmin (%/yr)", "Gas Dmin", "Gas Final Decline"),
    odiff: c("Oil Diff ($/bbl)", "Oil Diff", "Oil Differential"),
    gdiff: c("Gas Diff ($/MMBtu)", "Gas Diff", "Gas Differential"),
    btu: c("BTU Factor", "BTU"),
    loe: c("Fixed LOE ($/mo)", "Fixed LOE", "LOE per Month", "Fixed Cost"),
    vloe: c("Variable LOE ($/BOE)", "Variable LOE", "LOE per BOE"),
    oh: c("Overhead ($/mo)", "Overhead"),
    capex: c("Capex Total ($)", "Capex", "Capital", "Investment"),
    aro: c("ARO ($)", "ARO", "Abandonment", "Plugging"),
  };
  const out: ImportedWell[] = [];
  const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");
  const pct = (v: string) => (v === "" ? null : cellNum(v) > 1.0000001 ? cellNum(v) / 100 : cellNum(v));
  for (const r of body(s)) {
    const name = at(r, ix.name);
    if (!name || name === "Company analysis. Not a reserve estimate.") continue;
    const w = blankWell(name);
    w.name = name;
    w.lease = at(r, ix.lease);
    w.api = cleanApi(at(r, ix.api)) || at(r, ix.api);
    w.state = at(r, ix.state);
    w.county = at(r, ix.county);
    w.field = at(r, ix.field) || at(r, ix.basin);
    w.operator = at(r, ix.op);
    readLatLon(w, at(r, ix.lat), at(r, ix.lon), at(r, ix.bhLat), at(r, ix.bhLon));
    w.category = normalizeCategory(at(r, ix.cat)) ?? "PDP";
    w.wi = pct(at(r, ix.wi));
    w.nri = pct(at(r, ix.nri));
    w.startMonth = parseMonth(at(r, ix.start));
    const curve = (qi: number, di: number, b: number, dm: number): ArpsParams | null => {
      const qiV = qi;
      if (!(qiV > 0)) return null;
      // Declines over 1 are percentages; Dmin is a percentage a year.
      return { qi: qiV, di: di > 5 ? di / 100 : di, b, dmin: dm > 0 ? (dm > 1 ? dm / 100 : dm) : 0.06 };
    };
    w.curves.oil = curve(cellNum(at(r, ix.oqi)), cellNum(at(r, ix.odi)), cellNum(at(r, ix.ob)), cellNum(at(r, ix.odm)));
    w.curves.gas = curve(cellNum(at(r, ix.gqi)), cellNum(at(r, ix.gdi)), cellNum(at(r, ix.gb)), cellNum(at(r, ix.gdm)));
    if (at(r, ix.odiff)) w.market.oil_diff = cellNum(at(r, ix.odiff));
    if (at(r, ix.gdiff)) w.market.gas_diff = cellNum(at(r, ix.gdiff));
    if (at(r, ix.btu)) w.market.btu_factor = cellNum(at(r, ix.btu));
    if (at(r, ix.loe)) w.loeFixed = cellNum(at(r, ix.loe));
    if (at(r, ix.vloe)) w.loeVarBoe = cellNum(at(r, ix.vloe));
    if (at(r, ix.oh)) w.overhead = cellNum(at(r, ix.oh));
    const cap = cellNum(at(r, ix.capex));
    if (cap) w.capex.push({ month: addMonths(w.startMonth ?? "2000-01", -2), usd: cap, note: "Capital" });
    if (at(r, ix.aro)) w.aro = cellNum(at(r, ix.aro));
    const it = at(r, ix.interest).toLowerCase();
    if (it.includes("royal")) w.notes.push("royalty");
    else if (it.includes("orri") || it.includes("overrid")) w.notes.push("orri");
    w.used = 1;
    out.push(w);
  }
  return out;
}

// ---------- into the book ----------

export interface ImportPlan {
  well: ImportedWell;
  /** The book's well it updates, or null for a new well. */
  match: WellCase | null;
}

export function planImport(book: Book, wells: ImportedWell[]): ImportPlan[] {
  const byApi = new Map(book.cases.filter((c) => cleanApi(c.api)).map((c) => [cleanApi(c.api), c]));
  const byName = new Map(book.cases.map((c) => [c.name.trim().toLowerCase(), c]));
  return wells.map((w) => ({ well: w, match: (cleanApi(w.api) && byApi.get(cleanApi(w.api))) || byName.get(w.name.trim().toLowerCase()) || null }));
}

const seg = (xs: Segment[]) => (xs.length ? { segments: xs } : null);

/** The well as the book holds it: an imported well over the matched one (or a new one). */
export function toWellCase(w: ImportedWell, match: WellCase | null, file: string): WellCase {
  const base: WellCase = match ?? {
    id: newId(),
    name: w.name,
    api: w.api,
    lease: w.lease,
    operator: w.operator,
    category: "PDP",
    wi: 1,
    nri: 0.8,
    history: [],
    capex: [],
    loeFixed: 0,
    loeVarBoe: 0,
    meta: {},
    source: file,
  };
  const history = w.history.length ? mergeHistory(base.history, w.history) : base.history;
  const undrilled = !history.some((h) => h.oil > 0 || h.gas > 0);
  const hasSeg = w.streams.oil.length + w.streams.gas.length + w.streams.water.length > 0;
  const firstArps = (xs: Segment[]): ArpsParams | null => {
    const a = xs.find((x) => x.kind === "arps" && x.qi);
    return a ? { qi: a.qi!, di: a.di ?? 0.3, b: a.b ?? 0, dmin: a.dmin ?? 0.06 } : null;
  };
  const oilC = w.curves.oil ?? (undrilled ? firstArps(w.streams.oil) : null);
  const gasC = w.curves.gas ?? (undrilled ? firstArps(w.streams.gas) : null);
  const econ = {
    ...(base.econ ?? {}),
    market: { ...(base.econ?.market ?? {}), ...w.market },
    ...(w.overhead != null ? { overheadPerMonth: w.overhead } : {}),
    ...(w.aro != null ? { aroUsd: w.aro } : {}),
    ...(w.salvage != null ? { salvageUsd: w.salvage } : {}),
    ...(w.loeOilBbl != null ? { loeOilBbl: w.loeOilBbl } : {}),
    ...(w.loeGasMcf != null ? { loeGasMcf: w.loeGasMcf } : {}),
    ...(w.costSteps.length ? { costSteps: w.costSteps } : {}),
    ...(w.priceSteps.length ? { priceSteps: w.priceSteps } : {}),
  };
  const interest = w.notes.includes("royalty") ? "royalty" : w.notes.includes("orri") ? "orri" : base.interest;
  const out: WellCase = {
    ...base,
    name: match ? base.name : w.name,
    api: base.api || w.api,
    lease: base.lease || w.lease,
    operator: base.operator || w.operator,
    ...(w.county ? { county: w.county } : {}),
    ...(w.state ? { state: w.state } : {}),
    ...(w.field ? { field: w.field } : {}),
    ...(w.formation ? { formation: w.formation } : {}),
    ...(w.lat != null && w.lon != null && base.lat == null
      ? { lat: w.lat, lon: w.lon, location: { ...(base.location ?? {}), system: "EPSG:4326", x: w.lon, y: w.lat, bhX: w.bhLon, bhY: w.bhLat } }
      : {}),
    ...(w.bhLat != null && w.bhLon != null && base.bhLat == null ? { bhLat: w.bhLat, bhLon: w.bhLon } : {}),
    category: (match ? base.category : (w.category as WellCase["category"])) ?? "PDP",
    ...(interest ? { interest } : {}),
    wi: w.wi ?? base.wi,
    nri: w.nri ?? base.nri,
    reversion: w.reversion ?? base.reversion ?? null,
    history,
    capex: w.capex.length ? w.capex : base.capex,
    loeFixed: w.loeFixed ?? base.loeFixed,
    loeVarBoe: w.loeVarBoe ?? base.loeVarBoe,
    econ,
  };
  if (undrilled && w.startMonth) out.startMonth = w.startMonth;
  if (hasSeg) {
    out.forecast = {
      ...(base.forecast ?? {}),
      ...(w.streams.oil.length ? { oil: "segments" as const } : {}),
      ...(w.streams.gas.length ? { gas: "segments" as const } : {}),
      ...(w.streams.water.length ? { water: "segments" as const } : {}),
      segments: { oil: seg(w.streams.oil), gas: seg(w.streams.gas), water: seg(w.streams.water) },
    };
  }
  if (undrilled && (oilC || gasC)) {
    out.typeCurve = { oil: oilC ?? { qi: 0, di: 0.3, b: 0, dmin: 0.06 }, gas: gasC ?? { qi: 0, di: 0.3, b: 0, dmin: 0.06 } };
    out.typeCurveName = `From ${file}`;
  } else if (!hasSeg && (w.curves.oil || w.curves.gas)) {
    out.forecast = { ...(base.forecast ?? {}), ...(w.curves.oil ? { oil: "manual" as const } : {}), ...(w.curves.gas ? { gas: "manual" as const } : {}) };
    if (w.curves.oil) out.oilOverride = w.curves.oil;
    if (w.curves.gas) out.gasOverride = w.curves.gas;
  }
  return out;
}

function mergeHistory(a: ProdMonth[], b: ProdMonth[]): ProdMonth[] {
  const m = new Map(a.map((h) => [h.month, h]));
  for (const h of b) m.set(h.month, h);
  return [...m.values()].sort((x, y) => x.month.localeCompare(y.month));
}

/** The book with the plan made: matched wells updated (when chosen), new wells added. */
export function applyImport(book: Book, plan: ImportPlan[], file: string, updateMatched = true): { book: Book; added: number; updated: number } {
  let added = 0;
  let updated = 0;
  const cases = [...book.cases];
  for (const p of plan) {
    if (p.match) {
      if (!updateMatched) continue;
      const i = cases.findIndex((c) => c.id === p.match!.id);
      if (i >= 0) {
        cases[i] = toWellCase(p.well, cases[i]!, file);
        updated++;
      }
    } else {
      cases.push(toWellCase(p.well, null, file));
      added++;
    }
  }
  return { book: { ...book, cases }, added, updated };
}

