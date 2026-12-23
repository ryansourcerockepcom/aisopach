// Resolutions from draft to filed: who has to approve, how the document reads, when it has passed, what follows, and
// where the signed copy goes.
//
// The wording is sealed with SHA-256 when it goes out. A signature counts only for the wording it was given on, so
// nothing can change under a signature: a change means a new version and new signatures.

import { addDays, isDate, longDate } from "./dates.ts";
import { type Decision, type Doc, type Ledgerbook, newId, type Officer, type Resolution, type Signer, type Todo } from "./model.ts";
import { newDoc } from "./library.ts";
import { type Field, GROUPS, kindOf, TODOS } from "./resolutionkinds.ts";
import { paperOf, type PaperSay } from "./resolutionpapers.ts";
import { count, dated, entityOf, memberRun, money, officers, runs, type Say, stateOf, title, voters, wordsFor } from "./resolutionwords.ts";
import { sha256 } from "./sha256.ts";

/** Every filed record sits in one of these folders of the document library, one a type. */
export const FILED = "Corporate filings: ";
export const PAPER_FOLDER = `${FILED}Certificates, notices and state filings`;
export const filingFolders = () => [...GROUPS.map((g) => FILED + g), PAPER_FOLDER];
export const isFiling = (d: Pick<Doc, "folder">) => d.folder.startsWith(FILED);
export const folderFor = (r: Resolution) => (r.sort === "paper" ? PAPER_FOLDER : FILED + kindOf(r.items[0]?.kind ?? "custom").group);

const put = (a: Field, x: string) => (a.type === "money" ? money(x) : a.type === "count" ? count(x) : a.type === "date" ? dated(x) : x.trim());
function say(book: Ledgerbook, asks: Field[], fields: Record<string, string>, on: string): Say {
  const has = (id: string) => !!fields[id]?.trim();
  return {
    w: wordsFor(book, on), company: book.company.name, state: title(stateOf(book)).replace(/ \w/g, (x) => x.toUpperCase()), has,
    v: (id) => {
      const a = asks.find((x) => x.id === id);
      return a && has(id) ? put(a, fields[id]!) : `[${(a?.label ?? id).charAt(0).toLowerCase()}${(a?.label ?? id).slice(1)}]`;
    },
  };
}
const line = (o: Officer) => `${o.name}, ${o.title}`;
const seat = (o: Officer) => o.title || { director: "Director", manager: "Manager", partner: "General Partner", officer: "Officer" }[o.role];
const addressOf = (book: Ledgerbook) => { const a = book.company.address; return [a.street, a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", "); };

/** One decision's wording. */
export const wording = (book: Ledgerbook, d: Decision, on: string) => kindOf(d.kind).text(say(book, kindOf(d.kind).asks, d.fields, on));

/** Who approves by the usual rule: the widest answer any of the decisions needs. */
export function approver(book: Ledgerbook, items: Decision[], on: string): Resolution["by"] {
  if (memberRun(book, on)) return "holders";
  const all = items.map((i) => kindOf(i.kind).by);
  return all.includes("both") || (all.includes("board") && all.includes("holders")) ? "both" : (all[0] ?? "board");
}
/** How much of the vote has to sign, and why. A company's own documents can ask for more. */
export function needed(book: Ledgerbook, items: Decision[]): { need: number; why: string } {
  const big = items.some((i) => kindOf(i.kind).vote === "fundamental");
  const [s, e] = [stateOf(book), entityOf(book)];
  if (e === "corporation" && s === "delaware") return { need: 50, why: "Delaware: more than half of the votes, unless the charter asks for more. A class can have a vote of its own." };
  if (e === "corporation" && s === "texas") return { need: 100, why: `Texas: every shareholder signs, unless the certificate of formation allows written consent by fewer. If it does, ${big ? "this needs two thirds" : "this needs what a meeting would"}.` };
  if (e === "llc" && s === "texas" && big) return { need: 100, why: "Texas: every member approves a change to the certificate of formation, unless the company agreement says otherwise." };
  if (e === "corporation") return { need: 100, why: "Many states ask for every shareholder's signature unless the articles allow fewer. Lower it only once you have checked." };
  return { need: big ? 100 : 50, why: `Set by the ${e === "llc" ? "operating" : "partnership"} agreement. Check it, and change this to match.` };
}

