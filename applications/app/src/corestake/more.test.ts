import assert from "node:assert/strict";
import { test } from "node:test";
import { accrued, available, balance, moveFault, newLoan } from "./debt.ts";
import { demoBook } from "./demo.ts";
import { assign, divide, divisionFault, newInterest, newProperty, shareOut, toPayout, whole } from "./interests.ts";
import { failed, post, replay, verify } from "./ledger.ts";
import { docsFor, roomFor } from "./library.ts";
import { mergeBooks } from "./merge.ts";
import type { Ledgerbook } from "./model.ts";
import { packetFor, takeIn } from "./portal.ts";
import { REPORTS, runReport } from "./reports.ts";
import { closeFault, formFault, newService, nextAgent, queueRows, serviceLate, serviceOf, SERVICES } from "./services.ts";

const ON = "2026-12-22";
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
const lines = (is: ReturnType<typeof newInterest>[], after: boolean) => divide(is, after).shares.map((s) => [s.cost, s.revenue]);

test("a back-in after payout is given up in proportion, with its share of the burdens", () => {
  // A 60/40 working interest under a 25% royalty and a 2% override; a 20% back-in at payout.
  const is = [newInterest("wi", { holderId: "a", before: 60 }), newInterest("wi", { holderId: "b", before: 40 }), newInterest("royalty", { holderId: "r", before: 25 }), newInterest("orri", { holderId: "o", before: 2 }), newInterest("reversion", { holderId: "c", after: 20 })];
  assert.deepEqual(lines(is, false), [[60, 43.8], [40, 29.2], [0, 25], [0, 2], [0, 0]]);
  assert.deepEqual(lines(is, true), [[48, 35.04], [32, 23.36], [0, 25], [0, 2], [20, 14.6]]);
  assert.ok(whole(divide(is, false)) && whole(divide(is, true)));
  assert.equal(divisionFault(is), null);
});

test("an override carved out of one owner, and a reversion out of one owner, touch only that owner", () => {
  const a = newInterest("wi", { holderId: "a", before: 50 });
  const is = [a, newInterest("wi", { holderId: "b", before: 50 }), newInterest("royalty", { holderId: "r", before: 20 }), newInterest("orri", { holderId: "o", before: 3, from: a.id }), newInterest("reversion", { holderId: "c", after: 10, from: a.id })];
  assert.deepEqual(lines(is, false), [[50, 37], [50, 40], [0, 20], [0, 3], [0, 0]]);
  assert.deepEqual(lines(is, true), [[40, 29], [50, 40], [0, 20], [0, 3], [10, 8]]);
  assert.match(divisionFault([...is, newInterest("orri", { holderId: "x", before: 40, from: a.id })])!, /below zero/);
  assert.match(divisionFault([...is, newInterest("wi", { holderId: "x", before: 1 })])!, /cannot pass 100%/);
  assert.match(divisionFault([a, newInterest("reversion", { holderId: "c" })])!, /share after payout/);
});

test("a net profits interest is paid by the working interest it burdens, and nothing when there is no profit", () => {
  const a = newInterest("wi", { holderId: "a", before: 100 });
  const is = [a, newInterest("royalty", { holderId: "r", before: 25 }), newInterest("npi", { holderId: "n", before: 10 })];
  const m = shareOut(is, false, 100_000, 35_000);
  assert.deepEqual(m.map((l) => [l.kind, l.net]), [["wi", 36_000], ["royalty", 25_000], ["npi", 4_000]]);
  near(m.reduce((x, l) => x + l.net, 0), 65_000);
  assert.deepEqual(shareOut(is, false, 40_000, 35_000).map((l) => [l.kind, l.net]), [["wi", -5_000], ["royalty", 10_000]]);
  // Odd cents are shared out, never lost.
  const t = [newInterest("wi", { holderId: "a", before: 33.333333 }), newInterest("wi", { holderId: "b", before: 33.333333 }), newInterest("wi", { holderId: "c", before: 33.333334 }), newInterest("npi", { holderId: "n", before: 7.7 })];
  near(shareOut(t, false, 100.01, 33.35).reduce((x, l) => x + l.net, 0), 66.66);
  const p = newProperty("W", { payout: 50_000, recovered: 1_000, statements: [{ id: "1", month: "2026-01", revenue: 100_000, costs: 35_000, afterPayout: false, lines: m }] });
  assert.equal(toPayout(p), 13_000);
});

