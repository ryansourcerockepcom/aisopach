// How a project is organised, as in PHDWin: a project holds fields, leases and wells. A lease may sit in a field;
// a well may be on a lease, in a field, or both. A well's field is its lease's field when the lease has one,
// otherwise the field set on the well itself.
//
// Wells carry the names (`lease`, `field`) as well as the links (`leaseId`, `fieldId`), so grouping, reports,
// search and imports that only know names keep working. syncOrg keeps the two in step: a name typed on a well
// (or brought in by an import) links to the field or lease of that name, making one if there is none.
import type { Book, Field, Lease, WellCase } from "./workbench.ts";

let seq = 0;
const orgId = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;
const norm = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();

const findByName = <T extends { name: string }>(xs: T[], name: string): T | undefined => {
  const n = norm(name);
  return n ? xs.find((x) => norm(x.name) === n) : undefined;
};

/** Links every well to its field and lease by name, making any that are missing. Returns the same book if nothing changed. */
export function syncOrg(book: Book): Book {
  const fields = [...(book.fields ?? [])];
  const leases = [...(book.leases ?? [])];
  let made = false;
  const fieldNamed = (name: string): Field | null => {
    if (!norm(name)) return null;
    let f = findByName(fields, name);
    if (!f) {
      f = { id: orgId("f"), name: name.trim(), auto: true };
      fields.push(f);
      made = true;
    }
    return f;
  };
  const leaseNamed = (name: string): Lease | null => {
    if (!norm(name)) return null;
    let l = findByName(leases, name);
    if (!l) {
      l = { id: orgId("l"), name: name.trim(), auto: true };
      leases.push(l);
      made = true;
    }
    return l;
  };
  let changed = false;
  const cases = book.cases.map((c) => {
    const lease = leaseNamed(c.lease ?? "");
    const leaseField = lease?.fieldId ? (fields.find((f) => f.id === lease.fieldId) ?? null) : null;
    const field = leaseField ?? fieldNamed(c.field ?? "");
    const next = {
      lease: lease?.name ?? (c.lease ?? ""),
      leaseId: lease?.id ?? null,
      field: field?.name ?? "",
      fieldId: field?.id ?? null,
    };
    if (c.lease === next.lease && (c.leaseId ?? null) === next.leaseId && (c.field ?? "") === next.field && (c.fieldId ?? null) === next.fieldId)
      return c;
    changed = true;
    return { ...c, ...next };
  });
  // A field or lease made only because a name was typed on a well goes again once no well uses it (so typing
  // "Tatum" letter by letter leaves one lease, not five).
  const usedL = new Set(cases.map((c) => c.leaseId));
  const keptLeases = leases.filter((l) => !l.auto || usedL.has(l.id));
  const usedF = new Set([...cases.map((c) => c.fieldId), ...keptLeases.map((l) => l.fieldId)]);
  const keptFields = fields.filter((f) => !f.auto || usedF.has(f.id));
  const dropped = keptLeases.length !== leases.length || keptFields.length !== fields.length;
  if (!changed && !made && !dropped && book.fields && book.leases) return book;
  return { ...book, cases, fields: keptFields, leases: keptLeases };
}

export const fieldOf = (book: Book, c: WellCase): Field | null => (book.fields ?? []).find((f) => f.id === c.fieldId) ?? null;
export const leaseOf = (book: Book, c: WellCase): Lease | null => (book.leases ?? []).find((l) => l.id === c.leaseId) ?? null;

/** Refused when another field or lease already has the name. */
export class NameTaken extends Error {}

export function addField(book: Book, name: string, extra: Partial<Field> = {}): Book {
  if (!norm(name)) throw new NameTaken("Give the field a name.");
  if (findByName(book.fields ?? [], name)) throw new NameTaken(`There is already a field called ${name.trim()}.`);
  return { ...book, fields: [...(book.fields ?? []), { ...extra, id: orgId("f"), name: name.trim() }] };
}

export function addLease(book: Book, name: string, fieldId: string | null = null, extra: Partial<Lease> = {}): Book {
  if (!norm(name)) throw new NameTaken("Give the lease a name.");
  if (findByName(book.leases ?? [], name)) throw new NameTaken(`There is already a lease called ${name.trim()}.`);
  return { ...book, leases: [...(book.leases ?? []), { ...extra, id: orgId("l"), name: name.trim(), fieldId }] };
}

/** Edits a field; a new name follows through to its wells. */
export function editField(book: Book, id: string, patch: Partial<Omit<Field, "id">>): Book {
  const old = (book.fields ?? []).find((f) => f.id === id);
  if (!old) return book;
  const name = patch.name != null ? patch.name.trim() : old.name;
  if (!name) throw new NameTaken("A field needs a name.");
  const other = findByName((book.fields ?? []).filter((f) => f.id !== id), name);
  if (other) throw new NameTaken(`There is already a field called ${name}.`);
  return syncOrg({
    ...book,
    fields: (book.fields ?? []).map((f) => (f.id === id ? { ...f, ...patch, name, auto: false } : f)),
    cases: book.cases.map((c) => (c.fieldId === id ? { ...c, field: name } : c)),
  });
}