const has2 = (o: Officer, w: RegExp) => o.role === "officer" && w.test(o.title);
export const secretary = (book: Ledgerbook, on: string) => { const all = officers(book, on); return all.find((o) => has2(o, /^(corporate )?secretary/i)) ?? all.find((o) => has2(o, /secretary/i)) ?? all.find((o) => o.role === "officer") ?? all[0]; };
const chief = (book: Ledgerbook, on: string) => { const all = officers(book, on); return all.find((o) => has2(o, /chief executive|^president/i)) ?? all.find((o) => o.role === "officer") ?? all[0]; };
const signer = (o: Officer, as: Signer["as"]): Signer => ({ id: newId("g"), name: o.name, email: o.email, as, title: seat(o), votes: 0, sent: "", opened: "" });
export const newSigner = (more: Partial<Signer>): Signer => ({ id: newId("g"), name: "", email: "", as: "officer", title: "", votes: 0, sent: "", opened: "", ...more });
/** Who has to sign, from the people on record. */
export function signersFor(book: Ledgerbook, r: Pick<Resolution, "by" | "how" | "sort" | "items">, on: string): Signer[] {
  if (r.sort === "paper") {
    const p = paperOf(r.items[0]!.kind);
    const w = r.items[0]!.fields;
    if (p.signs === "holders") return holderSigners(book, on);
    if (p.signs === "board") return officers(book, on).filter(runs).map((o) => signer(o, "director"));
    if (p.signs === "person") {
      const name = w.who ?? w.agent ?? "";
      const known = (book.officers ?? []).find((o) => o.name.toLowerCase() === name.trim().toLowerCase());
      return [newSigner({ name, email: known?.email ?? book.holders.find((h) => h.name === name)?.email ?? w.email ?? "", as: "officer", title: w.title ?? "" })];
    }
    const o = p.signs === "secretary" ? secretary(book, on) : chief(book, on);
    return [o ? signer(o, "officer") : newSigner({ title: p.signs === "secretary" ? "Secretary" : "Authorized officer" })];
  }
  if (r.how === "meeting") { const o = secretary(book, on); return [o ? signer(o, "officer") : newSigner({ title: "Secretary of the meeting" })]; }
  return [...(r.by !== "holders" ? officers(book, on).filter(runs).map((o) => signer(o, "director")) : []), ...(r.by !== "board" ? holderSigners(book, on) : [])];
}
const holderSigners = (book: Ledgerbook, on: string) => { const w = wordsFor(book, on); return voters(book, on).map(({ holder: h, votes }) => newSigner({ name: h.name, email: h.email, as: "holder", title: title(w.holder), votes })); };

