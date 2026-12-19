/**
 * Release 7: production downloads from data vendors and regulators, read by their own column names. Each known
 * layout is rewritten to plain columns (API, Well Name, Month, Oil, Gas, Water, Days, Operator, County, State)
 * before the usual import, so the columns never need mapping by hand.
 */
import { csvCell, parseCsv } from "./engine/parse.ts";

interface Layout {
  vendor: string;
  /** True when these headers are this layout. */
  is: (h: string[]) => boolean;
  /** Plain column name to how its value is made from a row. */
  cols: Record<string, (r: string[], at: (n: string) => string) => string>;
}

const N = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
const sum = (...xs: string[]) => {
  const v = xs.reduce((a, x) => a + (Number(String(x).replace(/,/g, "")) || 0), 0);
  return String(v);
};

export const LAYOUTS: Layout[] = [
  {
    vendor: "Texas RRC (PDQ)",
    is: (h) => h.includes("CYCLEYEARMONTH") || (h.includes("CYCLEYEAR") && h.includes("CYCLEMONTH") && h.some((x) => x.startsWith("LEASEOIL"))),
    cols: {
      "Lease Number": (_r, at) => `${at("DISTRICTNO")}-${at("LEASENO")}`.replace(/^-/, ""),
      "Well Name": (_r, at) => at("LEASENAME") || at("LEASENO"),
      Lease: (_r, at) => at("LEASENAME"),
      Operator: (_r, at) => at("OPERATORNAME"),
      Month: (_r, at) => {
        const ym = at("CYCLEYEARMONTH");
        return ym ? `${ym.slice(0, 4)}-${ym.slice(4, 6)}` : `${at("CYCLEYEAR")}-${at("CYCLEMONTH").padStart(2, "0")}`;
      },
      // Oil is crude plus condensate; gas is gas-well gas plus casinghead gas.
      Oil: (_r, at) => sum(at("LEASEOILPRODVOL"), at("LEASECONDPRODVOL")),
      Gas: (_r, at) => sum(at("LEASEGASPRODVOL"), at("LEASECSGDPRODVOL")),
      County: (_r, at) => at("COUNTYNAME"),
      State: () => "TX",
    },
  },
  {
    vendor: "North Dakota NDIC",
    is: (h) => h.includes("APIWELLNO") && (h.includes("REPORTDATE") || h.includes("RPTDATE")),
    cols: {
      API: (_r, at) => at("APIWELLNO"),
      "Well Name": (_r, at) => at("WELLNAME"),
      Operator: (_r, at) => at("COMPANY") || at("OPERATOR"),
      Month: (_r, at) => at("REPORTDATE") || at("RPTDATE"),
      Oil: (_r, at) => at("OIL"),
      Gas: (_r, at) => at("GAS"),
      Water: (_r, at) => at("WTR") || at("WATER"),
      Days: (_r, at) => at("DAYS"),
      County: (_r, at) => at("COUNTY"),
      State: () => "ND",
    },
  },
  {
    vendor: "Enverus",
    is: (h) => h.includes("MONTHLYPRODUCTIONDATE") || (h.includes("APIUWI") && h.some((x) => x.startsWith("MONTHLYOIL") || x.startsWith("LIQUID"))),
    cols: {
      API: (_r, at) => at("APIUWI") || at("API14") || at("APIUWI14") || at("API10"),
      "Well Name": (_r, at) => at("WELLNAME") || at("WELLLEASENAME") || at("LEASENAME"),
      Operator: (_r, at) => at("OPERATORCOMPANYNAME") || at("REPORTEDOPERATOR") || at("OPERATOR"),
      Month: (_r, at) => at("MONTHLYPRODUCTIONDATE") || at("PRODUCTIONDATE"),
      Oil: (_r, at) => at("MONTHLYOIL") || at("MONTHLYOILBBL") || at("LIQUIDBBL") || at("LIQUID"),
      Gas: (_r, at) => at("MONTHLYGAS") || at("MONTHLYGASMCF") || at("GASMCF") || at("GAS"),
      Water: (_r, at) => at("MONTHLYWATER") || at("MONTHLYWATERBBL") || at("WATERBBL") || at("WATER"),
      Days: (_r, at) => at("PRODUCINGDAYS") || at("DAYS"),
      County: (_r, at) => at("COUNTYPARISH") || at("COUNTY"),
      State: (_r, at) => at("STATE") || at("STATEPROVINCE"),
    },
  },
  {
    vendor: "S&P Global (IHS)",
    is: (h) => h.includes("UWI") && (h.includes("PRODDATE") || h.includes("PRODUCTIONDATE")) && h.some((x) => x.startsWith("LIQ") || x.startsWith("OIL")),
    cols: {
      API: (_r, at) => at("UWI"),
      "Well Name": (_r, at) => at("WELLNAME") || at("LEASENAME") || at("ENTITYNAME"),
      Operator: (_r, at) => at("OPERATORNAME") || at("CURRENTOPERATOR") || at("OPERATOR"),
      Month: (_r, at) => at("PRODDATE") || at("PRODUCTIONDATE"),
      Oil: (_r, at) => at("LIQUIDBBL") || at("LIQ") || at("LIQUID") || at("OILBBL") || at("OIL"),
      Gas: (_r, at) => at("GASMCF") || at("GAS"),
      Water: (_r, at) => at("WATERBBL") || at("WTR") || at("WATER"),
      Days: (_r, at) => at("PRODDAYS") || at("DAYS"),
      County: (_r, at) => at("COUNTY"),
      State: (_r, at) => at("STATE") || at("PROVINCE"),
    },
  },
];

/** The file rewritten to plain columns when it is a known vendor layout; null when it is not. */
export function fromVendor(text: string): { vendor: string; text: string; rows: number } | null {
  const rows = parseCsv(text);
  const head = (rows[0] ?? []).map(N);
  const layout = LAYOUTS.find((l) => l.is(head));
  if (!layout) return null;
  const names = Object.keys(layout.cols);
  const out = [names.map(csvCell).join(",")];
  let n = 0;
  for (const r of rows.slice(1)) {
    if (!r.some((x) => x.trim())) continue;
    const at = (k: string) => {
      const i = head.indexOf(k);
      return i >= 0 ? (r[i] ?? "").trim() : "";
    };
    out.push(names.map((k) => csvCell(layout.cols[k]!(r, at))).join(","));
    n++;
  }
  return { vendor: layout.vendor, text: out.join("\n"), rows: n };
}
