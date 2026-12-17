// Analysis on top of the engine, pure functions over a prepared book. Ported read-only from the old app's
// src/reserves/{analysis,montecarlo,metrics,budget}.ts and the report half of services.ts, with defects 25,
// 26, 29 and 30 fixed as rulings 57, 62, 63, 64, 65 say. Nothing here changes a case: every function reads
// the base inputs and computes something from them. VAL-D19: split from engine.ts so each stays readable.
import {
  ADJUST_KEYS,
  type Adjust,
  type AdjustKey,
  type Aggregate,
  type ArpsParams,
  addMonths,
  aggregate,
  type CaseEcon,
  type CaseEconInput,
  classOf,
  DEFAULT_KNOBS,
  DEFAULT_RISK,
  daysInMonth,
  EngineRefused,
  type FitPoint,
  fitArps,
  type GroupSpec,
  irrMonthly,
  monthIndex,
  type PricePoint,
  type ProdMonth,
  type ProjectAdd,
  rateAt,
  runCase,
  runGroup,
  ym,
} from "./engine.ts";

const at = <T>(xs: readonly T[], i: number) => xs[i] as T;

// ---------- the prepared book ----------

export interface BookCase {
  id: string;
  name: string;
  lease: string | null;
  groupId: string | null;
  attrs: Record<string, string | null>;
  input: CaseEconInput;
}
export type AdjustFor = (c: BookCase) => Adjust | null | undefined;

/**
 * One consistent answer for a set of cases: grouped members run jointly, the rest alone. Monte Carlo
 * calls this too, so its base case equals the report it is compared with (ruling 64).
 */
export function evaluateBook(
  cases: BookCase[],
  groups: GroupSpec[],
  adjustFor: AdjustFor = () => null,
): Map<string, CaseEcon> {
  const out = new Map<string, CaseEcon>();
  const withAdjust = (c: BookCase): CaseEconInput => ({
    ...c.input,
    adjust: adjustFor(c) ?? c.input.adjust ?? null,
  });
  const byGroup = new Map<string, BookCase[]>();
  for (const c of cases) {
    if (c.groupId && groups.some((g) => g.id === c.groupId))
      byGroup.set(c.groupId, [...(byGroup.get(c.groupId) ?? []), c]);
    else out.set(c.id, runCase(withAdjust(c)));
  }
  for (const [gid, members] of byGroup) {
    const spec = groups.find((g) => g.id === gid) as GroupSpec;
    const ge = runGroup(members.map(withAdjust), spec);
    ge.members.forEach((econ, i) => {
      out.set(at(members, i).id, econ);
    });
  }
  return out;
}
const econsOf = (cases: BookCase[], m: Map<string, CaseEcon>) =>
  cases.map((c) => m.get(c.id) as CaseEcon);

// ---------- metrics (ruling 65): a small parser, arithmetic only, refusing everything else ----------

export type Scope = Record<string, number>;
type Tok =
  | { k: "num"; v: number }
  | { k: "id"; v: string }
  | { k: "op"; v: string };
function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9._]/.test(src[j] as string)) j++;
      if (src[j] === "e" || src[j] === "E") {
        let k = j + 1;
        if (src[k] === "+" || src[k] === "-") k++;
        if (/[0-9]/.test(src[k] ?? "")) {
          j = k;
          while (j < src.length && /[0-9]/.test(src[j] as string)) j++;
        }
      }
      const raw = src.slice(i, j).replace(/_/g, "");
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new Error(`"${raw}" is not a number`);
      out.push({ k: "num", v: n });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_.]/.test(src[j] as string)) j++;
      out.push({ k: "id", v: src.slice(i, j) });
      i = j;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["<=", ">=", "==", "!=", "&&", "||"].includes(two)) {
      out.push({ k: "op", v: two });
      i += 2;
      continue;
    }
    if ("+-*/%^(),<>!".includes(c)) {
      out.push({ k: "op", v: c });
      i++;
      continue;
    }
    throw new Error(`Unexpected character "${c}"`);
  }
  return out;
}
const FN: Record<
  string,
  {
    arity: number | [number, number];
    fn: (...a: number[]) => number;
    help: string;
  }
