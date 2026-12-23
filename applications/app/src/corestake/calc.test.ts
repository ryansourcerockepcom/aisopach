import assert from "node:assert/strict";
import { test } from "node:test";
import { findings, inquiryDue, recordHolders, rule144From, rule701 } from "./compliance.ts";
import { failed, post, replay } from "./ledger.ts";
import { type Action, type Ledgerbook, type Meeting, newBook, newClass, newHolder } from "./model.ts";
import { nav, round, waterfall } from "./modeling.ts";
import { declare, newDistribution, perUnitFor, taxYear, totals } from "./money.ts";
import { CHECKS, complete, daysTaken, dueBy, isLate, newRequest } from "./requests.ts";
import { result } from "./votes.ts";

const NOW = "2026-01-01T00:00:00.000Z";
type A = Action & { date: string };
const ok = (r: Ledgerbook | { why: string }): Ledgerbook => {
  if (failed(r)) throw new Error(r.why);
  return r;
};
const issue = (id: string, holderId: string, qty: number, classId = "cs", date = "2026-01-05"): A => ({
  type: "issue", sec: { secId: id, no: id }, holderId, classId, qty, price: 1, form: "book", legends: ["restricted"], exemption: "506(b)", approved: date, date,
});
const safe = (id: string, holderId: string, amount: number, cap: number, discount = 0): A => ({
  type: "note", sec: { secId: id, no: id }, holderId, kind: "safe", amount, cap, discount, rate: 0, matures: "", approved: "", date: "2026-01-05",
});
function base(pref: Parameters<typeof newClass>[3] = {}): Ledgerbook {
  const b = newBook("Test Energy, Inc.", "corporation", NOW);
  b.classes = [newClass("Common", "CS", "common", { id: "cs" }), newClass("Series A", "PA", "preferred", { id: "pa", convertsTo: "cs", issuePrice: 5, ...pref })];
  b.holders = ["a", "b", "c", "d"].map((id) => newHolder(id.toUpperCase(), { id, tax: { form: "w9", on: "2026-01-01", last4: "1234" } }));
  return b;
}
const near = (x: number, y: number, tol = 0.011) => assert.ok(Math.abs(x - y) <= tol, `${x} is not ${y}`);

test("a sale: non-participating preferred takes its money back, then converts once that pays more", () => {
  const b = ok(post(base(), [issue("CS-1", "a", 800_000), issue("PA-1", "b", 200_000, "pa")], "me", NOW));
  const at = (v: number) => waterfall(b, replay(b), v, "2026-06-01").byHolder;
  assert.deepEqual([at(500_000).get("a"), at(500_000).get("b")], [0, 500_000]);
  near(at(3_000_000).get("b")!, 1_000_000);
  near(at(3_000_000).get("a")!, 2_000_000);
  // Converting is worth 20%: more than $1,000,000 once the sale passes $5,000,000.
  near(at(10_000_000).get("b")!, 2_000_000);
  near(at(10_000_000).get("a")!, 8_000_000);
});

test("a sale: participating preferred with a cap, seniority, options and a note", () => {
  const p = ok(post(base({ participating: true, capMultiple: 3 }), [issue("CS-1", "a", 800_000), issue("PA-1", "b", 200_000, "pa")], "me", NOW));
  const at = (v: number) => waterfall(p, replay(p), v, "2026-06-01").byHolder.get("b")!;
  near(at(6_000_000), 1_000_000 + 1_000_000);
  near(at(12_000_000), 3_000_000);
  near(at(20_000_000), 4_000_000);
  let b = ok(post(base(), [issue("CS-1", "a", 800_000), issue("PA-1", "b", 200_000, "pa")], "me", NOW));
  b = ok(post(b, [
    { type: "note", sec: { secId: "N", no: "NOTE-1" }, holderId: "c", kind: "note", amount: 100_000, cap: 0, discount: 0, rate: 10, matures: "2027-01-05", approved: "", date: "2026-01-05" },
    { type: "grant", sec: { secId: "O", no: "OPT-1" }, holderId: "d", kind: "nso", classId: "cs", qty: 100_000, strike: 2, expires: "2036-01-05", approved: "", date: "2026-01-05" },
  ], "me", NOW));
  const w = (v: number) => waterfall(b, replay(b), v, "2027-01-05").byHolder;
  // Debt first: $110,000, then preferred gets what is left.
  near(w(200_000).get("c")!, 110_000);
  near(w(200_000).get("b")!, 90_000);
  near(w(1_500_000).get("d")!, 0);
  for (const v of [1, 999, 1_110_000, 1_500_000, 7_654_321.09, 4e8]) near([...w(v).values()].reduce((x, y) => x + y, 0), v, 0.05);
  // Options pay their strike: (v - 2) a share.
  const big = waterfall(b, replay(b), 22_110_000, "2027-01-05");
  near(big.perCommon, (22_110_000 - 110_000 + 200_000) / 1_100_000, 1e-6);
});

