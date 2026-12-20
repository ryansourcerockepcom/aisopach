import assert from "node:assert/strict";
import { test } from "node:test";
import { DISCLAIMER_BRIEF, DISCLAIMER_FULL, DISCLAIMER_SHORT, DISCLAIMER_TITLE, disclaimerHtml } from "./disclaimers.ts";
import { exportCsv, graphSvg, applyPreset, buildExport, defaultSpec } from "./exportsuite.ts";
import { DEFAULT_DISPLAY } from "./format.ts";
import { exportPdf } from "./pdfreport.ts";
import { tableCsv, oneLinePerWell } from "./reports.ts";
import { demoBook, evaluate } from "./workbench.ts";
import { workbookFiles, withDisclaimer, xlsx } from "./xlsx.ts";

const book = demoBook("2026-11");
const { runs } = evaluate(book);

test("the notice says third-party verification, information only, and no responsibility for bids", () => {
  for (const s of [DISCLAIMER_SHORT, DISCLAIMER_FULL]) {
    assert.match(s, /information and analysis purposes only/i);
    assert.match(s, /third parties/i);
    assert.match(s, /no responsibility/i);
  }
  assert.match(DISCLAIMER_FULL, /over-bidding or under-bidding/);
  assert.match(DISCLAIMER_BRIEF, /third parties/);
  assert.ok(disclaimerHtml().includes(DISCLAIMER_TITLE));
  assert.ok(!disclaimerHtml().includes('"as is"'), "quotes are escaped");
});

test("every Excel workbook carries the short notice on each sheet and a Disclaimer sheet", () => {
  const sheets = withDisclaimer([{ name: "A", header: ["x"], rows: [[1]] }]);
  assert.equal(sheets.length, 2);
  assert.equal(sheets[1]!.name, "Disclaimer");
  assert.ok(sheets[0]!.preamble!.includes(DISCLAIMER_SHORT));
  const files = workbookFiles(sheets);
  assert.ok(files.some(([n, s]) => n === "xl/workbook.xml" && s.includes('name="Disclaimer"')));
  const text = new TextDecoder().decode(xlsx([{ name: "A", header: ["x"], rows: [[1]] }]));
  assert.ok(text.includes("over-bidding or under-bidding"));
});

test("CSV, graph and PDF exports carry the notice", () => {
  assert.ok(tableCsv(oneLinePerWell(book, runs), DEFAULT_DISPLAY).includes("third parties"));
  const r = buildExport(book, runs, applyPreset(defaultSpec(), "combo"));
  assert.ok(exportCsv(r, DEFAULT_DISPLAY).includes("over-bidding"));
  assert.ok(graphSvg("Empty", []).includes("third parties"));
  const pdf = new TextDecoder("latin1").decode(exportPdf(r, DEFAULT_DISPLAY, { company: "", generated: "2026-12-20", units: "bbl" }));
  assert.ok(pdf.includes("Important notice"));
  assert.ok(pdf.includes("under-bidding"));
});
