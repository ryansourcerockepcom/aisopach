// Two people working on one company at the same time: puts this person's changes on top of what the other saved.
//
// `base` is the record both started from. Whatever only one of them changed is kept. Where both changed the same single
// value, this person's stands, and the activity record shows both. Ledger entries are written again on top of the
// other's, so the chain of seals stays whole; if one no longer works there, the merge gives up and the person decides.

import { failed, nextNo, post, type State, replay } from "./ledger.ts";
import type { Action, Entry, Ledgerbook, NewSec } from "./model.ts";

type Obj = Record<string, unknown>;
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const plain = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const keyOf = (v: unknown) => (plain(v) ? ((v.id ?? v.holderId) as string | undefined) : undefined);

export function merge3(base: unknown, mine: unknown, theirs: unknown): unknown {
  if (same(base, mine)) return theirs;
  if (same(base, theirs) || same(mine, theirs)) return mine;
  if (plain(mine) && plain(theirs)) {
    const b = plain(base) ? base : {};
    const out: Obj = {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const v = merge3(b[k], mine[k], theirs[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    const b = Array.isArray(base) ? base : [];
    const all = [...b, ...mine, ...theirs];
    if (all.length && all.every((x) => keyOf(x) !== undefined)) {
      const [B, M] = [b, mine].map((l) => new Map(l.map((x) => [keyOf(x)!, x])));
      const seen = new Set(theirs.map((x) => keyOf(x)!));
      return [
        // Gone from mine and untouched since: I took it out.
        ...theirs.flatMap((t) => {
          const k = keyOf(t)!;
          if (M!.has(k)) return [merge3(B!.get(k), M!.get(k), t)];
          return B!.has(k) && same(B!.get(k), t) ? [] : [t];
        }),
        // Not in theirs: new from me, or something they took out that I changed.
        ...mine.filter((m) => !seen.has(keyOf(m)!) && (!B!.has(keyOf(m)!) || !same(B!.get(keyOf(m)!), m))),
      ];
    }
    const was = new Set(b.map((x) => JSON.stringify(x)));
    const now = new Set(mine.map((x) => JSON.stringify(x)));
    const have = new Set(theirs.map((x) => JSON.stringify(x)));
    return [...theirs.filter((t) => now.has(JSON.stringify(t)) || !was.has(JSON.stringify(t))), ...mine.filter((m) => !was.has(JSON.stringify(m)) && !have.has(JSON.stringify(m)))];
  }
  return mine;
}

export function mergeBooks(base: Ledgerbook, mine: Ledgerbook, theirs: Ledgerbook): Ledgerbook | { why: string } {
  const { entries: b0, ...b } = base;
  const { entries: m0, ...m } = mine;
  const { entries: t0, ...t } = theirs;
  let out = { ...(merge3(b, m, t) as Omit<Ledgerbook, "entries">), entries: t0 } as Ledgerbook;
  const ids = new Map<string, string>();
  for (const e of m0.slice(b0.length)) {
    const { id, seq: _s, at, by, prev: _p, hash: _h, ...act } = e as Entry & Obj;
    const a = renumber(out, replay(out), { ...act, ...(act.type === "void" ? { entryId: ids.get(act.entryId as string) ?? act.entryId } : {}) } as unknown as Action & { date: string });
    const r = post(out, [a], by, at);
    if (failed(r)) return { why: r.why };
    ids.set(id, r.entries.at(-1)!.id);
    out = r;
  }
  if (ids.size) out = { ...out, requests: out.requests.map((r) => (r.entryId && ids.has(r.entryId) ? { ...r, entryId: ids.get(r.entryId)! } : r)) };
  // Two requests logged at once can have the same number: the later one moves on.
  const seen = new Set<number>();
  const service = out.service?.map((r) => {
    let no = r.no;
    if (seen.has(no)) no = Math.max(...out.service!.map((x) => x.no), ...seen) + 1;
    seen.add(no);
    return no === r.no ? r : { ...r, no };
  });
  return { ...out, ...(service ? { service } : {}), updated: new Date().toISOString() };
}
/** Gives a new certificate the next free number when the other person has used its number meanwhile. */
function renumber(book: Ledgerbook, st: State, a: Action & { date: string }): Action & { date: string } {
  const used = new Set([...st.secs.values()].map((s) => s.no));
  let skip = 0;
  const fresh = (n: NewSec): NewSec => {
    const prefix = n.no.replace(/-\d+$/, "");
    return used.has(n.no) ? { ...n, no: nextNo(book, prefix, skip++) } : n;
  };
  const out = { ...a };
  if ("sec" in out) out.sec = fresh(out.sec);
  if ("balance" in out && out.balance) {
    const b = fresh(out.balance);
    out.balance = "sec" in out && out.sec.no === b.no ? { ...b, no: nextNo(book, b.no.replace(/-\d+$/, ""), Math.max(1, skip)) } : b;
  }
  return out;
}
