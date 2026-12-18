import assert from "node:assert/strict";
import { test } from "node:test";
import { borrowingBase, DEFAULT_BANK } from "./banks.ts";
import { compareDecks, deckFor, deckPoints, escalatedDeck, flatDeckOf, parseDeck, periodOf, type PriceDeck } from "./decks.ts";
import { assumptions } from "./reports.ts";
import { demoBook, evaluate, runOne } from "./workbench.ts";

const book = demoBook("2026-11");
const s = book.settings;
const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
const annual: PriceDeck = {
  id: "d1",
  name: "Consultant",
  created: "2026-12-18",
  points: [
    { period: "2027", wti: 70, hh: 4 },
    { period: "2028", wti: 75, hh: 4.5 },
  ],
  oilEscPct: 0.02,
  gasEscPct: 0.02,
  capWti: 80,
  capHh: null,
};

test("an annual deck fills its years, carries back to the start and escalates after the last year, capped", () => {
  const pts = deckPoints(annual, "2026-12", 180);
  assert.equal(pts[0]?.wti, 70); // December 2026: before the first point, the first price carries back
  assert.equal(pts.find((p) => p.month === "2027-06")?.wti, 70);
  assert.equal(pts.find((p) => p.month === "2028-12")?.hh, 4.5);
  const jan30 = pts.find((p) => p.month === "2030-12");
  assert.ok(jan30 && close(jan30.hh, 4.5 * 1.02 ** 2, 1e-9));
  assert.ok(pts.every((p) => p.wti <= 80));
  assert.equal(pts.find((p) => p.month === "2040-06")?.wti, 80);
});

test("pasted strips are read in the usual spreadsheet and exchange formats", () => {
  assert.equal(periodOf("Jan 2027"), "2027-01");
  assert.equal(periodOf("Feb-27"), "2027-02");
  assert.equal(periodOf("2027/3"), "2027-03");
  assert.equal(periodOf("04/01/2027"), "2027-04");
  assert.equal(periodOf("2029"), "2029");
  const p = parseDeck("Month\tWTI\tHH\nJan 2027\t68.40\t3.95\n2027-02, 68.10, 3.80\nMar-27 67.9 3.60\nnonsense line\n2027-02, 1, 1");
  assert.deepEqual(p.points.map((x) => x.period), ["2027-01", "2027-02", "2027-03"]);
  assert.equal(p.points[0]?.wti, 68.4);
  assert.equal(p.problems.length, 2);
});

test("the active deck drives every run; a well can use another; the SEC keeps flat prices", () => {
  const well = book.cases.find((c) => c.category === "PDP");
  assert.ok(well);
  const high = escalatedDeck("High", s.wti * 1.3, s.hh * 1.3, 0, 2026, 5, "2026-12-18");
  const prms = { ...s, mode: "prms" as const, priceDecks: [high], deckId: high.id };
  const flat = runOne(well, { ...s, mode: "prms" }).econ;
  const onDeck = runOne(well, prms).econ;
  assert.ok(flat && onDeck && (onDeck.pv["10"] ?? 0) > (flat.pv["10"] ?? 0));
  assert.equal(deckFor(well, { ...prms, mode: "sec" }), null);
  const secRun = runOne(well, { ...prms, mode: "sec" }).econ;
  assert.ok(secRun && close(secRun.pv["10"] ?? 0, flat.pv["10"] ?? 0));
  // A well set to the flat case's deck ignores the book's high deck.
  const low = flatDeckOf("Same as flat", s.wti, s.hh, "2026-12-18");
  const own = runOne({ ...well, econ: { ...(well.econ ?? {}), deckId: low.id } }, { ...prms, priceDecks: [high, low] }).econ;
  assert.ok(own && close(own.pv["10"] ?? 0, flat.pv["10"] ?? 0));
});

test("comparing decks ranks the book on each, and the lender's flat deck ignores the book's deck", () => {
  const high = escalatedDeck("High", s.wti * 1.3, s.hh * 1.3, 0, 2026, 5, "2026-12-18");
  const low = escalatedDeck("Low", s.wti * 0.7, s.hh * 0.7, 0, 2026, 5, "2026-12-18");
  const set = { ...s, mode: "prms" as const, priceDecks: [high, low] };
  const pdp = book.cases.filter((c) => c.category === "PDP");
  const rows = compareDecks(pdp, set);
  assert.equal(rows.length, 3);
  const [f, h, l] = rows;
  assert.ok(f && h && l && h.pv10 > f.pv10 && f.pv10 > l.pv10);
  // The flat row matches the book's own runs.
  const runs = evaluate({ ...book, settings: { ...set, deckId: null } }).runs;
  assert.ok(close(f.pv10, pdp.reduce((a, c) => a + (runs.get(c.id)?.econ?.pv["10"] ?? 0), 0), 1e-9));
  const bb = borrowingBase({ ...book, settings: { ...set, deckId: high.id } }, DEFAULT_BANK).pv;
  const bbFlat = borrowingBase({ ...book, settings: set }, DEFAULT_BANK).pv;
  assert.ok(close(bb, bbFlat));
});

test("the assumptions report names the deck and its yearly prices", () => {
  const t = assumptions({ ...book, settings: { ...s, mode: "prms", priceDecks: [annual], deckId: annual.id } });
  const text = JSON.stringify(t);
  assert.ok(text.includes("Consultant"));
  assert.ok(text.includes("2028 oil / gas"));
});
