import assert from "node:assert/strict";
import { test } from "node:test";
import { demoBook } from "./demo.ts";
import { packetFor, takeIn } from "./portal.ts";
import { forget, keep, kept, readBook } from "./store.ts";
import { result } from "./votes.ts";

const ON = "2026-12-22";
const book = demoBook(ON);
const hart = book.holders.find((h) => h.name === "Eleanor Hart")!;
const chen = book.holders.find((h) => h.name.startsWith("Marcus"))!;
const at = Date.parse("2026-12-22T18:00:00Z") / 1000;

test("a holder's page holds that holder's record and nobody else's", () => {
  for (const h of book.holders) {
    const text = JSON.stringify(packetFor(book, h, ON));
    for (const other of book.holders) {
      if (other.id === h.id || book.company.name.includes(other.name)) continue;
      // Directors are named in the public proposal text; everyone else must be absent.
      if (!["Luis Ortega", "Dana Whitfield"].includes(other.name)) assert.ok(!text.includes(other.name), `${h.name} sees ${other.name}`);
      if (other.email) assert.ok(!text.includes(other.email));
      assert.ok(!text.includes(other.id));
    }
    assert.ok(!text.includes("last4") && !text.includes("notes"));
  }
  const p = packetFor(book, hart, ON);
  assert.equal(p.lines[0]!.qty, 125_000);
  assert.deepEqual(p.ballots[0]!.mine, { v1: "for", v2: "against" });
});

test("what holders do is taken in once", () => {
  const m = book.meetings[0]!;
  const ev = [
    { id: "a", holder: chen.id, at, do: "vote" as const, meeting: m.id, choices: { v1: "for" as const, v2: "for" as const } },
    { id: "b", holder: chen.id, at: at + 1, do: "ack" as const, message: book.messages[0]!.id },
    { id: "c", holder: chen.id, at: at + 2, do: "write" as const, kind: "payment", text: "Hello" },
    { id: "d", holder: hart.id, at: at + 3, do: "consent" as const, yes: false },
    { id: "e", holder: "h-gone", at, do: "open" as const },
  ];
  const b = takeIn(book, ev);
  assert.equal(result(b, b.meetings[0]!).present - result(book, m).present, 100_000);
  assert.ok(b.messages[0]!.deliveries.find((d) => d.holderId === chen.id)!.acknowledged);
  assert.equal(b.inquiries.length, book.inquiries.length + 1);
  assert.equal(b.holders.find((h) => h.id === hart.id)!.eConsent, false);
  assert.equal(b.holders.find((h) => h.id === chen.id)!.lastContact, ON);
  assert.equal(takeIn(b, ev), b);
  const shut = { ...book, meetings: [{ ...m, closed: true }] };
  assert.equal(takeIn(shut, [ev[0]!]).meetings[0]!.ballots[chen.id], undefined);
});

test("records are filed by person, and a full browser is reported", () => {
  const m = new Map<string, string>();
  const box = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  assert.ok(keep(box, "u1", book, { version: 0, dirty: true }));
  assert.equal(kept(box, "u2").length, 0);
  assert.equal(readBook(box, "u2", book.id), null);
  assert.equal(readBook(box, "u1", book.id)!.entries.length, book.entries.length);
  forget(box, "u1", book.id);
  assert.equal(kept(box, "u1").length, 0);
  assert.equal(keep({ ...box, setItem: () => { throw new Error("full"); } }, "u1", book, { version: 0, dirty: true }), false);
});
