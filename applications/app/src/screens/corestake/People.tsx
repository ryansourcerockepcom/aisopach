// Holders: the list, changing many at once, and one person's whole record.

import { useMemo, useState } from "react";
import { download } from "../../exportgate.ts";
import { currentOwners, isInactive, lastSeen } from "../../corestake/compliance.ts";
import { capTable, replay } from "../../corestake/ledger.ts";
import { type Holder, type HolderKind, newHolder, type Relationship, type TaxForm } from "../../corestake/model.ts";
import { INTEREST, interestsOf } from "../../corestake/interests.ts";
import { sees } from "../../corestake/library.ts";
import { serviceOf, STATUS as SERVICE_STATUS } from "../../corestake/services.ts";
import { statementLines, statementsPdf } from "../../corestake/output.ts";
import { subjectOf } from "../../corestake/messages.ts";
import { engagement, HOLDER_KIND, nameOf, RELATION, say, STATE } from "../../corestake/reports.ts";
import { revokePage } from "../../corestake/server.ts";
import { packetFor } from "../../corestake/portal.ts";
import { HolderPage } from "./HolderPage.tsx";
import { decimal } from "./Interests.tsx";
import { type Ctx, Dialog, Empty, N, pct, Pick, slug, Tag, Text, Tick, usd, Why } from "./ui.tsx";

const kinds = Object.entries(HOLDER_KIND) as [HolderKind, string][];
const relations = Object.entries(RELATION) as [Relationship, string][];
const taxes: [TaxForm, string][] = [["none", "None on file"], ["w9", "W-9"], ["w8", "W-8"]];

/** What a holder's record is missing, in a word each. */
const gaps = (h: Holder) => [!h.email && "email", !(h.address.street && h.address.city) && "address", h.tax.form === "none" && "tax form", h.accredited == null && "accredited status"].filter((x): x is string => !!x);

