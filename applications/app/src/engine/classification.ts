// Reserves and resources classification and the dashboard: the TypeScript twin of
// services/lambdas/engine/src/classification.rs. Same rules, same figures; see the Rust file's header for the
// SEC and SPE-PRMS rules each mode applies. The browser uses this for instant previews; the server's Rust run
// is the record.
import {
  addMonths,
  type CaseEcon,
  classOf,
  DEFAULT_KNOBS,
  EngineRefused,
  monthIndex,
  RESOURCE_CATEGORIES,
  type ResourceClass,
  type ResourceClassCode,
  resourceClass,
} from "./engine.ts";

export type ReportingMode = "sec" | "prms";
export type DeckBasis = "sec_average" | "forecast";
export type Disclosure = "required" | "optional" | "not_permitted";
export type Severity = "info" | "warning" | "excluded";

export interface CaseClassMeta {
  /** YYYY-MM a PUD location was first booked as proved (SEC five-year rule). */
  bookedMonth?: string | null;
  /** Defaults to the first month with capital, then the first producing month. */
  developmentMonth?: string | null;
  /** PRMS chance of development, 0 to 1. */
  chanceOfDevelopment?: number | null;
  /** PRMS chance of geologic discovery, 0 to 1. Prospective only. */
  chanceOfDiscovery?: number | null;
  /** PRMS project maturity sub-class. */
  subclass?: string | null;
}
export interface ClassifyInput {
  case: CaseEcon;
  meta?: CaseClassMeta;
}
export interface ClassifyOpts {
  mode: ReportingMode;
  asOf: string;
  deckBasis: DeckBasis;
  costsEscalated: boolean;
  boeGas?: number;
}
export interface ClassLine {
  class: ResourceClassCode;
  label: string;
  disclosure: Disclosure;
  cases: number;
  netOil: number;
  netGas: number;
  netNgl: number;
  netBoe: number;
  pv10: number;
  undiscountedCf: number;
  riskedBoe: number;
  riskedPv10: number;
}
export interface ClassSection {
  resourceClass: ResourceClass;
  disclosure: Disclosure;
  lines: ClassLine[];
}
export interface Finding {
  code: string;
  severity: Severity;
  caseId: string | null;
  message: string;
}
export interface CategoryLine {
  category: string;
  class: ResourceClassCode;
  resourceClass: ResourceClass;
  cases: number;
  netBoe: number;
  pv10: number;
  riskedBoe: number;
  riskedPv10: number;
}
export interface ClassificationReport {
  mode: ReportingMode;
  asOf: string;
  sections: ClassSection[];
  byCategory: CategoryLine[];
  findings: Finding[];
  excluded: string[];
}

