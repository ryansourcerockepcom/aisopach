// Runs the heavy analysis off the page so it stays responsive: scenarios, the tornado and Monte Carlo each
// run the full engine many times. The worker only calls src/operators.ts and posts the answer back.
import type { BookCase } from "./engine/analysis.ts";
import type { MCConfig } from "./engine/analysis.ts";
import { runMonteCarlo, runScenarios, runTornado } from "./operators.ts";

export type RiskJob =
  | { id: number; kind: "scenarios"; cases: BookCase[] }
  | { id: number; kind: "tornado"; cases: BookCase[] }
  | { id: number; kind: "montecarlo"; cases: BookCase[]; cfg: MCConfig };

self.onmessage = (e: MessageEvent<RiskJob>) => {
  const job = e.data;
  try {
    const result =
      job.kind === "scenarios"
        ? runScenarios(job.cases)
        : job.kind === "tornado"
          ? runTornado(job.cases)
          : runMonteCarlo(job.cases, job.cfg);
    self.postMessage({ id: job.id, ok: true, result });
  } catch (err) {
    self.postMessage({ id: job.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