export function People({ c }: { c: Ctx }) {
  const [open, setOpen] = useState<string | null>(c.aim.holder ?? null);
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"now" | "gaps" | "quiet" | "past" | "picked">(c.aim.only ? "picked" : "now");
  const [sel, setSel] = useState<Set<string>>(new Set(c.aim.only));
  const [adding, setAdding] = useState(false);
  const { book, on } = c;
  const cap = useMemo(() => capTable(book, replay(book, on)), [book, on]);
  const own = useMemo(() => new Map(cap.rows.map((r) => [r.holderId, r])), [cap]);
  const live = useMemo(() => currentOwners(replay(book, on)), [book, on]);
  if (open) {
    const h = book.holders.find((x) => x.id === open);
    if (h) return <Person c={c} h={h} onBack={() => setOpen(null)} />;
  }
  const w = q.trim().toLowerCase();
  const list = book.holders
    .filter((h) => (show === "past" ? !live.has(h.id) : show === "gaps" ? live.has(h.id) && gaps(h).length > 0 : show === "quiet" ? live.has(h.id) && isInactive(h, on) : show === "picked" ? (c.aim.only ?? []).includes(h.id) : live.has(h.id)))
    .filter((h) => !w || [h.name, h.email, h.address.city, h.address.state, ...h.tags].some((x) => x.toLowerCase().includes(w)))
    .sort((a, b) => (own.get(b.id)?.full ?? 0) - (own.get(a.id)?.full ?? 0) || a.name.localeCompare(b.name));
  const all = list.length > 0 && list.every((h) => sel.has(h.id));
  return (
    <section>
      <div className="lrhead">
        <h1>Holders</h1>
        <div className="lracts">
          <button type="button" className="primary" onClick={() => setAdding(true)}>
            Add a holder
          </button>
        </div>
      </div>
      <div className="lrtools">
        <input type="search" className="lrfind" placeholder="Name, email, city or tag" aria-label="Find a holder" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="lrchips" role="group" aria-label="Which holders">
          {([["now", "Current"], ["gaps", "Something missing"], ["quiet", "Silent 18 months"], ["past", "No holding now"], ...(c.aim.only ? [["picked", "From the alert"] as const] : [])] as const).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={show === k} className={show === k ? "on" : ""} onClick={() => setShow(k)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {sel.size > 0 && <Bulk c={c} ids={[...sel]} onDone={() => setSel(new Set())} />}
      <div className="lrtable">
        <div className="lrscroll">
          <table className="grid">
            <thead>
              <tr>
                <th>
                  <input type="checkbox" aria-label="Pick everyone listed" checked={all} onChange={() => setSel(all ? new Set() : new Set(list.map((h) => h.id)))} />
                </th>
                <th>Holder</th>
                <th>Relationship</th>
                <th className="n">Fully diluted</th>
                <th className="n">Owns</th>
                <th>Reached by</th>
                <th>Last contact</th>
                <th>Missing</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(0, 500).map((h) => {
                const r = own.get(h.id);
                const g = gaps(h);
                return (
                  <tr key={h.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Pick ${h.name}`}
                        checked={sel.has(h.id)}
                        onChange={(e) => {
                          const n = new Set(sel);
                          if (e.target.checked) n.add(h.id);
                          else n.delete(h.id);
                          setSel(n);
                        }}
                      />
                    </td>
                    <td>
                      <button type="button" className="lrlink" onClick={() => setOpen(h.id)}>
                        {h.name}
                      </button>
                      {h.tags.map((t) => (
                        <Tag key={t} kind="soft">
                          {t}
                        </Tag>
                      ))}
                    </td>
                    <td>{RELATION[h.relationship]}</td>
                    <td className="n">{N(r?.full ?? 0)}</td>
                    <td className="n">{pct(cap.full ? (100 * (r?.full ?? 0)) / cap.full : 0)}</td>
                    <td>{h.undeliverable ? <Tag kind="bad">Mail came back</Tag> : h.eConsent && h.email ? "Email" : "Letter"}</td>
                    <td>{isInactive(h, on) ? <Tag kind="warn">{lastSeen(h)}</Tag> : lastSeen(h)}</td>
                    <td>{g.join(", ")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!list.length && <Empty>No holders here.</Empty>}
        {list.length > 500 && <p className="lrdim">The first 500 of {N(list.length)}. Type a name to find anyone else.</p>}
      </div>
      {adding && (
        <NewHolder
          c={c}
          onClose={(id) => {
            setAdding(false);
            if (id) setOpen(id);
          }}
        />
      )}
    </section>
  );
}

/** One change for everyone picked. */
function Bulk({ c, ids, onDone }: { c: Ctx; ids: string[]; onDone: () => void }) {
  const [what, setWhat] = useState<"relationship" | "accredited" | "tax" | "consent" | "affiliate" | "tag" | "untag" | "contact">("accredited");
  const [val, setVal] = useState("yes");
  const opts: Record<string, readonly (readonly [string, string])[]> = {
    relationship: relations, accredited: [["yes", "Yes"], ["no", "No"], ["unknown", "Not known"]], tax: taxes, consent: [["yes", "By email"], ["no", "By letter"]], affiliate: [["yes", "Yes"], ["no", "No"]],
  };
  const apply = () => {
    const f = (h: Holder): Holder => {
      if (what === "relationship") return { ...h, relationship: val as Relationship };
      if (what === "accredited") return { ...h, accredited: val === "yes" ? true : val === "no" ? false : null, accreditedOn: val === "unknown" ? "" : c.on };
      if (what === "tax") return { ...h, tax: { ...h.tax, form: val as TaxForm, on: val === "none" ? "" : c.on } };
      if (what === "consent") return { ...h, eConsent: val === "yes" };
      if (what === "affiliate") return { ...h, affiliate: val === "yes" };
      if (what === "contact") return { ...h, lastContact: val };
      const t = val.trim();
      return { ...h, tags: what === "untag" ? h.tags.filter((x) => x !== t) : t && !h.tags.includes(t) ? [...h.tags, t] : h.tags };
    };
    const names: Record<string, string> = { relationship: "relationship", accredited: "accredited status", tax: "tax form on file", consent: "notices by", affiliate: "affiliate", tag: "added tag", untag: "removed tag", contact: "last contact" };
    c.change((b) => ({ ...b, holders: b.holders.map((h) => (ids.includes(h.id) ? f(h) : h)) }), "Holders", `Changed ${names[what]} to ${opts[what]?.find((o) => o[0] === val)?.[1] ?? val} for ${ids.length}: ${ids.slice(0, 8).map((i) => nameOf(c.book, i)).join("; ")}${ids.length > 8 ? "; and more" : ""}`);
    c.say(`Changed ${ids.length}.`);
    onDone();
  };
  return (
    <div className="lrbulk">
      <b>{ids.length} picked</b>
      <select
        aria-label="What to change"
        value={what}
        onChange={(e) => {
          const w = e.target.value as typeof what;
          setWhat(w);
          setVal(opts[w]?.[0]?.[0] ?? (w === "contact" ? c.on : ""));
        }}
      >
        <option value="accredited">Accredited</option>
        <option value="relationship">Relationship</option>
        <option value="tax">Tax form on file</option>
        <option value="consent">Notices</option>
        <option value="affiliate">Affiliate</option>
        <option value="contact">Last contact</option>
        <option value="tag">Add a tag</option>
        <option value="untag">Remove a tag</option>
      </select>
      {opts[what] ? (
        <select aria-label="To" value={val} onChange={(e) => setVal(e.target.value)}>
          {opts[what].map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      ) : (
        <input aria-label="To" type={what === "contact" ? "date" : "text"} value={val} onChange={(e) => setVal(e.target.value)} />
      )}
      <button type="button" className="primary" onClick={apply} disabled={!val.trim()}>
        Change them
      </button>
      <button type="button" onClick={() => c.go("messages", { only: ids, template: "blank" })}>
        Write to them
      </button>
      <button type="button" onClick={() => download(`${slug(c.book.company.name)}-statements-${c.on}.pdf`, statementsPdf(c.book, ids, c.on), "application/pdf")}>
        Statements, PDF
      </button>
      <button type="button" onClick={onDone}>
        Clear
      </button>
    </div>
  );
}

function NewHolder({ c, onClose }: { c: Ctx; onClose: (id?: string) => void }) {
  const [h, setH] = useState(() => newHolder("", { added: c.on }));
  const [why, setWhy] = useState("");
  return (
    <Dialog title="Add a holder" onClose={() => onClose()}>
      <HolderForm h={h} set={(x) => setH({ ...h, ...x })} />
      <Why>{why}</Why>
      <footer>
        <button
          type="button"
          className="primary"
          onClick={() => {
            const name = h.name.trim();
            if (!name) return setWhy("Give the name, exactly as it should be registered.");
            if (c.book.holders.some((x) => x.name.toLowerCase() === name.toLowerCase())) return setWhy("There is already a holder with that name. Use theirs, or add something that tells them apart.");
            c.change((b) => ({ ...b, holders: [...b.holders, { ...h, name }] }), name, "Added as a holder");
            onClose(h.id);
          }}
        >
          Add
        </button>
      </footer>
    </Dialog>
  );
}

function HolderForm({ h, set }: { h: Holder; set: (x: Partial<Holder>) => void }) {
  const a = h.address;
  const addr = (x: Partial<typeof a>) => set({ address: { ...a, ...x } });
  return (
    <>
      <div className="lrgrid">
        <Text label="Name of record" value={h.name} set={(name) => set({ name })} wide placeholder="Exactly as it should read on a certificate" />
        <Pick label="Type" value={h.kind} set={(kind) => set({ kind })} options={kinds} />
        <Pick label="Relationship" value={h.relationship} set={(relationship) => set({ relationship })} options={relations} />
        <Text label="Email" type="email" value={h.email} set={(email) => set({ email })} />
        <Text label="Phone" value={h.phone} set={(phone) => set({ phone })} />
        <Text label="Street" value={a.street} set={(street) => addr({ street })} wide />
        <Text label="City" value={a.city} set={(city) => addr({ city })} />
        <Text label="State" value={a.state} set={(state) => addr({ state })} />
        <Text label="Zip" value={a.zip} set={(zip) => addr({ zip })} />
        <Text label="Country" value={a.country} set={(country) => addr({ country })} />
        <Pick label="Accredited investor" value={h.accredited == null ? "" : h.accredited ? "y" : "n"} set={(v) => set({ accredited: v === "" ? null : v === "y" })} options={[["", "Not known"], ["y", "Yes"], ["n", "No"]]} />
        <Text label="Status checked on" type="date" value={h.accreditedOn} set={(accreditedOn) => set({ accreditedOn })} />
        <Pick label="Tax form on file" value={h.tax.form} set={(form) => set({ tax: { ...h.tax, form } })} options={taxes} />
        <Text label="Form dated" type="date" value={h.tax.on} set={(on) => set({ tax: { ...h.tax, on } })} />
        <Text label="Tax ID, last four only" value={h.tax.last4} set={(v) => set({ tax: { ...h.tax, last4: v.replace(/\D/g, "").slice(-4) } })} hint="Never type the whole number here" />
        <Text label="Last contact" type="date" value={h.lastContact} set={(lastContact) => set({ lastContact })} />
        <Text label="Tags, with commas" value={h.tags.join(", ")} set={(v) => set({ tags: v.split(",").map((x) => x.trimStart()).filter((x, i, l) => x || i === l.length - 1) })} wide />
      </div>
      <div className="lrticks">
        <Tick label="Agreed to notices by email" on={h.eConsent} set={(eConsent) => set({ eConsent })} />
        <Tick label="Affiliate of the company" on={h.affiliate} set={(affiliate) => set({ affiliate })} />
        <Tick label="Mail or email came back" on={h.undeliverable} set={(undeliverable) => set({ undeliverable })} />
        <Tick label="Deceased" on={h.deceased} set={(deceased) => set({ deceased })} />
      </div>
      <label className="lrfield wide">
        <span>Notes (never shown to the holder)</span>
        <textarea rows={3} value={h.notes} onChange={(e) => set({ notes: e.target.value })} />
      </label>
    </>
  );
}
const LABEL: Partial<Record<keyof Holder, string>> = { name: "name", kind: "type", relationship: "relationship", email: "email", phone: "phone", address: "address", accredited: "accredited status", accreditedOn: "accredited date", affiliate: "affiliate", tax: "tax form", eConsent: "consent to email", lastContact: "last contact", undeliverable: "returned mail", deceased: "deceased", tags: "tags", notes: "notes" };
const words = (v: unknown): string => (v == null ? "not known" : typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "object" ? Object.values(v).filter(Boolean).join(" ") || "none" : String(v) || "none");

function Person({ c, h, onBack }: { c: Ctx; h: Holder; onBack: () => void }) {
  const { book, on } = c;
  const [edit, setEdit] = useState<Holder | null>(null);
  const [peek, setPeek] = useState(false);
  const [why, setWhy] = useState("");
  const st = replay(book, on);
  const cap = capTable(book, st);
  const r = cap.rows.find((x) => x.holderId === h.id);
  const e = engagement(book, h.id, on);
  const now = replay(book);
  const mine = new Set([...now.secs.values()].filter((s) => s.holderId === h.id).map((s) => s.id));
  const touched = book.entries.filter((x) => ("holderId" in x && x.holderId === h.id) || ("to" in x && x.to === h.id) || ("secId" in x && mine.has(x.secId)));
  const mail = book.messages.flatMap((m) => m.deliveries.filter((d) => d.holderId === h.id).map((d) => ({ m, d }))).reverse();
  const paid = book.distributions.flatMap((d) => (d.declared ? d.payments.filter((p) => p.holderId === h.id).map((p) => ({ d, p })) : [])).reverse();
  const interests = interestsOf(book, st.divisions, h.id);
  const asked = (book.service ?? []).filter((x) => x.holderId === h.id).reverse();
  const docs = (book.docs ?? []).filter((d) => sees(d, h.id));
  const login = !!book.logins?.includes(h.id);
  const invite = () => c.note([{ to: h.email, subject: `Your ${book.company.name} holdings online`, text: `${h.name},\n\n${book.company.name} has given you a login. You can see what you own, read documents, vote, and send requests. Sign in with this email address and the code we send you. There is no password.` }]);
  const save = () => {
    if (!edit) return;
    const next = { ...edit, name: edit.name.trim(), tags: edit.tags.map((t) => t.trim()).filter(Boolean) };
    if (!next.name) return setWhy("The name cannot be empty.");
    const diff = (Object.keys(LABEL) as (keyof Holder)[]).filter((k) => JSON.stringify(h[k]) !== JSON.stringify(next[k]));
    if (diff.length)
      c.change(
        (b) => ({ ...b, holders: b.holders.map((x) => (x.id === h.id ? { ...x, ...Object.fromEntries(diff.map((k) => [k, next[k]])) } : x)) }),
        next.name,
        diff.map((k) => (k === "notes" ? "Changed the notes" : `Changed ${LABEL[k]} from ${words(h[k])} to ${words(next[k])}`)).join("; "),
      );
    setEdit(null);
    setWhy("");
  };
  return (
    <section>
      <button type="button" className="lrback" onClick={onBack}>
        Back to holders
      </button>
      <div className="lrhead">
        <h1>{h.name}</h1>
        <div className="lracts">
          <button type="button" className="primary" onClick={() => c.go("messages", { only: [h.id], template: "blank" })}>
            Write to them
          </button>
          <button type="button" onClick={() => c.go("securities", { holder: h.id })}>
            Issue or grant
          </button>
          <button type="button" onClick={() => download(`${slug(h.name)}-statement-${on}.pdf`, statementsPdf(book, [h.id], on), "application/pdf")}>
            Statement, PDF
          </button>
          <button type="button" onClick={() => setPeek(true)}>
            See their page
          </button>
        </div>
      </div>
      <div className="kpis">
        <div className="kpi">
          <span className="label">Owns, fully diluted</span>
          <span className="num">{pct(cap.full ? (100 * (r?.full ?? 0)) / cap.full : 0)}</span>
          <small className="lrdim">{N(r?.full ?? 0)} shares or units</small>
        </div>
        <div className="kpi">
          <span className="label">Votes</span>
          <span className="num">{pct(cap.votes ? (100 * (r?.votes ?? 0)) / cap.votes : 0)}</span>
          <small className="lrdim">{N(r?.votes ?? 0)}</small>
        </div>
        <div className="kpi">
          <span className="label">Paid to them</span>
          <span className="num">{usd(paid.reduce((a, x) => a + x.p.net, 0), 0)}</span>
          <small className="lrdim">
            in {paid.length} payment{paid.length === 1 ? "" : "s"}
          </small>
        </div>
        <div className="kpi">
          <span className="label">Engagement</span>
          <span className="num">{e.score == null ? "Not yet" : `${e.score} / 100`}</span>
          <small className="lrdim">
            opened {e.opened} of {e.sent}, voted {e.voted} of {e.asked}
          </small>
        </div>
      </div>
      <div className="lrtwo">
        <div className="panel lrcard">
          <h2>What they hold</h2>
          <Lines rows={statementLines(book, h.id, on)} />
          {interests.length > 0 && (
            <>
              <h3>Oil and gas interests</h3>
              <div className="lrscroll">
                <table className="grid">
                  <thead>
                    <tr>
                      <th>Property</th>
                      <th>Interest</th>
                      <th>Decimal now</th>
                    </tr>
                  </thead>
                  <tbody>
                    {interests.map((x, k) => {
                      const v = x.payout ? x.after : x.before;
                      return (
                        <tr key={k}>
                          <td>
                            <button type="button" className="lrlink" onClick={() => c.go("interests", { property: x.property.id })}>
                              {x.property.name}
                            </button>
                          </td>
                          <td>{INTEREST[x.kind]}</td>
                          <td>{v.profit ? `${v.profit}% of profit` : decimal(v.revenue)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <h3>History</h3>
          <ol className="lrtimeline">
            {[...touched].reverse().slice(0, 40).map((x) => (
              <li key={x.id} className={now.voided.has(x.id) ? "void" : ""}>
                <time>{x.date}</time>
                {say(book, x, now)}
              </li>
            ))}
          </ol>
        </div>
        <div className="panel lrcard">
          <div className="lrhead small">
            <h2>Details</h2>
            {!edit && (
              <button type="button" onClick={() => setEdit(structuredClone(h))}>
                Change
              </button>
            )}
          </div>
          {edit ? (
            <>
              <HolderForm h={edit} set={(x) => setEdit({ ...edit, ...x })} />
              <Why>{why}</Why>
              <div className="lracts">
                <button type="button" className="primary" onClick={save}>
                  Save
                </button>
                <button type="button" onClick={() => setEdit(null)}>
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <dl className="lrdl">
              {(
                [
                  ["Type", `${HOLDER_KIND[h.kind]}, ${RELATION[h.relationship].toLowerCase()}`],
                  ["Email", h.email || "None"],
                  ["Phone", h.phone || "None"],
                  ["Address", [h.address.street, h.address.city, h.address.state, h.address.zip, h.address.country === "US" ? "" : h.address.country].filter(Boolean).join(", ") || "None"],
                  ["Notices", h.eConsent && h.email ? "By email" : "By letter"],
                  ["Accredited", h.accredited == null ? "Not known" : `${h.accredited ? "Yes" : "No"}${h.accreditedOn ? `, checked ${h.accreditedOn}` : ""}`],
                  ["Tax form", h.tax.form === "none" ? "None on file" : `${h.tax.form === "w9" ? "W-9" : "W-8"}${h.tax.on ? `, ${h.tax.on}` : ""}${h.tax.last4 ? `, ID ends ${h.tax.last4}` : ""}`],
                  ["Last contact", lastSeen(h) || "Never"],
                  ["Affiliate", h.affiliate ? "Yes" : "No"],
                  ...(h.deceased ? [["Deceased", "Yes"]] : []),
                  ...(h.tags.length ? [["Tags", h.tags.join(", ")]] : []),
                  ...(h.notes ? [["Notes", h.notes]] : []),
                ] as [string, string][]
              ).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          )}
          <h3>Their login</h3>
          <p className="lrdim">{login ? `They sign in at ${location.origin}/holder with ${h.email} and a code sent to it.` : "With a login they see their holdings and documents, vote, and send requests and papers. All it takes is their email: no password, no account."}</p>
          <div className="lracts">
            {login ? (
              <>
                {c.live && (
                  <button type="button" onClick={() => void invite().then((no) => c.say(no ?? "Emailed."))}>
                    Email them how to sign in
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    c.change((b) => ({ ...b, logins: b.logins?.filter((x) => x !== h.id) }), h.name, "Ended their login");
                    if (c.session && c.live) void c.flush().then(() => revokePage(c.session!, c.sid(), h.id)).then(() => c.say("Their login and any links to their page are closed."), () => c.say("The server could not be reached, so their login may still work. Try again."));
                  }}
                  >
                  End their login
                </button>
              </>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={!h.email}
                onClick={() => {
                  c.change((b) => ({ ...b, logins: [...(b.logins ?? []), h.id] }), h.name, "Gave them a login");
                  if (c.live) void invite().then((no) => c.say(no ?? "They have a login, and an email saying how to use it."));
                }}
              >
                Give them a login
              </button>
            )}
          </div>
          {!h.email && <p className="lrdim">They need an email address first.</p>}
          {asked.length > 0 && (
            <>
              <h3>Requests</h3>
              <ol className="lrtimeline">
                {asked.map((r) => (
                  <li key={r.id}>
                    <time>{r.received}</time>
                    <button type="button" className="lrlink" onClick={() => c.go("desk", { request: r.id })}>
                      R-{r.no}: {serviceOf(r.kind).title}
                    </button>{" "}
                    <Tag kind={r.status === "done" ? "good" : "soft"}>{SERVICE_STATUS[r.status]}</Tag>
                  </li>
                ))}
              </ol>
            </>
          )}
          {docs.length > 0 && (
            <>
              <h3>Documents they see</h3>
              <ul className="lrplain">
                {docs.map((d) => (
                  <li key={d.id}>
                    {d.name} <span className="lrdim">{d.opened[h.id] ? `opened ${d.opened[h.id]!.slice(0, 10)}` : "not opened"}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {(h.undeliverable || !!h.searches?.length) && <Searches c={c} h={h} />}
          <h3>Messages</h3>
          {!mail.length && <Empty>None yet.</Empty>}
          <ol className="lrtimeline">
            {mail.slice(0, 20).map(({ m, d }) => (
              <li key={m.id}>
                <time>{m.created.slice(0, 10)}</time>
                {subjectOf(book, m)} <Tag kind={d.state === "failed" ? "bad" : d.opened ? "good" : "soft"}>{d.acknowledged ? "Confirmed" : STATE[d.state]}</Tag>
              </li>
            ))}
          </ol>
          {c.live && mail.some(({ d }) => d.channel === "email" && d.state !== "queued" && d.state !== "failed") && (
            <button
              type="button"
              onClick={() =>
                c.session &&
                void revokePage(c.session, c.sid(), h.id).then(
                  () => {
                    c.change((b) => b, h.name, "Closed every link to their page");
                    c.say("Every link they had is closed. The next email carries a new one.");
                  },
                  () => c.say("The links could not be closed. Try again."),
                )
              }
            >
              Close their page links
            </button>
          )}
        </div>
      </div>
      {peek && (
        <Dialog title={`What ${h.name} sees`} onClose={() => setPeek(false)} wide>
          <HolderPage view={{ page: packetFor(book, h, on), votes: {}, acks: [], wrote: [] }} />
        </Dialog>
      )}
    </section>
  );
}
/** What was done to find someone whose mail comes back. A registered agent has to search, and report it. */
function Searches({ c, h }: { c: Ctx; h: Holder }) {
  const [where, setWhere] = useState("");
  const log = (found: boolean) => {
    c.change((b) => ({ ...b, holders: b.holders.map((x) => (x.id === h.id ? { ...x, searches: [...(x.searches ?? []), { on: c.on, where: where.trim(), found }] } : x)) }), h.name, `Searched ${where.trim()}: ${found ? "found an address" : "nothing found"}`);
    setWhere("");
  };
  return (
    <>
      <h3>Searches for them</h3>
      <ol className="lrtimeline">
        {h.searches?.map((s, i) => (
          <li key={i}>
            <time>{s.on}</time>
            {s.where}: {s.found ? "found an address" : "nothing found"}
          </li>
        ))}
      </ol>
      <Text label="Searched in" value={where} set={setWhere} placeholder="Database, records office, last known phone" />
      <div className="lracts">
        <button type="button" disabled={!where.trim()} onClick={() => log(true)}>
          Found an address
        </button>
        <button type="button" disabled={!where.trim()} onClick={() => log(false)}>
          Nothing found
        </button>
      </div>
    </>
  );
}

export function Lines({ rows }: { rows: ReturnType<typeof statementLines> }) {
  if (!rows.length) return <Empty>Nothing at this date.</Empty>;
  return (
    <div className="lrscroll">
      <table className="grid">
        <thead>
          <tr>
            <th>Number</th>
            <th>Security</th>
            <th className="n">Quantity</th>
            <th>Issued</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((l) => (
            <tr key={l.no}>
              <td>{l.no}</td>
              <td>{l.what}</td>
              <td className="n">{N(l.qty)}</td>
              <td>{l.issued}</td>
              <td className="long">{l.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