/** The whole document. "# " is a centered heading, "## " a section heading; blank lines part paragraphs. */
export function document(book: Ledgerbook, r: Resolution): string {
  if (r.text) return r.text;
  const on = isDate(r.date) ? r.date : r.created.slice(0, 10);
  const name = book.company.name;
  if (r.sort === "paper") {
    const p = paperOf(r.items[0]!.kind);
    const parent = book.resolutions?.find((x) => x.id === r.parent);
    const all = officers(book, on);
    const s: PaperSay = {
      ...say(book, p.asks, r.items[0]!.fields, on), on: longDate(on), address: addressOf(book), formed: book.company.formed ? longDate(book.company.formed) : "",
      about: parent ? `${bodyName(book, parent, on)}, by ${parent.how === "meeting" ? "vote at a meeting" : "written consent"}, on ${longDate(parent.adopted || parent.date)}: ${parent.title}` : "",
      resolved: parent ? parent.items.flatMap((i) => wording(book, i, parent.date)).filter((x) => x.startsWith("RESOLVED")) : [],
      officerLines: all.filter((o) => !runs(o)).map(line), directorLines: all.filter(runs).map((o) => `${o.name}, ${seat(o)}`),
    };
    return [`# ${name.toUpperCase()}`, `# ${p.title}`, ...p.text(s)].join("\n\n");
  }
  const w = wordsFor(book, on);
  const heads = r.items.map((i) => ({ i, k: kindOf(i.kind) }));
  const body = bodyName(book, r, on);
  const home = [title(stateOf(book)).replace(/ \w/g, (x) => x.toUpperCase()), book.company.type.toLowerCase()].filter(Boolean).join(" ");
  const full = `${name}, ${/^[aeiou]/i.test(home) ? "an" : "a"} ${home} ("${w.it}"),`;
  const law = r.by === "board" ? w.boardLaw : r.by === "holders" ? w.holderLaw : w.boardLaw === w.holderLaw ? w.boardLaw : `${w.boardLaw} and ${w.holderLaw}`;
  const open =
    r.how === "meeting"
      ? `The following resolutions of ${full} were duly adopted at a meeting of ${body} held on ${longDate(on)}. Notice of the meeting was given or waived, a quorum was present throughout, and the resolutions were approved by the vote required.`
      : `${r.by === "holders" ? `The undersigned ${w.holders}` : r.by === "board" ? `The undersigned, being all of the ${w.directors}` : `The undersigned, being all of the ${w.directors}, and ${w.holders} holding at least the votes required,`} of ${full} acting by written consent without a meeting under ${law} and the ${w.bylaws} of ${w.it}, waive notice of a meeting and adopt the following resolutions, effective ${longDate(on)}.`;
  return [
    `# ${name.toUpperCase()}`,
    `# ${r.how === "meeting" ? "Resolutions adopted at a meeting" : `${r.by === "both" ? "Joint written" : r.by === "board" ? "Unanimous written" : "Written"} consent`} of ${body}`,
    open,
    ...heads.flatMap(({ i, k }, n) => [`## ${heads.length > 1 ? `${n + 1}. ` : ""}${k.id === "custom" ? i.fields.title?.trim() || k.title : k.title}`, ...wording(book, i, on)]),
    "## General authority",
    `RESOLVED, that the officers of ${w.it}, each acting alone, are authorized to sign and file every document, pay every fee and do everything else needed to carry out these resolutions, and that anything already done toward them is ratified.`,
    ...(r.how === "consent" ? ["This consent may be signed in counterparts and by electronic signature, each of which is an original, and is to be filed with the minutes of " + w.it + "."] : []),
  ].join("\n\n");
}
export function bodyName(book: Ledgerbook, r: Pick<Resolution, "by">, on: string) {
  const w = wordsFor(book, on);
  return r.by === "board" ? w.board : r.by === "holders" ? `the ${title(w.holders)}` : `${w.board} and the ${title(w.holders)}`;
}
/** Blanks still in brackets. */
export const blanks = (text: string) => [...new Set([...text.matchAll(/\[([^\][]{2,80})\]/g)].map((m) => m[1]!))];
export const titleOf = (items: Decision[]) => items.map((i) => { const k = kindOf(i.kind); const x = i.fields; const what = (i.kind === "custom" ? x.title : "") || k.title; const who = i.kind === "custom" ? "" : (x.who && x.who.length < 40 && x.who) || x.name || x.bank || (x.party && x.party.length < 40 && x.party) || x.state || x.well || ""; return who ? `${what}: ${who}` : what; }).join("; ");

