import assert from "node:assert/strict";
import { test } from "node:test";
import { isJunk, merge, type RoomFile } from "./payzonefiles.ts";

const f = (path: string, size = 10): RoomFile => ({ file: { size, name: path.split("/").pop() } as File, path });

test("leftovers are not part of a data room", () => {
  for (const p of ["Room/.DS_Store", "Room/Thumbs.db", "Room/desktop.ini", "Room/~$Model.xlsx", "__MACOSX/Room/a.pdf", "Room/.git/config"])
    assert.equal(isJunk(p), true, p);
  for (const p of ["Room/Checks/2026-10.pdf", "Room/Valuation.xlsx", "Lot 169085/Division order.pdf"]) assert.equal(isJunk(p), false, p);
});

test("merging keeps every real file from every folder once", () => {
  const a = merge([], [f("Room/a.pdf"), f("Room/Sub/a.pdf"), f("Room/.DS_Store"), f("Room/empty.txt", 0)]);
  assert.deepEqual(a.map((x) => x.path), ["Room/a.pdf", "Room/Sub/a.pdf"]);
  const b = merge(a, [f("Room/a.pdf"), f("Room/Sub/Deeper/b.xlsx", 2048)]);
  assert.deepEqual(b.map((x) => x.path), ["Room/a.pdf", "Room/Sub/a.pdf", "Room/Sub/Deeper/b.xlsx"]);
});
