import assert from "node:assert/strict";
import { test } from "node:test";
import { type SegmentedStream, segmentRate } from "./engine/engine.ts";
import { addAfter, bounds, endRate, forceExponential, removeAt, segmentAt, setEnd, setLength, setStart, splitAt, startRate } from "./segedit.ts";

const two: SegmentedStream = {
  segments: [
    { kind: "arps", qi: 1000, di: 0.6, b: 0.9, dmin: 0.06, months: 24 },
    { kind: "arps", qi: 700, di: 0.3, b: 0.5, dmin: 0.06 },
  ],
};
const close = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} vs ${b}`);

test("bounds and which segment holds a month", () => {
  assert.deepEqual(bounds(two), [
    { start: 0, months: 24 },
    { start: 24, months: null },
  ]);
  assert.equal(segmentAt(two, 10), 0);
  assert.equal(segmentAt(two, 24), 1);
  assert.equal(startRate(two, 1), 700);
});

test("Lock Segs: raising segment 1's end moves segment 2's start, and segment 2 keeps its shape", () => {
  const was = endRate(two, 0);
  const out = setEnd(two, 0, was * 1.05, true);
  close(endRate(out, 0), was * 1.05, 1e-4);
  close(startRate(out, 1), endRate(out, 0), 1e-6);
  assert.equal(out.segments[1]!.qi, undefined);
  // Without the lock, segment 2 keeps its own start.
  const free = setEnd(two, 0, was * 1.05, false);
  assert.equal(startRate(free, 1), 700);
});

test("Lock Segs: moving segment 2's start bends segment 1 to end there", () => {
  const out = setStart(two, 1, 650, true);
  close(endRate(out, 0), 650, 1e-4);
  close(startRate(out, 1), endRate(out, 0), 1e-6);
});

test("splitting a segment draws the same curve", () => {
  const one: SegmentedStream = { segments: [{ kind: "arps", qi: 1000, di: 0.6, b: 0.9, dmin: 0.06 }] };
  const sp = splitAt(one, 30);
  assert.equal(sp.segments.length, 2);
  for (const t of [0.5, 10.5, 29.5, 30.5, 60.5, 200.5]) close(segmentRate(sp, t), segmentRate(one, t), 1e-6);
  const sp2 = splitAt(two, 12);
  for (const t of [5.5, 12.5, 23.5, 24.5, 80.5]) close(segmentRate(sp2, t), segmentRate(two, t), 1e-6);
});

test("adding, removing, lengths and forcing exponential", () => {
  const one: SegmentedStream = { segments: [{ kind: "arps", qi: 1000, di: 0.6, b: 0.9, dmin: 0.06 }] };
  const added = addAfter(one, 0, "exponential");
  assert.equal(added.segments.length, 2);
  assert.equal(added.segments[0]!.months, 36);
  close(startRate(added, 1), endRate(added, 0), 1e-9);
  assert.equal(removeAt(added, 1).segments.length, 1);
  assert.equal(setLength(two, 0, 30).segments[0]!.months, 30);
  assert.equal(forceExponential(two, 0).segments[0]!.b, 0);
});

test("a minor product's own end stops its rates", () => {
  const s: SegmentedStream = { ...two, endMonths: 40 };
  assert.ok(segmentRate(s, 39.5) > 0);
  assert.equal(segmentRate(s, 40.5), 0);
});
