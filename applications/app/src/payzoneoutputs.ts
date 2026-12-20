// PayZone's saved evaluations (this browser) and its downloads: the memo (a standalone HTML page that prints to PDF),
// the workbook (.xlsx) and the evaluation file (.payzone.json, which the MCP server on someone's own computer writes
// too). Every output carries the shared disclosures (disclaimers.ts); the workbook gets them from xlsx().

import { disclaimerHtml, DISCLAIMER_SHORT } from "./disclaimers.ts";
import type { DeckPoint } from "./decks.ts";
import { buildModel, FLAT_HH, FLAT_WTI, MULTS, problems, RATES, SCENARIOS, type EvalInputs, type Evaluation, type StripPoint } from "./payzone.ts";
import type { XCell, XSheet } from "./xlsx.ts";

// ---------- saved evaluations ----------

export interface SavedEval {
  id: string;
  saved: string;
  inputs: EvalInputs;
  /** How it was made: an AI run here, a file from someone's own Claude, or the example. */
  source: "ai" | "file" | "example";
  /** What the AI run cost: the charge to the account, and the raw AI cost. */
  chargedMicros?: number;
  aiCostMicros?: number;
  owner?: boolean;
  unread?: { file: string; why: string }[];
}

const KEY = "aisopach-forecast/payzone/evaluations";

