// Data-quality checks: what an experienced reserves engineer looks for before signing, run over the whole
// book every time it changes. Interests that cannot be right, production that is missing, duplicated or
// spiky, forecasts that jump away from the last production or never stop, categories that disagree with the
// data, undeveloped wells with no capital, and economics that do not hold up. Each finding names the well
// and, where the fix is mechanical, offers it.
import { addMonths, type ResourceCategory } from "./engine/engine.ts";
import { type Book, type CaseRun, isCostFree, type WellCase } from "./workbench.ts";

export type Severity = "error" | "warning" | "info";
export type Area = "Identity" | "Interest" | "Production" | "Forecast" | "Category" | "Economics" | "Book";
export const AREAS: Area[] = ["Book", "Identity", "Interest", "Production", "Forecast", "Category", "Economics"];
export const SEVERITY_LABEL: Record<Severity, string> = { error: "Must fix", warning: "Check", info: "Note" };

export interface Fix {
  label: string;
  apply: (c: WellCase) => WellCase;
}
export interface Issue {
  code: string;
  severity: Severity;
  area: Area;
  caseId: string | null;
  well: string | null;
  message: string;
  fix?: Fix;
}

const PRODUCING: ResourceCategory[] = ["PDP"];
const UNDEVELOPED: ResourceCategory[] = ["PUD", "PROB", "POSS", "C1", "C2", "C3", "U1", "U2", "U3"];
const RESERVES: ResourceCategory[] = ["PDP", "PDNP", "PUD", "PROB", "POSS"];

const monthsBetween = (a: string, b: string) => {
  const [ay, am] = a.split("-").map(Number) as [number, number];
  const [by, bm] = b.split("-").map(Number) as [number, number];
  return (by - ay) * 12 + (bm - am);
};

