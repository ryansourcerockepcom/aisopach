import assert from "node:assert/strict";
import test from "node:test";
import { dragStart, endIndex, fromStart, previewRate, solveDi } from "./curveedit.ts";
import { rateAt } from "./engine/engine.ts";

const p = { qi: 500, di: 0.8, b: 0.9, dmin: 0.06 };

test("the start handle scales qi and keeps the shape", () => {
  const q = dragStart(p, 480, 960);
  assert.equal(q.qi, 1000);
  assert.equal(q.di, p.di);
  assert.equal(q.b, p.b);
});

test("the end handle finds the decline that passes through the dropped point", () => {
  for (const target of [20, 60, 150]) {
    const q = solveDi(p, 60.5, target);
    assert.ok(Math.abs(rateAt(q, 60.5) - target) / target < 1e-6, `target ${target}`);
    assert.equal(q.qi, p.qi);
    assert.equal(q.b, p.b);
  }
  // Steeper target, higher decline.
  assert.ok(solveDi(p, 60.5, 20).di > solveDi(p, 60.5, 60).di);
  // Above the flattest curve, it holds at the floor rather than rising.
  assert.equal(solveDi(p, 60.5, 10_000).di, 0.001);
});

test("previews follow the drawn forecast as a ratio", () => {
  const after = { ...p, qi: 1000 };
  assert.ok(Math.abs(previewRate(40, p, after, 12) - 80) < 1e-9);
  assert.equal(endIndex(300), 120);
  assert.equal(endIndex(30), 29);
});

test("a fitted curve restated from the forecast start draws the same rates", () => {
  for (const q of [p, { ...p, b: 0 }, { ...p, b: 1.4 }, { ...p, di: 0.05 }]) {
    const r = fromStart(q, 30);
    for (const t of [0.5, 12.5, 100.5, 300.5]) {
      const want = rateAt(q, 30 + t);
      assert.ok(Math.abs(rateAt(r, t) - want) / want < 1e-9, `b ${q.b} di ${q.di} t ${t}`);
    }
  }
});