export function loadEvals(store: Pick<Storage, "getItem">): SavedEval[] {
  try {
    const v = JSON.parse(store.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((e) => e && e.id && e.inputs) : [];
  } catch {
    return [];
  }
}

export function saveEvals(store: Pick<Storage, "setItem">, list: SavedEval[]) {
  store.setItem(KEY, JSON.stringify(list));
}

export const newId = () => (globalThis.crypto?.randomUUID?.() ?? `pz-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** An evaluation file (ours, or one the MCP server wrote): its inputs, or why it can't be opened. */
export function readEvalFile(text: string): { inputs: EvalInputs } | { problem: string } {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { problem: "That file is not an evaluation file (it is not JSON)." };
  }
  const o = v as { kind?: string; inputs?: unknown };
  const inputs = (o && o.kind === "aisopach-payzone" ? o.inputs : v) as EvalInputs;
  const p = problems(inputs);
  return p.length ? { problem: `That evaluation can't be opened: ${p.slice(0, 3).join(" ")}` } : { inputs: { ...inputs, version: 1 } };
}

export function evalFile(inputs: EvalInputs): string {
  return JSON.stringify({ kind: "aisopach-payzone", version: 1, notice: DISCLAIMER_SHORT, inputs }, null, 2);
}

/** Monthly strip points from a pasted deck: monthly rows as they are, a year's price for each of its months. */
export function stripFromDeck(points: DeckPoint[]): StripPoint[] {
  const out = new Map<string, StripPoint>();
  for (const p of points) {
    if (/^\d{4}-\d{2}$/.test(p.period)) out.set(p.period, { month: p.period, hh: p.hh, wti: p.wti });
    else if (/^\d{4}$/.test(p.period))
      for (let m = 1; m <= 12; m++) {
        const month = `${p.period}-${String(m).padStart(2, "0")}`;
        if (!out.has(month)) out.set(month, { month, hh: p.hh, wti: p.wti });
      }
  }
  return [...out.values()].sort((a, b) => a.month.localeCompare(b.month));
}

// ---------- formatting ----------

export const usd = (x: number) => `${x < 0 ? "-" : ""}$${Math.round(Math.abs(x)).toLocaleString("en-US")}`;
export const usdK = (x: number) => (Math.abs(x) >= 10_000 ? `$${(x / 1000).toFixed(1)}k` : usd(x));
export const pct = (x: number) => `${Math.round(x * 100)}%`;
export const num0 = (x: number) => Math.round(x).toLocaleString("en-US");
export const mult = (m: number) => (m === 1 ? "Strip" : `${m > 1 ? "+" : ""}${Math.round((m - 1) * 100)}%`);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The first-sentence summary the dashboard and the memo open with. */
export function lede(ev: Evaluation): string {
  const b = ev.scenarios[1]!;
  const top = ev.tornado[0];
  const inp = ev.inputs;
  return (
    `Base case present value at 10% is ${usd(b.pv[0.1]!)}, first-year owner cash ${usd(b.yr1)}` +
    (top ? `; ${top.name.toLowerCase()} is the largest uncertainty, a ${usd(top.swing)} swing in PV10.` : ".") +
    ` ${inp.stripSource ? `Prices: ${inp.stripSource}. ` : ""}Production effective ${inp.effectiveMonth}, checks paid ${inp.lagMonths} months after production, ` +
    `owner decimal ${inp.decimal.toPrecision(5)}, wells stop when 8/8ths net revenue falls under ${usd(inp.floor)} a month.`
  );
}

// ---------- the memo ----------

function table(head: string[], rows: (string | number)[][], firstLeft = true): string {
  return `<table><thead><tr>${head.map((h, i) => `<th${i === 0 && firstLeft ? ' class="l"' : ""}>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c, i) => `<td${i === 0 && firstLeft ? ' class="l"' : ""}>${esc(String(c))}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;
}

const bullets = (xs?: string[]) => (xs?.length ? `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");

/** The evaluation memo, as a standalone page: the K2/Reed layout, every table, and the disclosures top and bottom. */
export function memoHtml(ev: Evaluation, made: string): string {
  const inp = ev.inputs;
  const n = inp.narrative ?? {};
  const pvRates = [0.08, 0.1, 0.12, 0.15, 0.18, 0.2, 0.25, 0.3];
  const bottom = table(
    ["", ...SCENARIOS],
    [
      ["Owner cash, first 12 months", ...ev.scenarios.map((s) => usd(s.yr1))],
      ["Undiscounted life cash", ...ev.scenarios.map((s) => usd(s.life))],
      ["Economic life", ...ev.scenarios.map((s) => `${s.lifeMonths} mo`)],
      ...pvRates.map((r) => [`PV${Math.round(r * 100)}`, ...ev.scenarios.map((s) => usd(s.pv[r]!))]),
    ],
  );
  const sc = table(
    ["Scenario", "Gas qi (mcf/mo)", "Yr-1 decline / b / terminal", "Oil qi (bbl/mo)", "Yr-1 decline / b / terminal", "Why"],
    SCENARIOS.map((k) => {
      const s = inp.scenarios[k];
      return [k, num0(s.gas.qi), `${pct(s.gas.de)} / ${s.gas.b} / ${pct(s.gas.dmin)}`, num0(s.oil.qi), `${pct(s.oil.de)} / ${s.oil.b} / ${pct(s.oil.dmin)}`, s.why ?? ""];
    }),
  );
  const nb = inp.netback;
  const netback = table(
    ["Item", "Model"],
    [
      ["Gas differential to Henry Hub", `${nb.gasDiff.toFixed(2)} $/MMBtu`],
      ["BTU factor", `${nb.btu}`],
      ["Gas deductions", `${nb.gasDed.toFixed(2)} $/mcf`],
      ["Gas production tax", pct(nb.gasTax)],
      ["NGL yield", `${nb.nglYield} gal/mcf`],
      ["NGL price", `${pct(nb.nglPctWti)} of WTI`],
      ["NGL processing / tax", `${pct(nb.nglProc)} / ${pct(nb.nglTax)}`],
      ["Oil realised", `${pct(nb.oilPct)} of WTI`],
      ["Oil transport / tax", `${pct(nb.oilDed)} / ${pct(nb.oilTax)}`],
    ],
  );
  const cases = table(["Case", "PV10", "PV15", "PV20", "Life (mo)"], ev.priceCases.map((c) => [c.name, usd(c.pv10), usd(c.pv15), usd(c.pv20), c.life]));
  const grid = (title: string, rowLab: string, rows: string[], cols: string[], g: number[][]) =>
    `<h3>${esc(title)}</h3>${table([`${rowLab}`, ...cols], g.map((r, i) => [rows[i] ?? "", ...r.map(usd)]))}`;
  const tornado = table(["Input", "PV10 low case", "PV10 high case", "Swing"], ev.tornado.map((t) => [t.name, usd(t.lo), usd(t.hi), usd(t.swing)]));
  const checks = inp.checks?.length
    ? table(["Check date", "Production month", "Gross", "Net to this lot", "Check face"], inp.checks.map((c) => [c.date, c.month ?? "", c.gross != null ? usd(c.gross) : "", usd(c.net), c.face != null ? usd(c.face) : ""]))
    : "";
  const upside = ev.upside.length
    ? `<h2>Upside not in the bid</h2>${table(["Scenario", "Case", "Yr-1 cash", "Life cash", "PV10", "PV15", "PV20"], ev.upside.map((u) => [u.scenario, u.name, usd(u.yr1), usd(u.life), usd(u.pv10), usd(u.pv15), usd(u.pv20)]))}`
    : "";
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(inp.title)} — PayZone evaluation</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#14181d;max-width:960px;margin:32px auto;padding:0 20px}
h1{font-size:24px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 8px;border-bottom:2px solid #f2b233;padding-bottom:4px}h3{font-size:14px;margin:18px 0 6px}
.brand{color:#a06d00;font-weight:600;letter-spacing:.04em;text-transform:uppercase;font-size:12px}
.lede{color:#333;margin:8px 0 16px}
table{border-collapse:collapse;width:100%;font-size:12.5px;font-variant-numeric:tabular-nums;margin:6px 0 10px}
th,td{padding:5px 8px;border-bottom:1px solid #e2e5e9;text-align:right;white-space:nowrap}th{color:#59636e;font-weight:600}
.l{text-align:left;white-space:normal}
.bid{border:2px solid #f2b233;border-radius:8px;padding:10px 14px;margin:12px 0;background:#fffaf0}
.aisopach-disclaimer{border:1px solid #c9a227;background:#fffbea;border-radius:8px;padding:10px 14px;font-size:12px;color:#3d3416;margin:16px 0}
.aisopach-disclaimer h2{border:0;font-size:13px;margin:0 0 6px;padding:0}.aisopach-disclaimer p{margin:0 0 6px}
@media print{body{margin:0}h2{break-after:avoid}table{break-inside:avoid}}
</style></head><body>
<div class="brand">AIsopach PayZone · AI asset evaluation</div>
<h1>${esc(inp.title)}</h1>
<p class="lede">${esc(lede(ev))}</p>
${disclaimerHtml()}
<h2>1. Bottom line</h2>
${n.bottomLine ? `<p>${esc(n.bottomLine)}</p>` : ""}
${bottom}
<div class="bid"><b>Indicated bid range: ${usd(ev.bid.low)} to ${usd(ev.bid.high)}</b>, walk away above ${usd(ev.bid.walkAway)}.
${ev.bid.why ? esc(ev.bid.why) : ev.bid.computed ? "Base PV25 to PV15; walk away at Base PV10." : ""}
${ev.trailingAnnual ? `At the midpoint this is ${((ev.bid.low + ev.bid.high) / 2 / ev.scenarios[1]!.yr1).toFixed(1)}x Base first-year cash and ${((ev.bid.low + ev.bid.high) / 2 / ev.trailingAnnual).toFixed(1)}x the annualised recent checks (${usd(ev.trailingAnnual)}).` : ""}
This range is an arithmetic output of the model for analysis only. It is not a recommendation to bid and must be checked by qualified third parties.</div>
<h2>2. What is being sold</h2>
<p>${esc([inp.interestType, inp.operator && `operated by ${inp.operator}`, [inp.county, inp.state].filter(Boolean).join(", ")].filter(Boolean).join(" · "))}</p>
${bullets(n.whatIsSold)}
${inp.wells?.length ? table(["Well", "API", "Decimal", "First production", "Status"], inp.wells.map((w) => [w.name, w.api ?? "", w.decimal != null ? w.decimal.toPrecision(6) : "", w.firstProd ?? "", w.status ?? ""])) : ""}
${checks}
<h2>3. Production history and forecast</h2>
${bullets(n.history)}
${sc}
<h2>4. Pricing and net-back</h2>
${bullets(n.pricing)}
${netback}
${cases}
<h2>5. Sensitivities</h2>
${grid("PV10: gas price × oil/NGL price (multipliers on the strip)", "Oil/NGL \\ Gas", MULTS.map(mult), MULTS.map(mult), ev.priceGrid[0.1]!)}
${grid("PV15: gas price × oil/NGL price", "Oil/NGL \\ Gas", MULTS.map(mult), MULTS.map(mult), ev.priceGrid[0.15]!)}
${grid("PV10: flat price deck", "WTI \\ Henry Hub", FLAT_WTI.map((w) => `$${w}`), FLAT_HH.map((h) => `$${h.toFixed(2)}`), ev.flatGrid)}
${grid("PV10: starting volumes × all-commodity price", "Volume \\ Price", MULTS.map(mult), MULTS.map(mult), ev.volGrid)}
<h3>Tornado on Base PV10 (${usd(ev.base10)})</h3>
${tornado}
<h2>6. Risks and diligence before bidding</h2>
${bullets(n.risks)}
${n.diligence?.length ? `<h3>Ask the seller</h3>${bullets(n.diligence)}` : ""}
${n.upside?.length || ev.upside.length ? `<h2>7. Upside</h2>${bullets(n.upside)}` : ""}
${upside}
<h2>Method and sources</h2>
${bullets(n.method)}
<p>PV is the present value of monthly owner checks, discounted mid-month from ${esc(inp.valuationDate)}, paid ${inp.lagMonths} months after production. Declines are Arps hyperbolic to a terminal exponential. Prices follow the strip, then are held flat.</p>
${bullets(n.sources)}
<p style="color:#59636e;font-size:12px">Made with AIsopach PayZone on ${esc(made)}.</p>
${disclaimerHtml()}
</body></html>`;
}

// ---------- the workbook ----------

export function workbookSheets(ev: Evaluation): XSheet[] {
  const inp = ev.inputs;
  const m = buildModel(inp);
  const base = m.run();
  const sheets: XSheet[] = [];
  sheets.push({
    name: "Summary",
    preamble: [inp.title, `Valuation date ${inp.valuationDate}; production effective ${inp.effectiveMonth}; owner decimal ${inp.decimal}.`, DISCLAIMER_SHORT],
    header: ["Scenario", "Gas qi (mcf/mo)", "Oil qi (bbl/mo)", "Yr 1 cash", "Yr 2", "Yr 3", "Life cash", "Econ. life (mo)", "Net gas (mcf)", "Net oil (bbl)", ...RATES.map((r) => `PV${Math.round(r * 100)}`)],
    rows: ev.scenarios.map((s) => [s.scenario, s.gasQi, s.oilQi, s.yr1, s.yr2, s.yr3, s.life, s.lifeMonths, s.netGas, s.netOil, ...RATES.map((r) => s.pv[r] ?? 0)]),
    widths: [12, 14, 14, 12, 12, 12, 12, 14, 14, 14],
  });
  const nb = inp.netback;
  sheets.push({
    name: "Inputs",
    header: ["Input", "Value"],
    rows: [
      ["Valuation date", inp.valuationDate],
      ["Effective month", inp.effectiveMonth],
      ["Payment lag (months)", inp.lagMonths],
      ["Owner decimal", inp.decimal],
      ["Economic limit, 8/8ths net revenue $/month", inp.floor],
      ["BTU factor", nb.btu],
      ["Gas differential to HH $/MMBtu", nb.gasDiff],
      ["Gas deductions $/mcf", nb.gasDed],
      ["Gas tax", nb.gasTax],
      ["NGL yield gal/mcf", nb.nglYield],
      ["NGL price, fraction of WTI", nb.nglPctWti],
      ["NGL processing", nb.nglProc],
      ["NGL tax", nb.nglTax],
      ["Oil realised, fraction of WTI", nb.oilPct],
      ["Oil transport", nb.oilDed],
      ["Oil tax", nb.oilTax],
      ...SCENARIOS.flatMap((k): XCell[][] => {
        const s = inp.scenarios[k];
        return [
          [`${k} gas qi / de / b / dmin`, `${s.gas.qi} / ${s.gas.de} / ${s.gas.b} / ${s.gas.dmin}`],
          [`${k} oil qi / de / b / dmin`, `${s.oil.qi} / ${s.oil.de} / ${s.oil.b} / ${s.oil.dmin}`],
        ];
      }),
    ],
    widths: [44, 28],
  });
  sheets.push({
    name: "CashFlow (Base)",
    header: ["Production month", "HH", "WTI", "Gas 8/8 (mcf)", "Oil 8/8 (bbl)", "8/8 net revenue", "Owner gas $", "Owner NGL $", "Owner oil $", "Owner cash $"],
    rows: base.months
      .map((month, i): XCell[] => [month, ...[m.hh[i], m.wti[i], m.vols.Base.gas[i], m.vols.Base.oil[i], base.rev8[i], base.gasCash[i], base.nglCash[i], base.oilCash[i], base.cash[i]].map((x) => x ?? 0)])
      .filter((_, i) => i < base.lifeMonths + 1),
    sumCols: [6, 7, 8, 9],
  });
  const grid = (name: string, corner: string, rows: string[], cols: string[], g: number[][]): XSheet => ({
    name,
    header: [corner, ...cols],
    rows: g.map((r, i) => [rows[i] ?? "", ...r]),
  });
  sheets.push(grid("PV10 gas x oil", "Oil/NGL \\ Gas", MULTS.map(mult), MULTS.map(mult), ev.priceGrid[0.1]!));
  sheets.push(grid("PV15 gas x oil", "Oil/NGL \\ Gas", MULTS.map(mult), MULTS.map(mult), ev.priceGrid[0.15]!));
  sheets.push(grid("PV10 flat deck", "WTI \\ HH", FLAT_WTI.map((w) => `$${w}`), FLAT_HH.map((h) => `$${h}`), ev.flatGrid));
  sheets.push(grid("PV10 volume x price", "Volume \\ Price", MULTS.map(mult), MULTS.map(mult), ev.volGrid));
  sheets.push({ name: "Tornado", header: ["Input", "PV10 low", "PV10 high", "Swing"], rows: ev.tornado.map((t) => [t.name, t.lo, t.hi, t.swing]), widths: [48, 14, 14, 14] });
  sheets.push({ name: "Price cases", header: ["Case", "PV10", "PV15", "PV20", "Life (mo)"], rows: ev.priceCases.map((c) => [c.name, c.pv10, c.pv15, c.pv20, c.life]), widths: [40] });
  if (inp.strip.length) sheets.push({ name: "Strip", preamble: inp.stripSource ? [inp.stripSource] : undefined, header: ["Month", "Henry Hub", "WTI"], rows: inp.strip.map((p) => [p.month, p.hh, p.wti]) });
  if (inp.history?.length) sheets.push({ name: "History", header: ["Month", "Oil (bbl)", "Gas (mcf)", "Water (bbl)"], rows: inp.history.map((h) => [h.month, h.oil, h.gas, h.water ?? null]) });
  if (inp.checks?.length) sheets.push({ name: "Checks", header: ["Check date", "Production month", "Gross", "Net to this lot", "Check face"], rows: inp.checks.map((c) => [c.date, c.month ?? "", c.gross ?? null, c.net, c.face ?? null]) });
  return sheets;
}

export const fileStem = (title: string) => title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_").slice(0, 60) || "PayZone";
