import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { closeNotice, daysTo, download, forgetLicence, gateNow, inModule, mayExport, modulesNow, noteLicence } from "./exportgate.ts";

const yes = { entitled: true, reason: null, licence: null, access: { state: "open" as const, until: null } };
const over = (state: "grace" | "locked", until: string | null = null) => ({
  entitled: false,
  reason: { code: "licence_expired", message: "It is over." },
  licence: null,
  access: { state, until },
});

test("an ended licence stops files, says so at sign-in and when stopped, until it is renewed", () => {
  forgetLicence();
  noteLicence(over("grace", "2027-01-19"));
  assert.equal(gateNow().notice, "sign-in");
  assert.equal(gateNow().until, "2027-01-19");
  closeNotice();
  noteLicence(over("grace", "2027-01-19"));
  assert.equal(gateNow().notice, null, "a later answer does not bring the notice back");
  // Would throw here (no document) if it tried to make the file.
  assert.equal(download("a.csv", "x", "text/csv"), false);
  assert.equal(gateNow().notice, "stopped");
  closeNotice();
  assert.equal(mayExport(), false, "closing the notice does not open exports");
  noteLicence(yes);
  assert.equal(gateNow().state, "open");
  assert.equal(mayExport(), true);
});

test("signing in again shows the notice again", () => {
  noteLicence(over("grace", "2027-01-19"));
  closeNotice();
  forgetLicence();
  assert.equal(mayExport(), true);
  noteLicence(over("grace", "2027-01-19"));
  assert.equal(gateNow().notice, "sign-in");
  forgetLicence();
});

test("a locked account has no notice, just the lock; a running trial shows its last day", () => {
  noteLicence(over("locked"));
  assert.deepEqual([gateNow().state, gateNow().notice], ["locked", null]);
  const plan = { id: "trial", name: "Free trial", price_cents: 0, term: "one_time", seats: "per_company", starter_credit_micros: 0 } as const;
  noteLicence({ ...yes, licence: { plan, status: "active", starts: "2026-12-22", paid_through: "2027-01-05", seats: 1 } });
  assert.deepEqual([gateNow().state, gateNow().trialEnds], ["open", "2027-01-05"]);
  forgetLicence();
});

test("each module lets files out on its own licence", () => {
  const mod = (id: "reserves" | "payzone" | "corestake", state: "open" | "grace" | "locked") => ({
    id,
    state,
    until: state === "grace" ? "2027-01-19" : null,
    entitled: state === "open",
    reason: state === "open" ? null : { code: "licence_expired", message: "It is over." },
    licence: null,
  });
  const some = { ...yes, modules: [mod("reserves", "grace"), mod("payzone", "locked"), mod("corestake", "open")] };
  forgetLicence();
  inModule(null);
  noteLicence(some);
  assert.deepEqual(modulesNow(), ["reserves", "corestake"]);
  assert.deepEqual([gateNow().state, gateNow().notice, gateNow().module], ["open", "sign-in", "reserves"], "told at sign-in, wherever they land");
  closeNotice();
  inModule("corestake");
  assert.equal(mayExport(), true, "the module still paid for carries on");
  inModule("reserves");
  assert.equal(gateNow().state, "grace");
  assert.equal(gateNow().notice, null);
  assert.equal(mayExport(), false);
  assert.equal(gateNow().notice, "stopped");
  inModule("payzone");
  assert.deepEqual([gateNow().state, gateNow().notice], ["shut", null], "one module locked does not lock the account");

  // Invited to a company's desk: Corestake opens without a licence of their own.
  const guest = { ...some, desks: true, modules: [mod("reserves", "locked"), mod("payzone", "locked"), mod("corestake", "locked")], access: { state: "locked" as const, until: null } };
  noteLicence(guest);
  assert.deepEqual(modulesNow(), ["corestake"]);
  inModule("corestake");
  assert.equal(gateNow().state, "open");
  noteLicence({ ...guest, desks: false });
  assert.equal(gateNow().state, "locked");
  forgetLicence();
  inModule("reserves");
});

test("days left count whole days, by the server's clock", () => {
  const now = Date.parse("2026-12-22T23:30:00Z");
  assert.equal(daysTo("2027-01-05", now), 14);
  assert.equal(daysTo("2026-12-22", now), 0);
  assert.equal(daysTo("2026-12-01", now), 0);
});

test("nothing in the app saves a file, prints or copies a picture without asking the gate", () => {
  const src = new URL("./", import.meta.url);
  // graphexport draws and prints pictures itself; it asks mayExport first (checked below).
  const own = new Set(["exportgate.ts", "graphexport.tsx"]);
  const files = (readdirSync(src, { recursive: true }) as string[])
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts") && !own.has(f));
  for (const f of files)
    assert.doesNotMatch(readFileSync(new URL(f, src), "utf8"), /createObjectURL|\.print\(|\.download\s*=|ClipboardItem/, f);
  assert.match(readFileSync(new URL("graphexport.tsx", src), "utf8"), /const act = async [^\n]*\n\s*if \(!mayExport\(\)\) return;/);
});
