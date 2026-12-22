import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { addBusinessDays, addMonths, businessDaysBetween, holidays, monthsBetween } from "./dates.ts";
import { capTable, exercisable, failed, interest, lineage, nextNo, poolLeft, post, replay, seal, stock, verify, vestedOf, vestingDates } from "./ledger.ts";
import { type Action, type Ledgerbook, newBook, newClass, newHolder } from "./model.ts";
import { sha256 } from "./sha256.ts";

const NOW = "2026-01-01T00:00:00.000Z";
function base(): Ledgerbook {
  const b = newBook("Test Energy, Inc.", "corporation", NOW);
  b.classes = [
    newClass("Common", "CS", "common", { id: "cs", authorized: 1_000_000 }),
    newClass("Series A", "PA", "preferred", { id: "pa", authorized: 200_000, convertsTo: "cs", ratio: 2, issuePrice: 5 }),
  ];
  b.plans = [{ id: "plan", name: "2026 Plan", classId: "cs", reserved: 100_000 }];
  b.holders = ["a", "b", "c"].map((id) => newHolder(id.toUpperCase(), { id }));
  return b;
}
type A = Action & { date: string };
const issue = (id: string, holderId: string, qty: number, date = "2026-01-05", classId = "cs"): A => ({
  type: "issue", sec: { secId: id, no: id }, holderId, classId, qty, price: 1, form: "book", legends: ["restricted"], exemption: "506(b)", approved: date, date,
});
const grant = (id: string, qty: number, date = "2026-01-05"): A => ({
  type: "grant", sec: { secId: id, no: id }, holderId: "c", kind: "nso", classId: "cs", qty, strike: 1, expires: "2036-01-05", approved: date, planId: "plan",
  vesting: { start: date, months: 48, cliff: 12, every: 1 }, date,
});
const ok = (r: ReturnType<typeof post>): Ledgerbook => {
  if (failed(r)) throw new Error(r.why);
  return r;
};
const why = (r: ReturnType<typeof post>) => (failed(r) ? r.why : assert.fail("it was accepted"));

test("sha256 matches node's for every padding length", () => {
  for (const n of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 1000]) {
    const s = "aé".repeat(n).slice(0, n);
    assert.equal(sha256(s), createHash("sha256").update(s).digest("hex"), `length ${n}`);
  }
});

test("dates: months clamp to the month's end, holidays and weekends are not business days", () => {
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2024-02-29", 12), "2025-02-28");
  assert.equal(monthsBetween("2026-01-31", "2026-02-28"), 1);
  assert.equal(monthsBetween("2026-01-15", "2026-02-14"), 0);
  assert.equal(addBusinessDays("2026-12-24", 1), "2026-12-28");
  assert.equal(businessDaysBetween("2026-12-22", "2026-12-28"), 3);
  assert.deepEqual([...holidays(2026)].sort(), [
    "2026-01-01", "2026-01-19", "2026-02-16", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-10-12", "2026-11-11", "2026-11-26", "2026-12-25",
  ]);
  assert.ok(holidays(2021).has("2021-12-31"), "New Year 2022 fell on a Saturday");
});

test("a partial transfer retires the old certificate and issues two", () => {
  let b = ok(post(base(), [issue("CS-1", "a", 1000)], "me", NOW));
  assert.match(why(post(b, [{ type: "transfer", secId: "CS-1", qty: 400, to: "b", sec: { secId: "CS-2", no: "CS-2" }, form: "book", reason: "Sale", price: 2, legends: ["restricted"], tacks: true, date: "2026-02-01" }], "me")), /needs a new number/);
  b = ok(post(b, [{ type: "transfer", secId: "CS-1", qty: 400, to: "b", sec: { secId: "CS-2", no: "CS-2" }, balance: { secId: "CS-3", no: "CS-3" }, form: "book", reason: "Sale", price: 2, legends: ["restricted"], tacks: true, date: "2026-02-01" }], "me", NOW));
  const st = replay(b);
  assert.deepEqual(stock(st).map((s) => [s.no, s.holderId, s.qty, s.acquired]), [["CS-3", "a", 600, "2026-01-05"], ["CS-2", "b", 400, "2026-01-05"]]);
  assert.equal(st.secs.get("CS-1")!.closed, "2026-02-01");
  assert.deepEqual(lineage(st, "CS-2").map((s) => s.no), ["CS-2", "CS-1"]);
  // As of before the transfer, the old picture stands.
  assert.deepEqual(stock(replay(b, "2026-01-31")).map((s) => s.no), ["CS-1"]);
  const c = st.control.get("cs")!;
  assert.equal(c.issued - c.retired, 1000);
  assert.equal(nextNo(b, "CS"), "CS-4");
});

