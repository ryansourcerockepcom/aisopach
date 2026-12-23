// A made-up company to look around in: a small oil and gas producer with founders, two preferred rounds, an option plan,
// SAFEs, transfers, distributions, a vote and messages, so that every screen and report has something in it.

import { addBusinessDays, addDays, addMonths, isBusinessDay } from "./dates.ts";
import { failed, nextNo, post, replay } from "./ledger.ts";
import { AGREEMENT, type Action, AFFILIATE, type Decision, type Holder, type Ledgerbook, type Officer, type ServiceRequest, newBook, newClass, newHolder, newId, RESTRICTED } from "./model.ts";
import { declare, newDistribution } from "./money.ts";
import { CHECKS, complete, newRequest } from "./requests.ts";
import { compose, EVERYONE, TEMPLATES } from "./messages.ts";
import { newLoan } from "./debt.ts";
import { newInterest, newProperty, shareOut } from "./interests.ts";
import { newDoc, newGuest, newRoom, ROOM_FOLDERS } from "./library.ts";
import { draft, folderFor, seal, settle, sign, swap } from "./resolutions.ts";
import { newService, serviceOf } from "./services.ts";

const A = (street: string, city: string, state: string, zip: string, country = "US") => ({ street, city, state, zip, country });

export const DEMO = "lr-demo-";
export const isDemo = (b: Pick<Ledgerbook, "id">) => b.id.startsWith(DEMO);
export function demoBook(on: string, by = "Demo"): Ledgerbook {
  const at = `${on}T15:00:00.000Z`;
  const back = (months: number, days = 0) => addDays(addMonths(on, -months), days);
  let b = newBook("Red Mesa Energy, Inc. (demo)", "corporation", at);
  // A demo stays in this browser: it is never saved to the server, and none of its messages are sent.
  b.id = `${DEMO}${b.id.slice(3)}`;
  b.company = { ...b.company, state: "Delaware", formed: back(62), address: A("1200 Main Street, Suite 400", "Midland", "TX", "79701"), contact: "Dana Whitfield, Corporate Secretary", contactEmail: "holders@redmesa.example", contactPhone: "(555) 010-0140", totalAssets: 38_400_000, authorized: ["Dana Whitfield", "Luis Ortega"] };
  const common = newClass("Common", "CS", "common", { authorized: 20_000_000, par: 0.0001 });
  const a = newClass("Series A Preferred", "PA", "preferred", { authorized: 3_000_000, par: 0.0001, issuePrice: 2.5, convertsTo: common.id, seniority: 1 });
  const bb = newClass("Series B Preferred", "PB", "preferred", { authorized: 2_500_000, par: 0.0001, issuePrice: 6, convertsTo: common.id, seniority: 2 });
  b.classes = [common, a, bb];
  const plan = { id: newId("p"), name: "2022 Equity Plan", classId: common.id, reserved: 1_500_000 };
  b.plans = [plan];
  const full = { eConsent: true, accredited: true, accreditedOn: back(20), tax: { form: "w9" as const, on: back(20), last4: "4821" } };
  const H = (name: string, more: Partial<Holder>) => newHolder(name, { added: back(60), lastContact: back(2), ...more });
  const people = {
    luis: H("Luis Ortega", { ...full, relationship: "founder", email: "luis@redmesa.example", affiliate: true, address: A("88 Juniper Lane", "Midland", "TX", "79705"), tags: ["Board"] }),
    dana: H("Dana Whitfield", { ...full, relationship: "founder", email: "dana@redmesa.example", affiliate: true, address: A("14 Canyon Road", "Santa Fe", "NM", "87501"), tags: ["Board"] }),
    permian: H("Permian Ridge Partners II, L.P.", { ...full, kind: "entity", email: "ops@permianridge.example", affiliate: true, address: A("500 West Texas Avenue", "Midland", "TX", "79701"), tags: ["Lead investor", "Board"] }),
    blue: H("Bluestem Energy Fund, L.P.", { ...full, kind: "entity", email: "funds@bluestem.example", address: A("100 Park Avenue", "Oklahoma City", "OK", "73102"), tags: ["Board"] }),
    hart: H("Eleanor Hart", { ...full, email: "ehart@mail.example", address: A("27 Beacon Street", "Boston", "MA", "02108") }),
    okafor: H("Okafor Family Trust", { ...full, kind: "trust", email: "trustee@okafor.example", address: A("9 Lakeshore Drive", "Chicago", "IL", "60611") }),
    chen: H("Marcus and Lily Chen, as joint tenants", { ...full, kind: "joint", email: "chen@mail.example", address: A("4410 Bellaire Blvd", "Houston", "TX", "77401"), tax: { form: "w9", on: back(20), last4: "7730" } }),
    berg: H("Ingrid Berg", { ...full, email: "ingrid@berg.example", address: A("Storgata 12", "Oslo", "", "0155", "Norway"), tax: { form: "w8", on: back(14), last4: "" } }),
    ira: H("Prairie Trust Company, custodian for Samuel Reed IRA", { ...full, kind: "retirement", email: "", eConsent: false, address: A("300 Kansas Avenue", "Topeka", "KS", "66603") }),
    voss: H("Theodore Voss", { accredited: null, email: "", eConsent: false, address: A("71 Elm Street", "Tulsa", "OK", "74103"), lastContact: back(39), tax: { form: "none", on: "", last4: "" } }),
    price: H("Nadia Price", { ...full, accredited: false, relationship: "employee", email: "nadia@redmesa.example", address: A("602 Mesquite Street", "Odessa", "TX", "79761") }),
    kim: H("Jordan Kim", { ...full, accredited: false, relationship: "employee", email: "jordan@redmesa.example", address: A("18 Sage Court", "Midland", "TX", "79707") }),
    ruiz: H("Alma Ruiz", { accredited: null, eConsent: true, relationship: "employee", email: "alma@redmesa.example", address: A("230 Ohio Avenue", "Midland", "TX", "79701") }),
    lender: H("Llano Street Lending, LLC", { ...full, kind: "entity", email: "loans@llanostreet.example", address: A("12 Wall Street", "Lubbock", "TX", "79401") }),
    seed: H("High Plains Seed, LLC", { ...full, kind: "entity", email: "team@highplains.example", address: A("45 Broadway", "Denver", "CO", "80203") }),
  };
  b.holders = Object.values(people);
  const both = [RESTRICTED.id, AGREEMENT.id];
  const run = (acts: (Action & { date: string; memo?: string })[]) => {
    const r = post(b, acts, by, `${acts[0]!.date}T16:00:00.000Z`);
    if (failed(r)) throw new Error(`demo: ${r.why}`);
    b = r;
  };
  const sec = (prefix: string) => ({ secId: newId("s"), no: nextNo(b, prefix) });
  const issue = (h: Holder, classId: string, prefix: string, qty: number, price: number, date: string, more: Partial<Extract<Action, { type: "issue" }>> = {}) => {
    const s = sec(prefix);
    run([{ type: "issue", date, sec: s, holderId: h.id, classId, qty, price, form: "book", legends: h.affiliate ? [...both, AFFILIATE.id] : both, exemption: "Rule 506(b)", approved: addDays(date, -3), ...more }]);
    return s.secId;
  };
  const vest = (start: string) => ({ start, months: 48, cliff: 12, every: 1 });
  issue(people.luis, common.id, "CS", 3_000_000, 0.0001, back(60), { exemption: "Section 4(a)(2)", form: "cert" });
  issue(people.dana, common.id, "CS", 2_000_000, 0.0001, back(60), { exemption: "Section 4(a)(2)", form: "cert" });
  const hart = issue(people.hart, common.id, "CS", 150_000, 0.5, back(54));
  issue(people.voss, common.id, "CS", 40_000, 0.5, back(54), { form: "cert" });
  issue(people.permian, a.id, "PA", 1_600_000, 2.5, back(42));
  issue(people.okafor, a.id, "PA", 240_000, 2.5, back(42));
  issue(people.chen, a.id, "PA", 100_000, 2.5, back(41));
  issue(people.ira, a.id, "PA", 60_000, 2.5, back(41));
  const grant = (h: Holder, qty: number, strike: number, date: string, fairValue: number, kind: "iso" | "nso" = "iso") => {
    const s = sec("OPT");
    run([{ type: "grant", date, sec: s, holderId: h.id, kind, classId: common.id, qty, strike, expires: addMonths(date, 120), approved: addDays(date, -3), planId: plan.id, vesting: vest(date), fairValue }]);
    return s.secId;
  };
  const nadia = grant(people.price, 240_000, 0.8, back(36), 0.42);
  grant(people.kim, 160_000, 0.8, back(30), 0.44);
  issue(people.blue, bb.id, "PB", 1_200_000, 6, back(18));
  issue(people.permian, bb.id, "PB", 400_000, 6, back(18));
  const berg = issue(people.berg, bb.id, "PB", 50_000, 6, back(18));
  run([{ type: "exercise", date: back(10), secId: nadia, qty: 60_000, sec: sec("CS"), form: "book", legends: both, paid: 48_000 }]);
  run([{ type: "note", date: back(10), sec: sec("NOTE"), holderId: people.lender.id, kind: "note", amount: 1_000_000, cap: 80_000_000, discount: 15, rate: 8, matures: addDays(on, 62), approved: back(10, -4) }]);
  grant(people.ruiz, 90_000, 1.65, back(9), 0.88);
  run([{ type: "note", date: back(7), sec: sec("SAFE"), holderId: people.seed.id, kind: "safe", amount: 750_000, cap: 90_000_000, discount: 0, rate: 0, matures: "", approved: back(7, -4) }]);
  // A finished transfer, and two on the desk.
  const checks = (n: number, day: string) => Object.fromEntries(CHECKS.slice(0, n).map((c) => [c.id, { by, at: `${day}T15:30:00.000Z` }]));
  const start = addBusinessDays(back(4), 1);
  const gift = { ...newRequest(b, { received: start, secId: hart, qty: 25_000, toId: people.okafor.id, reason: "Gift", price: 0, notes: "" }), checks: checks(7, start) };
  b = { ...b, requests: [gift] };
  const done = complete(b, gift.id, addBusinessDays(start, 1), by, { legends: both, form: "book", tacks: true });
  if (failed(done)) throw new Error(`demo: ${done.why}`);
  b = done;
  const left = b.entries.at(-1)!;
  const rest = left.type === "transfer" ? left.balance!.secId : hart;
  b = { ...b, requests: [...b.requests, { ...newRequest(b, { received: on, secId: rest, qty: 40_000, toId: people.chen.id, reason: "Sale", price: 3.1, notes: "Notice of sale went to holders with a right of first refusal." }), checks: checks(3, on), status: "review" }] };
  b = { ...b, requests: [...b.requests, { ...newRequest(b, { received: addDays(on, -6), secId: berg, qty: 50_000, toId: people.blue.id, reason: "Sale", price: 6.4, notes: "" }), checks: checks(2, addDays(on, -5)), status: "review" }] };
  // Two dividends and a vote.
  for (const [i, m] of [[1, 11], [2, 5]] as const) {
    const d = declare(b, { ...newDistribution(b, on), name: `Dividend ${i}`, classIds: b.classes.map((c) => c.id), record: back(m), pay: back(m, 15), approved: back(m, -10), perUnit: i === 1 ? 0.04 : 0.055 });
    d.payments = d.payments.map((p) => (i === 2 && p.holderId === people.voss.id ? { ...p, status: "returned", ref: "Check 2041", on: back(m, 30) } : { ...p, status: "cleared", ref: `ACH ${i}-${p.holderId.slice(-4)}`, on: back(m, 17) }));
    b = { ...b, distributions: [...b.distributions, d] };
  }
  const annual = {
    id: newId("v"),
    title: "the annual meeting of stockholders",
    kind: "meeting" as const,
    record: addDays(on, -12),
    date: addDays(on, 18),
    place: "at 10:00 a.m., 1200 Main Street, Suite 400, Midland, Texas",
    quorum: 50,
    proposals: [
      { id: "v1", title: "Elect Luis Ortega, Dana Whitfield and the two investor nominees as directors", text: "", basis: "cast" as const, need: 50 },
      { id: "v2", title: "Add 500,000 shares to the 2022 Equity Plan", text: "The plan has funded every key hire since 2022.", basis: "outstanding" as const, need: 50 },
    ],
    ballots: {
      [people.luis.id]: { at: `${addDays(on, -4)}T14:10:00.000Z`, by: "holder" as const, choices: { v1: "for" as const, v2: "for" as const } },
      [people.hart.id]: { at: `${addDays(on, -3)}T19:42:00.000Z`, by: "holder" as const, choices: { v1: "for" as const, v2: "against" as const } },
      [people.blue.id]: { at: `${addDays(on, -2)}T16:05:00.000Z`, by: "holder" as const, choices: { v1: "for" as const, v2: "for" as const } },
    },
    closed: false,
  };
  b = { ...b, meetings: [annual] };
  const t = TEMPLATES.find((x) => x.id === "meeting")!;
  const when = `${addDays(on, -10)}T15:00:00.000Z`;
  const notice = compose(b, { subject: t.subject, body: t.body, template: t.id, ack: false, statement: false, meetingId: annual.id }, { ...EVERYONE, filter: "voters" }, { on: addDays(on, -10), meeting: annual }, when);
  notice.deliveries = notice.deliveries.map((d, i) => (d.channel === "letter" ? { ...d, state: "printed" } : i % 3 === 2 ? { ...d, state: "sent" } : { ...d, state: "opened", opened: `${addDays(on, -9)}T13:20:00.000Z` }));
  extras(b, on, by, people);
  b = {
    ...b,
    messages: [notice],
    inquiries: [
      { id: newId("q"), holderId: people.berg.id, received: addDays(on, -6), kind: "transfer", text: "Can you tell me where my sale to Bluestem stands? They have asked for a closing date.", source: "page", replies: [], closed: "" },
      { id: newId("q"), holderId: people.chen.id, received: addDays(on, -30), kind: "payment", text: "Did the July dividend go out by ACH?", source: "page", replies: [{ at: `${addDays(on, -29)}T15:00:00.000Z`, by, text: "Yes, to the account ending 7730. It cleared two days after the pay date." }], closed: addDays(on, -29) },
    ],
    activity: [{ at: `${addDays(on, -10)}T15:00:00.000Z`, by, about: "Messages", what: `Sent the meeting notice to ${notice.deliveries.length} holders` }],
    worth: { projectIds: [], set: "1P", weight: 100, otherAssets: 62_000_000, debt: 0, loans: true },
    updated: at,
  };
  return b;
}