export function nextNumber(book: Ledgerbook, on: string) {
  const y = on.slice(0, 4);
  return `${y}-${String(Math.max(0, ...(book.resolutions ?? []).filter((r) => r.no.startsWith(`${y}-`)).map((r) => Number(r.no.slice(5)))) + 1).padStart(3, "0")}`;
}
export function draft(book: Ledgerbook, items: Decision[], o: { said?: string; date?: string; on: string; by: string }): Resolution {
  const by = approver(book, items, o.on);
  const r: Resolution = { id: newId("n"), no: nextNumber(book, o.on), sort: "resolution", title: titleOf(items), said: o.said ?? "", items, by, how: "consent", date: o.date ?? o.on, need: needed(book, items).need, text: "", hash: "", signers: [], status: "draft", created: new Date().toISOString(), createdBy: o.by, adopted: "", todos: [], parent: "", docId: "" };
  return { ...r, signers: signersFor(book, r, o.on) };
}
/** What is already known for a paper's blanks: from the resolution it follows, and the company's record. */
function known(book: Ledgerbook, id: string, parent: Resolution | undefined, on: string): Record<string, string> {
  const p = paperOf(id);
  const x: Record<string, string> = Object.assign({}, ...(parent?.items ?? []).map((i) => i.fields));
  const kinds = (parent?.items ?? []).map((i) => i.kind);
  const has = (k: string) => kinds.includes(k);
  const day = parent?.adopted || parent?.date || on;
  const what = parent ? parent.items.map((i) => wording(book, i, parent.date)[0]!.replace(/^(RESOLVED, that|WHEREAS,)\s*/, "")).join(" ") : "";
  const all = officers(book, on);
  const out: Record<string, string> = {};
  for (const a of p.asks) if (x[a.id]) out[a.id] = x[a.id]!;
  const set = (k: string, v: string | undefined) => { if (v && p.asks.some((a) => a.id === k)) out[k] = v; };
  if (p.signs === "secretary") set("who", secretary(book, on)?.name);
  set("date", day);
  set("list", all.filter((o) => !runs(o)).map(line).join("\n"));
  if (id !== "amendment" && id !== "creditors") set("about", what);
  if (has("name")) {
    // Whether or not the record here has the new name yet.
    set("name", x.name);
    set("old", x.old || (book.company.name === x.name ? "" : book.company.name));
    if (id === "amendment") { set("section", "The article that states the name"); set("about", `The name of the entity is ${x.name}.`); }
    set("now", "");
  }
  if (has("authorized") && id === "amendment") set("about", `The entity is authorized to issue ${count(x.qty ?? "")} shares of ${x.cls ?? "[class]"}.`);
  if (has("newclass") && id === "amendment") { set("section", `The article that sets out the classes`); set("about", `${x.cls}: ${count(x.qty ?? "")} authorized. ${x.about ?? ""}`); }
  if (has("office")) set("now", [x.street, x.city, [x.st, x.zip].filter(Boolean).join(" ")].filter(Boolean).join(", "));
  if (has("officer")) set("now", `${x.who}, ${x.title}, if now the responsible party`);
  if (has("subsidiary")) { set("where", x.state); set("purpose", "Any lawful business"); }
  if (has("qualify") || has("withdraw")) set("where", x.state);
  if (has("borrow") || has("bank")) set("bank", x.bank ?? x.party);
  if (id === "bankletter") set("bank", x.bank ?? book.accounts?.[0]?.bank);
  if (id === "acceptance" && has("director")) set("title", entityOf(book) === "corporation" ? "Director" : "Manager");
  if (id === "meetingnotice" || id === "proxy") set("about", x.about);
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}
export function draftPaper(book: Ledgerbook, id: string, o: { parent?: string; on: string; by: string; fields?: Record<string, string> }): Resolution {
  const parent = book.resolutions?.find((r) => r.id === o.parent);
  const items = [{ kind: id, fields: { ...Object.fromEntries(paperOf(id).asks.filter((a) => a.type === "pick").map((a) => [a.id, a.options![0]!])), ...known(book, id, parent, o.on), ...o.fields } }];
  const r: Resolution = { ...draft(book, [{ kind: "custom", fields: {} }], { on: o.on, by: o.by }), sort: "paper", items, title: paperOf(id).title + (parent ? ` (${parent.title})` : ""), parent: parent?.id ?? "", need: 100, signers: [], todos: [] };
  return { ...r, signers: signersFor(book, r, o.on) };
}

