import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyToMonthly, mergeDaily, parseDaily, readDate, reportNotes, testGor, testWaterCut } from "./casedata.ts";
import type { WellCase } from "./workbench.ts";

test("dates in the usual spellings", () => {
  assert.equal(readDate("2026-3-4"), "2026-03-04");
  assert.equal(readDate("3/4/2026"), "2026-03-04");
  assert.equal(readDate("04-Mar-2026")?.slice(0, 7), "2026-03");
  assert.equal(readDate("Oil"), null);
});

test("daily production pasted from Excel, merged and summed to months", () => {
  const d = parseDaily("Date\tOil\tGas\tWater\n2026-01-30\t10\t20\t5\n2026-01-31\t12\t22\t5\n2026-02-01\t0\t0\t0\n");
  assert.equal(d.length, 3);
  const m = mergeDaily(d, [{ date: "2026-01-31", oil: 11, gas: 21, water: 4 }]);
  assert.equal(m.find((x) => x.date === "2026-01-31")?.oil, 11);
  assert.deepEqual(dailyToMonthly(m), [
    { month: "2026-01", oil: 21, gas: 41, water: 9, days: 2 },
    { month: "2026-02", oil: 0, gas: 0, water: 0, days: 0 },
  ]);
});

test("test ratios and report notes", () => {
  const t = { id: "t", date: "2026-01-01", oil: 100, gas: 250, water: 300 };
  assert.equal(testGor(t), 2500);
  assert.equal(testWaterCut(t), 0.75);
  const c = { memos: [{ id: "a", date: "2026-02-01", text: "Pump changed", onReports: true }, { id: "b", date: "2025-01-01", text: "private" }, { id: "c", date: "2025-06-01", text: "Acidized", onReports: true }] } as WellCase;
  assert.deepEqual(reportNotes(c), ["2025-06-01: Acidized", "2026-02-01: Pump changed"]);
});