/** Edits a lease; a new name follows through to its wells, a new field to the wells on it. */
export function editLease(book: Book, id: string, patch: Partial<Omit<Lease, "id">>): Book {
  const old = (book.leases ?? []).find((l) => l.id === id);
  if (!old) return book;
  const name = patch.name != null ? patch.name.trim() : old.name;
  if (!name) throw new NameTaken("A lease needs a name.");
  const other = findByName((book.leases ?? []).filter((l) => l.id !== id), name);
  if (other) throw new NameTaken(`There is already a lease called ${name}.`);
  const fieldChanged = patch.fieldId !== undefined && (patch.fieldId ?? null) !== (old.fieldId ?? null);
  return syncOrg({
    ...book,
    leases: (book.leases ?? []).map((l) => (l.id === id ? { ...l, ...patch, name, auto: false } : l)),
    // A lease moved out of a field takes its wells out too, unless they are set to a field of their own.
    cases: book.cases.map((c) => (c.leaseId === id ? { ...c, lease: name, ...(fieldChanged ? { field: "" } : {}) } : c)),
  });
}

/** Deletes a field. Its leases and wells stay, outside any field. */
export function deleteField(book: Book, id: string): Book {
  return syncOrg({
    ...book,
    fields: (book.fields ?? []).filter((f) => f.id !== id),
    leases: (book.leases ?? []).map((l) => (l.fieldId === id ? { ...l, fieldId: null } : l)),
    cases: book.cases.map((c) => (c.fieldId === id ? { ...c, field: "", fieldId: null } : c)),
  });
}

/** Deletes a lease. Its wells stay, still in the lease's field. */
export function deleteLease(book: Book, id: string): Book {
  return syncOrg({
    ...book,
    leases: (book.leases ?? []).filter((l) => l.id !== id),
    cases: book.cases.map((c) => (c.leaseId === id ? { ...c, lease: "", leaseId: null } : c)),
  });
}

/**
 * Puts wells on a lease and/or in a field, by id. `undefined` leaves that link as it is; `null` takes the wells off.
 * A field picked for a well on a lease that already has a field does not override the lease's field.
 */
export function assignWells(book: Book, ids: string[], to: { fieldId?: string | null; leaseId?: string | null }): Book {
  const pick = new Set(ids);
  const field = to.fieldId ? (book.fields ?? []).find((f) => f.id === to.fieldId) : null;
  const lease = to.leaseId ? (book.leases ?? []).find((l) => l.id === to.leaseId) : null;
  return syncOrg({
    ...book,
    cases: book.cases.map((c) => {
      if (!pick.has(c.id)) return c;
      let n = c;
      if (to.leaseId !== undefined) n = { ...n, lease: lease?.name ?? "", leaseId: lease?.id ?? null };
      if (to.fieldId !== undefined) n = { ...n, field: field?.name ?? "", fieldId: field?.id ?? null };
      return n;
    }),
  });
}

/** Does a field's own lease set a well's field (so the well's own field choice is not used)? */
export function fieldFromLease(book: Book, c: WellCase): boolean {
  return !!leaseOf(book, c)?.fieldId;
}

// ---------- the tree: project › field › lease › well ----------

export interface OrgNode {
  kind: "field" | "lease";
  /** Null for "No field" or "Not on a lease". */
  id: string | null;
  name: string;
  wells: WellCase[];
  leases: OrgNode[];
}

/** Fields (and a "No field" group), each with its leases (and its wells not on a lease), each with its wells. */
export function orgTree(book: Book): OrgNode[] {
  const fields = book.fields ?? [];
  const leases = book.leases ?? [];
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const fieldNode = (fid: string | null, name: string): OrgNode => {
    const wells = book.cases.filter((c) => (c.fieldId ?? null) === fid);
    // The field's own leases (even with no wells yet), and any lease a well of this field is on.
    const ids = new Set([...leases.filter((l) => (l.fieldId ?? null) === fid).map((l) => l.id), ...wells.flatMap((c) => (c.leaseId ? [c.leaseId] : []))]);
    const leaseNodes: OrgNode[] = leases
      .filter((l) => ids.has(l.id))
      .sort(byName)
      .map((l) => ({ kind: "lease", id: l.id, name: l.name, wells: wells.filter((c) => c.leaseId === l.id).sort(byName), leases: [] }));
    const loose = wells.filter((c) => !c.leaseId).sort(byName);
    if (loose.length) leaseNodes.push({ kind: "lease", id: null, name: "Not on a lease", wells: loose, leases: [] });
    return { kind: "field", id: fid, name, wells, leases: leaseNodes };
  };
  const out = [...fields].sort(byName).map((f) => fieldNode(f.id, f.name));
  const none = fieldNode(null, "No field");
  if (none.leases.length) out.push(none);
  return out;
}

/**
 * Moves wells, as when they are dragged in the tree. Onto a lease: the wells go on it (and into its field, if it has
 * one). Into a field (or null, out of any field): a well keeps its lease only when that lease is in no field or
 * already in this one; otherwise it comes off the lease, since a lease's field would win.
 */
export function moveWells(book: Book, ids: string[], to: { leaseId: string } | { fieldId: string | null }): Book {
  if ("leaseId" in to) return assignWells(book, ids, { leaseId: to.leaseId });
  const pick = new Set(ids);
  const leases = book.leases ?? [];
  const field = to.fieldId ? (book.fields ?? []).find((f) => f.id === to.fieldId) : null;
  return syncOrg({
    ...book,
    cases: book.cases.map((c) => {
      if (!pick.has(c.id)) return c;
      const lease = leases.find((l) => l.id === c.leaseId);
      const keep = lease && (!lease.fieldId || lease.fieldId === to.fieldId);
      return { ...c, field: field?.name ?? "", fieldId: field?.id ?? null, ...(keep ? {} : { lease: "", leaseId: null }) };
    }),
  });
}
