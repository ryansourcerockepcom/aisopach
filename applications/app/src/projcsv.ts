// PHDWin's projection edit by file: write every well's decline numbers to a CSV, change them in Excel, read them
// back. Rows match on the well's id, then API / UWI, then name. A stream read back is saved as "set by hand".
// Also the case list as CSV.

import { arpsOf, type ArpsParams, isSegmented, type StreamModel } from "./engine/engine.ts";
import { parseCsv } from "./engine/parse.ts";
import { fromStart } from "./curveedit.ts";
import type { CaseRun, WellCase } from "./workbench.ts";

const STREAMS = ["oil", "gas", "water"] as const;
type Stream = (typeof STREAMS)[number];
export const PROJ_HEADER = ["id", "api", "well", "stream", "method", "qi_per_day", "di_nominal_pct_per_yr", "b", "dmin_pct_per_yr", "start_month"];

const q = (v: string | number | null | undefined) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csvLine = (cells: (string | number | null | undefined)[]) => cells.map(q).join(",");

/** A stream's Arps numbers from the forecast start, when it is a fit or set by hand. */
export function streamFromStart(run: CaseRun | undefined, s: Stream): ArpsParams | null {
  const m: StreamModel | null | undefined = run?.forecast?.[s];
  if (!m || isSegmented(m)) return null;
  const a = arpsOf(m);
  if (a.refused) return null;
  return fromStart(a, (run?.forecast?.tStart ?? 0) - (a.shift ?? 0));
}

const r = (v: number, d: number) => +v.toFixed(d);

export function projectionCsv(cases: WellCase[], runs: Map<string, CaseRun>, startOf: (c: WellCase) => string): string {
  const lines = [csvLine(PROJ_HEADER)];
  for (const c of cases) {
    const run = runs.get(c.id);
    for (const s of STREAMS) {
      const method = c.forecast?.[s] ?? (s === "water" ? "" : "fit");
      const p = s === "water" && c.forecast?.water === "manual" && c.forecast.waterManual ? c.forecast.waterManual : streamFromStart(run, s);
      if (!p) {
        if (method) lines.push(csvLine([c.id, c.api, c.name, s, method, "", "", "", "", startOf(c)]));
        continue;
      }
      lines.push(csvLine([c.id, c.api, c.name, s, method, r(p.qi, 3), r(p.di * 100, 4), r(p.b, 4), r(p.dmin * 100, 4), startOf(c)]));
    }
  }
  return lines.join("\n") + "\n";
}

export interface ProjChange {
  id: string;
  name: string;
  stream: Stream;
  p: ArpsParams;
}
export interface ProjRead {
  changes: ProjChange[];
  skipped: string[];
}

/** Read a projection CSV back: only rows whose numbers differ from what the well runs on now become changes. */
export function readProjectionCsv(text: string, cases: WellCase[], runs: Map<string, CaseRun>): ProjRead {
  const rows = parseCsv(text);
  const head = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const col = (k: string) => head.indexOf(k);
  const need = ["stream", "qi_per_day", "di_nominal_pct_per_yr", "b"];
  if (need.some((k) => col(k) < 0)) throw new Error(`The file needs the columns ${need.join(", ")} (write one with "Projections to CSV" first).`);
  const byId = new Map(cases.map((c) => [c.id, c]));
  const byApi = new Map(cases.filter((c) => c.api).map((c) => [c.api.replace(/\D/g, ""), c]));
  const byName = new Map(cases.map((c) => [c.name.trim().toLowerCase(), c]));
  const changes: ProjChange[] = [];
  const skipped: string[] = [];
  rows.slice(1).forEach((cells, i) => {
    const get = (k: string) => (col(k) >= 0 ? (cells[col(k)] ?? "").trim() : "");
    if (!cells.some((x) => x.trim())) return;
    const c = byId.get(get("id")) ?? byApi.get(get("api").replace(/\D/g, "")) ?? byName.get(get("well").toLowerCase());
    const line = `Line ${i + 2}`;
    if (!c) return void skipped.push(`${line}: no well matches "${get("well") || get("id")}"`);
    const s = get("stream").toLowerCase() as Stream;
    if (!STREAMS.includes(s)) return void skipped.push(`${line}: stream "${get("stream")}" is not oil, gas or water`);
    const qi = Number(get("qi_per_day"));
    const di = Number(get("di_nominal_pct_per_yr")) / 100;
    const b = Number(get("b"));
    const dminTxt = get("dmin_pct_per_yr");
    if (get("qi_per_day") === "" && get("di_nominal_pct_per_yr") === "") return;
    if (!(qi > 0) || !(di > 0) || !(b >= 0 && b <= 2)) return void skipped.push(`${line}: ${c.name} ${s}: qi and Di must be above 0 and b 0 to 2`);
    const now = s === "water" && c.forecast?.waterManual ? c.forecast.waterManual : streamFromStart(runs.get(c.id), s);
    const dmin = dminTxt === "" ? (now?.dmin ?? 0.06) : Number(dminTxt) / 100;
    const p = { qi, di, b, dmin };
    const same = now && Math.abs(now.qi - qi) < 1e-3 * Math.max(1, qi) && Math.abs(now.di - di) < 1e-6 && Math.abs(now.b - b) < 1e-4 && Math.abs(now.dmin - dmin) < 1e-6;
    if (!same) changes.push({ id: c.id, name: c.name, stream: s, p });
  });
  return { changes, skipped };
}

/** The patch that saves a change as "set by hand" (as dragging the curve does). */
export function applyProjection(c: WellCase, ch: ProjChange): WellCase {
  const f = c.forecast ?? {};
  if (ch.stream === "water") return { ...c, forecast: { ...f, water: "manual", waterManual: ch.p } };
  return { ...c, forecast: { ...f, [ch.stream]: "manual" }, [ch.stream === "oil" ? "oilOverride" : "gasOverride"]: ch.p };
}