> = {
  abs: { arity: 1, fn: (a = 0) => Math.abs(a), help: "abs(x)" },
  min: { arity: [2, 8], fn: (...a) => Math.min(...a), help: "min(a, b, …)" },
  max: { arity: [2, 8], fn: (...a) => Math.max(...a), help: "max(a, b, …)" },
  round: {
    arity: [1, 2],
    fn: (a = 0, b = 0) => {
      const p = 10 ** b;
      return Math.round(a * p) / p;
    },
    help: "round(x, decimals)",
  },
  floor: { arity: 1, fn: (a = 0) => Math.floor(a), help: "floor(x)" },
  ceil: { arity: 1, fn: (a = 0) => Math.ceil(a), help: "ceil(x)" },
  sqrt: { arity: 1, fn: (a = 0) => Math.sqrt(Math.max(0, a)), help: "sqrt(x)" },
  pow: { arity: 2, fn: (a = 0, b = 0) => a ** b, help: "pow(x, y)" },
  if: {
    arity: 3,
    fn: (t = 0, a = 0, b = 0) => (t ? a : b),
    help: "if(test, then, else)",
  },
  safediv: {
    arity: [2, 3],
    fn: (a = 0, b = 0, d = 0) => (b === 0 ? d : a / b),
    help: "safediv(a, b, fallback)",
  },
};
export const METRIC_FUNCTIONS = Object.entries(FN).map(([name, f]) => ({
  name,
  help: f.help,
}));
class Parser {
  private i = 0;
  private t: Tok[];
  private scope: Scope;
  private used: Set<string>;
  constructor(t: Tok[], scope: Scope, used: Set<string>) {
    this.t = t;
    this.scope = scope;
    this.used = used;
  }
  private peek() {
    return this.t[this.i];
  }
  private eat(v: string) {
    const x = this.peek();
    if (x && x.k === "op" && x.v === v) {
      this.i++;
      return true;
    }
    return false;
  }
  private expect(v: string) {
    if (!this.eat(v)) throw new Error(`Expected "${v}"`);
  }
  parse(): number {
    const v = this.or();
    if (this.i < this.t.length) throw new Error("Unexpected trailing input");
    return v;
  }
  private or(): number {
    let l = this.and();
    while (this.eat("||")) {
      const r = this.and();
      l = l || r ? 1 : 0;
    }
    return l;
  }
  private and(): number {
    let l = this.cmp();
    while (this.eat("&&")) {
      const r = this.cmp();
      l = l && r ? 1 : 0;
    }
    return l;
  }
  private cmp(): number {
    let l = this.add();
    for (;;) {
      const x = this.peek();
      if (x?.k !== "op" || !["<", ">", "<=", ">=", "==", "!="].includes(x.v))
        return l;
      this.i++;
      const r = this.add();
      const hit =
        x.v === "<"
          ? l < r
          : x.v === ">"
            ? l > r
            : x.v === "<="
              ? l <= r
              : x.v === ">="
                ? l >= r
                : x.v === "=="
                  ? l === r
                  : l !== r;
      l = hit ? 1 : 0;
    }
  }
  private add(): number {
    let l = this.mul();
    for (;;) {
      if (this.eat("+")) l += this.mul();
      else if (this.eat("-")) l -= this.mul();
      else return l;
    }
  }
  private mul(): number {
    let l = this.unary();
    for (;;) {
      if (this.eat("*")) l *= this.unary();
      else if (this.eat("/")) {
        const r = this.unary();
        l = r === 0 ? 0 : l / r;
      } else if (this.eat("%")) {
        const r = this.unary();
        l = r === 0 ? 0 : l % r;
      } else return l;
    }
  }
  private unary(): number {
    if (this.eat("-")) return -this.unary();
    if (this.eat("+")) return this.unary();
    if (this.eat("!")) return this.unary() ? 0 : 1;
    return this.power();
  }
  private power(): number {
    const b = this.atom();
    if (this.eat("^")) return b ** this.unary();
    return b;
  }
  private atom(): number {
    const x = this.peek();
    if (!x) throw new Error("Unexpected end of expression");
    if (x.k === "num") {
      this.i++;
      return x.v;
    }
    if (x.k === "op" && x.v === "(") {
      this.i++;
      const v = this.or();
      this.expect(")");
      return v;
    }
    if (x.k === "id") {
      this.i++;
      const name = x.v;
      if (this.eat("(")) {
        const args: number[] = [];
        if (!this.eat(")")) {
          do {
            args.push(this.or());
          } while (this.eat(","));
          this.expect(")");
        }
        const f = Object.hasOwn(FN, name.toLowerCase())
          ? FN[name.toLowerCase()]
          : undefined;
        if (!f) throw new Error(`Unknown function "${name}"`);
        const [lo, hi] = Array.isArray(f.arity) ? f.arity : [f.arity, f.arity];
        if (args.length < lo || args.length > hi)
          throw new Error(
            `${name}() takes ${lo === hi ? lo : `${lo}–${hi}`} argument(s)`,
          );
        return f.fn(...args);
      }
      if (Object.hasOwn(this.scope, name)) {
        this.used.add(name);
        const v = this.scope[name] as number;
        return Number.isFinite(v) ? v : 0;
      }
      throw new Error(`Unknown field "${name}"`);
    }
    throw new Error(`Unexpected "${x.v}"`);
  }
}
export interface MetricResult {
  value: number | null;
  error?: string;
  used: string[];
}
export function evaluateMetric(expression: string, scope: Scope): MetricResult {
  const used = new Set<string>();
  try {
    const toks = lex(expression);
    if (!toks.length)
      return { value: null, error: "Expression is empty", used: [] };
    const v = new Parser(toks, scope, used).parse();
    return {
      value: Number.isFinite(v) ? v : null,
      used: [...used],
      error: Number.isFinite(v) ? undefined : "Result is not a finite number",
    };
  } catch (e) {
    return {
      value: null,
      error: String((e as Error).message),
      used: [...used],
    };
  }
}
export function validateMetric(
  expression: string,
  fields: string[],
): { ok: boolean; error?: string; used: string[] } {
  const probe: Scope = Object.fromEntries(fields.map((f) => [f, 1]));
  const r = evaluateMetric(expression, probe);
  return { ok: r.error === undefined, error: r.error, used: r.used };
}
export const METRIC_FIELDS = [
  "netOil",
  "netGas",
  "netNgl",
  "netBoe",
  "grossOil",
  "grossGas",
  "revenue",
  "taxes",
  "loe",
  "capex",
  "aro",
  "netCf",
  "ntmCf",
  "declinePct",
  "pv0",
  "pv5",
  "pv8",
  "pv10",
  "pv12",
  "pv15",
  "pv20",
  "pv25",
  "irr",
  "payoutMonths",
  "discPayoutMonths",
  "lifeMonths",
  "wi",
  "nri",
  "cumOil",
  "cumGas",
  "cases",
];
export interface MetricDef {
  id: string;
  name: string;
  expression: string;
  unit: string;
  decimals: number;
  scope: "case" | "total" | "both";
  description: string;
  builtin: boolean;
  enabled: boolean;
}
export interface MetricValue {
  id: string;
  name: string;
  unit: string;
  decimals: number;
  value: number | null;
  error?: string;
}
function metricScope(e: CaseEcon, extra: Scope = {}): Scope {
  const sc: Scope = {
    netOil: e.net.oil,
    netGas: e.net.gas,
    netNgl: e.net.ngl,
    netBoe: e.net.boe,
    grossOil: e.gross.oil,
    grossGas: e.gross.gas,
    revenue: e.revenue,
    taxes: e.taxes,
    loe: e.loe,
    capex: e.capex,
    aro: e.aro,
    netCf: e.netCf,
    ntmCf: e.ntmCf,
    declinePct: e.declinePct,
    irr: e.irr ?? 0,
    payoutMonths: e.payoutMonths ?? 0,
    discPayoutMonths: e.discPayoutMonths ?? 0,
    lifeMonths: e.lifeMonths,
    wi: 0,
    nri: 0,
    cumOil: 0,
    cumGas: 0,
    cases: 1,
    ...extra,
  };
  for (const [k, v] of Object.entries(e.pv)) sc[`pv${k}`] = v;
  for (const f of METRIC_FIELDS) if (!(f in sc)) sc[f] = 0;
  return sc;
}
const applyMetrics = (
  metrics: MetricDef[],
  scope: Scope,
  which: "case" | "total",
): MetricValue[] =>
  metrics
    .filter((m) => m.enabled && (m.scope === "both" || m.scope === which))
    .map((m) => {
      const r = evaluateMetric(m.expression, scope);
      return {
        id: m.id,
        name: m.name,
        unit: m.unit,
        decimals: m.decimals,
        value: r.value,
        error: r.error,
      };
    });

// ---------- reports (ruling 65) ----------

export type GroupBy =
  | "category"
  | "class"
  | "lease"
  | "operator"
  | "basin"
  | "state"
  | "county"
  | "group"
  | "interest_type";
