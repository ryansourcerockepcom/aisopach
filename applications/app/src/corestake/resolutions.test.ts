import assert from "node:assert/strict";
import { test } from "node:test";
import { demoBook } from "./demo.ts";
import type { Ledgerbook, Resolution } from "./model.ts";
import { filedTable, filedZip, pathsFor } from "./filed.ts";
import { newDoc } from "./library.ts";
import { unzip } from "../transfer.ts";
import { GROUPS, KINDS, kindOf, TODOS } from "./resolutionkinds.ts";
import { resolutionDocx, resolutionPdf } from "./resolutionout.ts";
import { PAPERS } from "./resolutionpapers.ts";
import { fieldsFrom, readBox } from "./resolutionread.ts";
import { blanks, document, draft, draftPaper, enact, file, filingFolders, folderFor, openTodos, reopen, seal, sendFault, settle, sign, swap, takeSign, tally, yearly } from "./resolutions.ts";
import { voters } from "./resolutionwords.ts";

const ON = "2026-12-23";
const demo = demoBook(ON);
const as = (type: string, state: string, more: Partial<Ledgerbook> = {}): Ledgerbook => ({ ...demo, ...more, company: { ...demo.company, type, state } });
const BOOKS: [string, Ledgerbook][] = [["Delaware corporation", demo], ["Texas corporation", as("Corporation", "TX")], ["Texas LLC, no managers", as("Limited liability company", "Texas", { officers: [] })], ["partnership", as("Limited partnership", "Oklahoma", { officers: [] })]];
const made = (b: Ledgerbook, said: string) => { const x = readBox(said, ON); return draft(b, x.items, { said, date: x.date, on: ON, by: "Dana" }); };
const byHand = (at: string, name: string) => ({ at, how: "person" as const, name, mark: [], by: "Dana" });
const all = (r: Resolution) => r.signers.reduce((x, s) => sign(x, s.id, byHand("2026-12-23T15:00:00.000Z", s.name)), r);

