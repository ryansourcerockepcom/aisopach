// A small Alberta book for trying the Canadian features: Montney and Duvernay wells on Crown land, reported
// under NI 51-101 in Canadian dollars and metric units.
import type { CanadaWell } from "./canada.ts";
import { demoBook, type Book, type WellCase } from "./workbench.ts";

const AREAS = ["Kakwa", "Kaybob", "Pembina", "Karr"];
/** Roughly where each area is (WGS84), for the map. */
const AREA_SITE: Record<string, [number, number]> = { Kakwa: [54.42, -118.62], Kaybob: [54.18, -116.68], Pembina: [53.05, -115.1], Karr: [54.6, -118.25] };

export function demoCanadaBook(asOf: string): Book {
  const us = demoBook(asOf);
  const cases = us.cases
    .filter((c) => !/^[CU]\d$/.test(c.category))
    .map((c, i): WellCase => {
      const gasWell = i % 3 === 1;
      const area = AREAS[i % AREAS.length] ?? "Kakwa";
      const canada: CanadaWell = {
        province: "AB",
        crownShare: i % 4 === 3 ? 0 : 1,
        productType: gasWell ? "Shale gas" : "Light and medium crude oil",
        tvdM: gasWell ? 3100 : 2600,
        tllM: 2500 + (i % 3) * 400,
        proppantT: 3500 + (i % 4) * 800,
      };
      const name = c.name.replace(/HENSLEY|TATUM|BLAKE|CROSS|SMITH|JONES|NORTH/, (m) => ({ HENSLEY: "KAKWA", TATUM: "KAYBOB", BLAKE: "PEMBINA", CROSS: "KARR", SMITH: "FOX CREEK", JONES: "SIMONETTE", NORTH: "ELMWORTH" })[m] ?? m);
      return {
        ...c,
        name,
        api: `10${i}/0${(i % 9) + 1}-1${i % 10}-06${(i % 3) + 2}-0${(i % 6) + 1}W6/00`,
        lease: name.split(" ")[0] ?? name,
        county: area,
        state: "AB",
        country: "CA",
        basin: "Western Canada Sedimentary Basin",
        formation: gasWell ? "Montney" : i % 2 ? "Duvernay" : "Montney",
        ...(() => {
          const [lat0, lon0] = AREA_SITE[area] ?? [54.42, -118.62];
          const lat = Math.round((lat0 + Math.floor(i / 4) * 0.012) * 1e6) / 1e6;
          const lon = lon0;
          const bhLat = Math.round((lat - 0.025) * 1e6) / 1e6;
          return { lat, lon, bhLat, bhLon: lon, location: { system: "EPSG:4326", x: lon, y: lat, bhX: lon, bhY: bhLat } };
        })(),
        canada: c.interest && c.interest !== "wi" ? null : canada,
        // Freehold royalty on the freehold wells; Crown wells' NRI is the WI before the Crown royalty.
        nri: c.interest && c.interest !== "wi" ? c.nri : canada.crownShare ? c.wi : c.wi * 0.85,
        source: "Canadian demo book",
      };
    });
  return {
    ...us,
    cases,
    settings: {
      ...us.settings,
      mode: "prms",
      ni51: true,
      wti: 70,
      hh: 2.6,
      market: { ...us.settings.market, oil_diff: -5, gas_diff: -1.1, sev_tax_oil_pct: 0, sev_tax_gas_pct: 0, ad_val_pct: 0.005 },
      display: { units: "metric", currency: "CAD", perUsd: 1.37 },
    },
  };
}