// ---------- signing ----------

export interface Tally {
  directors: number;
  directorsSigned: number;
  /** Percent of the company's votes that signed. */
  share: number;
  passed: boolean;
  left: string;
}
/** Everyone who runs the company signs a written consent; owners count by their votes. A paper needs every signer. */
export function tally(book: Ledgerbook, r: Resolution): Tally {
  const ok = (s: Signer) => !!s.signed;
  const d = r.signers.filter((s) => s.as === "director");
  const h = r.signers.filter((s) => s.as === "holder");
  const o = r.signers.filter((s) => s.as === "officer");
  const all = r.sort === "resolution" && r.how === "consent" && r.by !== "board" ? Math.max(voters(book, r.date).reduce((a, v) => a + v.votes, 0), h.reduce((a, s) => a + s.votes, 0)) : 0;
  const share = all ? (100 * h.filter(ok).reduce((a, s) => a + s.votes, 0)) / all : 0;
  const consent = r.sort === "resolution" && r.how === "consent";
  const boardOk = !consent || r.by === "holders" ? d.every(ok) : d.length > 0 && d.every(ok);
  const ownersOk = !consent ? h.every(ok) : r.by === "board" || (share > 0 && (r.need === 50 ? share > 50 : share >= r.need - 1e-9));
  const passed = r.signers.length > 0 && boardOk && ownersOk && o.every(ok);
  const w = wordsFor(book, r.date);
  const left = [
    !boardOk && `${d.filter((s) => !ok(s)).length || "no"} ${d.length ? "" : "on record "}${d.filter((s) => !ok(s)).length === 1 ? w.director : w.directors}`,
    !ownersOk && (consent ? `${w.holders} with ${r.need === 50 ? "more than 50" : r.need}% of the votes (${share.toFixed(1)}% so far)` : `${h.filter((s) => !ok(s)).length} ${w.holders}`),
    !o.every(ok) && o.filter((s) => !ok(s)).map((s) => s.name || s.title).join(", "),
  ].filter(Boolean).join("; ");
  return { directors: d.length, directorsSigned: d.filter(ok).length, share, passed, left };
}
/** Why it cannot go out for signing yet, or null. */
export function sendFault(book: Ledgerbook, r: Resolution): string | null {
  const b = blanks(document(book, r));
  if (b.length) return `Fill in first: ${b.slice(0, 5).join("; ")}${b.length > 5 ? `, and ${b.length - 5} more` : ""}.`;
  if (!isDate(r.date)) return "Give the date it takes effect.";
  if (!r.signers.length) return "Add who signs. Put your directors, managers and officers under Board and officers, and owners under Holders.";
  if (r.signers.some((s) => !s.name.trim())) return "Give every signer a name.";
  if (r.sort === "resolution" && r.how === "consent") {
    if (r.by !== "holders" && !r.signers.some((s) => s.as === "director")) return `This needs the signature of ${wordsFor(book, r.date).board}. Add them under Board and officers.`;
    if (r.by !== "board" && !r.signers.some((s) => s.as === "holder")) return "This needs the owners' signatures, and nobody on the ledger has a vote yet. Issue the shares or units first.";
    if (r.by !== "board") {
      const all = voters(book, r.date).reduce((a, v) => a + v.votes, 0);
      const can = all ? (100 * r.signers.filter((s) => s.as === "holder").reduce((a, s) => a + s.votes, 0)) / all : 0;
      if (r.need === 50 ? can <= 50 : can < r.need - 1e-9) return `The owners picked hold ${can.toFixed(1)}% of the votes, and this needs ${r.need === 50 ? "more than 50" : r.need}%. Add more of them.`;
    }
  }
  return null;
}
/** Freezes the wording. From here on a change means starting the signatures again. */
export const seal = (book: Ledgerbook, r: Resolution): Resolution => { const text = document(book, r); return { ...r, text, hash: sha256(text), status: "signing" }; };
/** Back to a draft: every signature given so far is dropped, because it was for the old wording. */
export const reopen = (r: Resolution): Resolution => ({ ...r, id: newId("n"), hash: "", status: "draft", signers: r.signers.map((s) => ({ ...s, id: newId("g"), sent: "", opened: "", signed: undefined, declined: undefined })) });

