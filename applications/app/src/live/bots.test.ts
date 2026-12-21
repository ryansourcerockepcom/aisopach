import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { OAuthConnection } from "../../../../services/lambdas/shared-auth/ui/src/client.ts";
import { BOTS, allConnections, askedIn, botAddress, live } from "./bots.ts";

test("only a well-formed request opens the approval page", () => {
  const id = "a".repeat(43);
  assert.equal(askedIn(`?oauthRequest=${id}`), id);
  assert.equal(askedIn("?checkout=done"), null);
  assert.equal(askedIn("?oauthRequest=short"), null);
  assert.equal(askedIn(`?oauthRequest=${"a".repeat(42)}%2F`), null);
});

test("the list follows every page, newest first, and knows a lapsed one", async () => {
  const c = (id: string, createdAt: number): OAuthConnection => ({
    id, oauthClientId: "grok", clientName: "Grok", businessId: "AIsopachUsers", resource: "r", scopes: [], active: true, createdAt, expiresAt: 100,
  });
  const all = await allConnections(async (cursor) =>
    cursor === null ? { connections: [c("a", 1)], nextCursor: "n" } : { connections: [c("b", 2)], nextCursor: null },
  );
  assert.deepEqual(all.map((x) => x.id), ["b", "a"]);
  assert.equal(live(all[0]!, 99_000), true);
  assert.equal(live(all[0]!, 100_000), false);
  assert.equal(live({ ...all[0]!, active: false }, 0), false);
});

test("the bots the page explains are the bots the sign-in knows, at the same address", () => {
  const file = new URL("../../../../deploy/shared-auth/oauth.json", import.meta.url);
  const o = JSON.parse(readFileSync(file, "utf8")) as { clients: { id: string; resourceIds: string[] }[]; resources: { id: string }[] };
  assert.deepEqual(BOTS.map((b) => b.id).sort(), o.clients.map((c) => c.id).sort());
  assert.equal(o.resources[0]!.id, botAddress(""));
  for (const c of o.clients) assert.deepEqual(c.resourceIds, [botAddress("")]);
});
