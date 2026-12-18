import assert from "node:assert/strict";
import { test } from "node:test";
import { auditCsv, canChange, diffBooks, lockBooking, record, withAudit } from "./audit.ts";
import { makeBooking } from "./banks.ts";
import { type Book, demoBook } from "./workbench.ts";

const book = demoBook("2026-11");
const w = book.cases[0];
assert.ok(w);
const edit = (b: Book, nri: number): Book => ({ ...b, cases: b.cases.map((c) => (c.id === w.id ? { ...c, nri } : c)) });

test("a well edit is recorded with its from and to values", () => {
  const ch = diffBooks(book, edit(book, 0.5));
  assert.equal(ch.length, 1);
  assert.equal(ch[0]?.what, `${w.name}: NRI`);
  assert.equal(ch[0]?.from, String(w.nri));
  assert.equal(ch[0]?.to, "0.5");
  assert.equal(ch[0]?.caseId, w.id);
});

test("typing makes one entry, and typing back to the start makes none", () => {
  const t0 = new Date("2026-12-18T10:00:00Z");
  let b = book;
  for (const [i, v] of [0.5, 0.55, 0.555].entries()) {
    const next = edit(b, v);
    b = { ...next, audit: record(b, next, "RM", new Date(t0.getTime() + i * 1000)) };
  }
  assert.equal(b.audit?.length, 1);
  assert.equal(b.audit?.[0]?.to, "0.555");
  const back = edit(b, w.nri);
  assert.equal(record(b, back, "RM", new Date(t0.getTime() + 5000)).length, 0);
  // Someone else, or much later, is a new entry.
  const later = edit(b, 0.6);
  assert.equal(record(b, later, "JD", new Date(t0.getTime() + 6000)).length, 2);
  assert.equal(record(b, later, "RM", new Date(t0.getTime() + 3600_000)).length, 2);
});

test("settings, decks, added and deleted wells, and a replaced book are recorded", () => {
  const s = withAudit(book, { ...book, settings: { ...book.settings, wti: 80 } }, "RM");
  assert.ok(s.audit?.some((e) => e.what === "Settings: oil price (WTI, $/bbl)" && e.to === "80"));
  const gone = withAudit(book, { ...book, cases: book.cases.slice(1) }, "RM");
  assert.ok(gone.audit?.some((e) => e.what === "Well deleted"));
  const other = demoBook("2026-10");
  const replaced = withAudit(book, { ...other, cases: other.cases.map((c) => ({ ...c, id: `x${c.id}` })) }, "RM");
  assert.deepEqual(replaced.audit?.map((e) => e.what), ["Book replaced"]);
  assert.ok(auditCsv(s.audit ?? []).startsWith("When,Who,What,From,To\n"));
});

test("a locked booking keeps the book as booked and cannot be changed", () => {
  const b = makeBooking(book, "YE 2026", "2026-12-18");
  const withB = { ...book, bookings: [b] };
  const locked = lockBooking(withB, b.id, "RM", "2026-12-18T12:00:00Z");
  const lb = locked.bookings?.[0];
  assert.ok(lb?.locked && lb.snapshot);
  assert.equal(canChange(lb), false);
  assert.equal(lb.snapshot.cases.length, book.cases.length);
  assert.equal(lb.snapshot.bookings, undefined);
  // Later edits do not touch the copy.
  const after = edit(locked, 0.1);
  assert.equal(after.bookings?.[0]?.snapshot?.cases[0]?.nri, w.nri);
  assert.ok(diffBooks(withB, locked).some((e) => e.what === 'Booking "YE 2026" locked'));
});