test("a round: price, SAFEs at their cap, the reserve, and everybody adds to 100%", () => {
  const plain = ok(post(base(), [issue("CS-1", "a", 8_000_000)], "me", NOW));
  const r = round(plain, replay(plain), { pre: 8_000_000, money: 2_000_000, pool: 0, convert: true }, "2026-06-01");
  assert.ok(!("why" in r));
  near(r.price, 1, 1e-9);
  assert.equal(r.newShares, 2_000_000);
  near(r.rows[0]!.afterPct, 80, 1e-6);
  // $1,000,000 on a $10,000,000 post-money cap owns 10% before the new money, whatever the round's price.
  const s = ok(post(plain, [safe("SAFE-1", "b", 1_000_000, 10_000_000)], "me", NOW));
  const q = round(s, replay(s), { pre: 20_000_000, money: 5_000_000, pool: 10, convert: true }, "2026-06-01");
  assert.ok(!("why" in q));
  const conv = q.converted[0]!;
  near(conv.shares / (8_000_000 + conv.shares), 0.1, 1e-6);
  near(q.poolAdded / q.after, 0.1, 1e-6);
  near(q.newShares / q.after, 5 / 25, 1e-6);
  near(q.price * (q.after - q.newShares), 20_000_000, 5);
  // A discount SAFE with no cap pays 80% of the price.
  const d = ok(post(plain, [safe("SAFE-1", "b", 1_000_000, 0, 20)], "me", NOW));
  const t = round(d, replay(d), { pre: 20_000_000, money: 5_000_000, pool: 0, convert: true }, "2026-06-01");
  assert.ok(!("why" in t));
  near(t.converted[0]!.price / t.price, 0.8, 1e-9);
  // Caps that hand over more than the whole company are refused, not answered with nonsense.
  const x = ok(post(plain, [safe("SAFE-1", "b", 2_000_000, 1_000_000)], "me", NOW));
  assert.ok("why" in round(x, replay(x), { pre: 5_000_000, money: 1_000_000, pool: 0, convert: true }, "2026-06-01"));
});

test("net asset value a share comes from the Forecast projects picked", () => {
  let b = ok(post(base(), [issue("CS-1", "a", 1_000_000)], "me", NOW));
  b = { ...b, worth: { projectIds: ["p1", "gone"], set: "1P", weight: 80, otherAssets: 500_000, debt: 1_300_000 } };
  const n = nav(b, replay(b), [{ id: "p1", name: "Howard", pv1p: 10_000_000, pv2p: 14_000_000, at: NOW }], "2026-06-01");
  assert.equal(n.net, 7_200_000);
  near(n.perCommon, 7.2, 1e-6);
  assert.deepEqual(n.missing, ["gone"]);
});

test("a distribution pays the holders of the record date and holds back tax only on dividends", () => {
  let b = ok(post(base(), [issue("CS-1", "a", 600), issue("CS-2", "b", 300), issue("CS-3", "c", 100)], "me", NOW));
  b = { ...b, holders: b.holders.map((h) => (h.id === "b" ? { ...h, tax: { form: "none" as const, on: "", last4: "" } } : h.id === "c" ? { ...h, tax: { form: "w8" as const, on: "", last4: "" } } : h)) };
  b = ok(post(b, [{ type: "transfer", secId: "CS-1", qty: 600, to: "d", sec: { secId: "CS-4", no: "CS-4" }, form: "book", reason: "Sale", price: 0, legends: [], tacks: true, date: "2026-03-16" }], "me", NOW));
  const d = { ...newDistribution(b, "2026-03-15"), classIds: ["cs"], pay: "2026-04-01", perUnit: perUnitFor(b, { record: "2026-03-15", classIds: ["cs"] }, 1000) };
  assert.equal(d.perUnit, 1);
  const x = declare(b, d);
  assert.deepEqual(x.payments.map((p) => [p.holderId, p.gross, p.withheld, p.net]), [["a", 600, 0, 600], ["b", 300, 72, 228], ["c", 100, 30, 70]]);
  assert.deepEqual(totals(x.payments), { gross: 1000, withheld: 102, net: 898 });
  const y = taxYear({ ...b, distributions: [x] }, 2026);
  assert.equal(y.length, 3);
  assert.ok(y.every((l) => l.form));
  assert.deepEqual(declare(b, { ...d, kind: "partner" }).payments.map((p) => p.withheld), [0, 0, 0]);
});

