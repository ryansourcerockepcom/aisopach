import assert from "node:assert/strict";
import test from "node:test";
import { axisRange, axisTicks, normalise, plotted } from "./graphs.ts";

test("cumulative axes add history first, then forecast, in thousands", () => {
  const h = [{ month: "2025-01", oil: 100, gas: 500, water: 10 }];
  const f = [
    { month: "2025-01", oil: 90, gas: 400, water: 9 },
    { month: "2025-02", oil: 80, gas: 300, water: 8 },
  ];
  const rows = plotted(h, f, "cumOil");
  assert.equal(rows.length, 2);
  assert.ok(Math.abs((rows[0]?.at ?? 0) - 3.04375) < 1e-9); // history wins where both exist
  assert.ok(Math.abs((rows[1]?.at ?? 0) - (3.04375 + 2.435)) < 1e-9);
  assert.deepEqual(plotted(h, f, "months").map((r) => r.at), [1, 2]);
  assert.deepEqual(plotted(h, f, "date").map((r) => r.at), [0, 1]);
});

test("axes: decades on log, round steps from zero on linear", () => {
  assert.deepEqual(axisRange([3, 450], true), [1, 1000]);
  assert.deepEqual(axisTicks(1, 1000, true), [1, 10, 100, 1000]);
  const [lo, hi] = axisRange([0, 37], false);
  assert.equal(lo, 0);
  assert.ok(hi >= 37);
  assert.deepEqual(axisTicks(0, 40, false), [0, 10, 20, 30, 40]);
});

test("a stored template missing pieces is made whole", () => {
  const t = normalise({ id: "x", name: "X", scale: "loglog", curves: { oilFc: { color: "#000000" } } as never });
  assert.equal(t.scale, "loglog");
  assert.equal(t.x, "date");
  assert.equal(t.curves.oilFc.color, "#000000");
  assert.equal(t.curves.oilFc.mark, "line");
  assert.equal(t.curves.gasHist.mark, "points");
});

test("each pane of the four-graph view draws a known template", async () => {
  const g = await import("./graphs.ts");
  assert.equal(g.paneIds().length, 4);
  assert.equal(g.paneSetup("cum", true).x, "cumGas");
  assert.equal(g.paneSetup("cum", false).x, "cumOil");
  assert.equal(g.paneSetup("rate-months-loglog", false).scale, "loglog");
  // A deleted or unknown template falls back to rate against time.
  assert.equal(g.paneSetup("t-gone", false).id, "rate-time-semilog");
  g.setPane(2, "rate-time-cartesian");
  assert.equal(g.paneIds()[2], "rate-time-cartesian");
  g.setLayout("one");
  assert.equal(g.currentLayout(), "one");
});

test("graph setups kept with the project show beside the browser's and save back to it", async () => {
  const g = await import("./graphs.ts");
  let written: unknown = null;
  g.bindProjectSetups([{ ...g.BUILT_IN[0]!, id: "t-team", name: "Team semi-log", builtIn: undefined, years: 30 }], (l) => (written = l));
  assert.ok(g.templates().some((t) => t.id === "t-team" && t.project && t.years === 30));
  g.saveTemplate("Shared two", true);
  assert.deepEqual((written as { id: string }[]).map((x) => x.id), ["t-team", "t-shared-two"]);
  g.deleteTemplate("t-team");
  assert.deepEqual((written as { id: string }[]).map((x) => x.id), ["t-shared-two"]);
});

test("a zoomed log axis is labelled with round numbers", () => {
  assert.deepEqual(axisTicks(2.2, 22, true), [5, 10, 20]);
  assert.deepEqual(axisTicks(0.1, 100, true), [0.1, 1, 10, 100]);
});
