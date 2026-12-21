// The Rust runner behind bots and the API must give the app's figures. Its fixtures are written from the app; when the
// app's economics change this fails until they are written again, and then the Rust test says whether Rust still agrees.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fixtures } from "./bookparity.ts";

test("the Rust runner is held to the figures the app gives now", () => {
  for (const [name, text] of Object.entries(fixtures())) {
    const disk = readFileSync(new URL(`../../../services/lambdas/book/fixtures/${name}`, import.meta.url), "utf8");
    assert.ok(disk === text, `${name} is out of date. From services/lambdas run: node --experimental-strip-types book/fixtures/gen_parity.ts, then cargo test -p book.`);
  }
});
