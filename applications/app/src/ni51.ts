// NI 51-101 Form F1 tables from the engine's runs. Company gross = the working interest's share before
// royalties; net = after royalties (Crown and freehold) plus royalty interests owned. Under COGEH, categories
// follow the PRMS reserves categories; resources other than reserves are not part of these tables.
import {
  afterTaxFlow,
  canadaSettings,
  canadianTax,
  crownOf,
  isGasType,
  NI_LINES,
  type PriceCase,
  PRODUCT_TYPES,
  type ProductType,
  productTypeOf,
  type Province,
} from "./canada.ts";
import { addMonths, type CaseEcon, DEFAULT_KNOBS, monthIndex, pvOf } from "./engine/engine.ts";
import type { Col, ReportTable, Row } from "./reports.ts";
import type { Book, CaseRun, WellCase } from "./workbench.ts";

const RATES = [0, 0.05, 0.1, 0.15, 0.2];

interface Member {
  c: WellCase;
  e: CaseEcon;
}

function members(book: Book, runs: Map<string, CaseRun>): Member[] {
  return book.cases.flatMap((c) => {
    const e = runs.get(c.id)?.econ;
    return e && ["PDP", "PDNP", "PUD", "PROB", "POSS"].includes(c.category) ? [{ c, e }] : [];
  });
}

/** Monthly flows of a set of runs, from the first forecast month, for discounting. */
function flowOf(book: Book, ms: Member[], f: (r: CaseEcon["rows"][number]) => number): number[] {
  const start = addMonths(book.settings.asOf, 1);
  const out: number[] = [];
  for (const { e } of ms)
    for (const r of e.rows) {
      const i = monthIndex(start, r.month);
      if (i < 0) continue;
      while (out.length <= i) out.push(0);
      out[i] = (out[i] as number) + f(r);
    }
  return out;
}

