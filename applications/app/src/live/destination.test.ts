import assert from "node:assert/strict";
import { test } from "node:test";
import { pickDestination } from "./destination.ts";

test("a company set up for the person comes before the self sign-up company", () => {
  assert.equal(
    pickDestination(
      [{ clientId: "AIsopachUsers" }, { clientId: "Acme" }],
      "AIsopachUsers",
    ),
    "Acme",
  );
  assert.equal(
    pickDestination([{ clientId: "AIsopachUsers" }], "AIsopachUsers"),
    "AIsopachUsers",
  );
  assert.equal(pickDestination([], "AIsopachUsers"), undefined);
});
