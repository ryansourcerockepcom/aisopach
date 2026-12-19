/**
 * Release 5: incremental projects on a well (a workover, recompletion, refrac, lift change, infill) and the
 * drilling schedule. A project adds volumes on top of the well's own forecast, from its first production month,
 * times its chance of success, against its capital. Included projects run inside the well's economics (the
 * engine's `adds`); every project can also be valued on its own and as the difference it makes (incremental.ts).
 */
import { type ArpsParams, type ProjectAdd, addMonths } from "./engine/engine.ts";
import { PROJECT_KINDS } from "./engine/analysis.ts";

export type ProjectStatus = "idea" | "selected" | "executing" | "complete" | "dropped";
export const PROJECT_STATUS: [ProjectStatus, string][] = [
  ["idea", "Idea"],
  ["selected", "Selected"],
  ["executing", "Under way"],
  ["complete", "Done"],
  ["dropped", "Dropped"],
];

export interface WellProject {
  id: string;
  name: string;
  /** One of PROJECT_KINDS (workover, recompletion, refrac, new_drill, conversion, artificial_lift, facility). */
  kind: string;
  status: ProjectStatus;
  /** Run inside the well's economics (the well's totals include it). Off: valued on its own only. */
  include: boolean;
  /** YYYY-MM the capital is spent. */
  startMonth: string;
  /** Months from spending to the added volumes. */
  monthsToFirstProd: number;
  /** Gross capital, US dollars (the well's working interest pays its share). */
  capexUsd: number;
  /** Chance of success, 0-1; the added volumes are multiplied by it, the capital is not. */
  risk: number;
  /** The added rates, gross, as a decline from the first production month. */
  oil: ArpsParams;
  gas: ArpsParams;
  /** Change in operating cost a month (positive costs more), and in plugging cost. */
  loeDeltaMonth: number;
  aroDeltaUsd: number;
  /** Share of the base decline held back from the job on (0-1): a lift change that slows the decline. */
  arrestPct: number;
  note?: string;
}

export const kindLabel = (k: string) => PROJECT_KINDS.find((x) => x.id === k)?.label ?? k;

/** A new project with the kind's usual chance of success, starting next month. */
export function newProject(kind: string, asOf: string, id: string): WellProject {
  const k = PROJECT_KINDS.find((x) => x.id === kind) ?? PROJECT_KINDS[0]!;
  return {
    id,
    name: k.label,
    kind: k.id,
    status: "idea",
    include: false,
    startMonth: addMonths(asOf, 1),
    monthsToFirstProd: 1,
    capexUsd: k.id === "new_drill" ? 8_000_000 : k.id === "refrac" ? 2_500_000 : k.id === "workover" ? 150_000 : 500_000,
    risk: k.defaultRisk,
    oil: { qi: k.id === "new_drill" ? 700 : 40, di: 0.6, b: 1, dmin: 0.06 },
    gas: { qi: k.id === "new_drill" ? 1400 : 80, di: 0.6, b: 1, dmin: 0.06 },
    loeDeltaMonth: 0,
    aroDeltaUsd: 0,
    arrestPct: 0,
  };
}

export const firstProdOf = (p: WellProject) => addMonths(p.startMonth.slice(0, 7), Math.max(0, Math.round(p.monthsToFirstProd)));

export function addOf(p: WellProject): ProjectAdd {
  return {
    id: p.id,
    name: p.name,
    kind: p.kind,
    firstProdMonth: firstProdOf(p),
    risk: Math.min(1, Math.max(0, p.risk)),
    oil: p.oil,
    gas: p.gas,
    capex: p.capexUsd ? [{ month: p.startMonth.slice(0, 7), usd: p.capexUsd }] : [],
    loeDeltaMonth: p.loeDeltaMonth,
    aroDeltaUsd: p.aroDeltaUsd,
    arrestPct: Math.min(1, Math.max(0, p.arrestPct)),
  };
}

/** The projects that run inside the well: included and not dropped. */
export const runsInside = (p: WellProject) => p.include && p.status !== "dropped";
export const addsOf = (ps: WellProject[] | null | undefined): ProjectAdd[] => (ps ?? []).filter(runsInside).map(addOf);