const LABELS: [ResourceClassCode, string][] = [
  ["1P", "Proved (1P)"],
  ["2P", "Proved + Probable (2P)"],
  ["3P", "Proved + Probable + Possible (3P)"],
  ["1C", "Contingent low (1C)"],
  ["2C", "Contingent best (2C)"],
  ["3C", "Contingent high (3C)"],
  ["1U", "Prospective low (1U)"],
  ["2U", "Prospective best (2U)"],
  ["3U", "Prospective high (3U)"],
];
const TARGETS: Record<ResourceClassCode, ResourceClassCode[]> = {
  "1P": ["1P", "2P", "3P"],
  "2P": ["2P", "3P"],
  "3P": ["3P"],
  "1C": ["1C", "2C", "3C"],
  "2C": ["2C", "3C"],
  "3C": ["3C"],
  "1U": ["1U", "2U", "3U"],
  "2U": ["2U", "3U"],
  "3U": ["3U"],
};
const isMonth = (m: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const pv10 = (c: CaseEcon) => c.pv["10"] ?? 0;

function checkChance(v: number | null | undefined, what: string, id: string) {
  if (v != null && !(Number.isFinite(v) && v >= 0 && v <= 1))
    throw new EngineRefused("chance_out_of_range", `Case ${id}: the ${what} must be between 0 and 1.`);
}
function chanceOfCommerciality(category: string, m: CaseClassMeta): number | null {
  const rc = resourceClass(category);
  if (rc === "reserves") return 1;
  if (rc === "contingent") return m.chanceOfDevelopment ?? null;
  const g = m.chanceOfDiscovery;
  const d = m.chanceOfDevelopment;
  if (g == null) return null;
  return d == null ? g : g * d;
}
function developmentMonth(c: CaseEcon): string | null {
  return c.rows.find((r) => r.capex > 0)?.month ?? (c.firstMonth || null);
}

export function classify(inputs: ClassifyInput[], opts: ClassifyOpts): ClassificationReport {
  if (!isMonth(opts.asOf)) throw new EngineRefused("bad_as_of", "The effective date must be a month, YYYY-MM.");
  const sec = opts.mode === "sec";
  const findings: Finding[] = [];
  const excluded: string[] = [];
  const lines = new Map<ResourceClassCode, ClassLine>(
    LABELS.map(([k, label]) => [
      k,
      {
        class: k,
        label,
        disclosure: "required",
        cases: 0,
        netOil: 0,
        netGas: 0,
        netNgl: 0,
        netBoe: 0,
        pv10: 0,
        undiscountedCf: 0,
        riskedBoe: 0,
        riskedPv10: 0,
      },
    ]),
  );
  const cats = new Map<string, CategoryLine>();
  if (sec && opts.deckBasis !== "sec_average")
    findings.push({
      code: "sec_price_basis",
      severity: "warning",
      caseId: null,
      message:
        "SEC reserves are priced at the twelve-month average of first-day-of-month prices (Rule 4-10(a)(22)(v)). This run used another deck.",
    });
  if (sec && opts.costsEscalated)
    findings.push({
      code: "sec_cost_escalation",
      severity: "warning",
      caseId: null,
      message: "SEC reserves hold costs at current levels. This run escalated them.",
    });

  for (const input of inputs) {
    const c = input.case;
    const m = input.meta ?? {};
    checkChance(m.chanceOfDevelopment, "chance of development", c.id);
    checkChance(m.chanceOfDiscovery, "chance of discovery", c.id);
    if (!(RESOURCE_CATEGORIES as readonly string[]).includes(c.category))
      throw new EngineRefused(
        "unknown_category",
        `Case ${c.id}: category ${c.category} is not in the SPE-PRMS tree.`,
      );
    const rc = resourceClass(c.category);
    if (sec && rc !== "reserves") {
      excluded.push(c.id);
      findings.push({
        code: "sec_resources_not_disclosed",
        severity: "excluded",
        caseId: c.id,
        message: `${c.name}: SEC filings may not disclose resources other than reserves, so this ${rc} case is left out.`,
      });
      continue;
    }
    if (sec && c.category === "PUD") {
      const booked = m.bookedMonth ?? opts.asOf;
      const dev = m.developmentMonth ?? developmentMonth(c);
      if (dev && monthIndex(addMonths(booked, 60), dev) > 0) {
        excluded.push(c.id);
        findings.push({
          code: "sec_pud_five_year",
          severity: "excluded",
          caseId: c.id,
          message: `${c.name}: development starts ${dev}, more than five years after booking in ${booked}. Under Rule 4-10(a)(31)(ii) it is not proved undeveloped and is left out of 1P.`,
        });
        continue;
      }
      if (m.bookedMonth == null)
        findings.push({
          code: "sec_pud_booking_assumed",
          severity: "info",
          caseId: c.id,
          message: `${c.name}: no booking month given, so the five-year clock starts at the effective date.`,
        });
    }
    const chance = chanceOfCommerciality(c.category, m);
    if (!sec && rc !== "reserves" && chance == null)
      findings.push({
        code: "prms_unrisked",
        severity: "info",
        caseId: c.id,
        message: `${c.name}: no chance of ${rc === "contingent" ? "development" : "discovery"} set, so the risked figures leave this case out.`,
      });
    const ch = chance ?? 0;
    const boe = c.net.boe;
    const v = pv10(c);
    for (const t of TARGETS[classOf(c.category)]) {
      const l = lines.get(t) as ClassLine;
      l.cases += 1;
      l.netOil += c.net.oil;
      l.netGas += c.net.gas;
      l.netNgl += c.net.ngl;
      l.netBoe += boe;
      l.pv10 += v;
      l.undiscountedCf += c.netCf;
      l.riskedBoe += boe * ch;
      l.riskedPv10 += v * ch;
    }
    let cl = cats.get(c.category);
    if (!cl) {
      cl = {
        category: c.category,
        class: classOf(c.category),
        resourceClass: rc,
        cases: 0,
        netBoe: 0,
        pv10: 0,
        riskedBoe: 0,
        riskedPv10: 0,
      };
      cats.set(c.category, cl);
    }
    cl.cases += 1;
    cl.netBoe += boe;
    cl.pv10 += v;
    cl.riskedBoe += boe * ch;
    cl.riskedPv10 += v * ch;
  }

  const take = (keys: ResourceClassCode[]) => keys.map((k) => ({ ...(lines.get(k) as ClassLine) }));
  const sections: ClassSection[] = [
    { resourceClass: "reserves", disclosure: "required", lines: take(["1P", "2P", "3P"]) },
  ];
  if (sec) {
    for (const l of (sections[0] as ClassSection).lines.slice(1)) {
      l.disclosure = "optional";
      l.label += " (optional disclosure)";
    }
  } else {
    sections.push(
      { resourceClass: "contingent", disclosure: "required", lines: take(["1C", "2C", "3C"]) },
      { resourceClass: "prospective", disclosure: "required", lines: take(["1U", "2U", "3U"]) },
    );
  }
  const order = (c: string) => (RESOURCE_CATEGORIES as readonly string[]).indexOf(c);
  const byCategory = [...cats.values()].sort((a, b) => order(a.category) - order(b.category));
  return { mode: opts.mode, asOf: opts.asOf, sections, byCategory, findings, excluded };
}

// ---------- the dashboard ----------

export interface Kpi {
  key: string;
  label: string;
  value: number;
  unit: "boe" | "usd" | "count";
}
export interface YearByClass {
  year: string;
  boe: Record<string, number>;
  netCf: number;
}
export interface TopCase {
  id: string;
  name: string;
  category: string;
  netBoe: number;
  pv10: number;
}
export interface Dashboard {
  mode: ReportingMode;
  asOf: string;
  kpis: Kpi[];
  report: ClassificationReport;
  annual: YearByClass[];
  topCases: TopCase[];
}

export function dashboard(inputs: ClassifyInput[], opts: ClassifyOpts): Dashboard {
  const report = classify(inputs, opts);
  const boeGas = opts.boeGas ?? DEFAULT_KNOBS.boeGas;
  const line = (cls: ResourceClassCode) =>
    report.sections.flatMap((s) => s.lines).find((l) => l.class === cls) ?? {
      netBoe: 0,
      pv10: 0,
      riskedBoe: 0,
    };
  const kpi = (key: string, label: string, value: number, unit: Kpi["unit"]): Kpi => ({
    key,
    label,
    value,
    unit,
  });
  const [p1, p2, p3] = [line("1P"), line("2P"), line("3P")];
  const kpis = [
    kpi("1p_boe", "Proved (1P) net reserves", p1.netBoe, "boe"),
    kpi("1p_pv10", "Proved (1P) PV10", p1.pv10, "usd"),
    kpi("2p_boe", "2P net reserves", p2.netBoe, "boe"),
    kpi("2p_pv10", "2P PV10", p2.pv10, "usd"),
    kpi("3p_boe", "3P net reserves", p3.netBoe, "boe"),
    kpi("3p_pv10", "3P PV10", p3.pv10, "usd"),
  ];
  if (opts.mode === "prms") {
    const [c2, u2] = [line("2C"), line("2U")];
    kpis.push(
      kpi("2c_boe", "Contingent best (2C)", c2.netBoe, "boe"),
      kpi("2c_risked_boe", "2C risked", c2.riskedBoe, "boe"),
      kpi("2u_risked_boe", "Prospective best (2U) risked", u2.riskedBoe, "boe"),
    );
  }
  const counted = inputs.filter((i) => !report.excluded.includes(i.case.id));
  kpis.push(kpi("cases", "Cases", counted.length, "count"));
  const annual = new Map<string, YearByClass>();
  for (const i of counted)
    for (const r of i.case.rows) {
      const y = r.month.slice(0, 4);
      let a = annual.get(y);
      if (!a) {
        a = { year: y, boe: {}, netCf: 0 };
        annual.set(y, a);
      }
      a.boe[i.case.category] = (a.boe[i.case.category] ?? 0) + r.netOil + r.netNgl + r.netGas / boeGas;
      a.netCf += r.netCf;
    }
  const topCases = counted
    .map((i) => ({
      id: i.case.id,
      name: i.case.name,
      category: i.case.category,
      netBoe: i.case.net.boe,
      pv10: pv10(i.case),
    }))
    .sort((a, b) => b.pv10 - a.pv10)
    .slice(0, 10);
  return {
    mode: opts.mode,
    asOf: opts.asOf,
    kpis,
    report,
    annual: [...annual.values()].sort((a, b) => a.year.localeCompare(b.year)),
    topCases,
  };
}
