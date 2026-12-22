import assert from "node:assert/strict";
import { test } from "node:test";
import { demoBook } from "./demo.ts";
import { outstanding, replay, stock, verify } from "./ledger.ts";
import { audience, compose, EVERYONE, fill, TEMPLATES, unknownBlanks, values } from "./messages.ts";
import { newBook } from "./model.ts";
import { ocfFiles, planImport, readCsv, readDate, templateCsv } from "./files.ts";
import { md5 } from "./md5.ts";
import { boardPack, certificatePdf, lettersPdf, recordPackage, statementsPdf, tableCsv, tablesPdf } from "./output.ts";
import { REPORTS, runReport, totalRow } from "./reports.ts";

const ON = "2026-12-22";
const book = demoBook(ON);
const ask = { asOf: ON, from: "2021-01-01", year: 2026, projects: [{ id: "p1", name: "Field", pv1p: 1000, pv2p: 2000, at: ON }] };
const run = (id: string, a = ask) => runReport(REPORTS.find((r) => r.id === id)!, book, a);
const cell = (id: string, row: string, head: string) => {
  const t = run(id);
  return t.rows.find((r) => r[0] === row)![t.cols.findIndex((c) => c.head === head)];
};

test("the demo is a sound ledger", () => {
  assert.ok(verify(book.entries).ok);
  assert.deepEqual(replay(book).faults, []);
});

test("every report runs, fills every column, and works on an empty company", () => {
  assert.equal(new Set(REPORTS.map((r) => r.id)).size, REPORTS.length);
  const empty = newBook("Empty", "partnership", ON);
  for (const r of REPORTS) {
    const t = runReport(r, book, ask);
    for (const x of t.rows) {
      assert.equal(x.length, t.cols.length, r.id);
      for (const v of x) assert.ok(v == null || typeof v === "string" || Number.isFinite(v), `${r.id}: ${v}`);
    }
    assert.ok(t.rows.length, `${r.id} is empty in the demo`);
    runReport(r, empty, ask);
  }
});

test("ownership adds to 100% and the control book proves", () => {
  for (const id of ["cap", "holders"]) {
    const t = run(id);
    const i = t.cols.findIndex((c) => c.kind === "pct" && c.sum);
    assert.ok(Math.abs((totalRow(t)![i] as number) - 100) < 1e-4, id);
  }
  for (const r of run("control").rows) assert.equal(r[6], 0);
  assert.equal(cell("control", "Common", "Sum of positions"), 5_250_000);
});

test("reports read the past as it stood", () => {
  const t = runReport(REPORTS.find((r) => r.id === "cap")!, book, { ...ask, asOf: "2022-06-01" });
  assert.equal(t.rows.find((r) => r[0] === "Series B Preferred")![2], 0);
  assert.equal(t.rows.find((r) => r[0] === "Common")![2], 5_000_000);
});

test("stock compensation expense adds up to the fair value of the grants", () => {
  const t = run("expense");
  for (const r of t.rows) {
    const years = (r.slice(5) as number[]).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(years - (r[4] as number)) < 0.05, String(r[0]));
  }
  assert.equal(t.rows[0]![4], 100_800);
});