/** Wells with their owners, a bank, documents, a data room and a back office with work in it. */
function extras(b: Ledgerbook, on: string, by: string, who: Record<"luis" | "dana" | "permian" | "blue" | "hart" | "okafor" | "chen" | "berg" | "ira" | "voss" | "price" | "kim" | "ruiz" | "lender" | "seed", Holder>) {
  const back = (months: number, days = 0) => addDays(addMonths(on, -months), days);
  const more = (name: string, x: Partial<Holder>) => {
    const h = newHolder(name, { added: back(30), lastContact: back(3), relationship: "other", eConsent: true, tax: { form: "w9", on: back(20), last4: "3308" }, ...x });
    b.holders.push(h);
    return h;
  };
  const company = more("Red Mesa Energy, Inc.", { kind: "entity", email: "land@redmesa.example", address: A("1200 Main Street, Suite 400", "Midland", "TX", "79701") });
  const ranch = more("Tilden Ranch Family Minerals, LLC", { kind: "entity", email: "minerals@tilden.example", address: A("RR 4, Box 118", "Stanton", "TX", "79782") });
  const cap = more("Copperline Drilling Partners, L.P.", { kind: "entity", relationship: "partner", email: "jib@copperline.example", address: A("801 Cherry Street", "Fort Worth", "TX", "76102") });
  const geo = more("Rosa Delgado", { relationship: "advisor", email: "rosa@delgado.example", address: A("19 Pecan Street", "San Angelo", "TX", "76901") });
  const w1 = newProperty("Tilden 14 No. 1H", { place: "Martin County, Texas", operator: "Red Mesa Energy, Inc.", payout: 7_800_000, recovered: 5_900_000, notes: "Farmout from Copperline. They back in for 25% at payout." });
  const w2 = newProperty("Mesa Verde Unit", { kind: "unit", place: "Lea County, New Mexico", operator: "Red Mesa Energy, Inc." });
  b.properties = [w1, w2];
  const wi = newInterest("wi", { holderId: company.id, before: 100, doc: "Farmout, 2024" });
  const wi2 = newInterest("wi", { holderId: company.id, before: 62.5, doc: "Unit agreement" });
  const post2 = (acts: (Action & { date: string })[]) => {
    const r = post(b, acts, by, `${acts[0]!.date}T16:00:00.000Z`);
    if (failed(r)) throw new Error(`demo: ${r.why}`);
    Object.assign(b, r);
  };
  post2([{ type: "division", date: back(16), propertyId: w1.id, reason: "Farmout and lease", interests: [
    wi,
    newInterest("royalty", { holderId: ranch.id, before: 25, doc: "Lease, vol. 412 p. 88" }),
    newInterest("orri", { holderId: geo.id, before: 2, after: 1, doc: "Assignment of override" }),
    newInterest("reversion", { holderId: cap.id, after: 25, doc: "Farmout, article 5" }),
  ] }]);
  post2([{ type: "division", date: back(22), propertyId: w2.id, reason: "Unit agreement", interests: [
    wi2,
    newInterest("wi", { holderId: cap.id, before: 37.5, doc: "Unit agreement" }),
    newInterest("royalty", { holderId: ranch.id, before: 18.75, doc: "Leases" }),
    newInterest("orri", { holderId: geo.id, before: 1.5, from: wi2.id, doc: "Assignment of override" }),
    newInterest("npi", { holderId: who.lender.id, before: 5, from: wi2.id, doc: "Loan kicker" }),
  ] }]);
  for (const [p, sales] of [[w1, [612_000, 588_500, 571_200]], [w2, [241_300, 238_900, 246_050]]] as const) {
    const x = replay(b).divisions.get(p.id)!;
    sales.forEach((revenue, i) => {
      const costs = Math.round(revenue * 0.21) + 18_400;
      p.statements.push({ id: newId("j"), month: back(4 - i).slice(0, 7), revenue, costs, afterPayout: false, lines: shareOut(x.interests, false, revenue, costs) });
    });
  }
  b.tables = [{ id: newId("n"), name: "Preferred holders only", classIds: b.classes.filter((c) => c.kind === "preferred").map((c) => c.id) }];
  b.loans = [
    newLoan({ lender: "First Basin Bank, N.A.", contact: "Priya Nair, energy lending", email: "pnair@firstbasin.example", phone: "(555) 010-0177", kind: "rbl", rank: 1, commitment: 12_000_000, base: 6_500_000, baseOn: back(3), nextBase: addMonths(back(3), 6), rate: 8.05, rateText: "SOFR + 3.75%", start: back(20), matures: addMonths(on, 28), collateral: "first lien on proved reserves", covenants: [
      { id: newId("v"), name: "Current ratio", test: "min", limit: 1, actual: 1.34, on: back(3) },
      { id: newId("v"), name: "Debt to EBITDAX", test: "max", limit: 3, actual: 2.72, on: back(3) },
      { id: newId("v"), name: "Production hedged, %", test: "min", limit: 50, actual: 58, on: back(3) },
    ], moves: [
      { id: newId("u"), date: back(20), kind: "draw", amount: 3_000_000, note: "Closing" },
      { id: newId("u"), date: back(12), kind: "draw", amount: 1_600_000, note: "Tilden 14 completion" },
      { id: newId("u"), date: back(5), kind: "repay", amount: 400_000, note: "" },
      { id: newId("u"), date: back(1), kind: "interest", amount: 560_000, note: "To date" },
    ] }),
    newLoan({ lender: "Permian Iron Finance", kind: "equipment", rank: 2, commitment: 480_000, rate: 9.5, dayCount: 365, start: back(14), matures: addMonths(on, 34), collateral: "two pumping units", moves: [{ id: newId("u"), date: back(14), kind: "draw", amount: 480_000, note: "" }, { id: newId("u"), date: back(1), kind: "repay", amount: 118_000, note: "" }, { id: newId("u"), date: back(1), kind: "interest", amount: 46_000, note: "" }] }),
  ];
  b.accounts = [{ id: newId("a"), bank: "First Basin Bank, N.A.", name: "Operating", last4: "4410", balance: 1_284_300, on: back(0, -2) }, { id: newId("a"), bank: "First Basin Bank, N.A.", name: "Revenue suspense", last4: "4428", balance: 212_750, on: back(0, -2) }];
  const file = (name: string, size: number, months: number) => ({ id: newId("f"), file: name, type: name.endsWith("pdf") ? "application/pdf" : "application/octet-stream", size, at: `${back(months)}T15:00:00.000Z`, by });
  b.docs = [
    newDoc("Certificate of incorporation", "Formation and bylaws", file("certificate-of-incorporation.pdf", 412_000, 60), { share: "all" }),
    newDoc("Amended and restated bylaws", "Formation and bylaws", file("bylaws.pdf", 688_000, 18), { share: "all" }),
    newDoc("Audited financial statements", "Financial statements", file("audited-financials.pdf", 2_940_000, 8), { share: "all", opened: { [who.hart.id]: `${back(7)}T15:00:00.000Z`, [who.blue.id]: `${back(7)}T18:00:00.000Z` } }),
    newDoc("Stockholders' agreement", "Agreements", file("stockholders-agreement.pdf", 1_310_000, 18), { share: "some", to: [who.permian.id, who.blue.id] }),
    newDoc("Year-end reserves report", "Oil and gas: reserves", file("reserves-report.pdf", 5_720_000, 10)),
    newDoc("Tilden lease and farmout", "Oil and gas: leases and title", file("tilden-farmout.pdf", 3_020_000, 16)),
    newDoc("Credit agreement, First Basin Bank", "Bank and loans", file("credit-agreement.pdf", 4_480_000, 20)),
  ];
  const put = (i: number, f: number) => ({ docId: b.docs![i]!.id, folder: ROOM_FOLDERS[f]! });
  const buyer = newGuest({ name: "Hannah Cole", company: "Westfork Resources", email: "hcole@westfork.example", until: addDays(on, 45), folders: [], download: false, invited: addDays(on, -9), agreed: addDays(on, -8), lastIn: addDays(on, -1) });
  const bank = newGuest({ name: "Omar Haddad", company: "Plains Capital Bank", email: "ohaddad@plainscap.example", until: addDays(on, 45), folders: [ROOM_FOLDERS[1]!, ROOM_FOLDERS[2]!], download: true, invited: addDays(on, -4) });
  const at = (days: number, hour = 15) => `${addDays(on, -days)}T${hour}:10:00.000Z`;
  b.rooms = [{ ...newRoom("Tilden package"), welcome: "Reserves, title and operating data for the Tilden 14 and Mesa Verde properties. Ask anything here: we answer within two business days.", open: true,
    items: [put(0, 0), put(2, 1), put(4, 2), put(5, 4), put(6, 6)], guests: [buyer, bank],
    questions: [{ id: newId("q"), guestId: buyer.id, at: at(3), text: "Is the Copperline back-in calculated before or after severance tax?", answer: "", everyone: false }],
    log: [{ at: at(8), guestId: buyer.id, do: "enter", what: "" }, { at: at(8), guestId: buyer.id, do: "agree", what: "" }, { at: at(8, 16), guestId: buyer.id, do: "doc", what: "Year-end reserves report" }, { at: at(3), guestId: buyer.id, do: "enter", what: "" }, { at: at(3), guestId: buyer.id, do: "doc", what: "Tilden lease and farmout" }, { at: at(3), guestId: buyer.id, do: "ask", what: "" }, { at: at(1), guestId: buyer.id, do: "enter", what: "" }, { at: at(1), guestId: buyer.id, do: "doc", what: "Year-end reserves report" }] }];
  const seatFor = (name: string, role: Officer["role"], title: string, months: number): Officer => ({ id: newId("o"), name, email: `${name.split(" ")[0]!.toLowerCase()}@redmesa.example`, role, title, from: back(months), until: "" });
  b.officers = [seatFor("Luis Ortega", "director", "Director", 60), seatFor("Dana Whitfield", "director", "Director", 60), seatFor("Priscilla Boone", "director", "Director", 42), seatFor("Luis Ortega", "officer", "Chief Executive Officer", 60), seatFor("Dana Whitfield", "officer", "Secretary", 60)];
  // One resolution signed with its follow-ups under way, and one out for signing.
  const decide = (items: Decision[], date: string, said: string, signed: number) => {
    let r = seal(b, draft(b, items, { said, date, on: date, by }));
    r = { ...r, created: `${date}T14:00:00.000Z`, signers: r.signers.map((s) => ({ ...s, sent: `${date}T14:05:00.000Z` })) };
    for (const [i, s] of r.signers.slice(0, signed).entries()) r = sign(r, s.id, { at: `${addDays(date, i)}T1${6 + i}:20:00.000Z`, how: "link", name: s.name, mark: [], by: s.email });
    Object.assign(b, swap(b, settle(b, r, date)));
    return r.id;
  };
  const done = decide([{ kind: "bank", fields: { bank: "First Basin Bank, N.A.", signers: "Luis Ortega and Dana Whitfield", rule: "Any one of them", over: "50000", kinds: "Operating, Revenue suspense" } }], addDays(on, -12), "Open operating and suspense accounts at First Basin Bank", 3);
  b.resolutions = b.resolutions!.map((r) => (r.id === done ? { ...r, docId: `d-${r.id}`, todos: r.todos.map((t) => (t.id === "cert" ? { ...t, done: { by, at: `${addDays(on, -8)}T15:00:00.000Z` } } : t)) } : r));
  b.docs.push(newDoc(`${b.resolutions[0]!.no} ${b.resolutions[0]!.title}`, folderFor(b.resolutions[0]!), file("bank-resolution.pdf", 38_000, 0), { id: `d-${done}`, date: addDays(on, -10), note: b.resolutions[0]!.signers.map((x) => x.name).join(", ") }));
  decide([{ kind: "officer", fields: { who: "Nadia Price", title: "Chief Financial Officer", email: "nadia@redmesa.example" } }], addDays(on, -2), "Appoint Nadia Price as CFO", 1);
  b.desk = { auto: true, second: false, agents: [{ id: "demo-1", name: "Mina Okoro" }, { id: "demo-2", name: "Paul Reyes" }] };
  b.logins = [who.hart.id, who.chen.id, who.berg.id, who.blue.id, who.permian.id];
  b.service = [];
  /** That many business days ago. */
  const ago = (n: number) => {
    let d = on;
    for (let i = 0; i < n; i++) do d = addDays(d, -1); while (!isBusinessDay(d));
    return d;
  };
  const ask = (kind: string, h: Holder, days: number, fields: Record<string, string>, x: Partial<ServiceRequest> = {}) => {
    const s = serviceOf(kind);
    const files = s.papers.filter((p) => p.need).map((p) => ({ id: newId("u"), file: `${p.id}.pdf`, type: "application/pdf", size: 240_000, paper: p.id }));
    b.service!.push(newService(b, { kind, holderId: h.id, received: ago(days), source: "page", fields, files, ...x }));
  };
  const pos = (h: Holder) => [...replay(b).secs.values()].find((s) => s.holderId === h.id && !s.closed)?.no ?? "";
  ask("address", who.hart, 14, { street: "41 Marlborough Street, Apt 3", city: "Boston", state: "MA", zip: "02116" }, { status: "done", closed: ago(13), outcome: "New address on the record.", checks: { person: { by: "Mina Okoro", at: at(12) }, old: { by: "Mina Okoro", at: at(12) } } });
  ask("trust", who.hart, 1, { position: pos(who.hart), to: "Eleanor Hart Revocable Trust", toAddress: "41 Marlborough Street, Apt 3, Boston, MA 02116", toEmail: "ehart@mail.example", qty: "50000" }, { urgent: true });
  ask("lost", who.voss, 2, { position: pos(who.voss), how: "Lost when we moved house in the spring." }, { source: "letter", status: "waiting", files: [], thread: [{ at: at(1), by: "Paul Reyes", from: "desk", text: "Please send the notarized affidavit of loss. We have put a stop on the certificate meanwhile.", inside: false }] });
  ask("deposit", who.chen, 0, { bank: "First Basin Bank", kind: "Checking", last4: "7730" });
  ask("assign", geo, 3, { property: w1.name, to: "Delgado Family Royalty, LLC", toAddress: "19 Pecan Street, San Angelo, TX 76901", part: "All of it", effective: on }, { status: "review", checks: { person: { by: "Mina Okoro", at: at(1) } } });
  ask("taxform", who.ruiz, 0, { form: "W-9", signed: on });
}
