// PayZone: drop a data room, get a bid evaluation. This is the valuation itself: pure arithmetic over the inputs the
// evaluator (or Claude, reading the data room) settles, so the same numbers come out in the app, in the downloads and
// from the MCP server on someone's own computer. It follows the K2 (Lot 169085) and Reed (Lot 157129) evaluations of
// December 2026 step for step: three decline cases (Arps hyperbolic to a terminal exponential), a net-back calibrated
// to the owner's check stubs, the strip with a flat tail, a unit-level economic limit, monthly checks paid after a lag
// and discounted mid-month from the valuation date, then the PV ladder, the sensitivity grids and the tornado.
// No DOM, no React: mcp/payzone-mcp.ts bundles this file as it is.

export type ScenarioName = "Low" | "Base" | "High";
export const SCENARIOS: ScenarioName[] = ["Low", "Base", "High"];

/** One stream's decline: qi per month at the effective date, first-year effective decline, b, terminal decline. */
export interface Decline {
  qi: number;
  de: number;
  b: number;
  dmin: number;
}

export interface Scenario {
  gas: Decline;
  oil: Decline;
  /** Why this case: a line the memo and the dashboard show. */
  why?: string;
}

/** Owner net-back, calibrated to the statements. Gas is priced off Henry Hub, oil and NGL off WTI. */
export interface Netback {
  /** MMBtu per mcf (1 when the statements price gas per mcf). */
  btu: number;
  /** Gas differential to Henry Hub, $/MMBtu (negative = below HH). */
  gasDiff: number;
  /** Gathering, processing, treating, transport and fuel, $/mcf (negative). */
  gasDed: number;
  /** Gas production tax, fraction of value after deductions. */
  gasTax: number;
  /** NGL gallons per mcf of wellhead gas (0 when none is paid). */
  nglYield: number;
  /** NGL price as a fraction of WTI per barrel (0.30 = 30% of WTI). */
  nglPctWti: number;
  /** NGL processing, fraction of NGL value. */
  nglProc: number;
  nglTax: number;
  /** Oil realised as a fraction of WTI. */
  oilPct: number;
  /** Oil transport, fraction of oil value. */
  oilDed: number;
  oilTax: number;
}

export interface StripPoint {
  month: string;
  hh: number;
  wti: number;
}

export interface MonthVolumes {
  month: string;
  oil: number;
  gas: number;
  water?: number;
}

export interface Check {
  /** Check date, YYYY-MM-DD. */
  date: string;
  /** Production month it pays, YYYY-MM. */
  month?: string;
  gross?: number;
  /** Net paid to this lot's interest (the lot's own lines only, not the check face). */
  net: number;
  /** The face of the whole check, when other properties were on it. */
  face?: number;
}

export interface WellRow {
  name: string;
  api?: string;
  decimal?: number;
  firstProd?: string;
  status?: string;
  note?: string;
}

/** What the evaluator says about the lot, in words: the memo's sections. */
export interface Narrative {
  /** One paragraph: what this is and the one thing that decides its value. */
  bottomLine?: string;
  whatIsSold?: string[];
  history?: string[];
  pricing?: string[];
  risks?: string[];
  upside?: string[];
  diligence?: string[];
  method?: string[];
  sources?: string[];
}

export interface Sensitivity {
  name: string;
  /** Changes for the low and the high case, as `RunOpts`. */
  lo: RunOpts;
  hi: RunOpts;
}

export interface EvalInputs {
  version: 1;
  title: string;
  /** e.g. "Wellbore override", "Royalty", "Working interest". */
  interestType?: string;
  county?: string;
  state?: string;
  operator?: string;
  valuationDate: string; // YYYY-MM-DD
  effectiveMonth: string; // YYYY-MM, first month of production the buyer gets
  lagMonths: number;
  /** Months of forecast (the K2 model ran 300). */
  horizon?: number;
  /** The owner's (blended) decimal applied to 8/8ths volumes. */
  decimal: number;
  netback: Netback;
  strip: StripPoint[];
  stripSource?: string;
  /** Flat prices after the strip ends; default the average of the strip's last 12 months. */
  tail?: { hh: number; wti: number };
  /** Economic limit: 8/8ths net revenue per month below which the wells stop (a proxy for LOE). */
  floor: number;
  scenarios: Record<ScenarioName, Scenario>;
  history?: MonthVolumes[];
  checks?: Check[];
  wells?: WellRow[];
  /** Annualised recent checks, for the multiples (default: from `checks`). */
  trailingAnnual?: number;
  /** The analyst's bid range, when set; otherwise Base PV25 to PV15, walk away at Base PV10. */
  bid?: { low: number; high: number; walkAway: number; why?: string };
  /** A cost-free interest whose operator deducts post-production costs anyway: priced as upside, not in the bid. */
  costFree?: boolean;
  sensitivities?: Sensitivity[];
  narrative?: Narrative;
}

