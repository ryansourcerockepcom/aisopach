import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { closeNotice, download, forgetLicence, gateNow, mayExport, noteLicence } from "./exportgate.ts";

const no = (code: string) => ({ entitled: false, reason: { code, message: `because ${code}` } });

test("an ended licence stops exports and says why, until it is renewed", () => {
  for (const code of ["licence_expired", "licence_ended"]) {
    noteLicence(no(code));
    assert.equal(gateNow().asked, false, "no notice before the person tries");
    assert.equal(mayExport(), false);
    assert.deepEqual(gateNow(), { ended: `because ${code}`, asked: true });
    // Would throw here (no document) if it tried to make the file.
    assert.equal(download("a.csv", "x", "text/csv"), false);
    closeNotice();
    assert.equal(mayExport(), false, "closing the notice does not open exports");
    noteLicence({ entitled: true, reason: null });
    assert.deepEqual(gateNow(), { ended: null, asked: false }, "renewing closes the notice");
    assert.equal(mayExport(), true);
  }
});

test("only an ended licence stops exports", () => {
  for (const code of ["no_licence", "licence_not_started", "seats_exceeded"]) {
    noteLicence(no(code));
    assert.equal(mayExport(), true, code);
  }
});

test("signing out forgets the licence", () => {
  noteLicence(no("licence_expired"));
  forgetLicence();
  assert.equal(mayExport(), true);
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
