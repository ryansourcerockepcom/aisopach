// Distributions, and meetings with their votes.

import { useState } from "react";
import { download } from "../../exportgate.ts";
import { isDate } from "../../corestake/dates.ts";
import { type Choice, type Distribution, type Meeting, newId, type Payment, type PayStatus } from "../../corestake/model.ts";
import { declare, newDistribution, payees, perUnitFor, totals } from "../../corestake/money.ts";
import { tableCsv, tableSheet } from "../../corestake/output.ts";
import { addressLine, className, nameOf, REPORTS, runReport, type Table } from "../../corestake/reports.ts";
import { result } from "../../corestake/votes.ts";
import { xlsx } from "../../xlsx.ts";
import { type Ctx, Dialog, Empty, N, Num, pct, Pick, price, slug, Tag, Text, Tick, usd, Why, XLSX_MIME } from "./ui.tsx";

const PAY: Record<PayStatus, string> = { due: "Due", sent: "Sent", cleared: "Cleared", returned: "Came back" };
const KIND = { dividend: "Dividend", return: "Return of capital", partner: "Partner or member distribution" } as const;

export function Distributions({ c }: { c: Ctx }) {
  const { book, on } = c;
  const [draft, setDraft] = useState<Distribution | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const d = book.distributions.find((x) => x.id === open);
  if (d) return <Paid c={c} d={d} onBack={() => setOpen(null)} />;
  const year = Number(on.slice(0, 4));
  return (
    <section>
      <div className="lrhead">
        <h1>Distributions</h1>
        <div className="lracts">
          <button type="button" className="primary" disabled={!book.classes.length} onClick={() => setDraft({ ...newDistribution(book, on), classIds: book.classes.map((k) => k.id) })}>
            New distribution
          </button>
          {[year - 1, year].map((y) => (
            <button key={y} type="button" onClick={() => download(`${slug(book.company.name)}-tax-${y}.xlsx`, xlsx([tableSheet(runReport(REPORTS.find((r) => r.id === "tax")!, book, { asOf: on, from: on, year: y, projects: [] }))]), XLSX_MIME)}>
              {y} tax figures, Excel
            </button>
          ))}
        </div>
      </div>
      <p className="lrdim">Holders of record at the close of the record date are paid. Tax is held back where a form is missing. Your bank makes the payments, from the payment file.</p>
      {book.distributions.length ? (
        <div className="lrtable">
          <div className="lrscroll">
            <table className="grid">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Kind</th>
                  <th>Record</th>
                  <th>Pay</th>
                  <th className="n">Each</th>
                  <th className="n">Holders</th>
                  <th className="n">Net paid</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {[...book.distributions].reverse().map((x) => {
                  const back = x.payments.filter((p) => p.status === "returned").length;
                  const left = x.payments.filter((p) => p.status !== "cleared").length;
                  return (
                    <tr key={x.id}>
                      <td>
                        <button type="button" className="lrlink" onClick={() => setOpen(x.id)}>
                          {x.name}
                        </button>
                      </td>
                      <td>{KIND[x.kind]}</td>
                      <td>{x.record}</td>
                      <td>{x.pay}</td>
                      <td className="n">{price(x.perUnit)}</td>
                      <td className="n">{x.payments.length}</td>
                      <td className="n">{usd(totals(x.payments).net)}</td>
                      <td>{back ? <Tag kind="bad">{back} came back</Tag> : left ? <Tag kind="warn">{left} to clear</Tag> : <Tag kind="good">All cleared</Tag>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <Empty>None yet.</Empty>
      )}
      {draft && <NewDistribution c={c} d={draft} set={setDraft} onDone={(id) => (setDraft(null), id && setOpen(id))} />}
    </section>
  );
}

function NewDistribution({ c, d, set, onDone }: { c: Ctx; d: Distribution; set: (d: Distribution) => void; onDone: (id?: string) => void }) {
  const { book } = c;
  const [by, setBy] = useState<"each" | "total">("each");
  const [total, setTotal] = useState(0);
  const [why, setWhy] = useState("");
  const good = isDate(d.record) && isDate(d.pay);
  const each = by === "total" && good ? perUnitFor(book, d, total) : d.perUnit;
  const now = { ...d, perUnit: each };
  const list = good && each > 0 ? payees(book, now) : [];
  const t = totals(list);
  return (
    <Dialog title="New distribution" onClose={() => onDone()} wide>
      <div className="lrgrid">
        <Text label="Name" value={d.name} set={(name) => set({ ...d, name })} wide placeholder="Q4 2026 distribution" />
        <Pick label="Kind" value={d.kind} set={(kind) => set({ ...d, kind })} options={Object.entries(KIND) as [Distribution["kind"], string][]} />
        <Text label="Board approved" type="date" value={d.approved} set={(approved) => set({ ...d, approved })} />
        <Text label="Record date" type="date" value={d.record} set={(record) => set({ ...d, record })} />
        <Text label="Pay date" type="date" value={d.pay} set={(pay) => set({ ...d, pay })} />
        <Pick label="Set by" value={by} set={setBy} options={[["each", "Amount for each share or unit"], ["total", "Total to pay out"]]} />
        {by === "each" ? <Num label="Each, $" value={d.perUnit} set={(perUnit) => set({ ...d, perUnit })} blank="0" /> : <Num label="Total, $" value={total} set={setTotal} blank="0" hint={each ? `${price(each)} each` : undefined} />}
      </div>
      <fieldset className="lrset">
        <legend>Classes paid</legend>
        {book.classes.map((k) => (
          <Tick key={k.id} label={k.name} on={d.classIds.includes(k.id)} set={(x) => set({ ...d, classIds: x ? [...d.classIds, k.id] : d.classIds.filter((i) => i !== k.id) })} />
        ))}
      </fieldset>
      {list.length > 0 && (
        <>
          <p>
            <b>{list.length}</b> holders, <b>{usd(t.gross)}</b> gross, {usd(t.withheld)} held back for tax, <b>{usd(t.net)}</b> to pay.
          </p>
          <PayTable c={c} rows={list} />
        </>
      )}
      <Why>{why}</Why>
      <footer>
        <button
          type="button"
          className="primary"
          onClick={() => {
            if (!d.name.trim()) return setWhy("Give it a name.");
            if (!list.length) return setWhy("Nobody would be paid: check the classes, the record date and the amount.");
            if (d.pay < d.record) return setWhy("The pay date is before the record date.");
            const x = declare(book, { ...now, name: d.name.trim() });
            c.change((b) => ({ ...b, distributions: [...b.distributions, x] }), x.name, `Declared ${price(x.perUnit)} each to ${x.payments.length} holders of record on ${x.record}, ${usd(t.net)} net`);
            onDone(x.id);
          }}
        >
          Declare it
        </button>
        <span className="lrdim">This fixes who is paid and how much. Later transfers do not change it.</span>
      </footer>
    </Dialog>
  );
}
function PayTable({ c, rows, pick, sel }: { c: Ctx; rows: Payment[]; pick?: (id: string, on: boolean) => void; sel?: Set<string> }) {
  return (
    <div className="lrscroll">
      <table className="grid">
        <thead>
          <tr>
            {pick && <th />}
            <th>Holder</th>
            <th className="n">Shares or units</th>
            <th className="n">Gross</th>
            <th className="n">Held back</th>
            <th className="n">Net</th>
            {pick && (
              <>
                <th>Status</th>
                <th>Reference</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.holderId}>
              {pick && (
                <td>
                  <input type="checkbox" aria-label={`Pick ${nameOf(c.book, p.holderId)}`} checked={!!sel?.has(p.holderId)} onChange={(e) => pick(p.holderId, e.target.checked)} />
                </td>
              )}
              <td>{nameOf(c.book, p.holderId)}</td>
              <td className="n">{N(p.qty)}</td>
              <td className="n">{usd(p.gross)}</td>
              <td className="n">
                {usd(p.withheld)}
                {p.why && <small className="lrdim block">{p.why}</small>}
              </td>
              <td className="n">{usd(p.net)}</td>
              {pick && (
                <>
                  <td>
                    <Tag kind={p.status === "cleared" ? "good" : p.status === "returned" ? "bad" : p.status === "sent" ? undefined : "warn"}>{PAY[p.status]}</Tag> {p.on}
                  </td>
                  <td>{p.ref}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function payFile(c: Ctx, d: Distribution): Table {
  return {
    title: `Payment file: ${d.name}`,
    sub: `${c.book.company.name} · pay ${d.pay}`,
    cols: [{ head: "Payee", kind: "text" }, { head: "Amount", kind: "money", sum: true }, { head: "Pay date", kind: "date" }, { head: "Reference", kind: "text" }, { head: "Address", kind: "long" }, { head: "Email", kind: "text" }],
    rows: d.payments.filter((p) => p.status === "due" || p.status === "returned").map((p) => {
      const h = c.book.holders.find((x) => x.id === p.holderId);
      return [nameOf(c.book, p.holderId), p.net, d.pay, `${d.name} ${p.holderId.slice(-6)}`, h ? addressLine(h) : "", h?.email ?? ""];
    }),
    notes: ["Bank details are not kept here. Match payees to the accounts you hold on file with your bank."],
  };
}
function Paid({ c, d, onBack }: { c: Ctx; d: Distribution; onBack: () => void }) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<PayStatus>("sent");
  const [ref, setRef] = useState("");
  const t = totals(d.payments);
  const mark = () => {
    const at = c.on;
    c.change(
      (b) => ({
        ...b,
        distributions: b.distributions.map((x) => (x.id === d.id ? { ...x, payments: x.payments.map((p) => (sel.has(p.holderId) ? { ...p, status, on: at, ref: ref.trim() || p.ref } : p)) } : x)),
        // A payment that cleared is contact; one that came back means the details are wrong.
        holders: b.holders.map((h) => (!sel.has(h.id) ? h : status === "cleared" && at > h.lastContact ? { ...h, lastContact: at } : h)),
      }),
      d.name,
      `Marked ${sel.size} payment${sel.size === 1 ? "" : "s"} ${PAY[status].toLowerCase()}${ref.trim() ? `, reference ${ref.trim()}` : ""}`,
    );
    setSel(new Set());
    setRef("");
  };
  return (
    <section>
      <button type="button" className="lrback" onClick={onBack}>
        Back to distributions
      </button>
      <div className="lrhead">
        <h1>{d.name}</h1>
        <div className="lracts">
          <button type="button" className="primary" onClick={() => c.go("messages", { template: "payment", distributionId: d.id })}>
            Tell the holders
          </button>
          <button type="button" onClick={() => download(`${slug(d.name)}-payments.csv`, tableCsv(payFile(c, d)), "text/csv")}>
            Payment file, CSV
          </button>
        </div>
      </div>
      <p>
        {KIND[d.kind]} of {price(d.perUnit)} each on {d.classIds.map((k) => className(c.book, k)).join(", ")}. Record date {d.record}, paid {d.pay}. {usd(t.gross)} gross, {usd(t.withheld)} held back, <b>{usd(t.net)}</b> net.
      </p>
      <div className="lrbulk">
        <button type="button" onClick={() => setSel(sel.size === d.payments.length ? new Set() : new Set(d.payments.map((p) => p.holderId)))}>
          {sel.size === d.payments.length ? "Pick none" : "Pick all"}
        </button>
        <b>{sel.size} picked</b>
        <select aria-label="Mark as" value={status} onChange={(e) => setStatus(e.target.value as PayStatus)}>
          {(Object.entries(PAY) as [PayStatus, string][]).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <input aria-label="Reference" placeholder="Reference (optional)" value={ref} onChange={(e) => setRef(e.target.value)} />
        <button type="button" className="primary" disabled={!sel.size} onClick={mark}>
          Mark them
        </button>
      </div>
      <PayTable
        c={c}
        rows={d.payments}
        sel={sel}
        pick={(id, x) => {
          const n = new Set(sel);
          if (x) n.add(id);
          else n.delete(id);
          setSel(n);
        }}
      />
    </section>
  );
}

// ---------- meetings ----------

export function Votes({ c }: { c: Ctx }) {
  const { book, on } = c;
  const [draft, setDraft] = useState<Meeting | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const m = book.meetings.find((x) => x.id === open);
  if (m) return <MeetingView c={c} m={m} onBack={() => setOpen(null)} />;
  return (
    <section>
      <div className="lrhead">
        <h1>Meetings and votes</h1>
        <div className="lracts">
          {(["meeting", "consent"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className={kind === "meeting" ? "primary" : ""}
              onClick={() => setDraft({ id: newId("v"), title: kind === "meeting" ? "the annual meeting" : "the written consent", kind, record: on, date: on, place: "", quorum: 50, proposals: [{ id: newId("p"), title: "", text: "", basis: "cast", need: 50 }], ballots: {}, closed: false })}
            >
              {kind === "meeting" ? "New meeting" : "New written consent"}
            </button>
          ))}
        </div>
      </div>
      {!book.meetings.length && <Empty>None yet. Holders vote from their own page, and you can enter a paper ballot for anyone.</Empty>}
      <div className="panel lrcards">
        {[...book.meetings].reverse().map((x) => {
          const r = result(book, x);
          return (
            <button key={x.id} type="button" className="lritem" onClick={() => setOpen(x.id)}>
              <b>{x.title}</b>
              <span>
                {x.kind === "consent" ? "Written consent" : "Meeting"}, {x.date}
              </span>
              <span>
                {pct(r.turnout)} voted. {x.closed ? `${r.tallies.filter((t) => t.passed).length} of ${r.tallies.length} passed` : "Voting is open"}
              </span>
            </button>
          );
        })}
      </div>
      {draft && (
        <NewMeeting
          c={c}
          m={draft}
          set={setDraft}
          onDone={(id) => {
            setDraft(null);
            if (id) setOpen(id);
          }}
        />
      )}
    </section>
  );
}
function NewMeeting({ c, m, set, onDone }: { c: Ctx; m: Meeting; set: (m: Meeting) => void; onDone: (id?: string) => void }) {
  const [why, setWhy] = useState("");
  const prop = (i: number, x: Partial<Meeting["proposals"][number]>) => set({ ...m, proposals: m.proposals.map((p, k) => (k === i ? { ...p, ...x } : p)) });
  return (
    <Dialog title={m.kind === "meeting" ? "New meeting" : "New written consent"} onClose={() => onDone()} wide>
      <div className="lrgrid">
        <Text label="Called, as it reads in a sentence" value={m.title} set={(title) => set({ ...m, title })} wide placeholder="the 2027 annual meeting of stockholders" />
        <Text label="Record date" type="date" value={m.record} set={(record) => set({ ...m, record })} hint="Who holds shares then may vote" />
        <Text label={m.kind === "meeting" ? "Meeting date" : "Answer by"} type="date" value={m.date} set={(date) => set({ ...m, date })} />
        {m.kind === "meeting" && <Text label="Time and place" value={m.place} set={(place) => set({ ...m, place })} wide placeholder="at 10:00 a.m., 1200 Main Street" />}
        {m.kind === "meeting" && <Num label="Quorum, % of votes" value={m.quorum} set={(quorum) => set({ ...m, quorum })} />}
      </div>
      {m.proposals.map((p, i) => (
        <fieldset key={p.id} className="lrset">
          <legend>Item {i + 1}</legend>
          <div className="lrgrid">
            <Text label="To be voted on" value={p.title} set={(title) => prop(i, { title })} wide />
            <Text label="More about it" value={p.text} set={(text) => prop(i, { text })} wide />
            {m.kind === "meeting" && <Pick label="Counted against" value={p.basis} set={(basis) => prop(i, { basis })} options={[["cast", "Votes cast"], ["outstanding", "All votes there are"]]} />}
            <Num label="Needs, %" value={p.need} set={(need) => prop(i, { need })} hint="50 means more than half" />
          </div>
          {m.proposals.length > 1 && (
            <button type="button" onClick={() => set({ ...m, proposals: m.proposals.filter((_, k) => k !== i) })}>
              Remove
            </button>
          )}
        </fieldset>
      ))}
      <button type="button" onClick={() => set({ ...m, proposals: [...m.proposals, { id: newId("p"), title: "", text: "", basis: "cast", need: 50 }] })}>
        Add an item
      </button>
      <Why>{why}</Why>
      <footer>
        <button
          type="button"
          className="primary"
          onClick={() => {
            if (!m.title.trim() || m.proposals.some((p) => !p.title.trim())) return setWhy("Give it a name, and every item a title.");
            if (!isDate(m.record) || !isDate(m.date) || m.date < m.record) return setWhy("The record date has to come before the vote closes.");
            c.change((b) => ({ ...b, meetings: [...b.meetings, m] }), m.title, `Set up, record date ${m.record}, ${m.proposals.length} items`);
            onDone(m.id);
          }}
        >
          Set it up
        </button>
        <span className="lrdim">State law and your bylaws set how much notice is due, often 10 to 60 days.</span>
      </footer>
    </Dialog>
  );
}
function MeetingView({ c, m, onBack }: { c: Ctx; m: Meeting; onBack: () => void }) {
  const { book } = c;
  const [enter, setEnter] = useState<string | null>(null);
  const r = result(book, m);
  const edit = (x: Partial<Meeting>, what: string) => c.change((b) => ({ ...b, meetings: b.meetings.map((q) => (q.id === m.id ? { ...q, ...x } : q)) }), m.title, what);
  const told = book.messages.some((x) => x.meetingId === m.id);
  return (
    <section>
      <button type="button" className="lrback" onClick={onBack}>
        Back to meetings
      </button>
      <div className="lrhead">
        <h1>{m.title}</h1>
        {!m.closed && (
          <div className="lracts">
            <button type="button" className="primary" onClick={() => c.go("messages", { template: told ? "reminder" : m.kind === "consent" ? "consent" : "meeting", meetingId: m.id })}>
              {told ? "Remind those who have not voted" : "Send the notice"}
            </button>
            <button type="button" onClick={() => edit({ closed: true }, `Closed voting: ${pct(r.turnout)} voted, ${r.tallies.filter((t) => t.passed).length} of ${r.tallies.length} passed`)}>
              Close voting
            </button>
          </div>
        )}
      </div>
      <p>
        {m.kind === "consent" ? "Written consent, answers" : "Meeting"} {m.date}
        {m.place && `, ${m.place}`}. Record date {m.record}. {N(r.present)} of {N(r.entitled)} votes in, {pct(r.turnout)}.{" "}
        {m.kind === "meeting" && <Tag kind={r.quorum ? "good" : "warn"}>{r.quorum ? "Quorum reached" : `Quorum needs ${m.quorum}%`}</Tag>}
      </p>
      <div className="panel lrcards wide">
        {r.tallies.map((t, i) => (
          <div key={t.proposal.id} className="panel lrcard">
            <h3>
              {i + 1}. {t.proposal.title}
            </h3>
            <div className="lrbar" role="img" aria-label={`${N(t.for)} for, ${N(t.against)} against, ${N(t.abstain)} abstain`}>
              <i className="for" style={{ width: `${r.entitled ? (100 * t.for) / r.entitled : 0}%` }} />
              <i className="against" style={{ width: `${r.entitled ? (100 * t.against) / r.entitled : 0}%` }} />
              <i className="abstain" style={{ width: `${r.entitled ? (100 * t.abstain) / r.entitled : 0}%` }} />
            </div>
            <p>
              For {N(t.for)}, against {N(t.against)}, abstain {N(t.abstain)}. <b>{pct(t.share)}</b> in favor of {m.kind === "consent" || t.proposal.basis === "outstanding" ? "all votes there are" : "votes cast"}; needs {t.proposal.need === 50 ? "more than half" : `${t.proposal.need}%`}. <Tag kind={t.passed ? "good" : m.closed ? "bad" : "soft"}>{t.passed ? "Passing" : m.closed ? "Failed" : "Not yet"}</Tag>
            </p>
          </div>
        ))}
      </div>
      <h2>Voters</h2>
      <div className="lrscroll">
        <table className="grid">
          <thead>
            <tr>
              <th>Holder</th>
              <th className="n">Votes</th>
              {m.proposals.map((p, i) => (
                <th key={p.id}>Item {i + 1}</th>
              ))}
              <th>How</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {r.voters.map((v) => {
              const b = m.ballots[v.holderId];
              return (
                <tr key={v.holderId}>
                  <td>{nameOf(book, v.holderId)}</td>
                  <td className="n">{N(v.votes)}</td>
                  {m.proposals.map((p) => (
                    <td key={p.id}>{b ? { for: "For", against: "Against", abstain: "Abstain" }[b.choices[p.id] ?? "abstain"] : ""}</td>
                  ))}
                  <td>{b ? `${b.by === "holder" ? "Online" : "Entered here"}, ${b.at.slice(0, 10)}` : <Tag kind="warn">Not yet</Tag>}</td>
                  <td>
                    {!m.closed && (
                      <button type="button" onClick={() => setEnter(v.holderId)}>
                        {b ? "Change" : "Enter a ballot"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {enter && (
        <Paper
          m={m}
          name={nameOf(book, enter)}
          onClose={() => setEnter(null)}
          save={(choices) => {
            const at = new Date().toISOString();
            c.change(
              (b) => ({ ...b, meetings: b.meetings.map((q) => (q.id === m.id ? { ...q, ballots: { ...q.ballots, [enter]: { at, by: "company", choices } } } : q)), holders: b.holders.map((h) => (h.id === enter ? { ...h, lastContact: c.on } : h)) }),
              m.title,
              `Entered a ballot for ${nameOf(book, enter)}${m.ballots[enter] ? ", replacing an earlier one" : ""}`,
            );
            setEnter(null);
          }}
        />
      )}
    </section>
  );
}
function Paper({ m, name, save, onClose }: { m: Meeting; name: string; save: (c: Record<string, Choice>) => void; onClose: () => void }) {
  const [v, setV] = useState<Record<string, Choice | "">>({});
  const full = m.proposals.every((p) => v[p.id]);
  return (
    <Dialog title={`Ballot for ${name}`} onClose={onClose}>
      {m.proposals.map((p, i) => (
        <Pick key={p.id} label={`${i + 1}. ${p.title}`} wide value={v[p.id] ?? ""} set={(x) => setV({ ...v, [p.id]: x })} options={[["", "Pick one"], ["for", "For"], ["against", "Against"], ["abstain", "Abstain"]]} />
      ))}
      <p className="lrdim">Keep the signed ballot or proxy. The record shows you entered this one.</p>
      <footer>
        <button type="button" className="primary" disabled={!full} onClick={() => save(v as Record<string, Choice>)}>
          Record it
        </button>
      </footer>
    </Dialog>
  );
}