export interface RunOpts {
  scenario?: ScenarioName;
  /** Multipliers on the strip. */
  gm?: number;
  om?: number;
  /** Flat prices instead of the strip. */
  hh?: number;
  wti?: number;
  /** Volume multipliers. */
  vg?: number;
  vo?: number;
  floor?: number;
  lag?: number;
  netback?: Partial<Netback>;
  /** Recover post-production costs into the owner's share (cost-free override), operator's limit unchanged. */
  recover?: { gasDed?: boolean; nglProc?: boolean; oilDed?: boolean };
}

export const RATES = [0, 0.08, 0.1, 0.12, 0.15, 0.18, 0.2, 0.25, 0.3, 0.4];
export const MULTS = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3];
export const FLAT_HH = [2.5, 3, 3.5, 4, 4.5];
export const FLAT_WTI = [50, 60, 70, 80, 90];

// ---------- months ----------

const mi = (m: string) => {
  const [y = 0, mo = 1] = m.split("-").map(Number);
  return y * 12 + (mo - 1);
};
const mm = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
export const addMonths = (m: string, n: number) => mm(mi(m) + n);
const dayNum = (d: string) => {
  const [y = 0, mo = 1, da = 1] = d.split("-").map(Number);
  return Date.UTC(y, mo - 1, da) / 86_400_000;
};

// ---------- decline ----------

/** Monthly volumes: Arps hyperbolic from qi until its instantaneous decline reaches the terminal rate, then exponential. */
export function arps(d: Decline, n: number): number[] {
  const out: number[] = [];
  const { qi, de, b, dmin } = d;
  if (!(qi > 0)) return new Array(n).fill(0);
  const Dn = b > 0 ? ((1 - de) ** -b - 1) / b : -Math.log(1 - de);
  const term = -Math.log(1 - dmin);
  for (let m = 0; m < n; m++) {
    const t = m / 12;
    const q = b > 0 ? qi / (1 + b * Dn * t) ** (1 / b) : qi * Math.exp(-Dn * t);
    const inst = b > 0 ? Dn / (1 + b * Dn * t) : Dn;
    if (inst <= term) break;
    out.push(q);
  }
  let q = out.length ? out[out.length - 1]! : qi;
  const k = out.length;
  const dm = term / 12;
  for (let m = k; m < n; m++) {
    q *= Math.exp(-dm);
    out.push(q);
  }
  return out;
}

// ---------- the model ----------

export interface RunResult {
  months: string[];
  cash: number[];
  pv: Record<number, number>;
  lifeMonths: number;
  netGas: number;
  netOil: number;
  /** Owner cash by stream, for the year-1 mix. */
  gasCash: number[];
  nglCash: number[];
  oilCash: number[];
  rev8: number[];
}