const day = (at: string) => at.slice(0, 10);
export function sign(r: Resolution, signerId: string, s: NonNullable<Signer["signed"]>): Resolution {
  return { ...r, signers: r.signers.map((x) => (x.id === signerId && !x.signed ? { ...x, signed: s, declined: undefined } : x)) };
}
/** Once enough people have signed: marks it adopted on the day of the last signature it needed, and lists what follows. */
export function settle(book: Ledgerbook, r: Resolution, on: string): Resolution {
  if (r.status !== "signing" || !tally(book, r).passed) return r;
  const last = r.signers.map((s) => s.signed?.at ?? "").sort().at(-1)!;
  // A meeting decided on the day it was held, whenever its secretary signs.
  const adopted = r.how === "meeting" && r.sort === "resolution" ? r.date : last ? day(last) : on;
  return { ...r, status: "adopted", adopted, todos: r.sort === "paper" ? [] : todosFor(book, r, adopted) };
}
export function todosFor(book: Ledgerbook, r: Resolution, adopted: string): Todo[] {
  const all = r.by !== "board" && r.how === "consent" && r.signers.filter((s) => s.as === "holder" && s.signed).length >= voters(book, r.date).length;
  const ids = [...new Set(r.items.flatMap((i) => kindOf(i.kind).todos))].filter((id) => id !== "dissent" || (r.by !== "board" && r.how === "consent" && !all));
  if (r.by !== "board" && r.how === "consent" && !all && !ids.includes("dissent")) ids.push("dissent");
  if (r.items.some((i) => kindOf(i.kind).does) && !ids.includes("record")) ids.unshift("record");
  return ids.map((id) => ({ id, title: TODOS[id]!.title, hint: TODOS[id]!.hint, due: TODOS[id]!.days == null ? "" : addDays(adopted, TODOS[id]!.days!), paper: TODOS[id]!.paper ?? "", done: null })).sort((a, b) => (a.due || "9").localeCompare(b.due || "9"));
}
export const swap = (book: Ledgerbook, r: Resolution): Ledgerbook => ({ ...book, resolutions: (book.resolutions ?? []).some((x) => x.id === r.id) ? book.resolutions!.map((x) => (x.id === r.id ? r : x)) : [...(book.resolutions ?? []), r] });
export const openTodos = (book: Ledgerbook) => (book.resolutions ?? []).filter((r) => r.status === "adopted").flatMap((r) => r.todos.filter((t) => !t.done).map((t) => ({ r, t }))).sort((a, b) => (a.t.due || "9").localeCompare(b.t.due || "9"));