/** Every check over the book; the runs are the book's evaluation so no well is run twice. */
export function checkBook(book: Book, runs: Map<string, CaseRun>): Issue[] {
  const out: Issue[] = [];
  const s = book.settings;
  const add = (c: WellCase | null, severity: Severity, area: Area, code: string, message: string, fix?: Fix) =>
    out.push({ code, severity, area, caseId: c?.id ?? null, well: c?.name ?? null, message, ...(fix ? { fix } : {}) });

  // ---------- book ----------
  if (!book.cases.length) add(null, "info", "Book", "empty", "The book has no wells yet.");
  const latest = book.cases.flatMap((c) => c.history.map((h) => h.month.slice(0, 7))).sort().pop();
  if (latest && latest > s.asOf)
    add(null, "error", "Book", "history_after_asof", `Production is recorded to ${latest}, after the effective date ${s.asOf}. Move the effective date in Settings, or the forecast double-counts those months.`);
  if (latest && monthsBetween(latest, s.asOf) > 6)
    add(null, "warning", "Book", "stale_history", `The latest production in the book is ${latest}, ${monthsBetween(latest, s.asOf)} months before the effective date. Bring production up to date before booking.`);
  if (s.mode === "sec" && !s.secPrices)
    add(null, "warning", "Book", "sec_prices", "Reporting under the SEC with prices that are not marked as the twelve-month first-day-of-month average (Settings).");
  if (s.mode === "sec" && s.costEscPct !== 0)
    add(null, "warning", "Book", "sec_costs", "The SEC holds costs flat, but costs escalate in Settings.");
  for (const [field, label] of [["formation", "formation"], ["operator", "operator"], ["basin", "basin"]] as const) {
    const missing = book.cases.filter((c) => !(c[field] ?? "").trim()).length;
    if (missing)
      add(null, "info", "Book", `missing_${field}`, `${missing} of ${book.cases.length} wells have no ${label}, so they group as "(not set)" and drop out of type-curve filters.`);
  }

  // ---------- identity ----------
  const byApi = new Map<string, WellCase[]>();
  const byName = new Map<string, WellCase[]>();
  for (const c of book.cases) {
    const api = c.api.replace(/[^0-9a-z]/gi, "");
    // A behind-pipe zone shares its well's API by design.
    if (api && !c.zone) byApi.set(api, [...(byApi.get(api) ?? []), c]);
    const n = c.name.trim().toLowerCase();
    if (n) byName.set(n, [...(byName.get(n) ?? []), c]);
  }
  for (const [api, list] of byApi)
    if (list.length > 1)
      for (const c of list)
        add(c, "warning", "Identity", "dup_api", `Shares its API/UWI ${api} with ${list.filter((x) => x !== c).map((x) => x.name).join(", ")}. Is the same well in the book twice?`);
  for (const [, list] of byName)
    if (list.length > 1 && new Set(list.map((c) => c.category)).size === list.length)
      for (const c of list) add(c, "info", "Identity", "dup_name", `Another well has the same name (${list.filter((x) => x !== c).map((x) => x.category).join(", ")}).`);

  for (const c of book.cases) {
    // Group cases (GELs, units, sum plots) take their volumes, costs and interests from their members, which are
    // checked themselves; the well checks would only flag them for having no history or capital of their own.
    if (c.unit) continue;
    const run = runs.get(c.id);
    const e = run?.econ ?? null;
    const costFree = isCostFree(c);
    const reserves = RESERVES.includes(c.category);

    // ---------- interest ----------
    if (!(c.wi >= 0 && c.wi <= 1)) add(c, "error", "Interest", "wi_range", `Working interest ${c.wi} is outside 0 to 1.`);
    if (!(c.nri >= 0 && c.nri <= 1)) add(c, "error", "Interest", "nri_range", `Net revenue interest ${c.nri} is outside 0 to 1.`);
    if (!costFree) {
      if (c.wi === 0) add(c, "warning", "Interest", "wi_zero", "A working interest of zero: it bears no costs and earns nothing. Should it be a royalty or ORRI?");
      else if (c.nri > c.wi + 1e-9)
        add(c, "error", "Interest", "nri_over_wi", `NRI ${c.nri} is more than WI ${c.wi}. A working interest's NRI is its WI less royalties; check the decimal or the interest type.`);
      else if (c.nri / c.wi < 0.6)
        add(c, "warning", "Interest", "heavy_burden", `Royalty burden of ${Math.round((1 - c.nri / c.wi) * 100)}% (NRI ${c.nri} on WI ${c.wi}). Unusual; check the decimals.`);
    } else if (c.nri > 0.5) add(c, "warning", "Interest", "big_royalty", `A cost-free interest of ${c.nri}. Unusually large; check the decimal.`);
    if (c.leaseEnd && c.leaseEnd < s.asOf && c.category === "PDP")
      add(c, "warning", "Interest", "lease_ended", `The lease ended ${c.leaseEnd}, before the effective date, yet the well is producing.`);

    // ---------- production ----------
    const hist = [...c.history].sort((a, b) => a.month.localeCompare(b.month));
    const months = hist.map((h) => h.month.slice(0, 7));
    const dups = months.filter((m, i) => months.indexOf(m) !== i);
    if (dups.length)
      add(c, "error", "Production", "dup_months", `${[...new Set(dups)].join(", ")} recorded more than once.`, {
        label: "Keep the last of each month",
        apply: (w) => {
          const byM = new Map(w.history.map((h) => [h.month.slice(0, 7), h]));
          return { ...w, history: [...byM.values()].sort((a, b) => a.month.localeCompare(b.month)) };
        },
      });
    if (hist.some((h) => h.oil < 0 || h.gas < 0 || (h.water ?? 0) < 0))
      add(c, "error", "Production", "negative", "Negative production in the history.", {
        label: "Set negative volumes to zero",
        apply: (w) => ({ ...w, history: w.history.map((h) => ({ ...h, oil: Math.max(0, h.oil), gas: Math.max(0, h.gas), ...(h.water != null ? { water: Math.max(0, h.water) } : {}) })) }),
      });
    const first = months[0];
    const last = months[months.length - 1];
    if (first && last) {
      const span = monthsBetween(first, last) + 1;
      const gaps = span - new Set(months).size;
      if (gaps > 0) add(c, "info", "Production", "gaps", `${gaps} month${gaps > 1 ? "s" : ""} missing between ${first} and ${last}. Shut-in, or missing data?`);
      if (c.category === "PDP" && monthsBetween(last, s.asOf) > 6)
        add(c, "warning", "Category", "pdp_shut_in", `Last produced ${last}, ${monthsBetween(last, s.asOf)} months before the effective date. A shut-in well is developed non-producing (PDNP).`, {
          label: "Make it PDNP",
          apply: (w) => ({ ...w, category: "PDNP" }),
        });
    }
    const boe = hist.map((h) => h.oil + h.gas / 6);
    for (let i = 1; i < boe.length - 1; i++) {
      const [a, b, d] = [boe[i - 1] ?? 0, boe[i] ?? 0, boe[i + 1] ?? 0];
      if (a > 0 && d > 0 && b > 3 * Math.max(a, d)) {
        add(c, "info", "Production", "spike", `${months[i]} is more than three times the months either side. A unit or allocation error?`);
        break;
      }
    }
    if (PRODUCING.includes(c.category) && !hist.length)
      add(c, "warning", "Production", "pdp_no_history", "Producing, but no production history. The forecast rests entirely on the parameters typed in.");

    // ---------- category ----------
    if (UNDEVELOPED.includes(c.category) && hist.some((h) => h.oil + h.gas > 0))
      add(c, "warning", "Category", "undeveloped_with_history", `Categorised ${c.category} but has production history. Producing wells are PDP.`, {
        label: "Make it PDP",
        apply: (w) => ({ ...w, category: "PDP" }),
      });
    const capex = c.capex.reduce((a, k) => a + k.usd, 0);
    if (!costFree && ["PUD", "PROB", "POSS", "C1", "C2", "C3"].includes(c.category) && !hist.length && capex <= 0)
      add(c, "warning", "Category", "undeveloped_no_capex", "An undeveloped location with no capital. The value is overstated by the cost of drilling and completing it.");
    if (c.category === "PUD" && c.capex.length) {
      const firstSpend = c.capex.map((k) => k.month).sort()[0] ?? s.asOf;
      if (monthsBetween(s.asOf, firstSpend.slice(0, 7)) > 60)
        add(c, s.mode === "sec" ? "error" : "warning", "Category", "pud_five_year", `Capital starts ${firstSpend.slice(0, 7)}, more than five years after the effective date. Under the SEC a PUD must be drilled within five years of first booking.`);
    }

    if (c.zone && e && e.net.boe === 0 && reserves)
      add(c, "warning", "Category", "zone_never_opens", "This behind-pipe zone never opens within the forecast: the zone above does not reach its economic limit. Open it on a date, or check the zone above's decline.");

    // ---------- forecast ----------
    if (run?.error) add(c, "error", "Forecast", "engine_refused", `The engine could not run it: ${run.error}`);
    const params = [
      ["oil", c.oilOverride],
      ["gas", c.gasOverride],
    ] as const;
    for (const [k, p] of params) {
      if (!p) continue;
      if (p.b != null && p.b > 2) add(c, "warning", "Forecast", `b_high_${k}`, `The ${k} b-factor is ${p.b}. Above 2 is rarely supported; check it against analogs.`);
      if (p.b != null && p.b > 1 && !(p.dmin != null && p.dmin > 0))
        add(c, "error", "Forecast", `no_terminal_${k}`, `The ${k} b-factor is above 1 with no terminal decline, so the volume never stops growing. Set a terminal decline.`);
    }
    if (e && hist.length >= 3) {
      const lastHist = hist.slice(-3);
      const lastRate = lastHist.reduce((a, h) => a + h.oil + h.gas / 6, 0) / lastHist.length;
      const start = addMonths(s.asOf, 1);
      const firstFc = e.rows.find((r) => r.month >= start);
      const fcRate = firstFc ? firstFc.oil + firstFc.gas / 6 : 0;
      if (lastRate > 0 && fcRate > 0 && last && monthsBetween(last, s.asOf) <= 6) {
        const ratio = fcRate / lastRate;
        if (ratio > 1.5 || ratio < 0.5)
          add(c, "warning", "Forecast", "forecast_jump", `The forecast starts ${Math.round(Math.abs(ratio - 1) * 100)}% ${ratio > 1 ? "above" : "below"} the last three months' production. Check the fit or the overrides.`);
      }
    }

    // ---------- economics ----------
    if (e && reserves && hist.length && c.category === "PDP" && e.lifeMonths <= 1)
      add(c, "warning", "Economics", "uneconomic_now", "Uneconomic from the first month at these prices and costs. Reserves need economic producibility; it books nothing.");
    else if (e && reserves && (e.pv["10"] ?? 0) < 0)
      add(c, "warning", "Economics", "negative_pv", "Negative PV10 at these prices. Undeveloped reserves should not be booked when the project does not pay.");
    if (!costFree && hist.length && c.loeFixed <= 0 && c.loeVarBoe <= 0)
      add(c, "warning", "Economics", "no_loe", "A producing working interest with no operating cost.");
    if (!costFree && reserves && !(c.econ?.aroUsd && c.econ.aroUsd > 0))
      add(c, "info", "Economics", "no_aro", "No plugging and abandonment cost. Lenders and auditors expect one for a working interest.");
    const diff = c.econ?.market?.oil_diff ?? s.market.oil_diff;
    if (Math.abs(diff) > 20) add(c, "warning", "Economics", "big_diff", `An oil differential of ${diff} $/bbl. Check its sign and unit.`);
    if (e && e.lifeMonths > 600 - 1) add(c, "info", "Economics", "long_life", "Runs to the 50-year horizon. Check the economic limit and terminal decline.");
  }
  const order: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  return out.sort((a, b) => order[a.severity] - order[b.severity] || AREAS.indexOf(a.area) - AREAS.indexOf(b.area));
}