test("files come out whole", () => {
  const head = (b: Uint8Array) => String.fromCharCode(...b.slice(0, 5));
  assert.equal(head(tablesPdf(book, REPORTS.map((r) => runReport(r, book, ask)), ON)), "%PDF-");
  assert.equal(head(boardPack(book, ask)), "%PDF-");
  assert.equal(head(recordPackage(book, ask)).slice(0, 2), "PK");
  assert.equal(head(statementsPdf(book, book.holders.map((h) => h.id), ON)), "%PDF-");
  assert.equal(head(certificatePdf(book, stock(replay(book))[0]!.id, ON)!), "%PDF-");
  const csv = tableCsv({ title: "T", sub: "S", cols: [{ head: "A", kind: "text" }], rows: [["=1+1"]], notes: [] });
  assert.match(csv, /'=1\+1/);
  assert.match(csv, /information and analysis only/i);
});

test("templates leave no blank unfilled for the people they go to", () => {
  const meeting = book.meetings[0]!;
  const distribution = book.distributions[1]!;
  for (const t of TEMPLATES) {
    const c = { on: ON, ...(t.needs === "meeting" ? { meeting } : {}), ...(t.needs === "distribution" ? { distribution } : {}) };
    const to = audience(book, { ...EVERYONE, ...t.audience }, c);
    assert.ok(to.length, t.id);
    for (const h of to) {
      const v = values(book, h, c);
      assert.deepEqual(unknownBlanks(t.subject + t.body, v), [], t.id);
      assert.doesNotMatch(fill(t.body, v), /\{\{|undefined|NaN/);
    }
  }
  const pay = values(book, book.holders.find((h) => h.name === "Ingrid Berg")!, { on: ON, distribution });
  assert.deepEqual([pay.gross, pay.withheld, pay.net], ["$2,750.00", "$825.00", "$1,925.00"]);
});

test("audiences: who has not voted, who has no tax form, letters for those without consent", () => {
  const meeting = book.meetings[0]!;
  const names = (f: "voters" | "notvoted" | "notax" | "inactive") => audience(book, { ...EVERYONE, filter: f }, { on: ON, meeting }).map((h) => h.name);
  assert.equal(names("voters").length - names("notvoted").length, 3);
  assert.deepEqual(names("notax"), ["Alma Ruiz", "Theodore Voss"]);
  assert.deepEqual(names("inactive"), ["Theodore Voss"]);
  const m = compose(book, { subject: "Hi", body: "x", template: "blank", ack: false, statement: true }, EVERYONE, { on: ON }, `${ON}T00:00:00Z`);
  const by = (ch: string) => m.deliveries.filter((d) => d.channel === ch).length;
  assert.equal(by("letter"), 2);
  assert.equal(by("letter") + by("email"), new Set(outstanding(replay(book)).map((s) => s.holderId)).size);
  assert.ok(lettersPdf(book, m, m.deliveries.map((d) => d.holderId), { on: ON }).length > 5000);
});

test("a spreadsheet of positions comes in", () => {
  const p = planImport(newBook("New", "corporation", ON), readCsv(templateCsv()), "me", ON);
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.newClasses, ["Common", "Series A Preferred"]);
  const st = replay(p.book!);
  assert.deepEqual([...st.secs.values()].map((s) => [s.no, s.qty]), [["CS-1", 1_000_000], ["PA-1", 250_000], ["OPT-1", 50_000]]);
  // A second go is refused, because those certificates now exist.
  assert.match(planImport(p.book!, readCsv(templateCsv()), "me", ON).problems[0]!, /CS-1 is already/);
  const odd = planImport(newBook("New", "partnership", ON), readCsv("My cap table\n\nMember,Units,Date issued\nAda LLC,\"1,000.5\",3/1/2024\nBo,abc,3/1/2024\nTotal,1000.5,"), "me", ON);
  assert.equal(odd.problems.length, 1);
  assert.match(odd.problems[0]!, /Row 5, Bo: the quantity "abc"/);
  assert.deepEqual([readDate("45306"), readDate("1/5/24"), readDate("Jan 5, 2024"), readDate("13/45/2024")], ["2024-01-15", "2024-01-05", "2024-01-05", ""]);
});

test("md5 known answers", () => {
  assert.equal(md5(""), "d41d8cd98f00b204e9800998ecf8427e");
  assert.equal(md5("12345678901234567890123456789012345678901234567890123456789012345678901234567890"), "57edf4a22be3c955ac49da2e2107b67a");
});

test("the open format names every share transaction once", () => {
  const files = new Map(ocfFiles(book, ON));
  const tx = (JSON.parse(files.get("Transactions.ocf.json")!) as { items: { object_type: string }[] }).items;
  assert.equal(tx.filter((x) => x.object_type === "TX_STOCK_ISSUANCE").length, book.entries.filter((e) => e.type === "issue").length);
  assert.match(files.get("Manifest.ocf.json")!, /Open Cap Table Coalition/);
});
