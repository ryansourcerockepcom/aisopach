// A made-up company to look around in: a small oil and gas producer with founders, two preferred rounds, an option plan,
// SAFEs, transfers, distributions, a vote and messages, so that every screen and report has something in it.

import { addBusinessDays, addDays, addMonths } from "./dates.ts";
import { failed, nextNo, post } from "./ledger.ts";
import { AGREEMENT, type Action, AFFILIATE, type Holder, type Ledgerbook, newBook, newClass, newHolder, newId, RESTRICTED } from "./model.ts";
import { declare, newDistribution } from "./money.ts";
import { CHECKS, complete, newRequest } from "./requests.ts";
import { compose, EVERYONE, TEMPLATES } from "./messages.ts";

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
  b = {
    ...b,
    messages: [notice],
    inquiries: [
      { id: newId("q"), holderId: people.berg.id, received: addDays(on, -6), kind: "transfer", text: "Can you tell me where my sale to Bluestem stands? They have asked for a closing date.", source: "page", replies: [], closed: "" },
      { id: newId("q"), holderId: people.chen.id, received: addDays(on, -30), kind: "payment", text: "Did the July dividend go out by ACH?", source: "page", replies: [{ at: `${addDays(on, -29)}T15:00:00.000Z`, by, text: "Yes, to the account ending 7730. It cleared two days after the pay date." }], closed: addDays(on, -29) },
    ],
    activity: [{ at: `${addDays(on, -10)}T15:00:00.000Z`, by, about: "Messages", what: `Sent the meeting notice to ${notice.deliveries.length} holders` }],
    worth: { projectIds: [], set: "1P", weight: 100, otherAssets: 62_000_000, debt: 4_500_000 },
    updated: at,
  };
  return b;
}
