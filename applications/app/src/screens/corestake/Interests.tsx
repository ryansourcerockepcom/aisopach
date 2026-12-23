// Oil and gas interests: who owns what in each well, unit and lease, before payout and after, and what each month paid them.

import { useMemo, useState } from "react";
import { cents } from "../../corestake/cents.ts";
import { assign, divide, divisionFault, INTEREST, newInterest, newProperty, shareOut, SHORT, toPayout, whole } from "../../corestake/interests.ts";
import { replay } from "../../corestake/ledger.ts";
import { type Interest, type InterestKind, newHolder, newId, type Property, type PropertyKind } from "../../corestake/model.ts";
import { nameOf, show } from "../../corestake/reports.ts";
import { type Ctx, Dialog, Empty, Field, HolderPick, Kpi, Num, Pick, Tag, Text, Tick, usd, Why } from "./ui.tsx";

const KINDS: [PropertyKind, string][] = [["well", "Well"], ["unit", "Unit"], ["lease", "Lease"], ["field", "Field"], ["project", "Project"]];
const dec = (x: number) => (x ? show(x, "decimal") : "");
export const decimal = (x: number) => (x / 100).toFixed(8);

export function Interests({ c }: { c: Ctx }) {
  const { book, on } = c;
  const [open, setOpen] = useState<string | null>(c.aim.property ?? null);
  const [adding, setAdding] = useState<Property | null>(null);
  const st = useMemo(() => replay(book, on), [book, on]);
  const list = book.properties ?? [];
  const p = list.find((x) => x.id === open);
  if (p) return <PropertyView c={c} p={p} onBack={() => setOpen(null)} />;
  return (
    <section>
      <div className="lrhead">
        <h1>Oil and gas interests</h1>
        <div className="lracts">
          <button type="button" className="primary" onClick={() => setAdding(newProperty(""))}>
            Add a property
          </button>
          <button type="button" onClick={() => c.go("reports", { report: "interestby" })}>
            By owner
          </button>
          <button type="button" onClick={() => c.go("reports", { report: "doi" })}>
            Division of interest
          </button>
        </div>
      </div>
      <p className="lrdim">Working interests, royalties, overriding royalties, net profits interests and reversionary interests, each with its share before payout and after.</p>
      {list.length > 0 && (
        <div className="lrscroll">
          <table className="grid">
            <thead>
              <tr>
                <th>Property</th>
                <th>Where</th>
                <th className="n">Owners</th>
                <th>Interests</th>
                <th>Stage</th>
                <th className="n">Left to payout</th>
                <th>Adds up</th>
              </tr>
            </thead>
            <tbody>
              {list.map((x) => {
                const d = st.divisions.get(x.id);
                const kinds = [...new Set(d?.interests.map((i) => SHORT[i.kind]))];
                const left = toPayout(x);
                return (
                  <tr key={x.id}>
                    <td>
                      <button type="button" className="lrlink" onClick={() => setOpen(x.id)}>
                        {x.name}
                      </button>
                    </td>
                    <td>{x.place}</td>
                    <td className="n">{new Set(d?.interests.map((i) => i.holderId)).size || ""}</td>
                    <td>{kinds.join(", ")}</td>
                    <td>{d?.payout ? "After payout" : "Before payout"}</td>
                    <td className="n">{x.payout && !d?.payout ? usd(left, 0) : ""}</td>
                    <td>{!d ? <Tag kind="warn">No owners yet</Tag> : whole(divide(d.interests, !!d.payout)) ? <Tag kind="good">To 100%</Tag> : <Tag kind="soft">Part listed</Tag>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {!list.length && <Empty>No properties yet. Add a well, unit or lease, then say who owns what in it.</Empty>}
      {adding && (
        <PropertyDialog
          c={c}
          p={adding}
          onClose={() => setAdding(null)}
          save={(x) => {
            c.change((b) => ({ ...b, properties: [...(b.properties ?? []), x] }), x.name, "Added the property");
            setAdding(null);
            setOpen(x.id);
          }}
        />
      )}
    </section>
  );
}

function PropertyDialog({ c, p, save, onClose }: { c: Ctx; p: Property; save: (p: Property) => void; onClose: () => void }) {
  const [x, setX] = useState(p);
  const set = (y: Partial<Property>) => setX({ ...x, ...y });
  return (
    <Dialog title={p.name || "Add a property"} onClose={onClose}>
      <div className="lrgrid">
        <Text label="Name" wide value={x.name} set={(name) => set({ name })} placeholder="Smith 14 No. 1H" />
        <Pick label="Kind" value={x.kind} set={(kind) => set({ kind })} options={KINDS} />
        <Text label="County and state" value={x.place} set={(place) => set({ place })} />
        <Text label="Operator" value={x.operator} set={(operator) => set({ operator })} />
        <Num label="Cost to recover before payout, $" value={x.payout} set={(payout) => set({ payout })} blank="No payout" />
        <Num label="Recovered before this record began, $" value={x.recovered} set={(recovered) => set({ recovered })} blank="0" />
        {c.projects.length > 0 && <Pick label="Its project in Forecast" value={x.projectId} set={(projectId) => set({ projectId })} options={[["", "None"], ...c.projects.map((q) => [q.id, q.name] as const)]} />}
        <Text label="Notes" wide value={x.notes} set={(notes) => set({ notes })} />
      </div>
      <footer>
        <button type="button" className="primary" disabled={!x.name.trim()} onClick={() => save({ ...x, name: x.name.trim() })}>
          Save
        </button>
      </footer>
    </Dialog>
  );
}

function PropertyView({ c, p, onBack }: { c: Ctx; p: Property; onBack: () => void }) {
  const { book, on } = c;
  const d = useMemo(() => replay(book).divisions.get(p.id), [book, p.id]);
  const [edit, setEdit] = useState<"details" | "owners" | "assign" | "month" | "payout" | null>(null);
  const [sure, setSure] = useState(false);
  const change = (x: Partial<Property>, what: string) => c.change((b) => ({ ...b, properties: b.properties!.map((q) => (q.id === p.id ? { ...q, ...x } : q)) }), p.name, what);
  const before = d && divide(d.interests, false);
  const after = d && divide(d.interests, true);
  const left = toPayout(p);
  const months = [...p.statements].sort((a, b) => b.month.localeCompare(a.month));
  const owns = d?.interests.some((i) => i.kind === "reversion") || p.payout > 0;
  return (
    <section>
      <button type="button" className="lrback" onClick={onBack}>
        Back to properties
      </button>
      <div className="lrhead">
        <h1>{p.name}</h1>
        <div className="lracts">
          <button type="button" className={d ? "" : "primary"} onClick={() => setEdit("owners")}>
            {d ? "Change owners" : "Set out the owners"}
          </button>
          {d && (
            <button type="button" onClick={() => setEdit("assign")}>
              Assign an interest
            </button>
          )}
          {d && (
            <button type="button" className="primary" onClick={() => setEdit("month")}>
              Post a month
            </button>
          )}
          <button type="button" onClick={() => setEdit("details")}>
            Details
          </button>
        </div>
      </div>
      <p className="lrdim">
        {[KINDS.find((k) => k[0] === p.kind)![1], p.place, p.operator && `operated by ${p.operator}`].filter(Boolean).join(", ")}{p.notes && <><br />{p.notes}</>}</p>
      {owns && (
        <div className="kpis">
          <Kpi label="Stage" value={d?.payout ? "After payout" : "Before payout"} sub={d?.payout ? `since ${d.payout}` : undefined} />
          {p.payout > 0 && <Kpi label="To recover" value={usd(p.payout, 0)} />}
          {p.payout > 0 && <Kpi label="Recovered so far" value={usd(cents(p.payout - left), 0)} sub={`${Math.round((100 * (p.payout - left)) / p.payout)}%`} />}
          {p.payout > 0 && !d?.payout && <Kpi label="Left to payout" value={usd(left, 0)} />}
        </div>
      )}
      {owns && d && !d.payout && (
        <div className={`lrnote lrfirst`}>
          <p>{p.payout > 0 && left <= 0 ? <b>The figures here say payout has been reached.</b> : "When payout is reached, record it: the after-payout shares then apply."}</p>
          <button type="button" onClick={() => setEdit("payout")}>
            Record payout
          </button>
        </div>
      )}
      <div className="panel lrcard">
        <h2>Owners</h2>
        {!d && <Empty>Nobody yet.</Empty>}
        {d && before && after && (
          <>
            <div className="lrscroll">
              <table className="grid">
                <thead>
                  <tr>
                    <th rowSpan={2}>Owner</th>
                    <th rowSpan={2}>Interest</th>
                    <th colSpan={2} className="n">
                      Before payout
                    </th>
                    {owns && (
                      <th colSpan={2} className="n">
                        After payout
                      </th>
                    )}
                    <th rowSpan={2}>Revenue decimal now</th>
                    <th rowSpan={2}>Document</th>
                  </tr>
                  <tr>
                    <th className="n">Costs</th>
                    <th className="n">Revenue</th>
                    {owns && <th className="n">Costs</th>}
                    {owns && <th className="n">Revenue</th>}
                  </tr>
                </thead>
                <tbody>
                  {d.interests.map((i, k) => {
                    const [b, a] = [before.shares[k]!, after.shares[k]!];
                    const now = d.payout ? a : b;
                    const from = i.from && d.interests.find((x) => x.id === i.from);
                    return (
                      <tr key={i.id}>
                        <td>
                          <button type="button" className="lrlink" onClick={() => c.go("holders", { holder: i.holderId })}>
                            {nameOf(book, i.holderId)}
                          </button>
                        </td>
                        <td>
                          {INTEREST[i.kind]}
                          {from && <small className="lrdim block">out of {nameOf(book, from.holderId)}</small>}
                        </td>
                        <td className="n">{dec(b.cost)}</td>
                        <td className="n">{i.kind === "npi" ? `${b.profit}% of profit` : dec(b.revenue)}</td>
                        {owns && <td className="n">{dec(a.cost)}</td>}
                        {owns && <td className="n">{i.kind === "npi" ? `${a.profit}% of profit` : dec(a.revenue)}</td>}
                        <td>{i.kind === "npi" ? "" : decimal(now.revenue)}</td>
                        <td>{i.doc}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td>Total</td>
                    <td />
                    <td className="n">{dec(before.cost)}</td>
                    <td className="n">{dec(before.revenue)}</td>
                    {owns && <td className="n">{dec(after.cost)}</td>}
                    {owns && <td className="n">{dec(after.revenue)}</td>}
                    <td />
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
            {!whole(d.payout ? after : before) && <p className="lrdim">The owners listed do not cover the whole property. That is fine when the rest belongs to people you do not keep records for.</p>}
          </>
        )}
      </div>
      <div className="panel lrcard">
        <h2>Months</h2>
        {!months.length && <Empty>Post a month's revenue and costs, and each owner's share is worked out to the cent.</Empty>}
        {months.map((m, i) => (
          <details key={m.id} open={i === 0}>
            <summary>
              <b>{m.month}</b> Revenue {usd(m.revenue, 0)}, costs {usd(m.costs, 0)}, net {usd(m.revenue - m.costs, 0)} {m.afterPayout && <Tag kind="soft">After payout</Tag>}
            </summary>
            <div className="lrscroll">
              <table className="grid">
                <thead>
                  <tr>
                    <th>Owner</th>
                    <th>Interest</th>
                    <th className="n">Revenue</th>
                    <th className="n">Costs</th>
                    <th className="n">Profits interest</th>
                    <th className="n">Net to them</th>
                  </tr>
                </thead>
                <tbody>
                  {m.lines.map((l, k) => (
                    <tr key={k}>
                      <td>{nameOf(book, l.holderId)}</td>
                      <td>{INTEREST[l.kind]}</td>
                      <td className="n">{usd(l.revenue)}</td>
                      <td className="n">{usd(l.costs)}</td>
                      <td className="n">{l.profit ? usd(l.profit) : ""}</td>
                      <td className="n">{usd(l.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button type="button" className="danger" onClick={() => change({ statements: p.statements.filter((x) => x.id !== m.id) }, `Took out ${m.month}: revenue ${usd(m.revenue)}, costs ${usd(m.costs)}`)}>
              Take this month out
            </button>
          </details>
        ))}
      </div>
      {!d && (
        <div className="lracts">
          <Tick label="Delete this property" on={sure} set={setSure} />
          <button type="button" className="danger" disabled={!sure} onClick={() => (c.change((b) => ({ ...b, properties: b.properties!.filter((x) => x.id !== p.id) }), p.name, "Deleted the property"), onBack())}>
            Delete
          </button>
        </div>
      )}
      {edit === "details" && <PropertyDialog c={c} p={p} onClose={() => setEdit(null)} save={(x) => (change(x, "Changed the property's details"), setEdit(null))} />}
      {edit === "owners" && <Owners c={c} p={p} now={d?.interests ?? []} onClose={() => setEdit(null)} />}
      {edit === "assign" && d && <Assign c={c} p={p} now={d.interests} onClose={() => setEdit(null)} />}
      {edit === "month" && d && <Month c={c} p={p} now={d.interests} payout={d.payout ?? ""} save={(x) => (change({ statements: [...p.statements, x] }, `Posted ${x.month}: revenue ${usd(x.revenue)}, costs ${usd(x.costs)}`), setEdit(null))} onClose={() => setEdit(null)} />}
      {edit === "payout" && <Payout c={c} p={p} on={on} onClose={() => setEdit(null)} />}
    </section>
  );
}

function Owners({ c, p, now, onClose }: { c: Ctx; p: Property; now: Interest[]; onClose: () => void }) {
  const { book } = c;
  const [list, setList] = useState<Interest[]>(now.length ? structuredClone(now) : [newInterest("wi", { before: 100 })]);
  const [date, setDate] = useState(c.on);
  const [reason, setReason] = useState("");
  const [fresh, setFresh] = useState("");
  const [why, setWhy] = useState("");
  const set = (id: string, x: Partial<Interest>) => setList(list.map((i) => (i.id === id ? { ...i, ...x } : i)));
  const [b, a] = [divide(list, false), divide(list, true)];
  const fault = list.every((i) => i.holderId) ? divisionFault(list) : null;
  const working = list.filter((i) => i.kind === "wi");
  return (
    <Dialog title={`Who owns ${p.name}`} onClose={onClose} wide>
      <p className="lrdim">In percent of the whole property (8/8ths). Working interests pay the costs; their share of revenue is worked out after royalties and overrides. Leave "after payout" empty where nothing changes.</p>
      {list.map((i, k) => (
        <fieldset key={i.id} className="lrset">
          <legend>
            {k + 1}. {INTEREST[i.kind]}
          </legend>
          <div className="lrgrid tight">
            <Pick label="Kind" value={i.kind} set={(kind: InterestKind) => set(i.id, { kind, ...(kind === "reversion" ? { before: 0 } : {}), nri: null, nriAfter: null, from: "" })} options={(Object.keys(INTEREST) as InterestKind[]).map((x) => [x, INTEREST[x]] as const)} />
            <HolderPick label="Owner" book={book} value={i.holderId} set={(holderId) => set(i.id, { holderId })} />
            {i.kind !== "reversion" && <Num label={i.kind === "npi" ? "Of profit, %" : i.kind === "wi" ? "Of costs, %" : "Of revenue, %"} value={i.before} set={(before) => set(i.id, { before })} blank="0" />}
            <Num label="After payout, %" value={i.after ?? 0} set={(x) => set(i.id, { after: x || null })} blank={i.kind === "reversion" ? "0" : "No change"} />
            {i.kind === "wi" && <Num label="Net revenue, %" value={i.nri ?? 0} set={(x) => set(i.id, { nri: x || null })} blank={`${b.shares[k]!.revenue} worked out`} hint="Only if a document fixes it" />}
            {i.kind !== "wi" && i.kind !== "royalty" && working.length > 1 && <Pick label="Comes out of" value={i.from} set={(from) => set(i.id, { from })} options={[["", "Every working interest"], ...working.map((w) => [w.id, `${nameOf(book, w.holderId) || "Unnamed"}, ${w.before}%`] as const)]} />}
            <Text label="Document" value={i.doc} set={(doc) => set(i.id, { doc })} placeholder="Lease, vol. and page" />
            <button type="button" onClick={() => setList(list.filter((x) => x.id !== i.id).map((x) => (x.from === i.id ? { ...x, from: "" } : x)))}>
              Take out
            </button>
          </div>
        </fieldset>
      ))}
      <div className="lracts">
        {(Object.keys(INTEREST) as InterestKind[]).map((k) => (
          <button key={k} type="button" onClick={() => setList([...list, newInterest(k)])}>
            Add {k === "orri" ? "an override" : INTEREST[k].toLowerCase().replace(/^/, "a ")}
          </button>
        ))}
      </div>
      <div className="lracts">
        <input aria-label="Name of a new owner" placeholder="An owner not on the list yet" value={fresh} onChange={(e) => setFresh(e.target.value)} />
        <button
          type="button"
          disabled={!fresh.trim() || book.holders.some((h) => h.name.toLowerCase() === fresh.trim().toLowerCase())}
          onClick={() => {
            const h = newHolder(fresh.trim(), { added: c.on, relationship: "other" });
            c.change((x) => ({ ...x, holders: [...x.holders, h] }), h.name, "Added as an owner");
            const gap = list.find((i) => !i.holderId);
            if (gap) set(gap.id, { holderId: h.id });
            setFresh("");
          }}
        >
          Add the owner
        </button>
      </div>
      <p>
        Before payout: costs <b>{b.cost}%</b>, revenue <b>{b.revenue}%</b>. After: costs <b>{a.cost}%</b>, revenue <b>{a.revenue}%</b>.
      </p>
      <div className="lrgrid">
        <Text label="From" type="date" value={date} set={setDate} />
        <Text label="Why it changes" value={reason} set={setReason} placeholder="Title opinion, assignment, farmout" />
      </div>
      <Why>{why || fault}</Why>
      <footer>
        <button
          type="button"
          className="primary"
          disabled={!!fault}
          onClick={() => {
            const no = divisionFault(list) ?? c.post([{ type: "division", date, propertyId: p.id, interests: list, reason: reason.trim() }]);
            if (no) return setWhy(no);
            c.say("Written to the ledger.");
            onClose();
          }}
        >
          Write to the ledger
        </button>
        <span className="lrdim">The owners before this date stay on the record.</span>
      </footer>
    </Dialog>
  );
}

function Assign({ c, p, now, onClose }: { c: Ctx; p: Property; now: Interest[]; onClose: () => void }) {
  const { book } = c;
  const [id, setId] = useState(now[0]?.id ?? "");
  const [to, setTo] = useState("");
  const [fresh, setFresh] = useState("");
  const [part, setPart] = useState(100);
  const [doc, setDoc] = useState("");
  const [date, setDate] = useState(c.on);
  const [why, setWhy] = useState("");
  return (
    <Dialog title={`Assign an interest in ${p.name}`} onClose={onClose}>
      <div className="lrgrid">
        <Pick label="Interest" wide value={id} set={setId} options={now.map((i) => [i.id, `${nameOf(book, i.holderId)}: ${INTEREST[i.kind]}, ${i.kind === "reversion" ? `${i.after}% after payout` : `${i.before}%`}`] as const)} />
        <HolderPick label="To" book={book} value={to} set={setTo} />
        <Text label="Or someone new" wide value={fresh} set={setFresh} placeholder="Name exactly as registered" />
        <Num label="How much of it, %" value={part} set={setPart} />
        <Text label="Effective" type="date" value={date} set={setDate} />
        <Text label="Recorded assignment" value={doc} set={setDoc} placeholder="Vol. 412, page 88" />
      </div>
      <Why>{why}</Why>
      <footer>
        <button
          type="button"
          className="primary"
          onClick={() => {
            const h = fresh.trim() ? newHolder(fresh.trim(), { added: c.on, relationship: "other" }) : null;
            const who = h?.id ?? to;
            if (!who) return setWhy("Pick who it goes to.");
            const next = assign(now, id, who, part / 100, doc.trim());
            if (!Array.isArray(next)) return setWhy(next.why);
            const i = now.find((x) => x.id === id)!;
            const no = c.post([{ type: "division", date, propertyId: p.id, interests: next, reason: `${nameOf(book, i.holderId)} assigned ${part === 100 ? "" : `${part}% of `}their ${INTEREST[i.kind].toLowerCase()} to ${h?.name ?? nameOf(book, who)}${doc.trim() ? `, ${doc.trim()}` : ""}` }]);
            if (no) return setWhy(no);
            if (h) c.change((b) => ({ ...b, holders: [...b.holders, h] }), h.name, "Added as an owner");
            c.say("Assigned, and written to the ledger.");
            onClose();
          }}
        >
          Assign it
        </button>
      </footer>
    </Dialog>
  );
}

function Month({ c, p, now, payout, save, onClose }: { c: Ctx; p: Property; now: Interest[]; payout: string; save: (s: Property["statements"][number]) => void; onClose: () => void }) {
  const last = p.statements.map((s) => s.month).sort().at(-1);
  const next = last ? (last.endsWith("-12") ? `${Number(last.slice(0, 4)) + 1}-01` : `${last.slice(0, 5)}${String(Number(last.slice(5)) + 1).padStart(2, "0")}`) : c.on.slice(0, 7);
  const [month, setMonth] = useState(next);
  const [revenue, setRevenue] = useState(0);
  const [costs, setCosts] = useState(0);
  const [why, setWhy] = useState("");
  // The owners of record in that month, not today's.
  const at = useMemo(() => replay(c.book, `${month}-28`).divisions.get(p.id), [c.book, month, p.id]);
  const after = !!payout && `${month}-28` >= payout;
  const lines = shareOut(at?.interests ?? now, after, revenue, costs);
  return (
    <Dialog title={`Post a month: ${p.name}`} onClose={onClose} wide>
      <div className="lrgrid">
        <Field label="Month of production">
          <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </Field>
        <Num label="Revenue, whole property, $" value={revenue} set={setRevenue} blank="0" />
        <Num label="Costs and taxes, whole property, $" value={costs} set={setCosts} blank="0" />
      </div>
      <p className="lrdim">
        Shared by the {after ? "after-payout" : "before-payout"} interests {at ? "of that month" : "of today, because the record has no owners that early"}.
      </p>
      <div className="lrscroll">
        <table className="grid">
          <thead>
            <tr>
              <th>Owner</th>
              <th>Interest</th>
              <th className="n">Revenue</th>
              <th className="n">Costs</th>
              <th className="n">Profits interest</th>
              <th className="n">Net to them</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, k) => (
              <tr key={k}>
                <td>{nameOf(c.book, l.holderId)}</td>
                <td>{INTEREST[l.kind]}</td>
                <td className="n">{usd(l.revenue)}</td>
                <td className="n">{usd(l.costs)}</td>
                <td className="n">{l.profit ? usd(l.profit) : ""}</td>
                <td className="n">{usd(l.net)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Why>{why}</Why>
      <footer>
        <button
          type="button"
          className="primary"
          onClick={() => {
            if (p.statements.some((s) => s.month === month)) return setWhy(`${month} is already posted. Take it out first to put in new figures.`);
            if (!(revenue > 0) && !(costs > 0)) return setWhy("Give the month's revenue, its costs, or both.");
            save({ id: newId("j"), month, revenue, costs, afterPayout: after, lines });
          }}
        >
          Post it
        </button>
        <span className="lrdim">Each owner with a page sees their own line. This does not move money.</span>
      </footer>
    </Dialog>
  );
}

function Payout({ c, p, on, onClose }: { c: Ctx; p: Property; on: string; onClose: () => void }) {
  const [date, setDate] = useState(on);
  const [basis, setBasis] = useState("");
  const [why, setWhy] = useState("");
  return (
    <Dialog title={`${p.name} reached payout`} onClose={onClose}>
      <div className="lrgrid">
        <Text label="Reached on" type="date" value={date} set={setDate} />
        <Text label="What shows it" wide value={basis} set={setBasis} placeholder="Payout statement through May 2026" />
      </div>
      <p className="lrdim">From that date the after-payout interests apply: anyone with a reversionary interest starts paying costs and taking revenue.</p>
      <Why>{why}</Why>
      <footer>
        <button
          type="button"
          className="primary"
          onClick={() => {
            if (!basis.trim()) return setWhy("Say what shows it. It stays on the record.");
            const no = c.post([{ type: "payout", date, propertyId: p.id, basis: basis.trim() }]);
            if (no) return setWhy(no);
            c.say("Payout is on the ledger.");
            onClose();
          }}
        >
          Write to the ledger
        </button>
      </footer>
    </Dialog>
  );
}