test("interests are on the sealed ledger: as of any date, assigned in part, and after payout", () => {
  const b = demoBook(ON);
  const p = b.properties![0]!;
  const st = replay(b, ON);
  const x = st.divisions.get(p.id)!;
  assert.equal(replay(b, "2024-01-01").divisions.size, 0);
  const orri = x.interests.find((i) => i.kind === "orri")!;
  const next = assign(x.interests, orri.id, "h-new", 0.25, "Vol. 9");
  assert.ok(Array.isArray(next));
  assert.deepEqual(next.filter((i) => i.kind === "orri").map((i) => [i.holderId === "h-new", i.before, i.after]), [[false, 1.5, 0.75], [true, 0.5, 0.25]]);
  const r = post(b, [{ type: "division", date: ON, propertyId: p.id, interests: next, reason: "Assignment" }, { type: "payout", date: ON, propertyId: p.id, basis: "Statement" }], "me");
  assert.ok(!failed(r));
  assert.ok(verify(r.entries).ok);
  assert.equal(replay(r, ON).divisions.get(p.id)!.payout, ON);
  const again = post(r, [{ type: "payout", date: ON, propertyId: p.id, basis: "" }], "me");
  assert.ok(failed(again) && /already/.test(again.why));
});

test("a loan's balance, interest and room to draw", () => {
  const l = newLoan({ rate: 9, commitment: 1_000_000, base: 600_000, moves: [{ id: "1", date: "2026-01-01", kind: "draw", amount: 400_000, note: "" }, { id: "2", date: "2026-01-31", kind: "repay", amount: 100_000, note: "" }, { id: "3", date: "2026-01-31", kind: "interest", amount: 1_000, note: "" }] });
  assert.equal(balance(l, "2026-01-15"), 400_000);
  assert.equal(balance(l, "2026-03-02"), 300_000);
  // 30 days on 400,000 and 30 on 300,000, at 9% on a 360-day year, less 1,000 paid.
  assert.equal(accrued(l, "2026-03-02"), 3_000 + 2_250 - 1_000);
  assert.equal(available(l, "2026-03-02"), 300_000);
  assert.match(moveFault(l, "draw", 300_001, "2026-03-02")!, /passes what can be drawn/);
  assert.match(moveFault(l, "repay", 350_000, "2026-01-10")!, /more than is owed/, "a later balance would go below zero");
  assert.equal(moveFault(l, "draw", 200_000, "2026-03-02"), null);
});

test("a holder's page shows only documents shared with them and only their interests", () => {
  const b = demoBook(ON);
  const h = (n: string) => b.holders.find((x) => x.name.startsWith(n))!;
  assert.deepEqual(docsFor(b, h("Eleanor")).map((d) => d.name).sort(), ["Amended and restated bylaws", "Audited financial statements", "Certificate of incorporation"]);
  assert.equal(docsFor(b, h("Bluestem")).length, 4);
  const p = packetFor(b, h("Rosa"), ON);
  assert.deepEqual(p.interests.map((i) => [i.property, i.revenue, i.revenueAfter]), [["Tilden 14 No. 1H", 2, 1], ["Mesa Verde Unit", 1.5, 1.5]]);
  assert.equal(p.months.length, 6);
  assert.equal(p.documents.length, 3);
  const room = JSON.stringify(roomFor(b, b.rooms![0]!));
  assert.ok(!room.includes("log") && !room.includes("Stockholders' agreement"));
});

test("a request comes in from a page once, is checked, and closes", () => {
  let b = { ...demoBook(ON), service: [], desk: { auto: true, second: true, agents: [{ id: "x", name: "X" }, { id: "y", name: "Y" }] } } as Ledgerbook;
  const h = b.holders[4]!;
  const ev = [
    { id: "1", holder: h.id, at: 1_798_000_000, do: "submit" as const, request: "r-1", service: "taxform", fields: { form: "W-9", signed: ON, words: "Here it is" }, files: [] },
    { id: "2", holder: h.id, at: 1_798_000_100, do: "reply" as const, request: "r-1", text: "", files: [{ id: "u-1", file: "w9.pdf", type: "application/pdf", size: 9, paper: "form" }] },
  ];
  b = takeIn(takeIn(b, ev), ev);
  assert.equal(b.service!.length, 1);
  const r = b.service![0]!;
  assert.deepEqual([r.agent, r.files.length, r.thread.length, r.fields.words], ["x", 1, 2, undefined]);
  assert.equal(nextAgent(b), "y");
  assert.equal(queueRows(b)[0]!.agentName, "X");
  assert.match(closeFault(b, r, "X")!, /Still to check/);
  const done = { ...r, checks: Object.fromEntries(serviceOf(r.kind).checks.map((c) => [c.id, { by: "X", at: `${ON}T10:00:00Z` }])) };
  assert.match(closeFault(b, done, "X")!, /second person/);
  assert.equal(closeFault(b, done, "Y"), null);
  // Notes inside the desk never reach the holder.
  b.service = [{ ...r, thread: [...r.thread, { at: `${ON}T10:00:00Z`, by: "X", from: "desk", text: "SECRET", inside: true }] }];
  assert.ok(!JSON.stringify(packetFor(b, h, ON)).includes("SECRET"));
  assert.equal(serviceLate({ ...r, received: "2026-12-01", status: "waiting" }, ON), false);
  assert.equal(serviceLate({ ...r, received: "2026-12-01" }, ON), true);
});