test("every kind of resolution and every paper reads cleanly for every kind of company", () => {
  assert.equal(new Set(KINDS.map((k) => k.id)).size, KINDS.length);
  assert.equal(new Set(PAPERS.map((k) => k.id)).size, PAPERS.length);
  for (const [what, b] of BOOKS) {
    for (const k of KINDS) {
      const bare = draft(b, [{ kind: k.id, fields: {} }], { on: ON, by: "Dana" });
      const text = document(b, bare);
      assert.ok(!/undefined|NaN|null|\$\{| {2}|\.\.|,,/.test(text), `${what}, ${k.id}: ${/.{0,60}(undefined|NaN|null|\$\{| {2}|\.\.|,,).{0,60}/.exec(text)?.[0]}`);
      assert.match(text, /RESOLVED/);
      // Every blank that has to be filled can be, from the form.
      const full = Object.fromEntries(k.asks.map((a) => [a.id, a.type === "date" ? "2027-02-01" : a.type === "money" ? "25000" : a.type === "count" ? "1000" : a.type === "pick" ? a.options![0]! : "Sample words"]));
      const done = document(b, draft(b, [{ kind: k.id, fields: full }], { on: ON, by: "Dana" }));
      assert.deepEqual(blanks(done), [], `${what}, ${k.id}`);
      assert.ok(GROUPS.includes(k.group as never));
      assert.ok(filingFolders().includes(folderFor(bare)));
    }
    for (const p of PAPERS) {
      const text = document(b, draftPaper(b, p.id, { on: ON, by: "Dana" }));
      assert.ok(!/undefined|NaN|null|\$\{/.test(text), `${what}, ${p.id}: ${/.{0,60}(undefined|NaN|null|\$\{).{0,60}/.exec(text)?.[0]}`);
    }
  }
  for (const k of KINDS) for (const t of k.todos) assert.ok(typeof t !== "string" || t in TODOS, `${k.id}: ${t}`);
});

test("the box reads plain words", () => {
  const one = (s: string) => { const x = readBox(s, ON, ["Luis Ortega"]); return { kind: x.items.map((i) => i.kind).join(), f: x.items[0]!.fields, date: x.date }; };
  const cfo = one("Appoint Jane Doe as CFO starting January 5");
  assert.equal(cfo.kind, "officer");
  assert.equal(cfo.f.who, "Jane Doe");
  assert.match(cfo.f.title!, /Chief Financial Officer|CFO/);
  assert.equal(cfo.date, "2027-01-05");
  const bank = one("Open a checking account at First Basin Bank and add Luis Ortega as a signer");
  assert.equal(bank.kind, "bank");
  assert.equal(bank.f.bank, "First Basin Bank");
  assert.equal(bank.f.signers, "Luis Ortega");
  const move = one("Move our office to 200 Main St, Tulsa, OK 74103");
  assert.deepEqual([move.kind, move.f.street, move.f.city, move.f.st, move.f.zip], ["office", "200 Main St", "Tulsa", "OK", "74103"]);
  const name = one("Change the company name to Red Mesa Resources, Inc.");
  assert.equal(name.kind, "name");
  assert.equal(name.f.name, "Red Mesa Resources, Inc.");
  assert.match(one("Borrow $2.5 million from Plains Capital Bank").f.amount!, /^2500000$/);
  assert.equal(one("Declare a dividend of $0.05 a share payable January 31").kind, "dividend");
  // Anything it does not know is written in the person's own words.
  assert.equal(one("Paint the pumpjacks blue").kind, "custom");
});

test("a board acts when every director has signed, and then it files itself and lists what is next", () => {
  let r = made(demo, "Appoint Jane Doe as CFO starting January 5");
  assert.equal(r.by, "board");
  assert.equal(sendFault(demo, r), null);
  r = seal(demo, r);
  assert.equal(r.hash.length, 64);
  const [first, ...rest] = r.signers;
  let x = settle(demo, sign(r, first!.id, byHand("2026-12-23T15:00:00.000Z", first!.name)), ON);
  assert.equal(x.status, "signing");
  for (const s of rest) x = settle(demo, sign(x, s.id, byHand("2026-12-24T15:00:00.000Z", s.name)), ON);
  assert.equal(x.status, "adopted");
  assert.equal(x.adopted, "2026-12-24");
  let b = file(swap(demo, x), x, { id: "f1", file: "a.pdf", size: 1, at: "2026-12-24" } as never);
  b = file(b, b.resolutions!.at(-1)!, { id: "f2", file: "a.pdf", size: 1, at: "2026-12-24" } as never);
  const docs = b.docs!.filter((d) => d.id === `d-${x.id}`);
  assert.equal(docs.length, 1);
  assert.equal(docs[0]!.date, "2026-12-24");
  assert.ok(openTodos(b).some((t) => t.r.id === x.id));
  const did = enact(b, x);
  assert.equal(did.book.officers!.at(-1)!.name, "Jane Doe");
  assert.equal(did.book.officers!.at(-1)!.from, "2027-01-05");
  assert.deepEqual(enact(did.book, x).did, []);
});

test("a new name changes the record and keeps the old name for the letters that follow", () => {
  const r = settle(demo, all(seal(demo, made(demo, "Change the company name to Red Mesa Resources, Inc."))), ON);
  assert.equal(r.status, "adopted");
  const { book } = enact(swap(demo, r), r);
  assert.equal(book.company.name, "Red Mesa Resources, Inc.");
  assert.equal(book.resolutions!.find((x) => x.id === r.id)!.items[0]!.fields.old, demo.company.name);
  // What was signed does not change with it.
  assert.equal(document(book, r), r.text);
});

test("owners act by their share of the votes, as their state asks", () => {
  const items = [{ kind: "custom", fields: { title: "A test", text: "The company does a thing" } }];
  const owned = (b: Ledgerbook, need: number) => {
    const d = { ...draft(b, items, { on: ON, by: "Dana" }), by: "holders" as const, need };
    const v = voters(b, ON);
    const total = v.reduce((a, x) => a + x.votes, 0);
    d.signers = v.map((x) => ({ id: x.holder.id, name: x.holder.name, email: "", as: "holder", title: "", votes: x.votes, sent: "", opened: "" }));
    let r = seal(b, d);
    let sum = 0;
    for (const x of v) {
      const passed = tally(b, r).passed;
      assert.equal(passed, need === 50 ? sum / total > 0.5 : sum >= total, `${need}: ${sum} of ${total}`);
      r = sign(r, x.holder.id, byHand("2026-12-23T15:00:00.000Z", x.holder.name));
      sum += x.votes;
    }
    assert.ok(tally(b, r).passed);
  };
  owned(demo, 50);
  owned(demo, 100);
});

test("a signature from a link counts only for the words it was given for, and only once", () => {
  const r = seal(demo, made(demo, "Appoint Jane Doe as CFO starting January 5"));
  const b = swap(demo, r);
  const s = r.signers[0]!;
  const e = { id: "e1", paper: r.id, signer: s.id, at: Date.parse("2026-12-23T18:00:00Z") / 1000, do: "sign" as const, name: s.name, mark: [], hash: r.hash };
  const of = (x: Ledgerbook) => x.resolutions!.find((q) => q.id === r.id)!.signers[0]!;
  assert.equal(of(takeSign(b, { ...e, hash: "0".repeat(64) })).signed, undefined);
  const good = takeSign(b, e);
  assert.equal(of(good).signed!.how, "link");
  assert.equal(takeSign(good, e), good);
  assert.equal(takeSign(b, { ...e, paper: "gone" }), b);
  // Called back to change: a late signature on the old words lands nowhere.
  const again = reopen(r);
  assert.notEqual(again.id, r.id);
  assert.ok(again.signers.every((x) => !x.signed));
  assert.equal(of(takeSign(b, { id: "e2", paper: r.id, signer: s.id, at: e.at, do: "decline", why: "Not yet" })).declined!.why, "Not yet");
});

test("nothing with a blank goes out", () => {
  const k = kindOf("officer");
  const r = draft(demo, [{ kind: k.id, fields: fieldsFrom(k, "", ON) }], { on: ON, by: "Dana" });
  assert.match(sendFault(demo, r)!, /^Fill in first/);
});

test("signed copies come out as a PDF and a Word file", () => {
  const r = settle(demo, all(seal(demo, made(demo, "Borrow $2.5 million from Plains Capital Bank"))), ON);
  const pdf = Buffer.from(resolutionPdf(demo, r) as never).toString("latin1");
  assert.ok(pdf.startsWith("%PDF-") && pdf.trimEnd().endsWith("%%EOF"));
  const docx = Buffer.from(resolutionDocx(demo, r) as never);
  assert.equal(docx.subarray(0, 2).toString(), "PK");
});

test("the yearly list has this state's dates", () => {
  assert.equal(yearly(demo, 2027).find((y) => y.id === "report")!.due, "2027-03-01");
  assert.equal(yearly(as("Limited liability company", "DE"), 2027).find((y) => y.id === "report")!.due, "2027-06-01");
  assert.equal(yearly(as("Corporation", "TX"), 2027).find((y) => y.id === "report")!.due, "2027-05-15");
  for (const y of yearly(demo, 2027)) assert.ok((!y.kind || kindOf(y.kind).id === y.kind) && (!y.paper || PAPERS.some((p) => p.id === y.paper)), y.id);
});

test("filed records download as a list and as one zip, and a file that cannot be fetched is named", async () => {
  const v = (id: string, file: string) => ({ id, file, type: "application/pdf", size: 3, at: "2026-12-23T00:00:00Z", by: "Dana" });
  const folder = filingFolders()[1]!;
  const own = demo.docs!.filter((d) => demo.resolutions!.some((r) => r.docId === d.id));
  const docs = [...own, newDoc('Lease: "Harris" A/B', folder, v("a", "x.PDF"), { date: "2020-01-02" }), newDoc("lease: harris a/b", folder, v("b", "y.pdf"), { date: "2020-01-02" }), newDoc('Lease: "Harris" A/B', folder, v("c", "z.pdf"), { date: "2020-01-02" })];
  const paths = [...pathsFor(docs).values()];
  assert.equal(new Set(paths.map((p) => p.toLowerCase())).size, docs.length);
  for (const p of paths) assert.match(p, /^[^\\:*?"<>|/]+\/[^\\:*?"<>|/]+\.pdf$/);
  const t = filedTable(demo, docs, ON);
  assert.equal(t.rows.length, docs.length);
  assert.equal(t.rows[0]![1], "2026-001");
  assert.match(String(t.rows[0]![4]), /Luis Ortega/);
  const { data, missing } = await filedZip(demo, docs, ON, async (id) => { if (id === "b") throw new Error("gone"); return new TextEncoder().encode(id); });
  assert.deepEqual(missing.map((d) => d.versions[0]!.id), ["b"]);
  const files = unzip(data!);
  assert.equal(files.size, docs.length);
  assert.ok(files.has("Filed records.xlsx"));
  assert.equal(new TextDecoder().decode(files.get(paths[1]!)!), "a");
  assert.equal((await filedZip(demo, docs, ON, async () => { throw new Error("gone"); })).data, null);
});
