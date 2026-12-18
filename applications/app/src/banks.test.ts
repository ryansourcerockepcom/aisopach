import assert from "node:assert/strict";
import { test } from "node:test";
import { borrowingBase, DEFAULT_BANK, demoPriorBooking, lookback, makeBooking, rollforward } from "./banks.ts";
import { demoBook, evaluate } from "./workbench.ts";

test("the borrowing base risks each category, advances a share, and a lower deck lowers it", () => {
  const book = demoBook();
  const bb = borrowingBase(book, DEFAULT_BANK);
  assert.deepEqual(bb.failed, []);
  const pdp = bb.lines.find((l) => l.category === "PDP");
  const pud = bb.lines.find((l) => l.category === "PUD");
  assert.ok(pdp && pud);
  assert.equal(pdp.riskedPv, pdp.pv);
  assert.ok(Math.abs(pud.riskedPv - pud.pv * 0.25) < 1e-6);
  assert.equal(bb.lines.find((l) => l.category === "PROB")?.riskedPv, 0);
  assert.ok(Math.abs(bb.loanValue - bb.riskedPv * 0.6) < 1e-6);
  assert.ok(bb.pdpShare > 0.5 && bb.pdpShare <= 1);
  assert.ok((bb.reserveLifeYears ?? 0) > 3);
  const low = borrowingBase(book, { ...DEFAULT_BANK, wti: 45 });
  assert.ok(low.loanValue < bb.loanValue);
  // Contingent and prospective resources never count.
  assert.ok(bb.byCase.every((c) => !c.category.startsWith("C") && !c.category.startsWith("U")));
});

test("a booking keeps each case's reserves and forecast, and rolls forward to the book as it stands", () => {
  const book = demoBook();
  const prior = demoPriorBooking(book);
  assert.equal(prior.asOf < book.settings.asOf, true);
  assert.ok(prior.lines.length > 0);
  const roll = rollforward(book, prior);
  assert.ok(roll.ties, "the rollforward adds up");
  const line = (k: string) => roll.lines.find((l) => l.key === k);
  assert.ok((line("production")?.boe ?? 0) < 0);
  assert.ok((line("beginning")?.boe ?? 0) > 0);
  // BLAKE 1H had two months of history a year ago, so it was not booked then and arrives as an extension.
  assert.equal(roll.detail.find((d) => d.id === "demo-5")?.bucket, "extensions");
  // Saving now and rolling from it gives no change beyond production in an empty period.
  const now = makeBooking(book, "Now", "2026-12-18");
  assert.equal(now.lines.length, evaluate(book).runs.size - [...evaluate(book).runs.values()].filter((r) => !r.econ).length);
});

test("the lookback compares a booking's forecast with the production that came in", () => {
  const book = demoBook();
  const lb = lookback(book, demoPriorBooking(book));
  assert.ok(lb.wells.length >= 5);
  assert.ok(lb.forecastBoe > 0 && lb.actualBoe > 0);
  assert.ok((lb.ratio ?? 0) > 0.5 && (lb.ratio ?? 0) < 1.5, String(lb.ratio));
  assert.ok(lb.monthly.length === 12);
  for (const w of lb.wells) assert.ok(w.months <= 12);
});