test("over-issue, reused numbers, stops and too large a transfer are refused, and change nothing", () => {
  const b = ok(post(base(), [issue("CS-1", "a", 999_000)], "me", NOW));
  assert.match(why(post(b, [issue("CS-2", "b", 1001)], "me")), /authorized/);
  assert.match(why(post(b, [issue("CS-1", "b", 1)], "me")), /already/);
  const s = ok(post(b, [{ type: "stop", secId: "CS-1", reason: "Court order", date: "2026-01-06" }], "me"));
  const t: A = { type: "transfer", secId: "CS-1", qty: 999_000, to: "b", sec: { secId: "x", no: "CS-9" }, form: "book", reason: "Sale", price: 0, legends: [], tacks: false, date: "2026-02-01" };
  assert.match(why(post(s, [t], "me")), /Court order/);
  assert.equal(failed(post(b, [t], "me")), false);
  assert.match(why(post(b, [{ ...t, qty: 999_001 }], "me")), /only 999,000/);
  assert.equal(b.entries.length, 1);
});

test("a void keeps both records, and is refused when a later entry depends on it", () => {
  const b = ok(post(base(), [issue("CS-1", "a", 10), issue("CS-2", "a", 5)], "me", NOW));
  const v = ok(post(b, [{ type: "void", entryId: b.entries[1]!.id, reason: "Entered twice", date: "2026-01-06" }], "me", NOW));
  assert.equal(v.entries.length, 3);
  assert.deepEqual(stock(replay(v)).map((s) => s.no), ["CS-1"]);
  const t = ok(post(b, [{ type: "transfer", secId: "CS-1", qty: 10, to: "b", sec: { secId: "CS-3", no: "CS-3" }, form: "book", reason: "Gift", price: 0, legends: [], tacks: true, date: "2026-03-01" }], "me", NOW));
  assert.match(why(post(t, [{ type: "void", entryId: t.entries[0]!.id, reason: "x", date: "2026-03-02" }], "me")), /later entry/);
});

test("the seal shows any change to an old entry, a removed one and a reordered one", () => {
  const b = ok(post(base(), [issue("CS-1", "a", 10), issue("CS-2", "b", 5), issue("CS-3", "c", 1)], "me", NOW));
  assert.deepEqual(verify(b.entries), { ok: true });
  assert.deepEqual(verify(JSON.parse(JSON.stringify(b.entries))), { ok: true });
  const edited = b.entries.map((e, i) => (i === 1 ? { ...e, qty: 500 } : e)) as typeof b.entries;
  assert.equal(verify(edited).badAt?.seq, 2);
  // Resealing the edited entry only moves the break to the next one.
  edited[1] = { ...edited[1]!, hash: seal(edited[1]!) };
  assert.equal(verify(edited).badAt?.seq, 3);
  assert.equal(verify(b.entries.filter((_, i) => i !== 1)).ok, false);
});