export interface Model {
  inputs: EvalInputs;
  months: string[];
  hh: number[];
  wti: number[];
  vols: Record<ScenarioName, { gas: number[]; oil: number[] }>;
  run: (o?: RunOpts) => RunResult;
  pv: (o?: RunOpts, rate?: number) => number;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r2 = (x: number) => Math.round(x * 100) / 100;

/** The strip's flat tail: the last 12 months' average, as the K2 model rounds it. */
export function tailOf(strip: StripPoint[]): { hh: number; wti: number } {
  const last = strip.slice(-12);
  if (!last.length) return { hh: 3.5, wti: 65 };
  return { hh: r3(last.reduce((s, p) => s + p.hh, 0) / last.length), wti: r2(last.reduce((s, p) => s + p.wti, 0) / last.length) };
}

export function buildModel(inputs: EvalInputs): Model {
  const n = inputs.horizon ?? 300;
  const months = Array.from({ length: n }, (_, i) => addMonths(inputs.effectiveMonth, i));
  const strip = [...inputs.strip].sort((a, b) => a.month.localeCompare(b.month));
  const tail = inputs.tail ?? tailOf(strip);
  const at = new Map(strip.map((p) => [p.month, p]));
  // Months before the strip's first contract take the next contract (a settled month has no price left).
  const hh: number[] = [];
  const wti: number[] = [];
  for (const m of months) {
    const p = at.get(m) ?? (strip[0] && m < strip[0].month ? strip[0] : undefined);
    hh.push(p ? p.hh : tail.hh);
    wti.push(p ? p.wti : tail.wti);
  }
  const vols = {} as Model["vols"];
  for (const k of SCENARIOS) {
    const s = inputs.scenarios[k];
    vols[k] = { gas: arps(s.gas, n), oil: arps(s.oil, n) };
  }
  const val = dayNum(inputs.valuationDate);
  const run = (o: RunOpts = {}): RunResult => {
    const nb = { ...inputs.netback, ...o.netback };
    const v = vols[o.scenario ?? "Base"];
    const lag = o.lag ?? inputs.lagMonths;
    const floor = o.floor ?? inputs.floor;
    const dec = inputs.decimal;
    const cash: number[] = [];
    const gasCash: number[] = [];
    const nglCash: number[] = [];
    const oilCash: number[] = [];
    const rev8s: number[] = [];
    const pv: Record<number, number> = Object.fromEntries(RATES.map((r) => [r, 0]));
    let alive = true;
    let life = 0;
    let netGas = 0;
    let netOil = 0;
    const nglPerGal = nb.nglPctWti / 42;
    for (let i = 0; i < n; i++) {
      const H = o.hh ?? hh[i]! * (o.gm ?? 1);
      const W = o.wti ?? wti[i]! * (o.om ?? 1);
      const g = v.gas[i]! * (o.vg ?? 1);
      const oil = v.oil[i]! * (o.vo ?? 1);
      const ngl = g * nb.nglYield;
      const gasNet = ((H + nb.gasDiff) * nb.btu + nb.gasDed) * (1 - nb.gasTax);
      const nglNet = W * nglPerGal * (1 - nb.nglProc) * (1 - nb.nglTax);
      const oilNet = W * nb.oilPct * (1 - nb.oilDed) * (1 - nb.oilTax);
      const rev8 = g * gasNet + ngl * nglNet + oil * oilNet;
      rev8s.push(rev8);
      if (alive && rev8 < floor) alive = false;
      if (!alive) {
        cash.push(0);
        gasCash.push(0);
        nglCash.push(0);
        oilCash.push(0);
        continue;
      }
      life++;
      netGas += g * dec;
      netOil += oil * dec;
      const rc = o.recover;
      const gOwn = rc?.gasDed ? ((H + nb.gasDiff) * nb.btu) * (1 - nb.gasTax) : gasNet;
      const nOwn = rc?.nglProc ? W * nglPerGal * (1 - nb.nglTax) : nglNet;
      const oOwn = rc?.oilDed ? W * nb.oilPct * (1 - nb.oilTax) : oilNet;
      const gc = g * gOwn * dec;
      const nc = ngl * nOwn * dec;
      const oc = oil * oOwn * dec;
      gasCash.push(gc);
      nglCash.push(nc);
      oilCash.push(oc);
      const c = gc + nc + oc;
      cash.push(c);
      // Paid `lag` months after production, around mid-month, discounted from the valuation date.
      const paid = addMonths(months[i]!, lag);
      const t = (dayNum(`${paid}-01`) + 15 - val) / 365.25;
      for (const r of RATES) pv[r] = (pv[r] ?? 0) + c / (1 + r) ** t;
    }
    return { months, cash, pv, lifeMonths: life, netGas, netOil, gasCash, nglCash, oilCash, rev8: rev8s };
  };
  return { inputs, months, hh, wti, vols, run, pv: (o = {}, rate = 0.1) => run(o).pv[rate] ?? 0 };
}

// ---------- the evaluation: every table the dashboard and the memo show ----------

export interface ScenarioSummary {
  scenario: ScenarioName;
  gasQi: number;
  oilQi: number;
  yr1: number;
  yr2: number;
  yr3: number;
  life: number;
  lifeMonths: number;
  netGas: number;
  netOil: number;
  pv: Record<number, number>;
  annual: number[];
}

export interface PriceCase {
  name: string;
  pv10: number;
  pv15: number;
  pv20: number;
  life: number;
}

export interface TornadoBar {
  name: string;
  lo: number;
  hi: number;
  swing: number;
}

export interface Evaluation {
  inputs: EvalInputs;
  scenarios: ScenarioSummary[];
  base10: number;
  priceGrid: Record<number, number[][]>; // rate → [oil mult][gas mult]
  volGrid: number[][]; // [volume mult][price mult], PV10
  flatGrid: number[][]; // [wti][hh], PV10
  scenPrice: Record<ScenarioName, Record<number, number[]>>; // scenario → rate → by price mult
  priceCases: PriceCase[];
  tornado: TornadoBar[];
  upside: { scenario: ScenarioName; name: string; yr1: number; life: number; lifeMonths: number; pv10: number; pv15: number; pv20: number }[];
  mixYr1: { gas: number; ngl: number; oil: number };
  trailingAnnual: number | null;
  bid: { low: number; high: number; walkAway: number; computed: boolean; why?: string };
  forecast: { month: string; gas: Record<ScenarioName, number>; oil: Record<ScenarioName, number> }[];
}

const sum = (a: number[], from = 0, to = a.length) => a.slice(from, to).reduce((s, x) => s + x, 0);

/** Two significant figures, toward the given direction. */
export function roundSig(x: number, dir: "down" | "up" | "near" = "near"): number {
  if (!(x > 0)) return 0;
  const p = 10 ** (Math.floor(Math.log10(x)) - 1);
  const f = dir === "down" ? Math.floor : dir === "up" ? Math.ceil : Math.round;
  return f(x / p) * p;
}

/** The default tornado: each input moved between a low and a high case, as on K2 and Reed. */
export function defaultSensitivities(inp: EvalInputs): Sensitivity[] {
  const nb = inp.netback;
  const out: Sensitivity[] = [
    { name: "Decline curve (Low / High)", lo: { scenario: "Low" }, hi: { scenario: "High" } },
    { name: "Gas price ±20%", lo: { gm: 0.8 }, hi: { gm: 1.2 } },
    { name: "Oil & NGL price ±20%", lo: { om: 0.8 }, hi: { om: 1.2 } },
    { name: "Gas volumes ±20%", lo: { vg: 0.8 }, hi: { vg: 1.2 } },
    { name: "Oil volumes ±20%", lo: { vo: 0.8 }, hi: { vo: 1.2 } },
    {
      name: `Gas differential ${money2(nb.gasDiff - 0.35)} / ${money2(nb.gasDiff + 0.35)}`,
      lo: { netback: { gasDiff: nb.gasDiff - 0.35 } },
      hi: { netback: { gasDiff: nb.gasDiff + 0.35 } },
    },
    {
      name: `Gas deductions ${money2(nb.gasDed * 1.25)} / ${money2(nb.gasDed * 0.75)} per mcf`,
      lo: { netback: { gasDed: nb.gasDed * 1.25 } },
      hi: { netback: { gasDed: nb.gasDed * 0.75 } },
    },
    {
      name: `Economic limit ${money0(inp.floor * 1.5)} / ${money0(inp.floor * 0.625)} a month`,
      lo: { floor: inp.floor * 1.5 },
      hi: { floor: inp.floor * 0.625 },
    },
    { name: `Payment lag ${inp.lagMonths + 1} / ${Math.max(0, inp.lagMonths - 1)} months`, lo: { lag: inp.lagMonths + 1 }, hi: { lag: Math.max(0, inp.lagMonths - 1) } },
  ];
  if (nb.nglYield > 0) {
    out.push(
      { name: `NGL yield ${(nb.nglYield * 0.85).toFixed(2)} / ${(nb.nglYield * 1.15).toFixed(2)} gal/mcf`, lo: { netback: { nglYield: nb.nglYield * 0.85 } }, hi: { netback: { nglYield: nb.nglYield * 1.15 } } },
      {
        name: `NGL price ${Math.round((nb.nglPctWti - 0.05) * 100)}% / ${Math.round((nb.nglPctWti + 0.05) * 100)}% of WTI`,
        lo: { netback: { nglPctWti: nb.nglPctWti - 0.05 } },
        hi: { netback: { nglPctWti: nb.nglPctWti + 0.05 } },
      },
    );
  }
  out.push({
    name: `Oil realisation ${Math.round((nb.oilPct - 0.04) * 100)}% / ${Math.round((nb.oilPct + 0.03) * 100)}% of WTI`,
    lo: { netback: { oilPct: nb.oilPct - 0.04 } },
    hi: { netback: { oilPct: nb.oilPct + 0.03 } },
  });
  if (inp.costFree) out.push({ name: "Post-production costs: as billed / recovered", lo: {}, hi: { recover: { gasDed: true, nglProc: true, oilDed: true } } });
  return out;
}

const money0 = (x: number) => `$${Math.round(x).toLocaleString("en-US")}`;
const money2 = (x: number) => `${x < 0 ? "-" : ""}$${Math.abs(x).toFixed(2)}`;

export function evaluate(inputs: EvalInputs): Evaluation {
  const m = buildModel(inputs);
  const scenarios: ScenarioSummary[] = SCENARIOS.map((k) => {
    const r = m.run({ scenario: k });
    const years = Math.ceil(r.cash.length / 12);
    return {
      scenario: k,
      gasQi: inputs.scenarios[k].gas.qi,
      oilQi: inputs.scenarios[k].oil.qi,
      yr1: sum(r.cash, 0, 12),
      yr2: sum(r.cash, 12, 24),
      yr3: sum(r.cash, 24, 36),
      life: sum(r.cash),
      lifeMonths: r.lifeMonths,
      netGas: r.netGas,
      netOil: r.netOil,
      pv: r.pv,
      annual: Array.from({ length: years }, (_, y) => sum(r.cash, y * 12, y * 12 + 12)),
    };
  });
  const base = m.run();
  const base10 = base.pv[0.1]!;
  const priceGrid: Record<number, number[][]> = {};
  for (const rate of [0.1, 0.15]) priceGrid[rate] = MULTS.map((om) => MULTS.map((gm) => m.run({ om, gm }).pv[rate]!));
  const volGrid = MULTS.map((v) => MULTS.map((p) => m.pv({ vg: v, vo: v, gm: p, om: p })));
  const flatGrid = FLAT_WTI.map((w) => FLAT_HH.map((h) => m.pv({ hh: h, wti: w })));
  const scenPrice = {} as Evaluation["scenPrice"];
  for (const k of SCENARIOS) {
    const runs = MULTS.map((p) => m.run({ scenario: k, gm: p, om: p }).pv);
    scenPrice[k] = Object.fromEntries([0.1, 0.15, 0.2].map((rate) => [rate, runs.map((pv) => pv[rate]!)]));
  }
  const pc = (name: string, o: RunOpts): PriceCase => {
    const r = m.run(o);
    return { name, pv10: r.pv[0.1]!, pv15: r.pv[0.15]!, pv20: r.pv[0.2]!, life: r.lifeMonths };
  };
  const priceCases = [
    pc("Strip", {}),
    pc("Strip, gas -20%", { gm: 0.8 }),
    pc("Strip, oil & NGL -20%", { om: 0.8 }),
    pc("Flat $3.00 / $60", { hh: 3, wti: 60 }),
    pc("Flat $4.00 / $75", { hh: 4, wti: 75 }),
    pc(`Strip, economic limit ${money0(inputs.floor * 1.5)}/mo`, { floor: inputs.floor * 1.5 }),
    pc(`Strip, economic limit ${money0(inputs.floor * 0.625)}/mo`, { floor: inputs.floor * 0.625 }),
  ];
  const tornado = (inputs.sensitivities?.length ? inputs.sensitivities : defaultSensitivities(inputs))
    .map((s) => {
      const lo = m.pv({ ...s.lo });
      const hi = m.pv({ ...s.hi });
      return { name: s.name, lo, hi, swing: Math.abs(hi - lo) };
    })
    .sort((a, b) => b.swing - a.swing);
  const upside: Evaluation["upside"] = [];
  if (inputs.costFree)
    for (const k of SCENARIOS)
      for (const [name, recover] of [
        ["As billed", undefined],
        ["Gas deductions recovered", { gasDed: true }],
        ["Cost-free override (all post-production costs)", { gasDed: true, nglProc: true, oilDed: true }],
      ] as const) {
        const r = m.run({ scenario: k, recover });
        upside.push({ scenario: k, name, yr1: sum(r.cash, 0, 12), life: sum(r.cash), lifeMonths: r.lifeMonths, pv10: r.pv[0.1]!, pv15: r.pv[0.15]!, pv20: r.pv[0.2]! });
      }
  const mixYr1 = { gas: sum(base.gasCash, 0, 12), ngl: sum(base.nglCash, 0, 12), oil: sum(base.oilCash, 0, 12) };
  const trailingAnnual = inputs.trailingAnnual ?? trailingOf(inputs.checks);
  const b = scenarios[1]!.pv;
  const bid = inputs.bid
    ? { ...inputs.bid, computed: false }
    : { low: roundSig(b[0.25]!, "down"), high: roundSig(b[0.15]!, "down"), walkAway: roundSig(b[0.1]!, "near"), computed: true };
  const forecast = m.months.map((month, i) => ({
    month,
    gas: Object.fromEntries(SCENARIOS.map((k) => [k, m.vols[k].gas[i]])) as Record<ScenarioName, number>,
    oil: Object.fromEntries(SCENARIOS.map((k) => [k, m.vols[k].oil[i]])) as Record<ScenarioName, number>,
  }));
  return { inputs, scenarios, base10, priceGrid, volGrid, flatGrid, scenPrice, priceCases, tornado, upside, mixYr1, trailingAnnual, bid, forecast };
}

/** Recent checks, annualised: the average of the last (up to) six times twelve. */
export function trailingOf(checks?: Check[]): number | null {
  if (!checks?.length) return null;
  const last = [...checks].sort((a, b) => a.date.localeCompare(b.date)).slice(-6);
  return (last.reduce((s, c) => s + c.net, 0) / last.length) * 12;
}

// ---------- checking inputs (from a person, from Claude, from a file) ----------

const num = (x: unknown) => typeof x === "number" && Number.isFinite(x);

/** What is wrong with a set of inputs, in plain words; empty when it can run. */
export function problems(inp: Partial<EvalInputs>): string[] {
  const out: string[] = [];
  if (!inp || typeof inp !== "object") return ["No inputs."];
  if (!inp.title) out.push("Give the lot a title.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.valuationDate ?? "")) out.push("Valuation date must be YYYY-MM-DD.");
  if (!/^\d{4}-\d{2}$/.test(inp.effectiveMonth ?? "")) out.push("Effective month must be YYYY-MM.");
  if (!num(inp.decimal) || !(inp.decimal! > 0) || inp.decimal! > 1) out.push("The owner decimal must be between 0 and 1.");
  if (!num(inp.lagMonths) || inp.lagMonths! < 0 || inp.lagMonths! > 12) out.push("Payment lag must be 0 to 12 months.");
  if (!num(inp.floor) || inp.floor! < 0) out.push("The economic limit must be a dollar amount a month (0 for none).");
  const nb = inp.netback;
  if (!nb) out.push("Net-back is missing.");
  else
    for (const k of ["btu", "gasDiff", "gasDed", "gasTax", "nglYield", "nglPctWti", "nglProc", "nglTax", "oilPct", "oilDed", "oilTax"] as const)
      if (!num(nb[k])) out.push(`Net-back ${k} is not a number.`);
  if (!inp.strip?.length && !inp.tail) out.push("Add a price deck: a strip, or flat prices.");
  for (const p of inp.strip ?? []) if (!/^\d{4}-\d{2}$/.test(p.month) || !num(p.hh) || !num(p.wti)) {
    out.push("Every strip month needs YYYY-MM, hh and wti.");
    break;
  }
  for (const k of SCENARIOS) {
    const s = inp.scenarios?.[k];
    if (!s) {
      out.push(`The ${k} case is missing.`);
      continue;
    }
    for (const st of ["gas", "oil"] as const) {
      const d = s[st];
      if (!d || !num(d.qi) || !num(d.de) || !num(d.b) || !num(d.dmin)) out.push(`${k} ${st} needs qi, de, b and dmin.`);
      else if (d.qi < 0 || d.de < 0 || d.de >= 1 || d.dmin < 0 || d.dmin >= 1 || d.b < 0 || d.b > 2.5) out.push(`${k} ${st}: qi ≥ 0, declines between 0 and 1, b between 0 and 2.5.`);
    }
  }
  return out;
}

// ---------- the K2 example (Lot 169085), as evaluated on Dec 17, 2026 ----------

const K2_STRIP: [string, number, number][] = [
  ["2027-01", 3.897, 78.34], ["2027-02", 3.311, 77.94], ["2027-03", 2.413, 77.41], ["2027-04", 2.373, 76.69], ["2027-05", 2.426, 75.88],
  ["2027-06", 2.599, 75.03], ["2027-07", 2.849, 74.16], ["2027-08", 2.939, 73.3], ["2027-09", 2.931, 72.45], ["2027-10", 3.009, 71.63],
  ["2027-11", 3.291, 70.9], ["2027-12", 3.958, 70.24], ["2028-01", 4.511, 69.65], ["2028-02", 4.022, 69.14], ["2028-03", 3.244, 68.72],
  ["2028-04", 3.032, 68.36], ["2028-05", 3.067, 68.07], ["2028-06", 3.234, 67.82], ["2028-07", 3.439, 67.58], ["2028-08", 3.49, 67.36],
  ["2028-09", 3.465, 67.17], ["2028-10", 3.51, 67.0], ["2028-11", 3.693, 66.87], ["2028-12", 4.239, 66.74], ["2029-01", 4.732, 66.58],
  ["2029-02", 4.227, 66.42], ["2029-03", 3.29, 66.29], ["2029-04", 3.045, 66.16], ["2029-05", 3.055, 66.06], ["2029-06", 3.179, 65.96],
  ["2029-07", 3.366, 65.82], ["2029-08", 3.408, 65.67], ["2029-09", 3.394, 65.54], ["2029-10", 3.468, 65.43], ["2029-11", 3.616, 65.33],
  ["2029-12", 4.142, 65.23], ["2030-01", 4.617, 65.08], ["2030-02", 4.202, 64.92], ["2030-03", 3.407, 64.77], ["2030-04", 3.117, 64.64],
  ["2030-05", 3.08, 64.52], ["2030-06", 3.2, 64.41], ["2030-07", 3.44, 64.26], ["2030-08", 3.478, 64.11], ["2030-09", 3.456, 64.01],
  ["2030-10", 3.531, 63.93], ["2030-11", 3.658, 63.8], ["2030-12", 4.199, 63.63], ["2031-01", 4.646, 63.42], ["2031-02", 4.253, 63.24],
  ["2031-03", 3.437, 63.14], ["2031-04", 3.105, 63.05], ["2031-05", 3.066, 62.83], ["2031-06", 3.181, 62.71], ["2031-07", 3.39, 62.54],
  ["2031-08", 3.457, 62.37], ["2031-09", 3.44, 62.23], ["2031-10", 3.518, 62.09], ["2031-11", 3.728, 61.98], ["2031-12", 4.333, 61.81],
];

const K2_HISTORY: [string, number, number, number][] = [
  ["2024-11", 26877, 47624, 175474], ["2024-12", 26144, 0, 170678], ["2025-01", 21551, 60568, 124091], ["2025-02", 16888, 57789, 97433],
  ["2025-03", 16767, 67500, 97021], ["2025-04", 14357, 59597, 83107], ["2025-05", 13330, 60342, 77106], ["2025-06", 11426, 54501, 66240],
  ["2025-07", 10438, 50621, 59784], ["2025-08", 10114, 48922, 58708], ["2025-09", 9278, 47530, 53807], ["2025-10", 9039, 49094, 52359],
  ["2025-11", 8057, 46384, 46660], ["2025-12", 8272, 50338, 47742], ["2026-01", 7743, 49344, 44676], ["2026-02", 6576, 40990, 37901],
  ["2026-03", 6924, 42001, 39892], ["2026-04", 6532, 42210, 37777], ["2026-05", 6449, 43541, 37252], ["2026-06", 5922, 41886, 34214],
  ["2026-07", 5896, 42066, 33883], ["2026-08", 5703, 41863, 32887], ["2026-09", 4963, 37620, 28674],
];

/** The K2 wellbore override, Howard County, TX: the reference evaluation PayZone was built from. */
export const K2_EXAMPLE: EvalInputs = {
  version: 1,
  title: "Lot 169085 — K2 25B 1HF & K2 25D 2HD wellbore override, Howard County TX",
  interestType: "Wellbore-only override (NRI)",
  county: "Howard",
  state: "TX",
  operator: "Ovintiv",
  valuationDate: "2026-12-17",
  effectiveMonth: "2026-12",
  lagMonths: 2,
  horizon: 300,
  decimal: 0.466 * 0.0005352052 + (1 - 0.466) * 0.0002450638,
  netback: { btu: 1.229, gasDiff: -1.04, gasDed: -1.25, gasTax: 0.06, nglYield: 6.36, nglPctWti: 0.292, nglProc: 0.162, nglTax: 0.066, oilPct: 1.017, oilDed: 0.014, oilTax: 0.047 },
  strip: K2_STRIP.map(([month, hh, wti]) => ({ month, hh, wti })),
  stripSource: "CME Group final settlements, trade date 2026-12-16",
  floor: 40000,
  scenarios: {
    Low: { gas: { qi: 36000, de: 0.26, b: 0.8, dmin: 0.1 }, oil: { qi: 4600, de: 0.38, b: 0.8, dmin: 0.1 }, why: "Steeper flush decline continues" },
    Base: { gas: { qi: 38000, de: 0.2, b: 1, dmin: 0.08 }, oil: { qi: 4800, de: 0.32, b: 1, dmin: 0.08 }, why: "Recent year-over-year decline, flattening" },
    High: { gas: { qi: 40000, de: 0.16, b: 1.2, dmin: 0.06 }, oil: { qi: 5000, de: 0.27, b: 1.2, dmin: 0.06 }, why: "Wells flatten like older Spraberry offsets" },
  },
  history: K2_HISTORY.map(([month, oil, gas, water]) => ({ month, oil, gas, water })),
  checks: [
    { date: "2026-08-20", month: "2026-06", gross: 274.54, net: 234.28 },
    { date: "2026-09-20", month: "2026-07", gross: 267.57, net: 228.79 },
    { date: "2026-10-20", month: "2026-08", gross: 261.56, net: 223.3 },
    { date: "2026-11-20", month: "2026-09", gross: 264.92, net: 227.44 },
  ],
  trailingAnnual: 2742,
  wells: [
    { name: "K2 25B 1HF", api: "42-227-42457", decimal: 0.0005352052, firstProd: "2024-11", status: "Producing" },
    { name: "K2 25D 2HD", api: "42-227-42458", decimal: 0.0002450638, firstProd: "2024-11", status: "Producing" },
  ],
  bid: { low: 4500, high: 5900, walkAway: 7000, why: "Between Base PV25 and PV15; walk away at Base PV10." },
  costFree: true,
  narrative: {
    bottomLine:
      "A very small wellbore-only override in two two-year-old Ovintiv Spraberry horizontals still on steep flush decline. The owner is paid about $225 to $235 a month today, falling to about $160 a month a year out. Transaction friction is a material share of value at this size.",
    whatIsSold: [
      "A wellbore-only net revenue interest carved from an override: 0.0005352052 in K2 25B 1HF and 0.0002450638 in K2 25D 2HD, matching the Ovintiv division order and every check stub.",
      "Assignment effective 2026-12-01, wellbore and wellbore only: no future sidetracks or wells, and the interest reverts if a wellbore is plugged.",
      "First buyer check should be the February 2027 payment for December 2026 production.",
    ],
    risks: ["Steep early decline: the decline case is the largest swing in value.", "Ovintiv deducts post-production costs from an override reserved as cost-free."],
    upside: ["Enforcing the cost-free reservation would add the recovered deductions to the owner's share (priced in the upside table, not in the bid)."],
    diligence: ["Confirm the cost-free language in the 2018 reservation and whether Ovintiv will honour it.", "Ask for October and November 2026 production."],
    method: [
      "Net-back calibrated to the Ovintiv statements for June to September 2026 production against EIA monthly benchmarks.",
      "No LOE in the data room: the economic limit of $40,000 a month of 8/8ths net revenue is a proxy for two Spraberry horizontals.",
    ],
    sources: ["Data room: division order, check stubs, Enverus production (RRC filings), assignment.", "CME Group final settlements, 2026-12-16.", "Texas RRC lease 08-62971."],
  },
};
