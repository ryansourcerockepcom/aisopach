import assert from "node:assert/strict";
import { test } from "node:test";
import { demoBook, emptyBook, evaluate, importText, routeFile } from "./workbench.ts";

test("the demo book evaluates every case and fills every class in PRMS", () => {
  const book = demoBook();
  const ev = evaluate(book);
  const errors = [...ev.runs.values()].filter((r) => r.error);
  assert.deepEqual(errors, []);
  const k = (key: string) => ev.dashboard.kpis.find((x) => x.key === key)?.value ?? 0;
  assert.ok(k("1p_boe") > 0);
  assert.ok(k("2p_boe") > k("1p_boe"));
  assert.ok(k("3p_boe") > k("2p_boe"));
  assert.ok(k("2c_boe") > 0);
  assert.ok(k("2c_risked_boe") < k("2c_boe"));
  assert.ok(k("2u_risked_boe") > 0);
  assert.ok(ev.dashboard.annual.length > 10);
});

test("SEC mode drops the late PUD and the resources, and flags nothing else on SEC prices", () => {
  const book = demoBook();
  book.settings = { ...book.settings, mode: "sec", secPrices: true };
  const ev = evaluate(book);
  assert.deepEqual(ev.dashboard.report.excluded.sort(), ["demo-11", "demo-12", "demo-13", "demo-8"]);
  assert.ok(!ev.dashboard.report.findings.some((f) => f.code === "sec_price_basis"));
});

test("a production CSV becomes cases, and a second file merges by API", () => {
  const csv = [
    "API Number,Well Name,Lease,Operator,Prod Month,Oil (bbl),Gas (mcf),WI,NRI",
    ...Array.from({ length: 12 }, (_, i) => `42-329-41234,HENSLEY 1H,HENSLEY,Demo,2025-${String(i + 1).padStart(2, "0")},${2000 - i * 90},${5000 - i * 200},0.5,0.4`),
  ].join("\n");
  const one = importText("prod.csv", csv, emptyBook("2026-11"));
  assert.equal(one.result.status, "added");
  assert.equal(one.result.added, 1);
  assert.equal(one.book.cases[0]?.history.length, 12);
  assert.equal(one.book.cases[0]?.wi, 0.5);
  const more = "API Number,Well Name,Lease,Operator,Prod Month,Oil (bbl),Gas (mcf)\n42-329-41234,HENSLEY 1H,HENSLEY,Demo,2026-01,900,2600";
  const two = importText("jan.csv", more, one.book);
  assert.equal(two.result.merged, 1);
  assert.equal(two.book.cases.length, 1);
  assert.equal(two.book.cases[0]?.history.length, 13);
  const ev = evaluate(two.book);
  assert.equal(ev.runs.get(two.book.cases[0]?.id ?? "")?.error, null);
});

test("unrecognised columns ask for mapping and files the browser cannot read go to the server", () => {
  const r = importText("odd.csv", "foo,bar\n1,2\n3,4", emptyBook("2026-11"));
  assert.notEqual(r.result.status, "added");
  const bytes = (s: string) => new TextEncoder().encode(s);
  assert.equal(routeFile("a.pdf", bytes("%PDF-1.7")), "server");
  assert.equal(routeFile("a.xlsx", bytes("PK\u0003\u0004")), "server");
  assert.equal(routeFile("a.csv", bytes("a,b\n1,2")), "text");
});