export const GROUP_BY_LABEL: Record<GroupBy, string> = {
  category: "Reserve category",
  class: "1P / 2P / 3P",
  lease: "Lease",
  operator: "Operator",
  basin: "Basin",
  state: "State",
  county: "County",
  group: "Group",
  interest_type: "Interest type",
};
export interface ReportCase {
  id: string;
  name: string;
  lease: string | null;
  category: string;
  cls: string;
  wi: number;
  nri: number;
  econ: CaseEcon;
  metrics: MetricValue[];
  riskWeight: number;
  riskedPv10: number;
  cumOil: number;
  cumGas: number;
  group: string | null;
}
export interface ReportResult {
  name: string;
  asOf: string;
  groupBy: GroupBy;
  cases: ReportCase[];
  aggregate: Aggregate;
  metrics: MetricValue[];
  totalIrr: number | null;
  totalAtIrr: number | null;
  riskedPv10: number;
  /** Ruling 65: labelled analysis; the ASC 932 measure is the engineer's and the auditor's. */
  standardizedMeasureAnalysis: {
    futureCashInflows: number;
    productionCosts: number;
    developmentCosts: number;
    incomeTaxes: number;
    futureNetCf: number;
    discount: number;
    standardizedMeasure: number;
  };
  warnings: string[];
  /** Ruling 63. */
  declinePartialCases: number;
}
export function runReport(o: {
  name?: string;
  asOf: string;
  cases: BookCase[];
  groups?: GroupSpec[];
  adjust?: Adjust | null;
  groupBy?: GroupBy;
  metrics?: MetricDef[];
  riskWeights?: Record<string, number>;
}): ReportResult {
  const groups = o.groups ?? [];
  const risk: Record<string, number> = o.riskWeights ?? DEFAULT_RISK;
  const metrics = o.metrics ?? [];
  const econ = evaluateBook(
    o.cases,
    groups,
    o.adjust ? () => o.adjust : undefined,
  );
  const results = econsOf(o.cases, econ);
  const byId = new Map(o.cases.map((c) => [c.id, c]));
  const details: ReportCase[] = o.cases.map((c, i) => {
    const e = at(results, i);
    const rw = risk[c.input.category] ?? 1;
    const cumOil = c.input.cumOil ?? 0;
    const cumGas = c.input.cumGas ?? 0;
    return {
      id: c.id,
      name: c.name,
      lease: c.lease,
      category: c.input.category,
      cls: classOf(c.input.category),
      wi: c.input.wi,
      nri: c.input.nri,
      econ: e,
      metrics: applyMetrics(
        metrics,
        metricScope(e, { wi: c.input.wi, nri: c.input.nri, cumOil, cumGas }),
        "case",
      ),
      riskWeight: rw,
      riskedPv10: (e.pv["10"] ?? 0) * rw,
      cumOil,
      cumGas,
      group: groups.find((g) => g.id === c.groupId)?.name ?? null,
    };
  });
  const by = o.groupBy ?? "category";
  const groupKey =
    by !== "category"
      ? (r: CaseEcon) => {
          const c = byId.get(r.id);
          const v =
            by === "class"
              ? classOf(r.category)
              : by === "lease"
                ? c?.lease
                : by === "group"
                  ? groups.find((g) => g.id === c?.groupId)?.name
                  : c?.attrs[by];
          return String(v ?? "(none)");
        }
      : undefined;
  const agg = aggregate(results, groupKey);
  const t = agg.totals;
  const totalScope = metricScope(
    {
      net: { oil: t.netOil, gas: t.netGas, ngl: t.netNgl, boe: t.netBoe },
      gross: { oil: t.grossOil, gas: t.grossGas, ngl: 0, water: 0, boe: 0 },
      revenue: t.revenue,
      taxes: t.taxes,
      loe: t.loe,
      capex: t.capex,
      aro: t.aro,
      netCf: t.netCf,
      ntmCf: t.ntmCf,
      pv: t.pv,
      declinePct: 0,
      irr: irrMonthly(agg.monthly.map((m) => m.netCf)),
      payoutMonths: null,
      discPayoutMonths: null,
      lifeMonths: agg.monthly.length,
    } as unknown as CaseEcon,
    { cases: details.length },
  );
  return {
    name: o.name ?? `Reserves as of ${o.asOf}`,
    asOf: o.asOf,
    groupBy: by,
    cases: details,
    aggregate: agg,
    metrics: applyMetrics(metrics, totalScope, "total"),
    totalIrr: irrMonthly(agg.monthly.map((m) => m.netCf)),
    totalAtIrr: irrMonthly(agg.monthly.map((m) => m.atCf)),
    riskedPv10: details.reduce((a, d) => a + d.riskedPv10, 0),
    standardizedMeasureAnalysis: {
      futureCashInflows: t.revenue,
      productionCosts: t.taxes + t.loe,
      developmentCosts: t.capex + t.aro,
      incomeTaxes: t.incomeTax,
      futureNetCf: t.atNetCf,
      discount: t.atNetCf - (t.atPv["10"] ?? 0),
      standardizedMeasure: t.atPv["10"] ?? 0,
    },
    warnings: [
      ...new Set(
        results.flatMap((r) => r.warnings.map((w) => `${r.name}: ${w}`)),
      ),
    ],
    declinePartialCases: results.filter((r) => r.declinePartial).length,
  };
}

// ---------- scenarios and sensitivities (ruling 63) ----------

