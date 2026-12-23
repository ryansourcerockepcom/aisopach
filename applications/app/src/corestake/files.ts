// Bringing a cap table in from a spreadsheet, and taking the record out in the open format other cap table software reads
// (Open Cap Format, from the Open Cap Table Coalition).

import { csvRows } from "../exchangeread.ts";
import { isDate } from "./dates.ts";
import { nextNo, post, replay } from "./ledger.ts";
import { md5 } from "./md5.ts";
import { type Action, type ClassKind, type Holder, type HolderKind, type Ledgerbook, newClass, newHolder, newId, type Relationship } from "./model.ts";

export const TEMPLATE_HEADS = ["Holder", "Holder type", "Relationship", "Email", "Phone", "Street", "City", "State", "Zip", "Country", "Accredited", "Security", "Certificate", "Quantity", "Price", "Issue date", "Vesting start", "Vesting months", "Cliff months", "Expires", "Exemption"];
const TEMPLATE_ROWS = [
  ["Jane Example", "Individual", "Founder", "jane@company.example", "", "1 Main Street", "Midland", "TX", "79701", "US", "Yes", "Common", "CS-1", "1000000", "0.0001", "2024-01-15", "", "", "", "", "Section 4(a)(2)"],
  ["Example Fund, L.P.", "Entity", "Investor", "ops@fund.example", "", "2 Bank Plaza", "Dallas", "TX", "75201", "US", "Yes", "Series A Preferred", "PA-1", "250000", "2.00", "2025-03-01", "", "", "", "", "Rule 506(b)"],
  ["Sam Sample", "Individual", "Employee", "sam@company.example", "", "3 Oak Road", "Odessa", "TX", "79761", "US", "No", "Option on Common", "", "50000", "0.50", "2025-06-01", "2025-06-01", "48", "12", "2035-06-01", ""],
];
export const templateCsv = () => [TEMPLATE_HEADS, ...TEMPLATE_ROWS].map((r) => r.map((x) => (/[",]/.test(x) ? `"${x}"` : x)).join(",")).join("\n");

const NAMES: Record<string, string[]> = {
  holder: ["holder", "name", "shareholder", "stockholder", "stakeholder", "investor", "member", "owner", "holder name", "stakeholder name", "registered name", "holder of record", "unitholder", "grantee"],
  type: ["holder type", "type", "stakeholder type", "entity type"],
  relationship: ["relationship", "role", "relation"],
  email: ["email", "e-mail", "email address", "holder email", "stakeholder email"],
  phone: ["phone", "telephone", "phone number"],
  street: ["street", "address", "address 1", "street address", "address line 1"],
  city: ["city"],
  state: ["state", "province", "state/province"],
  zip: ["zip", "zip code", "postal code", "postcode"],
  country: ["country"],
  accredited: ["accredited", "accredited investor"],
  security: ["security", "class", "share class", "security type", "unit class", "stock class", "class of stock"],
  no: ["certificate", "certificate id", "certificate number", "cert", "cert no", "security id", "number", "no.", "certificate no"],
  qty: ["quantity", "shares", "units", "number of shares", "quantity issued", "shares held", "number of units", "quantity outstanding", "granted"],
  price: ["price", "price per share", "issue price", "exercise price", "strike", "strike price", "price per unit", "purchase price"],
  date: ["issue date", "date", "issued", "grant date", "date issued", "date of issue"],
  vstart: ["vesting start", "vesting start date", "vesting commencement date"],
  vmonths: ["vesting months", "vesting period", "vesting term"],
  cliff: ["cliff months", "cliff"],
  expires: ["expires", "expiration", "expiration date", "expiry"],
  exemption: ["exemption", "federal exemption", "securities exemption"],
};
const norm = (s: string) => s.trim().toLowerCase().replace(/[_*#]/g, " ").replace(/\s+/g, " ");
/** 1/15/2024, Jan 15 2024, 45306 (Excel's day count) or 2024-01-15. Empty when it cannot be read. */
export function readDate(s: string): string {
  const v = s.trim();
  if (!v) return "";
  if (isDate(v.slice(0, 10))) return v.slice(0, 10);
  const us = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(v);
  if (us) {
    const y = us[3]!.length === 2 ? `${Number(us[3]) > 60 ? 19 : 20}${us[3]}` : us[3]!;
    const d = `${y}-${us[1]!.padStart(2, "0")}-${us[2]!.padStart(2, "0")}`;
    return isDate(d) ? d : "";
  }
  if (/^\d{5}(\.\d+)?$/.test(v)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 86_400_000).toISOString().slice(0, 10);
  const t = /[a-z]{3}/i.test(v) ? Date.parse(`${v} UTC`) : Number.NaN;
  return Number.isNaN(t) ? "" : new Date(t).toISOString().slice(0, 10);
}
const number = (s: string): number | null => {
  const v = s.replace(/[$,\s]/g, "");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export interface ImportPlan {
  rows: { line: number; holder: string; security: string; no: string; qty: number; price: number; date: string }[];
  newHolders: string[];
  newClasses: string[];
  problems: string[];
  /** The book with everything added, when there is nothing wrong. */
  book: Ledgerbook | null;
}
/** Reads rows of positions and works out what they would add. Nothing is changed until the person says so. */
export function planImport(book: Ledgerbook, table: string[][], by: string, on: string): ImportPlan {
  const out: ImportPlan = { rows: [], newHolders: [], newClasses: [], problems: [], book: null };
  // The heading row is the first with a holder and a quantity in it: exports often have a title above.
  let head = -1;
  let at: Record<string, number> = {};
  for (let i = 0; i < Math.min(table.length, 30) && head < 0; i++) {
    const cells = table[i]!.map(norm);
    const found: Record<string, number> = {};
    for (const [k, names] of Object.entries(NAMES)) {
      const j = names.map((n) => cells.indexOf(n)).find((x) => x >= 0);
      if (j != null) found[k] = j;
    }
    if (found.holder != null && found.qty != null) {
      head = i;
      at = found;
    }
  }
  if (head < 0) return { ...out, problems: ["No heading row was found. The file needs at least a Holder column and a Quantity column; the template shows every column that can be read."] };
  const get = (r: string[], k: string) => (at[k] == null ? "" : (r[at[k]!] ?? "").trim());
  let next: Ledgerbook = { ...book, holders: [...book.holders], classes: [...book.classes] };
  const holder = new Map(next.holders.map((h) => [norm(h.name), h]));
  const cls = new Map(next.classes.map((c) => [norm(c.name), c]));
  const acts: { line: number; a: (skip: number, no: string) => Action & { date: string }; prefix: string; no: string }[] = [];
  const used = new Set(book.entries.flatMap((e) => [..."sec" in e ? [e.sec.no] : [], ..."balance" in e && e.balance ? [e.balance.no] : []]));
  for (let i = head + 1; i < table.length; i++) {
    const r = table[i]!;
    const name = get(r, "holder");
    if (!name || /^(total|totals|grand total|subtotal)\b/i.test(name)) continue;
    const line = i + 1;
    const say = (s: string) => out.problems.push(`Row ${line}, ${name}: ${s}`);
    const qty = number(get(r, "qty"));
    if (qty == null || !(qty > 0)) {
      say(`the quantity "${get(r, "qty")}" is not a number above zero.`);
      continue;
    }
    const price = number(get(r, "price")) ?? 0;
    const rawDate = get(r, "date");
    const date = rawDate ? readDate(rawDate) : on;
    if (!date) {
      say(`the date "${rawDate}" could not be read.`);
      continue;
    }
    let h = holder.get(norm(name));
    if (!h) {
      const yes = get(r, "accredited").toLowerCase();
      const kind: HolderKind = /trust\b/i.test(get(r, "type") || name) ? "trust" : /\bira\b|retirement|401/i.test(get(r, "type") || name) ? "retirement" : /entity|company|fund|corp|llc|institution|non.?individual/i.test(get(r, "type")) || /\b(llc|l\.?p\.?|inc|corp|fund|partners|ltd)\b\.?/i.test(name) ? "entity" : /joint/i.test(get(r, "type") || name) ? "joint" : "individual";
      const rel = get(r, "relationship").toLowerCase();
      const relationship = (["founder", "director", "officer", "employee", "advisor", "investor", "partner"] as Relationship[]).find((x) => rel.includes(x)) ?? "investor";
      h = newHolder(name, {
        kind,
        relationship,
        email: get(r, "email"),
        phone: get(r, "phone"),
        address: { street: get(r, "street"), city: get(r, "city"), state: get(r, "state"), zip: get(r, "zip"), country: get(r, "country") || "US" },
        accredited: /^(y|yes|true|1)$/.test(yes) ? true : /^(n|no|false|0)$/.test(yes) ? false : null,
        added: on,
      } satisfies Partial<Holder>);
      holder.set(norm(name), h);
      next.holders.push(h);
      out.newHolders.push(name);
    }
    const security = get(r, "security") || (book.company.tax === "partnership" ? "Units" : "Common");
    const opt = /^(iso|nso|options?|stock options?|warrants?|rsus?)\b(?:\s*(?:on|for|-|:)\s*(.+))?$/i.exec(security);
    const paper = /^(safe|convertible note|note)s?$/i.exec(security);
    const target = opt ? (opt[2]?.trim() ?? next.classes.find((c) => c.kind === "common" || c.kind === "units")?.name ?? "Common") : security;
    let c = cls.get(norm(target));
    if (!c && !paper) {
      const kind: ClassKind = /profit|incentive/i.test(target) ? "profits" : /unit|interest/i.test(target) ? "units" : /pref|series\s+[a-z0-9]+$/i.test(target) ? "preferred" : "common";
      const letters = kind === "preferred" ? `P${(/series\s+(\w+)/i.exec(target)?.[1] ?? "S").toUpperCase()}` : kind === "units" ? "U" : kind === "profits" ? "PI" : "CS";
      let prefix = letters;
      for (let n = 2; next.classes.some((x) => x.prefix === prefix); n++) prefix = `${letters}${n}`;
      c = newClass(target, prefix, kind, kind === "preferred" ? { issuePrice: price } : {});
      cls.set(norm(target), c);
      next.classes.push(c);
      out.newClasses.push(target);
    }
    const no = get(r, "no");
    if (no && used.has(no)) {
      say(`${no} is already on the ledger or twice in this file.`);
      continue;
    }
    if (no) used.add(no);
    const vstart = readDate(get(r, "vstart"));
    const vmonths = number(get(r, "vmonths")) ?? 0;
    const vesting = vstart && vmonths > 0 ? { start: vstart, months: vmonths, cliff: number(get(r, "cliff")) ?? 0, every: 1 } : undefined;
    out.rows.push({ line, holder: name, security, no, qty, price, date });
    const hid = h.id;
    const cid = c?.id ?? "";
    const legends = ["restricted"];
    if (paper) {
      const kind = /safe/i.test(security) ? "safe" : "note";
      acts.push({ line, no, prefix: kind === "safe" ? "SAFE" : "NOTE", a: (_, n) => ({ type: "note", date, sec: { secId: newId("s"), no: n }, holderId: hid, kind, amount: qty, cap: 0, discount: 0, rate: 0, matures: readDate(get(r, "expires")), approved: "" }) });
    } else if (opt) {
      const kind = /^iso/i.test(security) ? "iso" : /^warrant/i.test(security) ? "warrant" : /^rsu/i.test(security) ? "rsu" : "nso";
      acts.push({ line, no, prefix: kind === "warrant" ? "WAR" : kind === "rsu" ? "RSU" : "OPT", a: (_, n) => ({ type: "grant", date, sec: { secId: newId("s"), no: n }, holderId: hid, kind, classId: cid, qty, strike: price, expires: readDate(get(r, "expires")), approved: "", ...(vesting ? { vesting } : {}) }) });
    } else acts.push({ line, no, prefix: c!.prefix, a: (_, n) => ({ type: "issue", date, sec: { secId: newId("s"), no: n }, holderId: hid, classId: cid, qty, price, form: "book", legends, exemption: get(r, "exemption"), approved: "", ...(vesting ? { vesting } : {}) }) });
  }
  if (!acts.length && !out.problems.length) out.problems.push("There are no positions under the headings.");
  if (out.problems.length) return out;
  // Numbers the file does not give come after the highest already used, the file's own included.
  const top = new Map<string, number>();
  for (const n of used) {
    const m = /^(.*)-(\d+)$/.exec(n);
    if (m) top.set(m[1]!, Math.max(top.get(m[1]!) ?? 0, Number(m[2])));
  }
  const actions = acts.map((x) => {
    let n = x.no;
    if (!n) {
      const k = Math.max(top.get(x.prefix) ?? 0, Number(nextNo(book, x.prefix).split("-").at(-1)) - 1) + 1;
      top.set(x.prefix, k);
      n = `${x.prefix}-${k}`;
    }
    return { ...x.a(0, n), memo: "Brought in from a file" };
  });
  const posted = post(next, actions, by);
  if ("why" in posted) return { ...out, problems: [posted.why] };
  next = posted;
  return { ...out, book: next };
}
export const readCsv = (text: string) => csvRows(text.replace(/^\uFEFF/, ""));

// ---------- Open Cap Format ----------

const OCF_NOTICE =
  "This file follows the Open Cap Format. Copyright (c) Open Cap Table Coalition (https://opencaptablecoalition.com) / Original File: https://github.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF";
const V = "1.2.0";
const usd = (amount: number) => ({ amount: String(amount), currency: "USD" });
/** The record as Open Cap Format files, one per name. Voided entries are left out: the format has no word for them. */
export function ocfFiles(book: Ledgerbook, on: string): [string, string][] {
  const file = (file_type: string, items: unknown[]) => ({ file_type, ocf_version: V, items });
  const voided = new Set(book.entries.flatMap((e) => (e.type === "void" ? [e.entryId] : [])));
  const tx: Record<string, unknown>[] = [];
  const secs = replay(book).secs;
  const plain = (id: string) => secs.get(id)?.kind === "stock";
  const comp = (id: string) => ["option", "rsu"].includes(secs.get(id)?.kind ?? "");
  const issuer = `${book.id}-issuer`;
  // A person's grant and share numbers carry through; each transaction names the security it acts on.
  for (const e of book.entries) {
    if (voided.has(e.id)) continue;
    const base = { id: e.id, date: e.date, comments: e.memo ? [e.memo] : [] };
    const balance = "balance" in e && e.balance ? { balance_security_id: e.balance.secId } : {};
    if (e.type === "issue")
      tx.push({ ...base, object_type: "TX_STOCK_ISSUANCE", security_id: e.sec.secId, custom_id: e.sec.no, stakeholder_id: e.holderId, stock_class_id: e.classId, share_price: usd(e.price), quantity: String(e.qty), stock_legend_ids: e.legends, security_law_exemptions: e.exemption ? [{ description: e.exemption, jurisdiction: "US" }] : [], ...(e.approved ? { board_approval_date: e.approved } : {}) });
    else if (e.type === "grant" && e.kind !== "warrant")
      tx.push({ ...base, object_type: "TX_EQUITY_COMPENSATION_ISSUANCE", security_id: e.sec.secId, custom_id: e.sec.no, stakeholder_id: e.holderId, stock_class_id: e.classId, ...(e.planId ? { stock_plan_id: e.planId } : {}), compensation_type: { iso: "OPTION_ISO", nso: "OPTION_NSO", rsu: "RSU" }[e.kind], quantity: String(e.qty), ...(e.kind === "rsu" ? {} : { exercise_price: usd(e.strike) }), expiration_date: e.expires || null, termination_exercise_windows: [], security_law_exemptions: [], ...(e.approved ? { board_approval_date: e.approved } : {}) });
    else if (e.type === "transfer" && (plain(e.secId) || comp(e.secId)))
      tx.push({ ...base, object_type: plain(e.secId) ? "TX_STOCK_TRANSFER" : "TX_EQUITY_COMPENSATION_TRANSFER", security_id: e.secId, quantity: String(e.qty), resulting_security_ids: [e.sec.secId], ...balance, consideration_text: e.price ? `${e.reason}, $${e.price} each` : e.reason });
    else if (e.type === "cancel" && (plain(e.secId) || comp(e.secId))) tx.push({ ...base, object_type: plain(e.secId) ? "TX_STOCK_CANCELLATION" : "TX_EQUITY_COMPENSATION_CANCELLATION", security_id: e.secId, quantity: String(e.qty), reason_text: e.reason, ...balance });
    else if (e.type === "repurchase" && plain(e.secId)) tx.push({ ...base, object_type: "TX_STOCK_REPURCHASE", security_id: e.secId, quantity: String(e.qty), price: usd(e.price), ...balance });
    else if (e.type === "exercise" && comp(e.secId)) tx.push({ ...base, object_type: "TX_EQUITY_COMPENSATION_EXERCISE", security_id: e.secId, quantity: String(e.qty), resulting_security_ids: [e.sec.secId] });
    else if (e.type === "split") tx.push({ ...base, object_type: "TX_STOCK_CLASS_SPLIT", stock_class_id: e.classId, split_ratio: { numerator: String(e.num), denominator: String(e.den) } });
    else if (e.type === "authorize") tx.push({ ...base, object_type: "TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT", stock_class_id: e.classId, new_shares_authorized: e.authorized == null ? "NOT APPLICABLE" : String(e.authorized), ...(e.approved ? { board_approval_date: e.approved } : {}) });
    else if (e.type === "pool") tx.push({ ...base, object_type: "TX_STOCK_PLAN_POOL_ADJUSTMENT", stock_plan_id: e.planId, shares_reserved: String(e.reserved), ...(e.approved ? { board_approval_date: e.approved } : {}) });
  }
  const parts: [string, unknown][] = [
    ["Stakeholders.ocf.json", file("OCF_STAKEHOLDERS_FILE", book.holders.map((h) => ({ object_type: "STAKEHOLDER", id: h.id, name: { legal_name: h.name }, stakeholder_type: h.kind === "individual" || h.kind === "joint" ? "INDIVIDUAL" : "INSTITUTION" })))],
    [
      "StockClasses.ocf.json",
      file(
        "OCF_STOCK_CLASSES_FILE",
        book.classes.map((c) => ({ object_type: "STOCK_CLASS", id: c.id, name: c.name, class_type: c.kind === "preferred" ? "PREFERRED" : "COMMON", default_id_prefix: `${c.prefix}-`, initial_shares_authorized: c.authorized == null ? "NOT APPLICABLE" : String(c.authorized), votes_per_share: String(c.votes), seniority: String(c.seniority), ...(c.par ? { par_value: usd(c.par) } : {}), ...(c.kind === "preferred" ? { price_per_share: usd(c.issuePrice), liquidation_preference_multiple: String(c.liqMultiple) } : {}) })),
      ),
    ],
    ["StockPlans.ocf.json", file("OCF_STOCK_PLANS_FILE", book.plans.map((p) => ({ object_type: "STOCK_PLAN", id: p.id, plan_name: p.name, initial_shares_reserved: String(p.reserved), stock_class_ids: [p.classId] })))],
    ["StockLegends.ocf.json", file("OCF_STOCK_LEGEND_TEMPLATES_FILE", book.legends.map((l) => ({ object_type: "STOCK_LEGEND_TEMPLATE", id: l.id, name: l.name, text: l.text })))],
    ["Transactions.ocf.json", file("OCF_TRANSACTIONS_FILE", tx)],
  ];
  const texts = parts.map(([name, x]): [string, string] => [name, JSON.stringify(x, null, 2)]);
  const ref = (name: string) => [{ filepath: name, md5: md5(texts.find((x) => x[0] === name)![1]) }];
  const manifest = {
    file_type: "OCF_MANIFEST_FILE",
    ocf_version: V,
    as_of: on,
    generated_at: new Date().toISOString(),
    comments: [OCF_NOTICE, "SAFEs, notes, warrants, conversions, reissues, legend changes and stops are in the record package workbook, not here."],
    issuer: { object_type: "ISSUER", id: issuer, legal_name: book.company.name, formation_date: book.company.formed || on, country_of_formation: "US" },
    stakeholders_files: ref("Stakeholders.ocf.json"),
    stock_classes_files: ref("StockClasses.ocf.json"),
    stock_plans_files: ref("StockPlans.ocf.json"),
    stock_legend_templates_files: ref("StockLegends.ocf.json"),
    transactions_files: ref("Transactions.ocf.json"),
    vesting_terms_files: [],
    valuations_files: [],
  };
  return [["Manifest.ocf.json", JSON.stringify(manifest, null, 2)], ...texts];
}
