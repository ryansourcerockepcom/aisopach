// The page's side of risk.worker.ts: one worker, a promise per job. Where workers are unavailable (tests,
// very old browsers) the same functions run on the page.
import type { BookCase, MCConfig, MCResult, TornadoRow } from "./engine/analysis.ts";
import { runMonteCarlo, runScenarios, runTornado, type ScenarioResult } from "./operators.ts";
import type { RiskJob } from "./risk.worker.ts";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();

function getWorker(): Worker | null {
  if (worker || typeof Worker === "undefined") return worker;
  worker = new Worker(new URL("./risk.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
    const p = pending.get(e.data.id);
    pending.delete(e.data.id);
    if (!p) return;
    if (e.data.ok) p.resolve(e.data.result);
    else p.reject(new Error(e.data.error ?? "The analysis failed."));
  };
  return worker;
}

function run<T>(job: Omit<RiskJob, "id"> & { kind: RiskJob["kind"] }, local: () => T): Promise<T> {
  const w = getWorker();
  if (!w) {
    try {
      return Promise.resolve(local());
    } catch (e) {
      return Promise.reject(e);
    }
  }
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    w.postMessage({ ...job, id });
  });
}

export const scenariosAsync = (cases: BookCase[]) =>
  run<ScenarioResult[]>({ kind: "scenarios", cases }, () => runScenarios(cases));
export const tornadoAsync = (cases: BookCase[]) =>
  run<{ base: number; rows: TornadoRow[] }>({ kind: "tornado", cases }, () => runTornado(cases));
export const monteCarloAsync = (cases: BookCase[], cfg: MCConfig) =>
  run<MCResult>({ kind: "montecarlo", cases, cfg } as Omit<RiskJob, "id">, () => runMonteCarlo(cases, cfg));
