// The twin of the tests at the bottom of services/lambdas/engine/src/classification.rs: same book, same figures.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type CaseClassMeta,
  type ClassificationReport,
  type ClassifyInput,
  type ClassifyOpts,
  classify,
  dashboard,
  type ReportingMode,
} from "./classification.ts";
import { type CaseEcon, classOf, type EconRow, normalizeCategory, resourceClass } from "./engine.ts";

function kase(id: string, category: string, boe: number, pv10: number, capexMonth?: string): CaseEcon {
  const row = (month: string, extra: Partial<EconRow>) => ({ month, netOil: 0, netGas: 0, netNgl: 0, netCf: 0, capex: 0, ...extra }) as EconRow;
  const rows = [row("2027-01", { netOil: boe, netCf: pv10 })];
  if (capexMonth) rows.unshift(row(capexMonth, { capex: 1e6 }));
  return {
    id,
    name: id,
    category,
    firstMonth: "2027-01",
    net: { oil: boe, gas: 0, ngl: 0, boe },
    netCf: pv10,
    pv: { "10": pv10 },
    rows,
  } as unknown as CaseEcon;
}
const opts = (mode: ReportingMode): ClassifyOpts => ({ mode, asOf: "2026-12", deckBasis: "sec_average", costsEscalated: false });
const line = (r: ClassificationReport, cls: string) => {
  const l = r.sections.flatMap((s) => s.lines).find((x) => x.class === cls);
  assert.ok(l, cls);
  return l;
};
const book = () => [
  kase("a", "PDP", 100, 1000),
  kase("b", "PUD", 50, 400, "2028-06"),
  kase("c", "PROB", 30, 200),
  kase("d", "POSS", 10, 50),
  kase("e", "C1", 80, 300),
  kase("f", "C2", 40, 100),
  kase("g", "U2", 500, 900),
];
const plain = (cs: CaseEcon[]): ClassifyInput[] => cs.map((c) => ({ case: c }));

test("PRMS classes are cumulative within each class and never cross", () => {
  const meta = (c: CaseEcon): CaseClassMeta =>
    c.category.startsWith("C") ? { chanceOfDevelopment: 0.5 } : c.category === "U2" ? { chanceOfDevelopment: 0.8, chanceOfDiscovery: 0.25 } : {};
  const r = classify(book().map((c) => ({ case: c, meta: meta(c) })), opts("prms"));
  assert.equal(line(r, "1P").netBoe, 150);
  assert.equal(line(r, "2P").netBoe, 180);
  assert.equal(line(r, "3P").netBoe, 190);
  assert.equal(line(r, "3P").pv10, 1650);
  assert.equal(line(r, "1C").netBoe, 80);
  assert.equal(line(r, "2C").netBoe, 120);
  assert.equal(line(r, "2C").riskedBoe, 60);
  assert.equal(line(r, "1U").netBoe, 0);
  assert.equal(line(r, "2U").netBoe, 500);
  assert.equal(line(r, "2U").riskedBoe, 100);
  assert.equal(line(r, "1P").riskedBoe, 150);
  assert.deepEqual(r.excluded, []);
  assert.equal(r.sections.length, 3);
  assert.deepEqual(r.byCategory.map((l) => l.category), ["PDP", "PUD", "PROB", "POSS", "C1", "C2", "U2"]);
});

test("SEC reports reserves only and marks probable and possible optional", () => {
  const r = classify(plain(book()), opts("sec"));
  assert.equal(r.sections.length, 1);
  assert.equal(line(r, "1P").disclosure, "required");
  assert.equal(line(r, "2P").disclosure, "optional");
  assert.equal(line(r, "1P").netBoe, 150);
  assert.deepEqual(r.excluded, ["e", "f", "g"]);
  assert.ok(r.findings.some((f) => f.code === "sec_pud_booking_assumed"));
});

test("SEC drops a PUD developed more than five years after booking", () => {
  const meta = { bookedMonth: "2026-12" };
  const ins = [
    { case: kase("late", "PUD", 50, 400, "2032-01"), meta },
    { case: kase("edge", "PUD", 20, 100, "2031-12"), meta },
  ];
  const r = classify(ins, opts("sec"));
  assert.deepEqual(r.excluded, ["late"]);
  assert.equal(line(r, "1P").netBoe, 20);
  assert.equal(line(classify(ins, opts("prms")), "1P").netBoe, 70);
});

test("SEC flags a forward deck and escalated costs", () => {
  const o: ClassifyOpts = { ...opts("sec"), deckBasis: "forecast", costsEscalated: true };
  const r = classify(plain(book()), o);
  assert.ok(r.findings.some((f) => f.code === "sec_price_basis"));
  assert.ok(r.findings.some((f) => f.code === "sec_cost_escalation"));
  const p = classify(plain(book()), { ...o, mode: "prms" });
  assert.ok(!p.findings.some((f) => f.code.startsWith("sec_")));
});

test("bad chances and unknown categories are refused", () => {
  assert.throws(() => classify([{ case: kase("x", "C1", 1, 1), meta: { chanceOfDevelopment: 1.5 } }], opts("prms")), { code: "chance_out_of_range" });
  assert.throws(() => classify(plain([kase("y", "Proved Undeveloped", 1, 1)]), opts("prms")), { code: "unknown_category" });
});

test("unrisked resources are flagged and count zero when risked", () => {
  const r = classify(plain([kase("x", "C2", 10, 5)]), opts("prms"));
  assert.equal(line(r, "2C").netBoe, 10);
  assert.equal(line(r, "2C").riskedBoe, 0);
  assert.ok(r.findings.some((f) => f.code === "prms_unrisked"));
});

test("the dashboard carries KPIs, years and top cases in the mode", () => {
  const d = dashboard(plain(book()), opts("prms"));
  const k = (key: string) => d.kpis.find((x) => x.key === key)?.value;
  assert.equal(k("1p_boe"), 150);
  assert.equal(k("2c_boe"), 120);
  assert.equal(k("cases"), 7);
  assert.equal(d.topCases[0]?.id, "a");
  assert.equal(d.annual.find((y) => y.year === "2027")?.boe.U2, 500);
  const s = dashboard(plain(book()), opts("sec"));
  assert.ok(s.kpis.every((x) => !x.key.startsWith("2c")));
  assert.equal(s.kpis.find((x) => x.key === "cases")?.value, 4);
});

test("vendor spellings of resource categories normalise", () => {
  assert.equal(normalizeCategory("2C"), "C2");
  assert.equal(normalizeCategory("Contingent High"), "C3");
  assert.equal(normalizeCategory("1U"), "U1");
  assert.equal(normalizeCategory("prospective best"), "U2");
  assert.equal(classOf("C3"), "3C");
  assert.equal(resourceClass("U1"), "prospective");
});