/** Puts what was decided into the record here: names in office, the company's name or address. */
export function enact(book: Ledgerbook, r: Resolution): { book: Ledgerbook; did: string[] } {
  let b = book;
  const did: string[] = [];
  const from = r.date;
  const leave = (name: string | undefined, title = "") => {
    const n = name?.trim().toLowerCase();
    if (!n) return;
    const hit = (b.officers ?? []).filter((o) => o.name.toLowerCase() === n && !o.until && (!title || o.title.toLowerCase() === title.toLowerCase()));
    if (!hit.length) return;
    b = { ...b, officers: b.officers!.map((o) => (hit.includes(o) ? { ...o, until: from } : o)) };
    did.push(`${hit[0]!.name} is out of office from ${from}`);
  };
  const add = (o: Omit<Officer, "id" | "from" | "until">) => {
    if ((b.officers ?? []).some((x) => x.name.toLowerCase() === o.name.toLowerCase() && x.title === o.title && !x.until)) return;
    b = { ...b, officers: [...(b.officers ?? []), { ...o, id: newId("o"), from, until: "" }] };
    did.push(`${o.name} is ${o.title} from ${from}`);
  };
  for (const { kind, fields: x } of r.items) {
    const does = kindOf(kind).does;
    if (does === "officer" && x.who && x.title) { leave(x.replaces); add({ name: x.who.trim(), email: x.email ?? "", role: "officer", title: x.title }); }
    if (does === "director" && x.who) { leave(x.replaces); const e = entityOf(b); add({ name: x.who.trim(), email: x.email ?? "", role: e === "corporation" ? "director" : e === "llc" ? "manager" : "partner", title: e === "corporation" ? "Director" : e === "llc" ? "Manager" : "General Partner" }); }
    if (does === "leave") leave(x.who, kind === "removeofficer" ? x.title : "");
    if (does === "name" && x.name && b.company.name !== x.name.trim()) {
      // The old name goes with the decision, for the letters and filings that follow.
      const old = b.company.name;
      b = swap(b, { ...r, items: r.items.map((i) => (i.kind === kind ? { ...i, fields: { ...i.fields, old } } : i)) });
      b = { ...b, company: { ...b.company, name: x.name.trim() } };
      did.push(`The company's name is ${x.name.trim()}`);
    }
    if (does === "address" && x.street) { b = { ...b, company: { ...b.company, address: { ...b.company.address, street: x.street, city: x.city ?? "", state: x.st ?? "", zip: x.zip ?? "" } } }; did.push("The company's address is changed"); }
  }
  return { book: b, did };
}

/** Something a signer did on the page their email opened. */
export type SignEvent = { id: string; paper: string; signer: string; at: number } & ({ do: "read" } | { do: "sign"; hash: string; name: string; mark: number[][] } | { do: "decline"; why: string });
export function takeSign(book: Ledgerbook, e: SignEvent): Ledgerbook {
  const r = book.resolutions?.find((x) => x.id === e.paper);
  const s = r?.signers.find((x) => x.id === e.signer);
  if (!r || !s) return book;
  const at = new Date(e.at * 1000).toISOString();
  const note = (what: string, b: Ledgerbook): Ledgerbook => ({ ...b, activity: [...b.activity, { at, by: s.name, about: `${r.no} ${r.title}`, what }] });
  if (e.do === "read") return swap(book, { ...r, signers: r.signers.map((x) => (x.id === s.id ? { ...x, opened: x.opened || at } : x)) });
  if (r.status === "draft" || r.status === "cancelled") return note("Answered after signing had been called off: not counted", book);
  if (e.do === "decline") return s.signed ? book : note(`Declined to sign${e.why ? `: ${e.why}` : ""}`, swap(book, { ...r, signers: r.signers.map((x) => (x.id === s.id ? { ...x, declined: { at, why: e.why } } : x)) }));
  if (e.hash !== r.hash) return note("Signed a different version: not counted", book);
  if (s.signed) return book;
  const next = sign(r, s.id, { at, how: "link", name: e.name, mark: e.mark, by: s.email });
  return note("Signed from their emailed link", swap(book, settle(book, next, day(at))));
}
/** The signed copy's entry among the documents. Its id follows the resolution's, so two computers never file it twice. */
export function file(book: Ledgerbook, r: Resolution, v: Doc["versions"][number]): Ledgerbook {
  const id = `d-${r.id}`;
  if (book.docs?.some((d) => d.id === id)) return swap(book, { ...r, docId: id });
  const doc = newDoc(`${r.no} ${r.title}`, folderFor(r), v, { id, date: r.adopted || r.date, note: r.signers.filter((s) => s.signed).map((s) => s.name).join(", ").slice(0, 300) });
  return swap({ ...book, docs: [...(book.docs ?? []), doc] }, { ...r, docId: id });
}