test("votes: quorum, cast against outstanding, and consents", () => {
  const b = ok(post(base(), [issue("CS-1", "a", 500), issue("CS-2", "b", 300), issue("CS-3", "c", 200)], "me", NOW));
  const m: Meeting = {
    id: "m", title: "Annual meeting", kind: "meeting", record: "2026-03-01", date: "2026-04-01", place: "", quorum: 50, closed: false,
    proposals: [
      { id: "p", title: "Directors", text: "", basis: "cast", need: 50 },
      { id: "q", title: "Merger", text: "", basis: "outstanding", need: 50 },
    ],
    ballots: {},
  };
  assert.equal(result(b, m).quorum, false);
  m.ballots = { b: { at: NOW, by: "holder", choices: { p: "for", q: "for" } }, c: { at: NOW, by: "company", choices: { p: "against", q: "for" } } };
  const r = result(b, m);
  assert.equal(r.turnout, 50);
  assert.equal(r.quorum, true);
  assert.deepEqual(r.tallies.map((t) => [t.share, t.passed]), [[60, true], [50, false]]);
  assert.deepEqual(result(b, { ...m, kind: "consent" }).tallies.map((t) => t.passed), [false, false]);
});

test("the transfer desk refuses until every check is done, then writes the ledger", () => {
  let b = ok(post(base(), [issue("CS-1", "a", 1000)], "me", NOW));
  const r = newRequest(b, { received: "2026-03-06", secId: "CS-1", qty: 250, toId: "b", reason: "Sale", price: 4, notes: "" });
  b = { ...b, requests: [r] };
  assert.equal(dueBy(r), "2026-03-09", "Friday to Monday");
  const how = { legends: ["restricted"], form: "book" as const, tacks: true };
  const no = complete(b, r.id, "2026-03-10", "me", how);
  assert.ok("why" in no && /right person/.test(no.why));
  b = { ...b, requests: [{ ...r, checks: Object.fromEntries(CHECKS.map((c) => [c.id, { by: "me", at: NOW }])) }] };
  b = ok(complete(b, r.id, "2026-03-10", "me", how));
  const st = replay(b);
  assert.deepEqual([...st.secs.values()].filter((s) => !s.closed).map((s) => [s.no, s.holderId, s.qty]), [["CS-3", "a", 750], ["CS-2", "b", 250]]);
  const done = b.requests[0]!;
  assert.deepEqual([done.status, daysTaken(done, "2026-12-01"), isLate(done, "2026-12-01")], ["done", 2, true]);
});

test("compliance: holder counts, Rule 144 and 701, silence, and the findings list", () => {
  let b = base();
  b.plans = [{ id: "plan", name: "Plan", classId: "cs", reserved: 5_000_000 }];
  b = ok(post(b, [issue("CS-1", "a", 1_000_000), issue("CS-2", "b", 1), { type: "grant", sec: { secId: "O", no: "OPT-1" }, holderId: "c", kind: "nso", classId: "cs", qty: 2_000_000, strike: 0.9, expires: "2036-01-05", approved: "", planId: "plan", date: "2026-01-05" }], "me", NOW));
  b = { ...b, holders: b.holders.map((h) => ({ ...h, email: "x@example.com", accredited: h.id === "a" ? true : null, added: "2023-01-01", lastContact: h.id === "a" ? "2026-05-01" : "" })) };
  assert.deepEqual(recordHolders(b, replay(b))[0], { classId: "cs", name: "Common", holders: 2, accredited: 1, not: 0, unknown: 1 });
  assert.equal(rule144From(b, replay(b).secs.get("CS-1")!), "2027-01-05");
  const r = rule701(b, "2026-12-31");
  assert.equal(r.sold, 1_800_000);
  assert.equal(r.limit, 1_000_000);
  assert.equal(rule701(b, "2027-01-05").sold, 0, "12 months have gone by");
  const f = findings(b, "2026-06-01");
  assert.deepEqual(f.filter((x) => x.level === "act").map((x) => x.id).sort(), ["701", "dormant"]);
  assert.deepEqual(f.find((x) => x.id === "dormant")!.holders, ["b", "c"]);
  assert.equal(inquiryDue({ id: "", holderId: "", received: "2026-03-06", kind: "transfer", text: "", source: "page", replies: [], closed: "" }), "2026-03-13");
});