/** The province most of the book's value sits in, for the tax rate. */
function mainProvince(ms: Member[]): Province {
  const by = new Map<Province, number>();
  for (const { c, e } of ms) {
    const p = (c.canada?.province ?? (["AB", "BC", "SK"].includes((c.state ?? "").toUpperCase()) ? c.state?.toUpperCase() : "other")) as Province;
    by.set(p, (by.get(p) ?? 0) + Math.abs(e.pv["10"] ?? 0));
  }
  return [...by.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "other";
}

const caseLabel = (pc: PriceCase) => (pc === "forecast" ? "forecast prices and costs" : "constant prices and costs");

export function ni51Tables(book: Book, runs: Map<string, CaseRun>, priceCase: PriceCase): ReportTable[] {
  const cfg = canadaSettings(book.settings);
  const all = members(book, runs);
  const lines = NI_LINES.map((l) => ({ ...l, ms: all.filter((m) => l.cats.includes(m.c.category)) })).filter(
    (l) => l.ms.length || l.total,
  );
  const sub = (l: { total?: boolean }) => (l.total ? "subtotal" : null);
  const asOf = book.settings.asOf;
  const basis = `Effective ${asOf} · NI 51-101, COGEH · ${caseLabel(priceCase)}${priceCase === "forecast" ? ` (prices and costs +${(cfg.priceEscPct * 100).toFixed(1)}% / +${(cfg.costEscPct * 100).toFixed(1)}% a year)` : ""}`;
  const province = mainProvince(all);

  // 1. Reserves by product type, company gross and net.
  const types = PRODUCT_TYPES.filter((t) => all.some((m) => productTypeOf(m.c) === t));
  // Condensate from gas wells is reported with NGL, so the NGL columns appear for either.
  const anyNgl = all.some((m) => m.e.gross.ngl > 0 || (isGasType(productTypeOf(m.c)) && m.e.gross.oil > 0));
  const volCols: Col[] = [];
  for (const t of types) {
    const gasT = isGasType(t);
    volCols.push({ key: `${t}|g`, label: `${t}, gross`, kind: gasT ? "gas" : "oil" }, { key: `${t}|n`, label: `${t}, net`, kind: gasT ? "gas" : "oil" });
  }
  // Solution gas from oil wells is reported as conventional natural gas.
  const solution = all.some((m) => !isGasType(productTypeOf(m.c)) && m.e.gross.gas > 0);
  if (solution && !types.includes("Conventional natural gas"))
    volCols.push(
      { key: "Conventional natural gas|g", label: "Conventional natural gas, gross", kind: "gas" },
      { key: "Conventional natural gas|n", label: "Conventional natural gas, net", kind: "gas" },
    );
  if (anyNgl) volCols.push({ key: "NGL|g", label: "Natural gas liquids, gross", kind: "oil" }, { key: "NGL|n", label: "Natural gas liquids, net", kind: "oil" });
  volCols.push({ key: "boe|g", label: "Total oil equivalent, gross", kind: "boe" }, { key: "boe|n", label: "Total oil equivalent, net", kind: "boe" });
  const volRows: Row[] = lines.map((l) => {
    const row: Row = { _sub: sub(l), label: l.label };
    for (const col of volCols) row[col.key] = 0;
    const add = (k: string, v: number) => {
      row[k] = ((row[k] as number) ?? 0) + v;
    };
    for (const { c, e } of l.ms) {
      const t = productTypeOf(c);
      const gasT = isGasType(t);
      let gO = 0;
      let gG = 0;
      let gN = 0;
      for (const r of e.rows) {
        gO += r.oil * r.wi;
        gG += r.gas * r.wi;
        gN += r.ngl * r.wi;
      }
      if (gasT) {
        add(`${t}|g`, gG);
        add(`${t}|n`, e.net.gas);
        // Condensate from a gas well is reported with NGL.
        if (anyNgl) {
          add("NGL|g", gN + gO);
          add("NGL|n", e.net.ngl + e.net.oil);
        }
      } else {
        add(`${t}|g`, gO);
        add(`${t}|n`, e.net.oil);
        add("Conventional natural gas|g", gG);
        add("Conventional natural gas|n", e.net.gas);
        if (anyNgl) {
          add("NGL|g", gN);
          add("NGL|n", e.net.ngl);
        }
      }
      add("boe|g", gO + gN + gG / DEFAULT_KNOBS.boeGas);
      add("boe|n", e.net.boe);
    }
    return row;
  });
  const reserves: ReportTable = {
    title: "Summary of oil and gas reserves (Form 51-101F1, Item 2.1(1))",
    subtitle: basis,
    cols: [{ key: "label", label: "Reserves category", kind: "text" }, ...volCols],
    rows: volRows,
    notes: [
      "Gross is the company's working-interest share before royalties; net is after royalties, plus royalty interests owned. Solution gas is reported as conventional natural gas.",
    ],
  };

  // 2. Net present value of future net revenue, before and after income tax.
  const npvRows: Row[] = lines.map((l) => {
    const flow = flowOf(book, l.ms, (r) => r.netCf);
    const tax = canadianTax(
      l.ms.map((m) => m.e),
      province,
      cfg,
    );
    const at = afterTaxFlow(
      l.ms.map((m) => m.e),
      tax,
    );
    const start = addMonths(asOf, 1);
    const atFlow: number[] = [];
    for (const [m, v] of at) {
      const i = monthIndex(start, m);
      if (i < 0) continue;
      while (atFlow.length <= i) atFlow.push(0);
      atFlow[i] = (atFlow[i] as number) + v;
    }
    const netBoe = l.ms.reduce((a, m) => a + m.e.net.boe, 0);
    const row: Row = { _sub: sub(l), label: l.label };
    for (const r of RATES) {
      row[`bt${r}`] = pvOf(flow, r);
      row[`at${r}`] = pvOf(atFlow, r);
    }
    row.unit = netBoe > 0 ? (row["bt0.1"] as number) / netBoe : null;
    return row;
  });
  const npv: ReportTable = {
    title: "Net present value of future net revenue (Item 2.1(2))",
    subtitle: basis,
    cols: [
      { key: "label", label: "Reserves category", kind: "text" },
      ...RATES.map((r) => ({ key: `bt${r}`, label: `Before tax, ${r * 100}%`, kind: "money" as const })),
      ...RATES.map((r) => ({ key: `at${r}`, label: `After tax, ${r * 100}%`, kind: "money" as const })),
      { key: "unit", label: "Unit value before tax at 10%, per BOE", kind: "oilPrice" as const },
    ],
    rows: npvRows,
    notes: [
      `After tax: Canadian corporate tax at ${((cfg.federalTaxPct + (cfg.provincialTaxPct[province] ?? 0)) * 100).toFixed(1)}% (federal plus ${province}), with CEE, CDE (30%), COGPE (10%) and Class 41 (25%) pools and losses carried forward, computed for each line as a stand-alone entity.`,
      "Unit value is shown per barrel of oil equivalent in the price column's units.",
    ],
  };

  // 3. Total future net revenue, undiscounted.
  const fnrLines = lines.filter((l) => l.total);
  const fnrRows: Row[] = fnrLines.map((l) => {
    const sum = (f: (r: CaseEcon["rows"][number]) => number) => l.ms.reduce((a, m) => a + m.e.rows.reduce((b, r) => b + f(r), 0), 0);
    const crown = l.ms.reduce((a, m) => a + crownOf(m.e), 0);
    const revenue = l.ms.reduce((a, m) => a + m.e.rows.reduce((b, r) => b + (r.oil * r.oilPrice + r.gas * r.gasPrice + r.ngl * r.nglPrice) * r.wi + 0, 0), 0) + l.ms.filter((m) => m.c.interest && m.c.interest !== "wi").reduce((a, m) => a + m.e.revenue, 0);
    const opex = sum((r) => r.loe + r.waterCost + r.overhead);
    const dev = sum((r) => r.capex);
    const aban = sum((r) => r.aro - r.salvage);
    const fnrBt = sum((r) => r.netCf);
    const royalties = revenue - sum((r) => r.grossRev) + crown;
    const prodTaxes = sum((r) => r.taxes) - crown;
    const tax = canadianTax(
      l.ms.map((m) => m.e),
      province,
      cfg,
    ).reduce((a, t) => a + t.tax, 0);
    return {
      _sub: null,
      label: l.label,
      revenue,
      royalties,
      prodTaxes,
      opex,
      dev,
      aban,
      fnrBt,
      tax,
      fnrAt: fnrBt - tax,
    };
  });
  const fnr: ReportTable = {
    title: "Total future net revenue, undiscounted (Item 2.1(3)(b))",
    subtitle: basis,
    cols: [
      { key: "label", label: "Reserves category", kind: "text" },
      { key: "revenue", label: "Revenue", kind: "money" },
      { key: "royalties", label: "Royalties", kind: "money" },
      { key: "prodTaxes", label: "Production and property taxes", kind: "money" },
      { key: "opex", label: "Operating costs", kind: "money" },
      { key: "dev", label: "Development costs", kind: "money" },
      { key: "aban", label: "Abandonment and reclamation", kind: "money" },
      { key: "fnrBt", label: "Future net revenue before tax", kind: "money" },
      { key: "tax", label: "Income tax", kind: "money" },
      { key: "fnrAt", label: "Future net revenue after tax", kind: "money" },
    ],
    rows: fnrRows,
    notes: ["Revenue is the company's working-interest share before royalties, plus revenue from royalty interests owned."],
  };

  // 4. Future development costs by year.
  const y0 = Number(addMonths(asOf, 1).slice(0, 4));
  const years = [0, 1, 2, 3, 4].map((i) => String(y0 + i));
  const fdcRows: Row[] = fnrLines.slice(0, 2).map((l) => {
    const row: Row = { label: l.label };
    let rest = 0;
    let total = 0;
    for (const y of years) row[y] = 0;
    for (const m of l.ms)
      for (const r of m.e.rows) {
        if (!r.capex) continue;
        const y = r.month.slice(0, 4);
        total += r.capex;
        if (y in row) row[y] = (row[y] as number) + r.capex;
        else rest += r.capex;
      }
    row.rest = rest;
    row.total = total;
    row.disc = pvOf(flowOf(book, l.ms, (r) => r.capex), 0.1);
    return row;
  });
  const fdc: ReportTable = {
    title: "Future development costs (Item 2.1(3)(c), Item 5.1)",
    subtitle: basis,
    cols: [
      { key: "label", label: "Reserves category", kind: "text" },
      ...years.map((y) => ({ key: y, label: y, kind: "money" as const })),
      { key: "rest", label: "Remainder", kind: "money" },
      { key: "total", label: "Total undiscounted", kind: "money" },
      { key: "disc", label: "Discounted at 10%", kind: "money" },
    ],
    rows: fdcRows,
  };

  // 5. NPV before tax at 10% by product type, for total proved and proved plus probable.
  const prodRows: Row[] = [];
  for (const l of fnrLines.slice(0, 2))
    for (const t of PRODUCT_TYPES) {
      const ms = l.ms.filter((m) => productTypeOf(m.c) === t);
      if (!ms.length) continue;
      const pv = ms.reduce((a, m) => a + (m.e.pv["10"] ?? 0), 0);
      const boe = ms.reduce((a, m) => a + m.e.net.boe, 0);
      prodRows.push({ label: `${l.label}: ${t} (including byproducts)`, pv, unit: boe > 0 ? pv / boe : null });
    }
  const byProduct: ReportTable = {
    title: "Net present value by product type, before tax at 10% (Item 2.1(3)(c))",
    subtitle: basis,
    cols: [
      { key: "label", label: "Category and product type", kind: "text" },
      { key: "pv", label: "NPV before tax at 10%", kind: "money" },
      { key: "unit", label: "Unit value, per BOE", kind: "oilPrice" },
    ],
    rows: prodRows,
  };
  return [reserves, npv, fnr, fdc, byProduct];
}

/** Crown royalty by well: how much, the share of revenue, and the phase each is in now. */
export function royaltySummary(book: Book, runs: Map<string, CaseRun>): ReportTable {
  const rows: Row[] = book.cases.flatMap((c) => {
    const e = runs.get(c.id)?.econ;
    if (!e || !c.canada) return [];
    const crown = crownOf(e);
    const rev = e.rows.reduce((a, r) => a + (r.oil * r.oilPrice + r.gas * r.gasPrice + r.ngl * r.nglPrice) * r.wi, 0);
    return [
      {
        _id: c.id,
        name: c.name,
        province: c.canada.province,
        crown: c.canada.crownShare,
        type: productTypeOf(c),
        royalty: crown,
        share: rev > 0 ? crown / rev : null,
        pv10: e.pv["10"] ?? 0,
      },
    ];
  });
  return {
    title: "Crown royalties by well",
    subtitle: `Effective ${book.settings.asOf} · C$ ${canadaSettings(book.settings).cadPerUsd} per US$ for royalty prices`,
    cols: [
      { key: "name", label: "Well", kind: "text" },
      { key: "province", label: "Province", kind: "text" },
      { key: "crown", label: "Crown share", kind: "pct" },
      { key: "type", label: "Product type", kind: "text" },
      { key: "royalty", label: "Crown royalty, life", kind: "money", sum: true },
      { key: "share", label: "Of WI revenue", kind: "pct" },
      { key: "pv10", label: "PV10 after royalty", kind: "money", sum: true },
    ],
    rows,
    total: true,
  };
}

export type { ProductType };
