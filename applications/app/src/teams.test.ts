// Release 8: the team client sends the book without its team link, and reads a 409 as someone else's save.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bookBytes, Conflict, linkOf, sharedId } from "./teamshare.ts";
import { demoBook } from "./workbench.ts";

test("the shared book leaves out this copy's link to the team", async () => {
  const b = { ...demoBook(), shared: { teamId: "t", teamName: "T", projectId: "p", version: 3, savedAt: 1, savedBy: "x" } };
  const back = JSON.parse(await bookBytes(b).text());
  assert.equal(back.shared, undefined);
  assert.equal(back.cases.length, b.cases.length);
});

test("ids are safe for the server, links carry who saved, conflicts say who", () => {
  assert.match(sharedId(), /^[a-z0-9]+$/);
  const p = { id: "p1", name: "N", version: 4, key: "k", bytes: 1, wells: 2, savedAt: 10, savedBy: "u2", savedByEmail: "bo@example.com" };
  assert.deepEqual(linkOf({ id: "t", name: "T" }, p), { teamId: "t", teamName: "T", projectId: "p1", version: 4, savedAt: 10, savedBy: "bo@example.com" });
  assert.match(new Conflict(p).message, /bo@example.com saved version 4/);
});
