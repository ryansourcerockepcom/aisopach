import assert from "node:assert/strict";
import { test } from "node:test";
import { addField, addLease, assignWells, deleteField, deleteLease, editField, editLease, NameTaken, orgTree, syncOrg } from "./org.ts";
import { attrOf } from "./operators.ts";
import { demoBook, withDefaults, type Book } from "./workbench.ts";
import { diffBooks } from "./audit.ts";

const demo = () => withDefaults(demoBook("2026-11"));

test("an older book's lease names become leases, each well linked", () => {
  const b = demo();
  const names = new Set(b.cases.map((c) => c.lease.trim().toLowerCase()).filter(Boolean));
  assert.equal(b.leases?.length, names.size);
  for (const c of b.cases) if (c.lease) assert.equal(b.leases?.find((l) => l.id === c.leaseId)?.name, c.lease);
  assert.equal(syncOrg(b), b, "a synced book is left as it is");
});

test("a lease in a field puts its wells in the field; grouping by field follows", () => {
  let b = addField(demo(), "Spraberry Trend");
  const f = b.fields!.find((x) => x.name === "Spraberry Trend")!;
  const lease = b.leases![0]!;
  b = editLease(b, lease.id, { fieldId: f.id });
  const on = b.cases.filter((c) => c.leaseId === lease.id);
  assert.ok(on.length);
  for (const c of on) {
    assert.equal(c.fieldId, f.id);
    assert.equal(attrOf(c, "field"), "Spraberry Trend");
  }
  // Renaming the field follows through to the wells.
  b = editField(b, f.id, { name: "Spraberry" });
  for (const c of b.cases.filter((c) => c.leaseId === lease.id)) assert.equal(c.field, "Spraberry");
  // The lease's field wins over a field set on the well.
  const w = on[0]!;
  b = syncOrg({ ...b, cases: b.cases.map((c) => (c.id === w.id ? { ...c, field: "Elsewhere" } : c)) });
  assert.equal(b.cases.find((c) => c.id === w.id)?.field, "Spraberry");
  // Taking the lease out of the field takes its wells out.
  b = editLease(b, lease.id, { fieldId: null });
  for (const c of b.cases.filter((c) => c.leaseId === lease.id)) assert.equal(c.fieldId, null);
});

test("wells go in a field and on a lease directly; deleting keeps the wells", () => {
  let b = addLease(addField(demo(), "North"), "New Unit");
  const f = b.fields!.find((x) => x.name === "North")!;
  const l = b.leases!.find((x) => x.name === "New Unit")!;
  const ids = b.cases.slice(0, 2).map((c) => c.id);
  b = assignWells(b, ids, { fieldId: f.id, leaseId: l.id });
  for (const id of ids) {
    const c = b.cases.find((x) => x.id === id)!;
    assert.equal(c.lease, "New Unit");
    assert.equal(c.fieldId, f.id);
  }
  const tree = orgTree(b);
  const north = tree.find((n) => n.name === "North")!;
  assert.deepEqual(north.leases.find((n) => n.name === "New Unit")?.wells.map((c) => c.id).sort(), [...ids].sort());
  b = deleteLease(b, l.id);
  assert.equal(b.cases.length, demo().cases.length);
  assert.ok(ids.every((id) => b.cases.find((c) => c.id === id)?.fieldId === f.id), "wells stay in the field");
  b = deleteField(b, f.id);
  assert.ok(ids.every((id) => !b.cases.find((c) => c.id === id)?.fieldId));
});

test("typing a lease name letter by letter leaves one lease, and names are unique", () => {
  let b: Book = demo();
  const id = b.cases[0]!.id;
  for (const t of ["Z", "Ze", "Zeb", "Zebra"]) b = syncOrg({ ...b, cases: b.cases.map((c) => (c.id === id ? { ...c, lease: t } : c)) });
  assert.deepEqual(b.leases!.filter((l) => l.name.startsWith("Z")).map((l) => l.name), ["Zebra"]);
  assert.throws(() => addLease(b, "zebra"), NameTaken);
  b = addField(b, "East");
  assert.throws(() => addField(b, " EAST "), NameTaken);
  // A field added by hand stays though no well is in it.
  assert.ok(syncOrg(b).fields!.some((f) => f.name === "East"));
});

test("the change history names fields and leases added", () => {
  const a = demo();
  const b = addField(a, "West");
  assert.ok(diffBooks(a, b).some((d) => d.what === "Field added" && d.to === "West"));
});

test("moving wells into a field takes them off a lease in another field", async () => {
  const { moveWells } = await import("./org.ts");
  const { demoBook, withDefaults } = await import("./workbench.ts");
  let b = withDefaults(demoBook("2026-11"));
  b = addField(b, "A");
  b = addField(b, "B");
  const A = b.fields!.find((f) => f.name === "A")!.id;
  const B = b.fields!.find((f) => f.name === "B")!.id;
  const lease = b.leases![0]!;
  b = editLease(b, lease.id, { fieldId: A });
  const w = b.cases.find((c) => c.leaseId === lease.id)!;
  assert.equal(w.fieldId, A);
  b = moveWells(b, [w.id], { fieldId: B });
  const moved = b.cases.find((c) => c.id === w.id)!;
  assert.equal(moved.fieldId, B);
  assert.equal(moved.leaseId, null);
  b = moveWells(b, [w.id], { leaseId: lease.id });
  assert.equal(b.cases.find((c) => c.id === w.id)!.fieldId, A, "onto a lease, into its field");
});
