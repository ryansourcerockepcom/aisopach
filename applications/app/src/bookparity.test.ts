// The Rust runner behind bots and the API must give the app's figures. Its fixtures are written from the app; when the
// app's economics change this fails until they are written again, and then the Rust test says whether Rust still agrees.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fixtures } from "./bookparity.ts";

/** Where two JSON values first differ, or null. Node versions differ in the last digit of a power, so numbers may
 *  differ by one part in a billion; everything else must be the same. */
function difference(a: unknown, b: unknown, at = ""): string | null {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b)) ? null : `${at}: ${a}, now ${b}`;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b ? null : `${at}: ${a}, now ${b}`;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  if (Array.isArray(a) !== Array.isArray(b)) return `${at}: a list became an object, or the reverse`;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (!(k in x) || !(k in y)) return `${at}/${k}: only in ${k in x ? "the file" : "the app"}`;
    const d = difference(x[k], y[k], `${at}/${k}`);
    if (d) return d;
  }
  return null;
}

test("the Rust runner is held to the figures the app gives now", () => {
  for (const [name, text] of Object.entries(fixtures())) {
    const disk = readFileSync(new URL(`../../../services/lambdas/book/fixtures/${name}`, import.meta.url), "utf8");
    const d = difference(JSON.parse(disk), JSON.parse(text));
    assert.equal(d, null, `${name} is out of date at ${d}. From services/lambdas run: node --experimental-strip-types book/fixtures/gen_parity.ts, then cargo test -p book.`);
  }
});

test("a figure that really moved is noticed", () => {
  assert.equal(difference({ a: [1, 100] }, { a: [1, 100 + 1e-9] }), null);
  assert.match(difference({ a: [1, 100] }, { a: [1, 100.001] }) ?? "", /a\/1: 100/);
  assert.match(difference({ a: 1 }, { a: 1, b: 2 }) ?? "", /\/b/);
  assert.ok(difference({ a: "x" }, { a: null }));
});