export interface SensitivityVar {
  key: string;
  label: string;
  low: Adjust;
  high: Adjust;
  lowLabel: string;
  highLabel: string;
  enabled?: boolean;
}
export interface TornadoRow {
  key: string;
  label: string;
  base: number;
  low: number;
  high: number;
  lowLabel: string;
  highLabel: string;
  swing: number;
}
export function describeAdjust(adj: Adjust): string {
  const parts: string[] = [];
  for (const k of ADJUST_KEYS) {
    const v = adj[k.key];
    if (v == null || v === k.neutral) continue;
    parts.push(
      k.kind === "mult"
        ? `×${v.toFixed(2)}`
        : k.kind === "months"
          ? `${v > 0 ? "+" : ""}${v} mo`
          : k.kind === "add_usd"
            ? `${v > 0 ? "+" : "−"}$${Math.abs(v).toFixed(2)}`
            : k.kind === "pct"
              ? `${(v * 100).toFixed(1)}%/yr`
              : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)} pts`,
    );
  }
  return parts.join(" ") || "no change";
}
const pv10Total = (econs: CaseEcon[]) =>
  econs.reduce((a, e) => a + (e.pv["10"] ?? 0), 0);
/** Each variable moved alone, ranked by swing. Never touches a case. */
export function tornado(
  cases: BookCase[],
  groups: GroupSpec[],
  baseAdjust: Adjust | null,
  vars: SensitivityVar[],
): { base: number; rows: TornadoRow[]; declinePartialCases: number } {
  const run = (a: Adjust | null) =>
    econsOf(cases, evaluateBook(cases, groups, a ? () => a : undefined));
  const baseEcons = run(baseAdjust);
  const b = pv10Total(baseEcons);
  let partial = 0;
  const rows = vars
    .filter((v) => v.enabled !== false)
    .map((v) => {
      const loE = run({ ...(baseAdjust ?? {}), ...v.low });
      const hiE = run({ ...(baseAdjust ?? {}), ...v.high });
      partial = Math.max(
        partial,
        loE.filter((e) => e.declinePartial).length,
        hiE.filter((e) => e.declinePartial).length,
      );
      const low = pv10Total(loE);
      const high = pv10Total(hiE);
      return {
        key: v.key,
        label: v.label,
        base: b,
        low,
        high,
        lowLabel: v.lowLabel,
        highLabel: v.highLabel,
        swing: Math.abs(high - low),
      };
    })
    .sort((x, y) => y.swing - x.swing);
  return { base: b, rows, declinePartialCases: partial };
}

// ---------- decks (ruling 61) ----------

/** The twelve settled months before the as-of, flat for the horizon; refuses with fewer. */
export function secDeck(
  hist: PricePoint[],
  asOf: string,
): {
  curve: PricePoint[];
  wti: number;
  hh: number;
  months: string[];
  note: string;
} {
  const asOfM = ym(asOf);
  const window = [...hist]
    .sort((a, b) => a.month.localeCompare(b.month))
    .filter((h) => h.month < asOfM)
    .slice(-12);
  if (window.length < 12)
    throw new EngineRefused(
      "sec_needs_twelve_months",
      `SEC pricing needs twelve settled months before ${asOfM}; only ${window.length} are stored.`,
    );
  const wti = window.reduce((a, h) => a + h.wti, 0) / 12;
  const hh = window.reduce((a, h) => a + h.hh, 0) / 12;
  const curve = Array.from({ length: 600 }, (_, i) => ({
    month: addMonths(asOfM, i),
    wti: Number(wti.toFixed(2)),
    hh: Number(hh.toFixed(3)),
  }));
  return {
    curve,
    wti,
    hh,
    months: window.map((h) => h.month),
    note: `Twelve-month average of settled monthly benchmarks ${at(window, 0).month} to ${at(window, 11).month}, held flat.`,
  };
}

// ---------- the reserve roll (ruling 65) ----------

export interface SavedLine {
  id: string;
  name: string;
  category: string;
  netOil: number;
  netGas: number;
  nri: number;
}
export interface SavedReportLines {
  id: string;
  name: string;
  asOf: string;
  lines: SavedLine[];
}
export type RollKey =
  | "beginning"
  | "revisions"
  | "improved_recovery"
  | "purchases"
  | "extensions"
  | "production"
  | "sales"
  | "ending";
export interface RollLine {
  key: RollKey;
  label: string;
  oil: number;
  gas: number;
  boe: number;
  cases: number;
}
export interface RollDetail {
  id: string;
  name: string;
  category: string;
  status: "continuing" | "added" | "removed";
  bucket: RollKey;
  beginOil: number;
  beginGas: number;
  prodOil: number;
  prodGas: number;
  endOil: number;
  endGas: number;
  revOil: number;
  revGas: number;
  note: string;
}
export interface Roll {
  from: { id: string; name: string; asOf: string };
  to: { id: string; name: string; asOf: string };
  lines: RollLine[];
  byClass: Record<string, RollLine[]>;
  detail: RollDetail[];
  ties: boolean;
}
const ROLL_LABELS: [RollKey, string][] = [
  ["beginning", "Beginning of period"],
  ["revisions", "Revisions of previous estimates"],
  ["improved_recovery", "Improved recovery"],
  ["purchases", "Purchases of minerals in place"],
  ["extensions", "Extensions and discoveries"],
  ["production", "Production"],
  ["sales", "Sales of minerals in place"],
  ["ending", "End of period"],
];
/**
 * Beginning, what moved, ending, and the arithmetic ties. Labelled analysis (ruling 65). A report as of
 * month M forecasts from M+1 (ruling 58), so the period's production is (from, to] in months.
 */
export function reconcile(
  a: SavedReportLines,
  b: SavedReportLines,
  ctx: {
    productionBetween: (
      caseId: string,
      firstMonth: string,
      lastMonth: string,
    ) => { oil: number; gas: number };
    caseInfo: (caseId: string) => {
      acquiredInPeriod?: boolean;
      recoveryProject?: boolean;
      excluded?: boolean;
    };
    boeGas?: number;
  },
): Roll {
  if (a.asOf >= b.asOf)
    throw new EngineRefused(
      "roll_order",
      "The first report must be the earlier one.",
    );
  const boeGas = ctx.boeGas ?? DEFAULT_KNOBS.boeGas;
  const mk = () =>
    Object.fromEntries(
      ROLL_LABELS.map(([key, label]) => [
        key,
        { key, label, oil: 0, gas: 0, boe: 0, cases: 0 } as RollLine,
      ]),
    ) as Record<RollKey, RollLine>;
  const total = mk();
  const byClass = { "1P": mk(), "2P": mk(), "3P": mk() };
  const add = (
    key: RollKey,
    cls: string,
    oil: number,
    gas: number,
    count = 0,
  ) => {
    const targets =
      cls === "1P"
        ? [byClass["1P"], byClass["2P"], byClass["3P"]]
        : cls === "2P"
          ? [byClass["2P"], byClass["3P"]]
          : cls === "3P"
            ? [byClass["3P"]]
            : []; // contingent and prospective roll in the total only
    for (const t of [total, ...targets]) {
      t[key].oil += oil;
      t[key].gas += gas;
      t[key].boe += oil + gas / boeGas;
      t[key].cases += count;
    }
  };
  const aLines = new Map(a.lines.map((l) => [l.id, l]));
  const bLines = new Map(b.lines.map((l) => [l.id, l]));
  const first = addMonths(ym(a.asOf), 1);
  const last = ym(b.asOf);
  const detail: RollDetail[] = [];
  for (const id of new Set([...aLines.keys(), ...bLines.keys()])) {
    const x = aLines.get(id);
    const y = bLines.get(id);
    const info = ctx.caseInfo(id);
    const name = y?.name ?? x?.name ?? id;
    const category = y?.category ?? x?.category ?? "PDP";
    const cls = classOf(category);
    const nri = y?.nri ?? x?.nri ?? 0;
    const prod = ctx.productionBetween(id, first, last);
    const prodOil = prod.oil * nri;
    const prodGas = prod.gas * nri;
    if (x && y) {
      add("beginning", classOf(x.category), x.netOil, x.netGas, 1);
      add("production", cls, -prodOil, -prodGas);
      const revOil = y.netOil - (x.netOil - prodOil);
      const revGas = y.netGas - (x.netGas - prodGas);
      const ir =
        x.category !== y.category &&
        ["PDP", "PDNP"].includes(y.category) &&
        !!info.recoveryProject;
      add(ir ? "improved_recovery" : "revisions", cls, revOil, revGas);
      add("ending", cls, y.netOil, y.netGas);
      detail.push({
        id,
        name,
        category,
        status: "continuing",
        bucket: ir ? "improved_recovery" : "revisions",
        beginOil: x.netOil,
        beginGas: x.netGas,
        prodOil,
        prodGas,
        endOil: y.netOil,
        endGas: y.netGas,
        revOil,
        revGas,
        note: x.category !== y.category ? `${x.category} → ${y.category}` : "",
      });
    } else if (y) {
      const key: RollKey = info.acquiredInPeriod ? "purchases" : "extensions";
      add("production", cls, -prodOil, -prodGas);
      add(key, cls, y.netOil + prodOil, y.netGas + prodGas, 1);
      add("ending", cls, y.netOil, y.netGas);
      detail.push({
        id,
        name,
        category,
        status: "added",
        bucket: key,
        beginOil: 0,
        beginGas: 0,
        prodOil,
        prodGas,
        endOil: y.netOil,
        endGas: y.netGas,
        revOil: 0,
        revGas: 0,
        note: info.acquiredInPeriod
          ? "acquired during the period"
          : "new location or discovery",
      });
    } else if (x) {
      add("beginning", classOf(x.category), x.netOil, x.netGas, 1);
      add("production", cls, -prodOil, -prodGas);
      add("sales", cls, -(x.netOil - prodOil), -(x.netGas - prodGas), 1);
      detail.push({
        id,
        name,
        category,
        status: "removed",
        bucket: "sales",
        beginOil: x.netOil,
        beginGas: x.netGas,
        prodOil,
        prodGas,
        endOil: 0,
        endGas: 0,
        revOil: 0,
        revGas: 0,
        note: info.excluded ? "excluded from the book" : "sold or dropped",
      });
    }
  }
  const moves =
    total.beginning.oil +
    total.revisions.oil +
    total.improved_recovery.oil +
    total.purchases.oil +
    total.extensions.oil +
    total.production.oil +
    total.sales.oil;
  return {
    from: { id: a.id, name: a.name, asOf: a.asOf },
    to: { id: b.id, name: b.name, asOf: b.asOf },
    lines: Object.values(total),
    byClass: {
      "1P": Object.values(byClass["1P"]),
      "2P": Object.values(byClass["2P"]),
      "3P": Object.values(byClass["3P"]),
    },
    detail: detail.sort(
      (p, q) =>
        Math.abs(q.revOil + q.revGas / boeGas) -
        Math.abs(p.revOil + p.revGas / boeGas),
    ),
    ties: Math.abs(moves - total.ending.oil) < 1e-3,
  };
}

// ---------- type curves (ruling 57) ----------

export interface TypeCurveWell {
  id: string;
  name: string;
  lateralFt: number | null;
  production: ProdMonth[];
}
export interface BandStat {
  p10: number;
  p50: number;
  p90: number;
  mean: number;
}
export interface DerivedTypeCurve {
  wells: number;
  months: number;
  alignedAt: "peak" | "first";
  normalizedTo: number | null;
  p10: { oil: ArpsParams; gas: ArpsParams };
  p50: { oil: ArpsParams; gas: ArpsParams };
  p90: { oil: ArpsParams; gas: ArpsParams };
  /** Rates per day by real month from the alignment point, with the count of wells at each. */
  bands: { t: number; n: number; oil: BandStat; gas: BandStat }[];
  perWell: {
    id: string;
    name: string;
    lateralFt: number | null;
    scale: number;
    oil: (number | null)[];
    gas: (number | null)[];
  }[];
}
const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return at(s, lo) + (at(s, hi) - at(s, lo)) * (i - lo);
};
const stats = (xs: number[]): BandStat => ({
  p10: pct(xs, 0.9),
  p50: pct(xs, 0.5),
  p90: pct(xs, 0.1),
  mean: xs.length ? xs.reduce((a, v) => a + v, 0) / xs.length : 0,
});
const rateOfMonth = (vol: number, p: ProdMonth) =>
  vol / (p.days && p.days > 0 ? p.days : daysInMonth(p.month));
/**
 * Ruling 57, defect 25: each well on its real months from the alignment point, so a shut-in month is a
 * gap at that t and does not slide later months left. P10 means the high case.
 */
export function deriveTypeCurve(
  wells: TypeCurveWell[],
  opts: {
    alignTo?: "peak" | "first";
    normalizeLateralFt?: number | null;
    minWells?: number;
    months?: number;
    boeGas?: number;
  } = {},
): DerivedTypeCurve {
  const alignTo = opts.alignTo ?? "peak";
  const nMonths = opts.months ?? 120;
  const minWells = Math.max(3, opts.minWells ?? 3);
  const boeGas = opts.boeGas ?? DEFAULT_KNOBS.boeGas;
  const perWell: DerivedTypeCurve["perWell"] = [];
  for (const w of wells) {
    const hist = w.production
      .filter((p) => p.oil > 0 || p.gas > 0)
      .sort((a, b) => a.month.localeCompare(b.month));
    if (hist.length < 3) continue;
    const boe = (p: ProdMonth) => rateOfMonth(p.oil + p.gas / boeGas, p);
    const start =
      alignTo === "peak"
        ? hist.reduce((best, p) => (boe(p) > boe(best) ? p : best), at(hist, 0))
        : at(hist, 0);
    const scale =
      opts.normalizeLateralFt && w.lateralFt
        ? opts.normalizeLateralFt / w.lateralFt
        : 1;
    const span = monthIndex(start.month, at(hist, hist.length - 1).month) + 1;
    const oil = new Array<number | null>(span).fill(null);
    const gas = new Array<number | null>(span).fill(null);
    for (const p of hist) {
      const t = monthIndex(start.month, p.month);
      if (t < 0) continue;
      oil[t] = rateOfMonth(p.oil, p) * scale;
      gas[t] = rateOfMonth(p.gas, p) * scale;
    }
    perWell.push({
      id: w.id,
      name: w.name,
      lateralFt: w.lateralFt,
      scale,
      oil,
      gas,
    });
  }
  if (perWell.length < minWells)
    throw new EngineRefused(
      "type_curve_needs_wells",
      `A type curve needs at least ${minWells} wells with production history; ${perWell.length} qualify.`,
    );
  const bands: DerivedTypeCurve["bands"] = [];
  const need = Math.max(2, Math.floor(minWells / 2));
  for (let t = 0; t < nMonths; t++) {
    if (perWell.filter((w) => w.oil.length > t).length < need) break;
    const o = perWell.flatMap((w) => {
      const v = w.oil[t];
      return v == null ? [] : [v];
    });
    const g = perWell.flatMap((w) => {
      const v = w.gas[t];
      return v == null ? [] : [v];
    });
    if (o.length < need) continue;
    bands.push({ t, n: o.length, oil: stats(o), gas: stats(g) });
  }
  const fit = (pts: FitPoint[]): ArpsParams => {
    try {
      const f = fitArps(pts, { dmin: 0.06 });
      return { qi: f.qi, di: f.di, b: f.b, dmin: f.dmin };
    } catch {
      return { qi: 0, di: 0.3, b: 0.8, dmin: 0.06 };
    }
  };
  const p = (k: "p10" | "p50" | "p90") => ({
    oil: fit(bands.map((b) => ({ t: b.t, rate: b.oil[k] }))),
    gas: fit(bands.map((b) => ({ t: b.t, rate: b.gas[k] }))),
  });
  return {
    wells: perWell.length,
    months: bands.length,
    alignedAt: alignTo,
    normalizedTo: opts.normalizeLateralFt ?? null,
    p10: p("p10"),
    p50: p("p50"),
    p90: p("p90"),
    bands,
    perWell,
  };
}
/** Cumulative volume against the curve by real month; a shut-in month adds to the curve and not the well. */
export function typeCurveVariance(
  production: ProdMonth[],
  curve: { oil: ArpsParams; gas: ArpsParams },
) {
  const hist = production
    .filter((p) => p.oil > 0 || p.gas > 0)
    .sort((a, b) => a.month.localeCompare(b.month));
  const first = hist[0]?.month;
  const end = hist.at(-1)?.month;
  if (!first || !end) return null;
  const byMonth = new Map(hist.map((p) => [p.month, p]));
  let cumO = 0;
  let cumG = 0;
  let tcO = 0;
  let tcG = 0;
  const series: {
    month: string;
    t: number;
    actualOil: number;
    typeOil: number;
    actualGas: number;
    typeGas: number;
  }[] = [];
  const span = monthIndex(first, end);
  for (let t = 0; t <= span; t++) {
    const month = addMonths(first, t);
    const p = byMonth.get(month);
    const days = daysInMonth(month);
    cumO += p?.oil ?? 0;
    cumG += p?.gas ?? 0;
    tcO += rateAt(curve.oil, t + 0.5) * days;
    tcG += rateAt(curve.gas, t + 0.5) * days;
    series.push({
      month,
      t,
      actualOil: cumO,
      typeOil: tcO,
      actualGas: cumG,
      typeGas: tcG,
    });
  }
  return {
    months: span + 1,
    cumOil: cumO,
    typeOil: tcO,
    cumGas: cumG,
    typeGas: tcG,
    varianceOil: tcO > 0 ? cumO / tcO - 1 : null,
    varianceGas: tcG > 0 ? cumG / tcG - 1 : null,
    series,
  };
}

// ---------- projects and the capital budget (rulings 62, 65) ----------

/** Ruling 62, defect 29: `selected`, not `approved`. The real approval of spending is afe.approve. */
export const PROJECT_ACTIVE = ["selected", "executing", "complete"];
export const PROJECT_KINDS = [
  { id: "workover", label: "Workover", defaultRisk: 0.85, category: "PDNP" },
  {
    id: "recompletion",
    label: "Recompletion",
    defaultRisk: 0.7,
    category: "PDNP",
  },
  { id: "refrac", label: "Refrac", defaultRisk: 0.6, category: "PDNP" },
  { id: "new_drill", label: "New drill", defaultRisk: 0.9, category: "PUD" },
  { id: "conversion", label: "Conversion", defaultRisk: 0.9, category: "PDNP" },
  {
    id: "artificial_lift",
    label: "Artificial lift",
    defaultRisk: 0.8,
    category: "PDNP",
  },
  { id: "facility", label: "Facility", defaultRisk: 0.95, category: "PDNP" },
];
export interface ProjectInput {
  id: string;
  name: string;
  kind: string;
  status: string;
  category: string;
  capexUsd: number;
  startMonth: string;
  monthsToFirstProd: number;
  risk: number;
  wi?: number | null;
  nri?: number | null;
  oil: ArpsParams;
  gas: ArpsParams;
  loeDeltaMonth: number;
  aroDeltaUsd: number;
  arrestPct: number;
}
export const projectFirstProd = (p: ProjectInput) =>
  addMonths(p.startMonth.slice(0, 7), Math.max(0, p.monthsToFirstProd));
export const projectAdd = (p: ProjectInput): ProjectAdd => ({
  id: p.id,
  name: p.name,
  kind: p.kind,
  firstProdMonth: projectFirstProd(p),
  risk: Math.min(1, Math.max(0, p.risk)),
  oil: p.oil,
  gas: p.gas,
  capex: [{ month: p.startMonth.slice(0, 7), usd: p.capexUsd }],
  loeDeltaMonth: p.loeDeltaMonth,
  aroDeltaUsd: p.aroDeltaUsd,
  arrestPct: p.arrestPct,
});
/** One project alone: the increment priced at the parent's interest and market, against its capital. */
export function evaluateProject(
  p: ProjectInput,
  parent: CaseEconInput,
): {
  econ: CaseEcon;
  risk: number;
  netCapex: number;
  riskedPv10: number;
  irr: number | null;
  payoutMonths: number | null;
  pir: number | null;
} {
  const wi = p.wi ?? parent.wi;
  const nri = p.nri ?? parent.nri;
  const first = projectFirstProd(p);
  const econ = runCase({
    ...parent,
    id: p.id,
    name: p.name,
    category: p.category,
    wi,
    nri,
    ownership: null,
    forecast: {
      oil: p.oil,
      gas: p.gas,
      tStart: 0,
      firstProdMonth: first,
      mode: "type_curve",
      notes: [],
      hasHistory: false,
    },
    startMonth: first,
    loeFixed: p.loeDeltaMonth,
    loeVarBoe: 0,
    overheadPerMonth: 0,
    capex: [{ month: p.startMonth.slice(0, 7), usd: p.capexUsd, note: p.name }],
    aroUsd: p.aroDeltaUsd,
    salvageUsd: 0,
    adds: [],
    cumOil: 0,
    cumGas: 0,
    adjust: null,
  });
  const risk = Math.min(1, Math.max(0, p.risk));
  const netCapex = p.capexUsd * wi;
  const pv10 = econ.pv["10"] ?? 0;
  return {
    econ,
    risk,
    netCapex,
    riskedPv10: pv10 * risk - (1 - risk) * netCapex,
    irr: econ.irr,
    payoutMonths: econ.payoutMonths,
    pir: netCapex > 0 ? pv10 / netCapex : null,
  };
}
export type RankBy = "pir" | "pv10" | "riskedPv10" | "irr";
export const RANK_LABEL: Record<RankBy, string> = {
  pir: "PIR (PV-10 per $ of capital)",
  pv10: "PV-10",
  riskedPv10: "Risked PV-10",
  irr: "IRR",
};
export interface BudgetRow {
  id: string;
  name: string;
  kind: string;
  status: string;
  caseName: string | null;
  netCapex: number;
  pv10: number;
  riskedPv10: number;
  irr: number | null;
  pir: number | null;
  payoutMonths: number | null;
  risk: number;
  cumCapex: number;
  funded: boolean;
  marginal: boolean;
}
export interface Tally {
  count: number;
  capex: number;
  pv10: number;
  riskedPv10: number;
}
export interface Budget {
  rows: BudgetRow[];
  constraint: number;
  rankBy: RankBy;
  funded: Tally;
  unfunded: Tally;
  cutoff: number | null;
}
/** Ruling 65, defect 30: the constraint is entered; no cash or ledger figure is read. */
export function capitalBudget(
  input: Omit<BudgetRow, "cumCapex" | "funded" | "marginal">[],
  constraintUsd: number,
  rankBy: RankBy,
): Budget {
  const rows: BudgetRow[] = input.map((r) => ({
    ...r,
    cumCapex: 0,
    funded: false,
    marginal: false,
  }));
  const val = (r: BudgetRow) =>
    rankBy === "pv10"
      ? r.pv10
      : rankBy === "riskedPv10"
        ? r.riskedPv10
        : rankBy === "irr"
          ? (r.irr ?? -1)
          : (r.pir ?? -1);
  rows.sort((a, b) => val(b) - val(a));
  let cum = 0;
  let cutoff: number | null = null;
  for (const r of rows) {
    const worth =
      rankBy === "riskedPv10"
        ? r.riskedPv10 > 0
        : rankBy === "irr"
          ? (r.irr ?? -1) > 0.1
          : r.pv10 > 0;
    if (worth && cum + r.netCapex <= constraintUsd) {
      cum += r.netCapex;
      r.funded = true;
      r.cumCapex = cum;
    } else {
      r.cumCapex = cum + r.netCapex;
      if (worth && cutoff === null) {
        cutoff = val(r);
        r.marginal = true;
      }
    }
  }
  const tally = (f: boolean): Tally => {
    const xs = rows.filter((r) => r.funded === f);
    return {
      count: xs.length,
      capex: xs.reduce((a, r) => a + r.netCapex, 0),
      pv10: xs.reduce((a, r) => a + r.pv10, 0),
      riskedPv10: xs.reduce((a, r) => a + r.riskedPv10, 0),
    };
  };
  return {
    rows,
    constraint: constraintUsd,
    rankBy,
    funded: tally(true),
    unfunded: tally(false),
    cutoff,
  };
}

// ---------- Monte Carlo (ruling 64, defect 26) ----------

export type Dist = "normal" | "lognormal" | "triangular" | "uniform";
export type McScope = "portfolio" | "case";
export interface MCVar {
  key: AdjustKey;
  dist: Dist;
  low: number;
  high: number;
  mode?: number | null;
  /** Ruling 64: portfolio is one draw an iteration; case is a draw per case, correlated within it. */
  scope?: McScope;
}
export interface MCCorrelation {
  a: AdjustKey;
  b: AdjustKey;
  rho: number;
}
export interface MCConfig {
  iterations: number;
  seed: number;
  vars: MCVar[];
  correlations: MCCorrelation[];
}
export const DEFAULT_SCOPE = (key: AdjustKey): McScope =>
  key === "oilPriceMult" ||
  key === "gasPriceMult" ||
  key === "oilPriceAdd" ||
  key === "gasPriceAdd"
    ? "portfolio"
    : "case";
export const MC_DEFAULT: MCConfig = {
  iterations: 300,
  seed: 7,
  vars: [
    { key: "oilPriceMult", dist: "lognormal", low: 0.7, high: 1.35 },
    { key: "gasPriceMult", dist: "lognormal", low: 0.6, high: 1.5 },
    { key: "volumeMult", dist: "lognormal", low: 0.85, high: 1.15 },
    { key: "declineMult", dist: "normal", low: 0.8, high: 1.25 },
    { key: "loeMult", dist: "normal", low: 0.85, high: 1.2 },
    { key: "capexMult", dist: "triangular", low: 0.9, high: 1.3, mode: 1 },
  ],
  correlations: [
    { a: "oilPriceMult", b: "gasPriceMult", rho: 0.55 },
    { a: "volumeMult", b: "declineMult", rho: -0.5 },
    { a: "loeMult", b: "capexMult", rho: 0.35 },
  ],
};
export const DIST_LABEL: Record<Dist, string> = {
  normal: "Normal (P90 / P10)",
  lognormal: "Lognormal (P90 / P10)",
  triangular: "Triangular (min / mode / max)",
  uniform: "Uniform (min / max)",
};
/** mulberry32: small, seedable, reproducible. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const Z90 = 1.2815515655446004;
export function normCdf(z: number) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const p =
    d *
    t *
    (0.31938153 +
      t *
        (-0.356563782 +
          t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - p : p;
}
const boxMuller = (u1: number, u2: number) =>
  Math.sqrt(-2 * Math.log(Math.max(1e-12, u1))) * Math.cos(2 * Math.PI * u2);
/**
 * Ruling 64: the correlation adjustment is reported, and a matrix that would need the identity fallback
 * is refused rather than silently made uncorrelated.
 */
export function cholesky(R: number[][]): { L: number[][]; shrink: number } {
  const n = R.length;
  let shrink = 0;
  for (let attempt = 0; attempt < 10; attempt++) {
    const s = shrink;
    const M = R.map((row, i) => row.map((v, j) => (i === j ? 1 : v * (1 - s))));
    const L: number[][] = Array.from({ length: n }, () =>
      new Array<number>(n).fill(0),
    );
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      for (let j = 0; j <= i; j++) {
        let sum = at(at(M, i), j);
        for (let k = 0; k < j; k++) sum -= at(at(L, i), k) * at(at(L, j), k);
        if (i === j) {
          if (sum <= 1e-10) {
            ok = false;
            break;
          }
          at(L, i)[i] = Math.sqrt(sum);
        } else at(L, i)[j] = sum / at(at(L, j), j);
      }
    }
    if (ok) return { L, shrink: s };
    shrink = Math.round((shrink + 0.1) * 10) / 10;
  }
  throw new EngineRefused(
    "correlation_not_usable",
    "The correlation matrix cannot be made positive-definite without discarding it.",
  );
}
export function marginal(v: MCVar, z: number): number {
  const u = normCdf(z);
  switch (v.dist) {
    case "normal": {
      const mean = (v.low + v.high) / 2;
      const sd = (v.high - v.low) / (2 * Z90);
      return mean + sd * z;
    }
    case "lognormal": {
      const lo = Math.log(v.low);
      const hi = Math.log(v.high);
      return Math.exp((lo + hi) / 2 + ((hi - lo) / (2 * Z90)) * z);
    }
    case "uniform":
      return v.low + (v.high - v.low) * u;
    default: {
      const a = v.low;
      const b = v.high;
      const c = v.mode ?? (a + b) / 2;
      const fc = (c - a) / (b - a);
      return u < fc
        ? a + Math.sqrt(u * (b - a) * (c - a))
        : b - Math.sqrt((1 - u) * (b - a) * (b - c));
    }
  }
}
/** Ruling 64: unknown keys, low >= high, a mode outside the range, lognormal low <= 0, duplicate or out-of-range rho. */
export function mcProblems(cfg: MCConfig, maxIterations: number): string[] {
  const out: string[] = [];
  if (
    !Number.isInteger(cfg.iterations) ||
    cfg.iterations < 20 ||
    cfg.iterations > maxIterations
  )
    out.push(`iterations must be a whole number from 20 to ${maxIterations}`);
  const known = (k: string) => ADJUST_KEYS.some((a) => a.key === k);
  const seen = new Set<string>();
  for (const v of cfg.vars) {
    if (!known(v.key)) out.push(`unknown variable ${v.key}`);
    if (seen.has(v.key)) out.push(`${v.key} is listed twice`);
    seen.add(v.key);
    if (!(v.low < v.high)) out.push(`${v.key}: low must be below high`);
    if (v.dist === "lognormal" && !(v.low > 0))
      out.push(`${v.key}: a lognormal low must be above zero`);
    if (
      v.dist === "triangular" &&
      v.mode != null &&
      !(v.mode >= v.low && v.mode <= v.high)
    )
      out.push(`${v.key}: the mode is outside the range`);
  }
  const pairs = new Set<string>();
  for (const c of cfg.correlations) {
    if (!seen.has(c.a) || !seen.has(c.b) || c.a === c.b)
      out.push(`correlation ${c.a}/${c.b} does not name two of the variables`);
    if (!(c.rho > -1 && c.rho < 1))
      out.push(
        `correlation ${c.a}/${c.b}: rho must be strictly between -1 and 1`,
      );
    const key = [c.a, c.b].sort().join("/");
    if (pairs.has(key)) out.push(`correlation ${key} is listed twice`);
    pairs.add(key);
  }
  return out;
}
export interface McMetric {
  p90: number;
  p50: number;
  p10: number;
  mean: number;
  sd: number;
  min: number;
  max: number;
  base: number;
}
export type McMetricKey = "pv10" | "atPv10" | "netCf" | "netBoe" | "ntmCf";
export interface MCResult {
  iterations: number;
  seed: number;
  cases: number;
  metrics: Record<McMetricKey, McMetric>;
  histogram: { lo: number; hi: number; n: number }[];
  cdf: { x: number; p: number }[];
  drivers: { key: string; label: string; scope: McScope; rankCorr: number }[];
  vars: MCVar[];
  correlations: MCCorrelation[];
  /** Ruling 64: draws below zero clamped at zero. */
  clamped: number;
  /** Ruling 64: 0 when the matrix was used as given; otherwise the fraction off-diagonals were shrunk. */
  correlationShrink: number;
}
const metricsOf = (xs: number[], base: number): McMetric => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(
    xs.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, xs.length - 1),
  );
  return {
    p90: pct(xs, 0.1),
    p50: pct(xs, 0.5),
    p10: pct(xs, 0.9),
    mean: m,
    sd,
    min: Math.min(...xs),
    max: Math.max(...xs),
    base,
  };
};
const ranks = (xs: number[]) => {
  const idx = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array<number>(xs.length).fill(0);
  idx.forEach(([, i], k) => {
    r[i] = k + 1;
  });
  return r;
};
export function spearman(a: number[], b: number[]) {
  const ra = ranks(a);
  const rb = ranks(b);
  const n = a.length;
  const ma = (n + 1) / 2;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = at(ra, i) - ma;
    const y = at(rb, i) - ma;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}
const clampKinds = new Set(["mult"]);
/**
 * Same engine as every report; nothing approximated. Portfolio-scoped variables come first in the
 * Cholesky order, so a case's draws can correlate with prices while every case sees the same prices.
 */
export function monteCarlo(
  cases: BookCase[],
  groups: GroupSpec[],
  baseAdjust: Adjust | null,
  cfg: MCConfig,
  maxIterations = 2000,
): MCResult {
  const bad = mcProblems(cfg, maxIterations);
  if (bad.length)
    throw new EngineRefused("monte_carlo_config", `${bad.join("; ")}.`);
  const scoped = cfg.vars.map((v) => ({
    ...v,
    scope: v.scope ?? DEFAULT_SCOPE(v.key),
  }));
  const vars = [
    ...scoped.filter((v) => v.scope === "portfolio"),
    ...scoped.filter((v) => v.scope === "case"),
  ];
  const nPort = vars.filter((v) => v.scope === "portfolio").length;
  const R = vars.map((a, i) =>
    vars.map((b, j) => {
      if (i === j) return 1;
      const c = cfg.correlations.find(
        (x) =>
          (x.a === a.key && x.b === b.key) || (x.a === b.key && x.b === a.key),
      );
      return c?.rho ?? 0;
    }),
  );
  const { L, shrink } = cholesky(R);
  const next = rng(cfg.seed);
  const meta = (k: AdjustKey) =>
    ADJUST_KEYS.find((a) => a.key === k) as (typeof ADJUST_KEYS)[number];
  let clamped = 0;
  const draw = (v: MCVar, y: number) => {
    let x = marginal(v, y);
    if (clampKinds.has(meta(v.key).kind) && x < 0) {
      x = 0;
      clamped++;
    }
    return meta(v.key).kind === "months" ? Math.max(0, Math.round(x)) : x;
  };
  const merge = (adj: Adjust): Adjust => {
    const merged: Adjust = { ...(baseAdjust ?? {}) };
    for (const [k, v] of Object.entries(adj) as [AdjustKey, number][]) {
      const b = baseAdjust?.[k];
      merged[k] = b == null ? v : meta(k).kind === "mult" ? b * v : b + v;
    }
    return merged;
  };
  const sum = (econs: CaseEcon[]): Record<McMetricKey, number> => ({
    pv10: pv10Total(econs),
    atPv10: econs.reduce((a, e) => a + (e.atPv["10"] ?? 0), 0),
    netCf: econs.reduce((a, e) => a + e.netCf, 0),
    netBoe: econs.reduce((a, e) => a + e.net.boe, 0),
    ntmCf: econs.reduce((a, e) => a + e.ntmCf, 0),
  });
  // Groups stay on, so the base equals the report it sits beside (ruling 64).
  const baseline = sum(
    econsOf(
      cases,
      evaluateBook(cases, groups, baseAdjust ? () => baseAdjust : undefined),
    ),
  );
  const series: Record<McMetricKey, number[]> = {
    pv10: [],
    atPv10: [],
    netCf: [],
    netBoe: [],
    ntmCf: [],
  };
  const draws: number[][] = vars.map(() => []);
  const n = vars.length;
  const combine = (z: number[], i: number) =>
    at(L, i).reduce((acc, l, k) => acc + l * at(z, k), 0);
  for (let it = 0; it < cfg.iterations; it++) {
    const zPort = Array.from({ length: nPort }, () =>
      boxMuller(next(), next()),
    );
    const portfolioAdj: Adjust = {};
    vars.slice(0, nPort).forEach((v, i) => {
      const x = draw(
        v,
        combine([...zPort, ...new Array(n - nPort).fill(0)], i),
      );
      portfolioAdj[v.key] = x;
      at(draws, i).push(x);
    });
    const perCase = new Map<string, Adjust>();
    const caseDraws: number[][] = vars.map(() => []);
    for (const c of cases) {
      const z = [
        ...zPort,
        ...Array.from({ length: n - nPort }, () => boxMuller(next(), next())),
      ];
      const adj: Adjust = { ...portfolioAdj };
      for (let i = nPort; i < n; i++) {
        const v = at(vars, i);
        const x = draw(v, combine(z, i));
        adj[v.key] = x;
        at(caseDraws, i).push(x);
      }
      perCase.set(c.id, merge(adj));
    }
    for (let i = nPort; i < n; i++) {
      const ds = at(caseDraws, i);
      at(draws, i).push(
        ds.length ? ds.reduce((a, x) => a + x, 0) / ds.length : 0,
      );
    }
    const s = sum(
      econsOf(
        cases,
        evaluateBook(cases, groups, (c) => perCase.get(c.id)),
      ),
    );
    for (const k of Object.keys(series) as McMetricKey[]) series[k].push(s[k]);
  }
  const pv = series.pv10;
  const lo = Math.min(...pv);
  const hi = Math.max(...pv);
  const bins = 24;
  const w = (hi - lo) / bins || 1;
  const histogram = Array.from({ length: bins }, (_, i) => ({
    lo: lo + i * w,
    hi: lo + (i + 1) * w,
    n: 0,
  }));
  for (const v of pv)
    at(histogram, Math.min(bins - 1, Math.floor((v - lo) / w))).n++;
  const cdf = Array.from({ length: 41 }, (_, i) => {
    const p = i / 40;
    return { x: pct(pv, p), p };
  });
  const drivers = vars
    .map((v, i) => ({
      key: v.key as string,
      label: meta(v.key).label,
      scope: v.scope,
      rankCorr: spearman(at(draws, i), pv),
    }))
    .sort((a, b) => Math.abs(b.rankCorr) - Math.abs(a.rankCorr));
  return {
    iterations: cfg.iterations,
    seed: cfg.seed,
    cases: cases.length,
    metrics: {
      pv10: metricsOf(series.pv10, baseline.pv10),
      atPv10: metricsOf(series.atPv10, baseline.atPv10),
      netCf: metricsOf(series.netCf, baseline.netCf),
      netBoe: metricsOf(series.netBoe, baseline.netBoe),
      ntmCf: metricsOf(series.ntmCf, baseline.ntmCf),
    },
    histogram,
    cdf,
    drivers,
    vars,
    correlations: cfg.correlations,
    clamped,
    correlationShrink: shrink,
  };
}
/** Ruling 68: refused up front, with the arithmetic shown, so a run cannot time out silently. */
export function assertEvaluations(
  cases: number,
  iterations: number,
  months: number,
  max: number,
) {
  const total = cases * iterations * months;
  if (total > max)
    throw new EngineRefused(
      "run_too_large",
      `${cases} cases × ${iterations} iterations × ${months} months = ${total.toLocaleString("en-US")} evaluations, over the limit of ${max.toLocaleString("en-US")}.`,
    );
  return total;
}
