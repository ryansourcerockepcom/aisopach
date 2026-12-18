import assert from "node:assert/strict";
import { test } from "node:test";
import { lockBooking } from "./audit.ts";
import { makeBooking } from "./banks.ts";
import { checkBook } from "./checks.ts";
import { rank } from "./search.ts";
import { defaultSettings, demoBook, evaluate } from "./workbench.ts";
import { nextStep, steps, tick } from "./workflow.ts";

const issuesOf = (b: ReturnType<typeof demoBook>) => checkBook(b, evaluate(b).runs);

test("an empty book starts every job at adding data", () => {
  const empty = { cases: [], settings: defaultSettings("2026-11") };
  assert.equal(nextStep(steps("yearend", empty, []))?.key, "data");
  assert.equal(nextStep(steps("deal", empty, []))?.key, "data");
});

test("year-end steps tick themselves as the book gets there, and the person ticks the rest", () => {
  let b = demoBook("2026-11");
  const list = steps("yearend", b, issuesOf(b));
  assert.equal(list.find((s) => s.key === "data")?.done, true);
  assert.equal(list.find((s) => s.key === "lock")?.done, false);
  assert.equal(list.find((s) => s.key === "review")?.auto, null);
  b = tick(b, "yearend", "review", true);
  assert.equal(steps("yearend", b, issuesOf(b)).find((s) => s.key === "review")?.done, true);
  // Ticks belong to an effective date: next year starts fresh.
  const nextYear = { ...b, settings: { ...b.settings, asOf: "2027-11" } };
  assert.equal(steps("yearend", nextYear, []).find((s) => s.key === "review")?.done, false);
  const booked = { ...b, bookings: [makeBooking(b, "YE", "2026-12-01")] };
  const locked = lockBooking(booked, booked.bookings[0]?.id ?? "", "RM", "2026-12-01T00:00:00Z");
  assert.equal(steps("yearend", locked, issuesOf(locked)).find((s) => s.key === "lock")?.done, true);
});

test("the roll and lock steps open the right view on Banks", () => {
  const b = demoBook("2026-11");
  const roll = steps("yearend", b, []).find((s) => s.key === "roll");
  assert.deepEqual(roll?.go, { tab: "bank", sub: "roll" });
});

test("find anything ranks a label that starts with the words typed first, and needs every word", () => {
  const items = [
    { id: "1", group: "Go to", label: "Reports", hint: "Print", run: () => {} },
    { id: "2", group: "Well", label: "TATUM 4H", hint: "PDP · Wolfcamp A", run: () => {} },
    { id: "3", group: "Do", label: "Download the full report package", hint: "Reports", run: () => {} },
  ];
  assert.deepEqual(rank("rep", items).map((i) => i.id), ["1", "3"]);
  assert.deepEqual(rank("wolfcamp tatum", items).map((i) => i.id), ["2"]);
  assert.equal(rank("nothing here", items).length, 0);
});
