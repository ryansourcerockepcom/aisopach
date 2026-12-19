import assert from "node:assert/strict";
import { test } from "node:test";
const GLOSSARY: Record<string, string> = { NRI: "Net revenue interest: the share of revenue after royalties.", PV10: "Present value at 10%." };
import { FAQ, GUIDES, guideFor, searchHelp } from "./helpcontent.ts";

test("every guide has a purpose and steps, and keys are unique", () => {
  const keys = new Set<string>();
  for (const g of GUIDES) {
    assert.ok(g.what.length > 10, g.key);
    assert.ok(g.steps.length > 0, g.key);
    assert.ok(!keys.has(g.key), `duplicate ${g.key}`);
    keys.add(g.key);
  }
  assert.ok(FAQ.length > 0);
});

test("a screen with no guide falls back to Home", () => {
  assert.equal(guideFor("cases").title, "Wells");
  assert.equal(guideFor("nowhere").key, "dashboard");
});

test("help search needs every word, puts title matches first, and covers the glossary", () => {
  assert.deepEqual(searchHelp("  ", GLOSSARY), []);
  const backup = searchHelp("backup", GLOSSARY);
  assert.ok(backup.some((h) => h.kind === "faq"));
  const tc = searchHelp("type curve", GLOSSARY);
  assert.ok(tc.length > 0);
  assert.ok(tc[0]!.title.toLowerCase().includes("type curve"));
  assert.ok(searchHelp("NRI", GLOSSARY).some((h) => h.kind === "term" && h.title === "NRI"));
  assert.deepEqual(searchHelp("zzqx nothing", GLOSSARY), []);
});
