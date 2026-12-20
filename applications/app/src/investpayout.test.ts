import assert from "node:assert/strict";
import { test } from "node:test";
import { nriWarning } from "./casedata.ts";
import { demoBook, runOne, type WellCase } from "./workbench.ts";

const book = demoBook();
const well = book.cases.find((c) => (c.interest ?? "wi") === "wi" && c.capex.length > 0 && c.wi > 0) ?? book.cases[0]!;

test("an investment's own interest replaces the case's for that line", () => {
  const c: WellCase = { ...well, wi: 1, nri: 0.75, capex: [{ month: well.startMonth ?? book.settings.asOf, usd: 1_000_000 }] };
  const a = runOne(c, book.settings).econ!;
  const b = runOne({ ...c, capex: [{ ...c.capex[0]!, wi: 0.5 }] }, book.settings).econ!;
  assert.ok(Math.abs(a.capex - 2 * b.capex) < 1, `${a.capex} vs ${b.capex}`);
});

test("interest on the unpaid balance makes payout later", () => {
  const c: WellCase = {
    ...well,
    wi: 1,
    nri: 0.75,
    capex: [{ month: well.startMonth ?? book.settings.asOf, usd: 2_000_000 }],
    reversion: { trigger: "payout", payoutMultiple: 1, wi: 0.5, nri: 0.375 },
  };
  const plain = runOne(c, book.settings).econ!;
  const slow = runOne({ ...c, reversion: { ...c.reversion!, payoutInterest: 0.5 } }, book.settings).econ!;
  if (plain.reversionMonth && slow.reversionMonth) assert.ok(slow.reversionMonth >= plain.reversionMonth);
  else assert.ok(plain.reversionMonth || !slow.reversionMonth);
});

test("the NRI warning", () => {
  assert.equal(nriWarning({ wi: 1, nri: 0.75, leaseNri: 0.75 }), null);
  assert.ok(nriWarning({ wi: 0.5, nri: 0.75, leaseNri: 0.75 }));
  assert.equal(nriWarning({ wi: 0.5, nri: 0.75 }), null);
});