test("every kind of request has what it needs, and its form says what is missing", () => {
  assert.equal(new Set(SERVICES.map((s) => s.id)).size, SERVICES.length);
  for (const s of SERVICES) assert.ok(s.checks.length && s.days > 0 && /^[a-z0-9]+$/.test(s.id), s.id);
  const s = serviceOf("sale");
  assert.match(formFault(s, {}, 2)!, /position/);
  assert.match(formFault(s, { position: "CS-1", to: "A", toAddress: "B", qty: "-3", price: "2" }, 2)!, /above zero/);
  assert.equal(formFault(s, { position: "CS-1", to: "A", toAddress: "B", qty: "3,000", price: "$2" }, 2), null);
  assert.match(formFault(serviceOf("deposit"), { bank: "B", kind: "Checking", last4: "12345678" }, 0)!, /last four/);
});

test("two agents' changes to one company both survive", () => {
  const base = demoBook(ON);
  const cs = base.classes[0]!.id;
  const issue = (b: Ledgerbook, holderId: string, qty: number) => {
    const r = post(b, [{ type: "issue", date: ON, sec: { secId: `s-${holderId}`, no: "CS-90" }, holderId, classId: cs, qty, price: 1, form: "book", legends: [], exemption: "", approved: ON }], "x");
    assert.ok(!failed(r));
    return r;
  };
  const [h1, h2] = [base.holders[0]!, base.holders[1]!];
  const theirs = { ...issue(base, h1.id, 10), holders: base.holders.map((h) => (h.id === h1.id ? { ...h, phone: "1" } : h)), service: base.service!.slice(1) };
  const mine = { ...issue(base, h2.id, 20), holders: base.holders.map((h) => (h.id === h1.id ? { ...h, email: "n@x.example" } : h)), service: [...base.service!, newService(base, { kind: "other", holderId: h1.id, received: ON, source: "phone", fields: {} })] };
  const m = mergeBooks(base, mine, theirs);
  assert.ok(!("why" in m));
  assert.ok(verify(m.entries).ok);
  assert.equal(m.entries.length, base.entries.length + 2);
  const st = replay(m);
  assert.deepEqual([st.secs.get(`s-${h1.id}`)!.no, st.secs.get(`s-${h2.id}`)!.no], ["CS-90", "CS-91"]);
  const h = m.holders.find((x) => x.id === h1.id)!;
  assert.deepEqual([h.phone, h.email], ["1", "n@x.example"]);
  assert.equal(m.service!.length, base.service!.length, "one taken out by them, one added by me");
  // Both sold the same shares: that is for a person to settle.
  const sell = (b: Ledgerbook, to: string) => {
    const s = [...replay(b).secs.values()].find((x) => !x.closed && x.kind === "stock" && x.holderId === h1.id && !x.stopped)!;
    const r = post(b, [{ type: "transfer", date: ON, secId: s.id, qty: s.qty, to, sec: { secId: `t-${to}`, no: "CS-80" }, form: "book", reason: "Sale", price: 1, legends: [], tacks: false }], "x");
    assert.ok(!failed(r));
    return r;
  };
  assert.ok("why" in mergeBooks(base, sell(base, base.holders[2]!.id), sell(base, base.holders[3]!.id)));
});

test("every report runs on a book with everything and on one from before these parts existed", () => {
  const b = demoBook(ON);
  const ask = { asOf: ON, from: "2025-01-01", year: 2026, projects: [] };
  for (const r of REPORTS) {
    const t = runReport(r, b, ask);
    for (const row of t.rows) assert.equal(row.length, t.cols.length, r.id);
    for (const c of t.rows.flat()) assert.ok(typeof c !== "number" || Number.isFinite(c), r.id);
    if (["doi", "payout", "joint", "royalties", "stack", "loans", "covenants", "requests", "agents", "ta2", "documents", "rooms"].includes(r.id)) assert.ok(t.rows.length, r.id);
  }
  const { tables: _a, properties: _b, loans: _c, accounts: _d, docs: _e, rooms: _f, service: _g, desk: _h, logins: _i, ...old } = b;
  for (const r of REPORTS) runReport(r, { ...old, entries: old.entries.filter((e) => e.type !== "division") }, ask);
  packetFor({ ...old, entries: old.entries.filter((e) => e.type !== "division") }, old.holders[0]!, ON);
});