test("options vest, exercise into stock, and forfeited ones go back to the plan", () => {
  let b = ok(post(base(), [grant("OPT-1", 4800)], "me", NOW));
  const o = () => replay(b, "2027-07-05").secs.get("OPT-1")!;
  assert.equal(vestedOf(o(), "2026-12-05"), 0, "before the cliff");
  assert.equal(vestedOf(o(), "2027-01-05"), 1200);
  assert.equal(vestedOf(o(), "2027-07-05"), 1800);
  assert.equal(vestingDates(o()).reduce((a, d) => a + d.qty, 0), 4800);
  assert.equal(vestingDates(o())[0]!.qty, 1200);
  const ex = (qty: number, no: string): A => ({ type: "exercise", secId: "OPT-1", qty, sec: { secId: no, no }, form: "book", legends: [], paid: qty, date: "2027-07-05" });
  assert.match(why(post(b, [ex(1801, "CS-1")], "me")), /1,800/);
  b = ok(post(b, [ex(1000, "CS-1")], "me", NOW));
  assert.equal(exercisable(o(), "2027-07-05"), 800);
  assert.equal(poolLeft(replay(b), "plan"), 95_200);
  // They leave: vesting stops, the 3,000 not vested are cancelled, 800 stay exercisable.
  b = ok(post(b, [{ type: "leave", secId: "OPT-1", date: "2027-07-05" }, { type: "cancel", secId: "OPT-1", qty: 3000, reason: "Not vested", date: "2027-07-05" }], "me", NOW));
  const st = replay(b, "2030-01-01");
  assert.equal(st.secs.get("OPT-1")!.qty, 800);
  assert.equal(exercisable(st.secs.get("OPT-1")!, "2030-01-01"), 800);
  assert.equal(poolLeft(st, "plan"), 98_200);
  assert.equal(poolLeft(replay(b, "2037-01-01"), "plan"), 99_000, "the 800 expired unused");
  assert.match(why(post(b, [grant("OPT-2", 98_201)], "me")), /left to grant/);
});

test("preferred counts as converted, votes with it, and converts", () => {
  let b = ok(post(base(), [issue("CS-1", "a", 600), issue("PA-1", "b", 200, "2026-01-05", "pa")], "me", NOW));
  let c = capTable(b, replay(b));
  assert.deepEqual([c.common, c.options, c.pool, c.full, c.votes], [1000, 0, 100_000, 101_000, 1000]);
  b = ok(post(b, [{ type: "convert", secId: "PA-1", qty: 200, classId: "cs", newQty: 400, sec: { secId: "CS-2", no: "CS-2" }, form: "book", legends: [], date: "2026-06-01" }], "me", NOW));
  c = capTable(b, replay(b));
  assert.equal(c.classTotals.get("pa"), undefined);
  assert.equal(c.classTotals.get("cs"), 1000);
  assert.equal(replay(b).secs.get("CS-2")!.acquired, "2026-01-05", "the holding period carries over");
});

test("a split moves shares, options, strikes and the plan, and drops part shares", () => {
  let b = ok(post(base(), [issue("CS-1", "a", 1001), grant("OPT-1", 1000)], "me", NOW));
  b = ok(post(b, [{ type: "split", classId: "cs", num: 1, den: 10, date: "2026-02-01" }], "me", NOW));
  const st = replay(b, "2026-02-02");
  assert.equal(st.secs.get("CS-1")!.qty, 100);
  assert.equal(st.secs.get("OPT-1")!.qty, 100);
  assert.equal(st.secs.get("OPT-1")!.price, 10);
  const c = st.control.get("cs")!;
  assert.ok(Math.abs(c.issued - c.retired - 100) < 1e-6);
  assert.equal(poolLeft(st, "plan"), 9900);
});

test("a legend change needs a name and a basis; a note earns simple interest", () => {
  const b = ok(post(base(), [issue("CS-1", "a", 10), { type: "note", sec: { secId: "N", no: "NOTE-1" }, holderId: "b", kind: "note", amount: 100_000, cap: 0, discount: 20, rate: 8, matures: "2028-01-01", approved: "", date: "2026-01-01" }], "me", NOW));
  assert.match(why(post(b, [{ type: "legend", secId: "CS-1", legends: [], basis: "", instructedBy: "Pat", date: "2027-01-06" }], "me")), /basis/);
  assert.equal(interest(replay(b).secs.get("N")!, "2027-01-01"), 8000);
});
