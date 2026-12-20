import assert from "node:assert/strict";
import { test } from "node:test";
import { claim, type Remote, SaveConflict, type SavedProject, syncAll, syncUp, unsaved } from "./cloudsync.ts";
import { createProject, deleteProject, type KV, loadIndex, readBook, renameProject, writeBook } from "./projects.ts";
import { demoBook, emptyBook } from "./workbench.ts";

const store = (): KV & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};

/** The server, as myprojects.rs behaves: versions, conflicts, soft deletes. */
function server() {
  const saved = new Map<string, { p: SavedProject; book: string }>();
  let clock = 1_000;
  const remote: Remote = {
    list: async () => [...saved.values()].map((x) => ({ ...x.p })),
    download: async (id) => {
      const x = saved.get(id);
      if (!x || x.p.deleted) throw new Error("missing");
      return { project: { ...x.p }, book: x.book };
    },
    save: async (id, b) => {
      const now = saved.get(id);
      if ((now?.p.version ?? 0) !== b.baseVersion) throw new SaveConflict(now ? { ...now.p } : null);
      const p: SavedProject = { id, name: b.name, version: b.baseVersion + 1, bytes: b.book.length, wells: b.wells, savedAt: clock++, info: b.info };
      saved.set(id, { p, book: b.book });
      return { ...p };
    },
    remove: async (id, base) => {
      const now = saved.get(id);
      if (!now) return;
      if (now.p.version !== base) throw new SaveConflict({ ...now.p });
      now.p = { ...now.p, deleted: true, version: now.p.version + 1 };
    },
  };
  return { saved, remote };
}

test("projects already in the browser go up at the first sign-in, then every change follows", async () => {
  const kv = store();
  const first = loadIndex(kv).active;
  writeBook(kv, first, demoBook("2026-11"));
  createProject(kv, "Acquisition", emptyBook("2026-11"));
  claim(kv, "ann");
  const srv = server();
  const r = await syncAll(kv, srv.remote);
  assert.equal(r.sent, 2);
  assert.equal(srv.saved.size, 2);
  assert.deepEqual(unsaved(kv), []);
  // Nothing changed: nothing is sent.
  assert.equal((await syncUp(kv, srv.remote)).sent, 0);
  // A new well, then a rename: each goes up as the next version.
  const b = readBook(kv, first)!;
  writeBook(kv, first, { ...b, cases: [...b.cases, { ...b.cases[0]!, id: "new-well" }] });
  assert.deepEqual(unsaved(kv), [first]);
  await syncUp(kv, srv.remote);
  assert.equal(srv.saved.get(first)!.p.version, 2);
  assert.ok(srv.saved.get(first)!.book.includes("new-well"));
  renameProject(kv, first, "Permian");
  await syncUp(kv, srv.remote);
  assert.equal(srv.saved.get(first)!.p.name, "Permian");
  assert.equal(srv.saved.get(first)!.p.version, 3);
});

test("a new computer gets every project from the account, and its empty starter project gives way", async () => {
  const srv = server();
  const a = store();
  writeBook(a, loadIndex(a).active, demoBook("2026-11"));
  claim(a, "ann");
  await syncAll(a, srv.remote);

  const b = store();
  loadIndex(b); // the app makes an empty "My project" on first use
  claim(b, "ann");
  await syncAll(b, srv.remote);
  const ix = loadIndex(b);
  assert.equal(ix.list.length, 1);
  assert.equal(ix.list[0]!.id, loadIndex(a).active);
  assert.equal(readBook(b, ix.active)!.cases.length, demoBook("2026-11").cases.length);
  assert.equal(srv.saved.size, 1, "the empty starter project was not sent up");
});

test("a change made on another computer comes down; a delete reaches every computer", async () => {
  const srv = server();
  const a = store();
  const id = loadIndex(a).active;
  writeBook(a, id, demoBook("2026-11"));
  claim(a, "ann");
  await syncAll(a, srv.remote);
  const b = store();
  claim(b, "ann");
  await syncAll(b, srv.remote);

  renameProject(b, id, "Renamed on B");
  await syncUp(b, srv.remote);
  const r = await syncAll(a, srv.remote);
  assert.deepEqual(r.replaced, [id]);
  assert.equal(loadIndex(a).list.find((p) => p.id === id)!.name, "Renamed on B");

  const other = createProject(a, "Second").active;
  writeBook(a, other, emptyBook("2026-11"));
  await syncUp(a, srv.remote);
  await syncAll(b, srv.remote);
  assert.equal(loadIndex(b).list.length, 2);
  deleteProject(b, other);
  await syncUp(b, srv.remote);
  assert.equal(srv.saved.get(other)!.p.deleted, true);
  await syncAll(a, srv.remote);
  assert.deepEqual(
    loadIndex(a).list.map((p) => p.id),
    [id],
  );
});

test("when two computers change the same project, neither is lost: this computer's becomes a copy", async () => {
  const srv = server();
  const a = store();
  const id = loadIndex(a).active;
  writeBook(a, id, demoBook("2026-11"));
  claim(a, "ann");
  await syncAll(a, srv.remote);
  const b = store();
  claim(b, "ann");
  await syncAll(b, srv.remote);

  const book = readBook(a, id)!;
  writeBook(a, id, { ...book, cases: book.cases.slice(1) });
  await syncUp(a, srv.remote);
  writeBook(b, id, { ...book, cases: [...book.cases, { ...book.cases[0]!, id: "only-on-b" }] });
  const r = await syncUp(b, srv.remote);
  assert.deepEqual(r.replaced, [id]);
  assert.equal(r.copies.length, 1);
  const ix = loadIndex(b);
  assert.equal(readBook(b, id)!.cases.length, book.cases.length - 1, "A's save came down");
  const copy = ix.list.find((p) => p.id === r.copies[0])!;
  assert.match(copy.name, /this computer/);
  assert.ok(readBook(b, copy.id)!.cases.some((c) => c.id === "only-on-b"), "B's work is kept");
  assert.ok(srv.saved.get(copy.id), "and the copy is saved on the server too");
});

test("another person signing in on the same browser neither sees nor uploads the first person's projects", async () => {
  const srv = server();
  const kv = store();
  const id = loadIndex(kv).active;
  writeBook(kv, id, demoBook("2026-11"));
  claim(kv, "ann");
  await syncAll(kv, srv.remote);

  const bob = server();
  claim(kv, "bob");
  await syncAll(kv, bob.remote);
  assert.ok(!loadIndex(kv).list.some((p) => p.id === id));
  assert.ok(![...bob.saved.keys()].includes(id));

  claim(kv, "ann");
  assert.ok(loadIndex(kv).list.some((p) => p.id === id), "Ann's set comes back");
  assert.deepEqual(unsaved(kv), []);
});