// ---------- the yearly list ----------

export interface Yearly {
  id: string;
  title: string;
  hint: string;
  due: string;
  kind?: string;
  paper?: string;
}
/** What every company owes each year, with the days this one's state and tax status set. A calendar tax year is assumed. */
export function yearly(book: Ledgerbook, year: number): Yearly[] {
  const [s, e] = [stateOf(book), entityOf(book)];
  const w = wordsFor(book, `${year}-01-01`);
  const d = (md: string) => `${year}-${md}`;
  const through = book.company.tax === "partnership";
  const report: Yearly =
    s === "delaware" ? (e === "corporation" ? { id: "report", title: "Delaware annual report and franchise tax", hint: "Late costs a $200 penalty and interest", due: d("03-01"), kind: "annualreport" } : { id: "report", title: "Delaware annual tax", hint: "No report, but a flat tax. Late costs a $200 penalty and interest", due: d("06-01"), kind: "annualreport" })
    : s === "texas" ? { id: "report", title: "Texas franchise tax and information report", hint: "To the Comptroller. An information report is due even when no tax is", due: d("05-15"), kind: "annualreport" }
    : { id: "report", title: "Annual report and franchise tax with the home state", hint: "The day is set by the state, often the anniversary of formation", due: "", kind: "annualreport" };
  const list: Yearly[] = [
    { id: "wages", title: "W-2s to employees and 1099s to contractors", hint: "Also to the government by the same day", due: d("01-31") },
    { id: "return", title: through ? "Partnership return (Form 1065) and K-1s" : "Corporate tax return (Form 1120)", hint: through ? "An S corporation's Form 1120-S is due the same day. Six more months with Form 7004" : "March 15 instead for an S corporation. Six more months with Form 7004", due: d(through ? "03-15" : "04-15") },
    report,
    { id: "other", title: "Annual reports in every other state", hint: "One for each state where the company is registered. Missing one can end the right to do business there", due: "" },
    { id: "owners", title: `Annual action of the ${w.holders}`, hint: `Elect the ${e === "corporation" ? "directors" : "managers"} and ratify the year. Can be signed instead of a meeting`, due: "", kind: "annual" },
    { id: "board", title: `Annual action of ${w.board}`, hint: "Elect the officers and review the year", due: "", kind: "annualboard" },
    { id: "agent", title: "Check the registered agent and office", hint: "In every state. A missed lawsuit starts with an old address", due: "", kind: "agent" },
    { id: "insurance", title: "Renew insurance", hint: "Liability, property, D&O, workers' compensation, well control", due: "", kind: "insurance" },
    { id: "minutes", title: "Check the record is complete", hint: "Every loan, lease, share issue, officer and large contract has a resolution behind it", due: "", kind: "ratify" },
    { id: "v409", title: "Renew the 409A valuation", hint: "If the company grants options: every 12 months, or after a round", due: "" },
    { id: "ownersinfo", title: "Beneficial ownership (FinCEN)", hint: "Companies formed in the United States no longer report, by the final rule of August 2026. One formed abroad and registered here still may have to", due: "" },
    { id: "permits", title: "Renew licences, permits and assumed names", hint: "With each city, county and state", due: "", paper: "assumedname" },
    ...((book.properties ?? []).length ? [{ id: "operator", title: "Renew the operator's registration and bonds", hint: "In Texas, Form P-5 with the Railroad Commission, each year in the month the company was assigned", due: "", paper: "operator" }] : []),
  ];
  return list.sort((a, b) => (a.due || "9").localeCompare(b.due || "9"));
}
