// The back office: everything holders ask for, in one queue, handed to agents, checked, done and answered.

import { type ReactNode, useEffect, useMemo, useState } from "react";
import { today } from "../../corestake/dates.ts";
import { outstanding, replay, type Security } from "../../corestake/ledger.ts";
import { fileSize, FOLDERS, newDoc } from "../../corestake/library.ts";
import { type Desk, type Holder, type Ledgerbook, newHolder, newId, type ServiceRequest, type TransferRequest } from "../../corestake/model.ts";
import { statementsPdf } from "../../corestake/output.ts";
import { nameOf, secLabel } from "../../corestake/reports.ts";
import { newRequest } from "../../corestake/requests.ts";
import { type DeskAgent, deskDo, myDesk, queueAll, type Waiting } from "../../corestake/server.ts";
import { closeFault, formFault, GROUPS, isOpenService, newService, papersMissing, queueRows, type QueueRow, serviceDays, serviceDue, serviceLate, serviceOf, SERVICES, STATUS } from "../../corestake/services.ts";
import { type Kept, readBook } from "../../corestake/store.ts";
import { download } from "../../exportgate.ts";
import type { Session } from "../../live/auth.ts";
import { type Act, ACT, ActDialog } from "./Actions.tsx";
import { type Ctx, Dialog, Empty, Field, FileButton, HolderPick, Kpi, N, Num, Pick, slug, Tag, Text, Tick, Why } from "./ui.tsx";

const NONE: Desk = { auto: false, second: false, agents: [] };
const status = (r: Pick<ServiceRequest, "status">, late: boolean, due: string) =>
  r.status === "done" ? <Tag kind="good">Done</Tag> : r.status === "refused" ? <Tag kind="soft">Refused</Tag> : late ? <Tag kind="bad">Late: due {due}</Tag> : <Tag kind={r.status === "waiting" ? "soft" : "warn"}>{STATUS[r.status]}</Tag>;

type Which = "open" | "mine" | "nobody" | "waiting" | "late" | "closed";
const WHICH: [Which, string][] = [["open", "Open"], ["mine", "Mine"], ["nobody", "Nobody's yet"], ["waiting", "Waiting for the holder"], ["late", "Late"], ["closed", "Closed"]];

export function BackOffice({ c }: { c: Ctx }) {
  const { book, on } = c;
  const desk = book.desk ?? NONE;
  const all = book.service ?? [];
  const [open, setOpen] = useState<string | null>(c.aim.request ?? null);
  const [which, setWhich] = useState<Which>("open");
  const [agent, setAgent] = useState("");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [rules, setRules] = useState(false);
  const r = all.find((x) => x.id === open);
  if (r) return <Request c={c} r={r} onBack={() => setOpen(null)} />;
  const is: Record<Which, (r: ServiceRequest) => boolean> = {
    open: isOpenService, mine: (x) => isOpenService(x) && x.agent === c.me, nobody: (x) => isOpenService(x) && !x.agent, waiting: (x) => x.status === "waiting", late: (x) => isOpenService(x) && serviceLate(x, on), closed: (x) => !isOpenService(x),
  };
  const w = q.trim().toLowerCase();
  const list = all
    .filter(is[which])
    .filter((x) => !agent || x.agent === agent)
    .filter((x) => !w || `r-${x.no} ${nameOf(book, x.holderId)} ${serviceOf(x.kind).title}`.toLowerCase().includes(w))
    .sort((a, b) => (which === "closed" ? b.closed.localeCompare(a.closed) : Number(b.urgent) - Number(a.urgent) || serviceDue(a).localeCompare(serviceDue(b))));
  const assign = (ids: string[], to: string) => {
    c.change((b) => ({ ...b, service: b.service!.map((x) => (ids.includes(x.id) ? { ...x, agent: to } : x)) }), "Requests", `Gave ${ids.map((i) => `R-${all.find((x) => x.id === i)?.no}`).join(", ")} to ${desk.agents.find((a) => a.id === to)?.name ?? "nobody"}`);
    setSel(new Set());
  };
  const shut = all.filter((x) => !isOpenService(x));
  return (
    <section>
      <div className="lrhead">
        <h1>Requests</h1>
        <div className="lracts">
          <button type="button" className="primary" disabled={!book.holders.length} onClick={() => setAdding(true)}>
            Log a request
          </button>
          <button type="button" onClick={() => setRules(true)}>
            Agents and rules
          </button>
          <button type="button" onClick={() => c.go("reports", { report: "requests" })}>
            Report
          </button>
        </div>
      </div>
      <div className="kpis">
        <Kpi label="Open" value={N(all.filter(is.open).length)} sub={`${N(all.filter(is.nobody).length)} with no agent`} />
        <Kpi label="Late" value={N(all.filter(is.late).length)} sub="past the date promised" />
        <Kpi label="Waiting for the holder" value={N(all.filter(is.waiting).length)} />
        <Kpi label="Closed on time" value={shut.length ? `${Math.round((100 * shut.filter((x) => !serviceLate(x, on)).length) / shut.length)}%` : "None yet"} sub={`${N(shut.length)} closed`} />
      </div>
      <div className="lrtools">
        <input type="search" className="lrfind" placeholder="Number, holder or request" aria-label="Find a request" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="lrchips" role="group" aria-label="Which requests">
          {WHICH.map(([k, l]) => (
            <button key={k} type="button" aria-pressed={which === k} className={which === k ? "on" : ""} onClick={() => setWhich(k)}>
              {l}
            </button>
          ))}
        </div>
        {desk.agents.length > 0 && (
          <select aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="">Every agent</option>
            {desk.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}
      </div>
      {sel.size > 0 && (
        <div className="lrbulk">
          <b>{sel.size} picked</b>
          <select aria-label="Give them to" value="" onChange={(e) => assign([...sel], e.target.value === "-" ? "" : e.target.value)}>
            <option value="">Give them to…</option>
            {desk.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
            <option value="-">Nobody</option>
          </select>
          <button type="button" onClick={() => setSel(new Set())}>
            Clear
          </button>
        </div>
      )}
      <div className="lrscroll">
        <table className="grid">
          <thead>
            <tr>
              <th>
                <input type="checkbox" aria-label="Pick every request listed" checked={list.length > 0 && list.every((x) => sel.has(x.id))} onChange={(e) => setSel(e.target.checked ? new Set(list.map((x) => x.id)) : new Set())} />
              </th>
              <th>No.</th>
              <th>Holder</th>
              <th>Request</th>
              <th>Received</th>
              <th>{which === "closed" ? "Closed" : "Due"}</th>
              <th>Agent</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {list.slice(0, 500).map((x) => (
              <tr key={x.id}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Pick R-${x.no}`}
                    checked={sel.has(x.id)}
                    onChange={(e) => {
                      const n = new Set(sel);
                      if (e.target.checked) n.add(x.id);
                      else n.delete(x.id);
                      setSel(n);
                    }}
                  />
                </td>
                <td>
                  <button type="button" className="lrlink" onClick={() => setOpen(x.id)}>
                    R-{x.no}
                  </button>
                </td>
                <td>{nameOf(book, x.holderId)}</td>
                <td>
                  {serviceOf(x.kind).title}{" "}
                  {x.urgent && <Tag kind="bad">Urgent</Tag>}
                </td>
                <td>{x.received}</td>
                <td>{which === "closed" ? x.closed : serviceDue(x)}</td>
                <td>
                  <select aria-label={`Agent for R-${x.no}`} value={x.agent} onChange={(e) => assign([x.id], e.target.value)} disabled={!isOpenService(x)}>
                    <option value="">Nobody yet</option>
                    {desk.agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td>{status(x, serviceLate(x, on) && isOpenService(x), serviceDue(x))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!list.length && <Empty>{all.length ? "Nothing here." : "Nothing yet. What holders send from their page lands here, and you can log what comes by phone, email or post."}</Empty>}
      {adding && <Log c={c} onClose={(id) => (setAdding(false), id && setOpen(id))} />}
      {rules && <Rules c={c} onClose={() => setRules(false)} />}
    </section>
  );
}

/** The questions a kind of request asks. The holder's own form uses the same ones. */
export function ServiceFields({ kind, fields, set, positions, properties }: { kind: string; fields: Record<string, string>; set: (f: Record<string, string>) => void; positions: { no: string; label: string }[]; properties: string[] }) {
  const s = serviceOf(kind);
  const one = (id: string, v: string) => set({ ...fields, [id]: v });
  return (
    <div className="lrgrid">
      {s.position && positions.length > 0 && <Pick label="Which position" wide value={fields.position ?? ""} set={(v) => one("position", v)} options={[["", "Pick one"], ...positions.map((p) => [p.no, p.label] as const)]} />}
      {s.asks.map((a) => {
        const label = a.need ? a.label : `${a.label} (optional)`;
        const v = fields[a.id] ?? "";
        const options = a.id === "property" && properties.length ? properties : a.type === "pick" ? a.options! : null;
        if (options) return <Pick key={a.id} label={label} value={v} set={(x) => one(a.id, x)} options={[["", "Pick one"], ...options.map((o) => [o, o] as const)]} />;
        if (a.type === "long")
          return (
            <Field key={a.id} label={label} wide hint={a.hint}>
              <textarea rows={3} maxLength={2000} value={v} onChange={(e) => one(a.id, e.target.value)} />
            </Field>
          );
        return <Text key={a.id} label={label} hint={a.hint} type={a.type === "date" || a.type === "email" ? a.type : "text"} value={v} set={(x) => one(a.id, x)} />;
      })}
    </div>
  );
}
export const KindPick = ({ kind, set }: { kind: string; set: (k: string) => void }) => (
  <Field label="What it is about" wide hint={kind ? serviceOf(kind).what : undefined}>
    <select value={kind} onChange={(e) => set(e.target.value)}>
      <option value="">Pick one</option>
      {GROUPS.map((g) => (
        <optgroup key={g} label={g}>
          {SERVICES.filter((s) => s.group === g).map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  </Field>
);
const positionsOf = (book: Ledgerbook, holderId: string) => outstanding(replay(book)).filter((s) => s.holderId === holderId).map((s) => ({ no: s.no, label: `${s.no}: ${N(s.qty)} ${secLabel(book, s)}` }));

function Log({ c, onClose }: { c: Ctx; onClose: (id?: string) => void }) {
  const { book } = c;
  const [holderId, setHolder] = useState(c.aim.holder ?? "");
  const [kind, setKind] = useState("");
  const [source, setSource] = useState<ServiceRequest["source"]>("phone");
  const [received, setReceived] = useState(c.on);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [urgent, setUrgent] = useState(false);
  const [why, setWhy] = useState("");
  const pos = useMemo(() => positionsOf(book, holderId), [book, holderId]);
  return (
    <Dialog title="Log a request" onClose={() => onClose()} wide>
      <div className="lrgrid">
        <HolderPick label="From" book={book} value={holderId} set={setHolder} />
        <Pick label="Came by" value={source} set={setSource} options={[["phone", "Phone"], ["email", "Email"], ["letter", "Letter"], ["page", "In person or other"]]} />
        <Text label="Received" type="date" value={received} set={setReceived} />
        <KindPick kind={kind} set={(k) => (setKind(k), setFields({}))} />
      </div>
      {kind && <ServiceFields kind={kind} fields={fields} set={setFields} positions={pos} properties={(book.properties ?? []).map((p) => p.name)} />}
      <Tick label="Urgent" on={urgent} set={setUrgent} />
      <Why>{why}</Why>
      <footer>
        <button
          type="button"
          className="primary"
          onClick={() => {
            if (!holderId) return setWhy("Pick who asked.");
            if (!kind) return setWhy("Pick what it is about.");
            const no = formFault(serviceOf(kind), fields, pos.length);
            if (no) return setWhy(no);
            const r = newService(book, { kind, holderId, received, source, fields, urgent });
            c.change((b) => ({ ...b, service: [...(b.service ?? []), r] }), `Request R-${r.no}`, `Logged for ${nameOf(book, holderId)}: ${serviceOf(kind).title}`);
            onClose(r.id);
          }}
        >
          Log it
        </button>
      </footer>
    </Dialog>
  );
}

function Rules({ c, onClose }: { c: Ctx; onClose: () => void }) {
  const desk = c.book.desk ?? NONE;
  const [name, setName] = useState("");
  const set = (d: Partial<Desk>, what: string) => c.change((b) => ({ ...b, desk: { ...(b.desk ?? NONE), ...d } }), "Back office", what);
  return (
    <Dialog title="Agents and rules" onClose={onClose}>
      <Tick label="Hand new requests out by themselves, to whoever has the fewest open" on={desk.auto} set={(auto) => set({ auto }, auto ? "New requests go out by themselves" : "New requests wait to be assigned")} />
      <Tick label="A second person closes each request: not the one who made the last check" on={desk.second} set={(second) => set({ second }, second ? "A second person closes each request" : "One person may close a request")} />
      <h3>Agents</h3>
      {!desk.agents.length && <Empty>No agents yet.</Empty>}
      <ul className="lrplain">
        {desk.agents.map((a) => (
          <li key={a.id} className="lrrow">
            <b>{a.name}</b>
            <span>{(c.book.service ?? []).filter((r) => r.agent === a.id && isOpenService(r)).length} open</span>
            {!c.live && (
              <button type="button" onClick={() => c.change((b) => ({ ...b, desk: { ...(b.desk ?? NONE), agents: desk.agents.filter((x) => x.id !== a.id) }, service: b.service?.map((r) => (r.agent === a.id && isOpenService(r) ? { ...r, agent: "" } : r)) }), "Back office", `Took ${a.name} off the desk`)}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {c.live ? (
        <p className="lrdim">{c.mine ? "Agents sign in with their own account. Invite them, or take them off, under Companies, then Agents." : "The company's owner decides who is on the desk."}</p>
      ) : (
        <div className="lracts">
          <input aria-label="Agent's name" placeholder="Agent's name" value={name} onChange={(e) => setName(e.target.value)} />
          <button
            type="button"
            disabled={!name.trim()}
            onClick={() => {
              set({ agents: [...desk.agents, { id: newId("a"), name: name.trim() }] }, `Added ${name.trim()} to the desk`);
              setName("");
            }}
          >
            Add
          </button>
        </div>
      )}
    </Dialog>
  );
}

/** The seven transfer checks this request's own checks already answer. */
const SAME: Record<string, string[]> = { person: ["person", "death"], genuine: ["sign"], terms: ["board"], exempt: ["counsel"], noclaim: ["stop"], tax: ["papers"] };
/** Changes to a position a request leads to. */
const ACTS: Partial<Record<string, Act[]>> = { lost: ["stop", "replace"], unstop: ["unstop"], replace: ["replace"], legend: ["legend"], exercise: ["exercise"], convert: ["convert"] };

function Request({ c, r, onBack }: { c: Ctx; r: ServiceRequest; onBack: () => void }) {
  const { book, on, by } = c;
  const s = serviceOf(r.kind);
  const h = book.holders.find((x) => x.id === r.holderId);
  const open = isOpenService(r);
  const [text, setText] = useState("");
  const [inside, setInside] = useState(false);
  const [wait, setWait] = useState(true);
  const [email, setEmail] = useState(true);
  const [outcome, setOutcome] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [act, setAct] = useState<Act | null>(null);
  const [moving, setMoving] = useState(false);
  const st = replay(book);
  const sec: Security | undefined = [...st.secs.values()].find((x) => x.holderId === r.holderId && !x.closed && x.no === r.fields.position);
  const edit = (x: Partial<ServiceRequest>, what: string) => c.change((b) => ({ ...b, service: b.service!.map((q) => (q.id === r.id ? { ...q, ...x } : q)) }), `Request R-${r.no}`, what);
  const canEmail = c.live && !!h?.email && (book.logins ?? []).includes(r.holderId);
  const tell = async (say: string) => {
    if (!canEmail || !email || !h) return;
    const no = await c.note([{ to: h.email, subject: `Your request to ${book.company.name}: ${s.title}`, text: say }]);
    c.say(no ?? "Saved, and emailed to them.");
  };
  const write = () => {
    const t = text.trim();
    if (!t) return;
    edit({ thread: [...r.thread, { at: new Date().toISOString(), by, from: "desk", text: t, inside }], ...(!inside && wait && open ? { status: "waiting" as const } : r.status === "received" && open ? { status: "review" as const } : {}) }, inside ? "Added a note for the desk" : "Wrote to the holder");
    setText("");
    if (!inside) void tell(t);
  };
  const finish = (say: string, also: (b: Ledgerbook) => Ledgerbook = (b) => b, what = "Done") => {
    const no = closeFault(book, r, by);
    if (no) return setWhy(no);
    setWhy("");
    c.change((b) => ({ ...also(b), service: b.service!.map((q) => (q.id === r.id ? { ...q, status: "done" as const, closed: on, outcome: say } : q)) }), `Request R-${r.no}`, `${what}: ${say}`);
    void tell(`${s.title}: done.\n\n${say}`);
  };
  const holder = (f: (h: Holder) => Holder) => (b: Ledgerbook) => ({ ...b, holders: b.holders.map((x) => (x.id === r.holderId ? { ...f(x), lastContact: on } : x)) });
  const v = r.fields;
  const missing = papersMissing(r);
  const send = async (files: File[]) => {
    setBusy(true);
    try {
      for (const f of files) {
        const d = newDoc(f.name.replace(/\.[^.]+$/, ""), FOLDERS.at(-1)!, await c.files.put(f), { share: "some", to: [r.holderId], note: `For request R-${r.no}` });
        c.change((b) => ({ ...b, docs: [...(b.docs ?? []), d], service: b.service!.map((q) => (q.id === r.id ? { ...q, thread: [...q.thread, { at: new Date().toISOString(), by, from: "desk" as const, text: `Sent ${f.name}. It is with the documents on your page.`, inside: false }] } : q)) }), d.name, `Shared with ${h?.name}`);
      }
    } catch (e) {
      setWhy(e instanceof Error ? e.message : "That file could not be stored.");
    }
    setBusy(false);
  };
  let doIt: ReactNode = null;
  if (open && s.does === "details")
    doIt = (
      <button
        type="button"
        className="primary"
        onClick={() =>
          finish("Your new details are on the record.", holder((x) => {
            const a = { ...x.address, ...Object.fromEntries((["street", "city", "state", "zip", "country"] as const).flatMap((k) => (v[k]?.trim() ? [[k, v[k]!.trim()]] : []))) };
            return { ...x, address: v.street ? { ...a, country: v.country?.trim() || "US" } : a, email: v.email?.trim() || x.email, phone: v.phone?.trim() || x.phone, ...(v.street || v.email ? { undeliverable: false } : {}) };
          }), `Changed ${h?.name}'s details`)
        }
      >
        Put the new details on the record
      </button>
    );
  else if (open && s.does === "name")
    doIt = (
      <button type="button" className="primary" onClick={() => finish(`Registered as ${v.name}.`, holder((x) => ({ ...x, name: v.name!.trim(), notes: [x.notes, `Formerly ${x.name} until ${on}: ${v.why}`].filter(Boolean).join("\n") })), `Changed the name from ${h?.name}`)}>
        Register the new name
      </button>
    );
  else if (open && s.does === "taxform")
    doIt = (
      <button type="button" className="primary" onClick={() => finish(`Form ${v.form} is on file.`, holder((x) => ({ ...x, tax: { ...x.tax, form: v.form === "W-8" ? "w8" : "w9", on: v.signed || on } })), "Tax form on file")}>
        Put the form on file
      </button>
    );
  else if (open && s.does === "consent")
    doIt = (
      <button type="button" className="primary" onClick={() => finish(`Notices will come by ${v.by?.toLowerCase()}.`, holder((x) => ({ ...x, eConsent: v.by === "Email" })), "Changed how notices go")}>
        Send notices by {v.by?.toLowerCase()}
      </button>
    );
  else if (open && s.does === "transfer")
    doIt = r.transferId ? (
      <button type="button" className="primary" onClick={() => c.go("transfers", { transfer: r.transferId })}>
        Open transfer T-{book.requests.find((t) => t.id === r.transferId)?.no}
      </button>
    ) : (
      <button type="button" className="primary" onClick={() => setMoving(true)}>
        Start the transfer
      </button>
    );
  else if (open && s.does === "interest")
    doIt = (
      <button type="button" className="primary" onClick={() => c.go("interests", { property: book.properties?.find((p) => p.name === v.property)?.id })}>
        Open the owners of {v.property}
      </button>
    );
  else if (open && ACTS[s.does])
    doIt = sec ? (
      ACTS[s.does]!.filter((a) => (a === "stop" ? !sec.stopped : a === "unstop" ? !!sec.stopped : true)).map((a, i) => (
        <button key={a} type="button" className={i ? "" : "primary"} onClick={() => setAct(a)}>
          {ACT[a]}
        </button>
      ))
    ) : (
      <button type="button" onClick={() => c.go("securities", { holder: r.holderId })}>
        Open their securities
      </button>
    );
  return (
    <section>
      <button type="button" className="lrback" onClick={onBack}>
        Back to requests
      </button>
      <div className="lrhead">
        <h1>
          R-{r.no}: {s.title}
        </h1>
        {status(r, serviceLate(r, on) && open, serviceDue(r))}
      </div>
      <div className="lrtwo">
        <div>
          <div className="panel lrcard">
            <h2>What they asked</h2>
            <dl className="lrdl">
              <div>
                <dt>From</dt>
                <dd>
                  <button type="button" className="lrlink" onClick={() => c.go("holders", { holder: r.holderId })}>
                    {h?.name ?? "Unknown"}
                  </button>
                </dd>
              </div>
              <div>
                <dt>Received</dt>
                <dd>
                  {r.received}, {{ page: "from their page", email: "by email", phone: "by phone", letter: "by post" }[r.source]}. {open ? `Due ${serviceDue(r)}` : `Closed ${r.closed} after ${serviceDays(r, on)} business days`}
                </dd>
              </div>
              {v.position && (
                <div>
                  <dt>Position</dt>
                  <dd>{sec ? `${sec.no}: ${N(sec.qty)} ${secLabel(book, sec)}` : v.position}{sec?.stopped ? ` (stopped: ${sec.stopped})` : ""}</dd>
                </div>
              )}
              {s.asks.filter((a) => v[a.id]).map((a) => (
                <div key={a.id}>
                  <dt>{a.label}</dt>
                  <dd className="lrbody">{v[a.id]}</dd>
                </div>
              ))}
            </dl>
          </div>
          {(s.papers.length > 0 || r.files.length > 0) && (
            <div className="panel lrcard">
              <h2>Papers</h2>
              {r.files.map((f) => (
                <div key={f.id} className="lrrow">
                  <b>{f.file}</b>
                  <span>
                    {s.papers.find((p) => p.id === f.paper)?.label ?? "Other"}, {fileSize(f.size)}
                  </span>
                  <button type="button" onClick={() => void c.files.open(f.id, f.file)}>
                    Open
                  </button>
                  {(book.docs ?? []).some((d) => d.versions.some((x) => x.id === f.id)) ? (
                    <Tag kind="soft">In Documents</Tag>
                  ) : (
                    <button type="button" onClick={() => c.change((b) => ({ ...b, docs: [...(b.docs ?? []), newDoc(`${h?.name}: ${s.papers.find((p) => p.id === f.paper)?.label.split(",")[0] ?? f.file}`, "Sent in by holders", { id: f.id, file: f.file, type: f.type, size: f.size, at: new Date().toISOString(), by }, { note: `Request R-${r.no}` })] }), f.file, "Kept in Documents")}>
                      Keep in Documents
                    </button>
                  )}
                </div>
              ))}
              {missing.length > 0 && open && (
                <p className="lrdim">
                  Still to come: {missing.map((p) => p.label).join("; ")}.{" "}
                  <button type="button" className="lrlink" onClick={() => (setInside(false), setText(`To go ahead we still need:\n${missing.map((p) => `- ${p.label}`).join("\n")}\n\nPlease add them to this request on your page.`))}>
                    Ask for them
                  </button>
                </p>
              )}
              {open && (
                <FileButton
                  many
                  onFiles={(fs) =>
                    void (async () => {
                      try {
                        for (const f of fs) {
                          const x = await c.files.put(f);
                          c.change((b) => ({ ...b, service: b.service!.map((q) => (q.id === r.id ? { ...q, files: [...q.files, { id: x.id, file: x.file, type: x.type, size: x.size, paper: papersMissing(q)[0]?.id ?? "" }] } : q)) }), `Request R-${r.no}`, `Added ${f.name}`);
                        }
                      } catch (e) {
                        setWhy(e instanceof Error ? e.message : "That file could not be stored.");
                      }
                    })()
                  }
                >
                  Add a paper that came another way
                </FileButton>
              )}
            </div>
          )}
          <div className="panel lrcard">
            <h2>Messages</h2>
            {!r.thread.length && <Empty>None yet.</Empty>}
            {r.thread.map((t) => (
              <blockquote key={t.at + t.text} className={`lrbody ${t.inside ? "inside" : t.from}`}>
                <b>{t.by}</b> <time>{t.at.slice(0, 16).replace("T", " ")}</time>
                {t.inside && <Tag kind="soft">For the desk only</Tag>}
                <br />
                {t.text}
              </blockquote>
            ))}
            <Field label={inside ? "Note for the desk" : `To ${h?.name ?? "the holder"}`} wide>
              <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} />
            </Field>
            <Tick label="Only the desk sees it" on={inside} set={setInside} />
            {!inside && open && <Tick label="Stop the clock until they answer" on={wait} set={setWait} />}
            {!inside && canEmail && <Tick label="Email it to them too" on={email} set={setEmail} />}
            {!inside && !canEmail && <p className="lrdim">They see it on their page{(book.logins ?? []).includes(r.holderId) ? "" : ". They have no login yet: give them one from their record under Holders"}.</p>}
            <div className="lracts">
              <button type="button" disabled={!text.trim()} onClick={write}>
                {inside ? "Add the note" : "Send"}
              </button>
              <FileButton disabled={busy} onFiles={(f) => void send(f)}>
                {busy ? "Storing…" : "Send a document"}
              </FileButton>
              {s.does === "statement" && h && (
                <button type="button" onClick={() => download(`${slug(h.name)}-statement-${v.date || on}.pdf`, statementsPdf(book, [h.id], v.date || on), "application/pdf")}>
                  Make their statement
                </button>
              )}
            </div>
          </div>
        </div>
        <div>
          <div className="panel lrcard">
            <h2>{open ? "Work on it" : "How it ended"}</h2>
            <Pick label="Agent" value={r.agent} set={(agent) => edit({ agent }, `Given to ${book.desk?.agents.find((a) => a.id === agent)?.name ?? "nobody"}`)} options={[["", "Nobody yet"], ...(book.desk?.agents ?? []).map((a) => [a.id, a.name] as const)]} />
            {open ? (
              <>
                <Tick label="Urgent" on={r.urgent} set={(urgent) => edit({ urgent }, urgent ? "Marked urgent" : "No longer urgent")} />
                <ul className="lrchecks">
                  {s.checks.map((k) => {
                    const d = r.checks[k.id];
                    return (
                      <li key={k.id} className={d ? "done" : ""}>
                        <Tick
                          label={
                            <>
                              {k.label}
                              {d && (
                                <small className="lrok">
                                  {d.by}, {d.at.slice(0, 10)}
                                </small>
                              )}
                            </>
                          }
                          on={!!d}
                          set={(x) => edit({ checks: { ...r.checks, [k.id]: x ? { by, at: new Date().toISOString() } : undefined }, ...(r.status === "received" ? { status: "review" as const } : {}) }, `${x ? "Checked" : "Unchecked"}: ${k.label}`)}
                        />
                      </li>
                    );
                  })}
                </ul>
                <div className="lracts">{doIt}</div>
                <Why>{why}</Why>
                <h3>Close it</h3>
                <Text label="What the holder is told" wide value={outcome} set={setOutcome} placeholder="Done as you asked." />
                <div className="lracts">
                  <button type="button" onClick={() => finish(outcome.trim() || "Done as you asked.")}>
                    Mark done
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      if (!outcome.trim()) return setWhy("Say why it is refused, and what would put it right. The holder sees this.");
                      edit({ status: "refused", closed: on, outcome: outcome.trim() }, `Refused: ${outcome.trim()}`);
                      void tell(`${s.title}: we could not do this.\n\n${outcome.trim()}`);
                    }}
                  >
                    Refuse
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>{r.outcome}</p>
                <button type="button" onClick={() => edit({ status: "review", closed: "", outcome: "" }, "Opened again")}>
                  Open it again
                </button>
              </>
            )}
          </div>
        </div>
      </div>
      {act && sec && <ActDialog c={c} act={act} sec={sec} onClose={() => setAct(null)} />}
      {moving && <Start c={c} r={r} sec={sec} onClose={() => setMoving(false)} />}
    </section>
  );
}

/** Turns a request into a transfer, adding the new owner when they are not on the record yet. */
function Start({ c, r, sec, onClose }: { c: Ctx; r: ServiceRequest; sec?: Security; onClose: () => void }) {
  const { book } = c;
  const s = serviceOf(r.kind);
  const num = (x?: string) => Number((x ?? "").replace(/[$,]/g, "")) || 0;
  const known = book.holders.find((h) => h.name.toLowerCase() === (r.fields.to ?? "").trim().toLowerCase());
  const mine = outstanding(replay(book)).filter((x) => x.holderId === r.holderId && x.kind === "stock");
  const [secId, setSec] = useState(sec?.id ?? mine[0]?.id ?? "");
  const [to, setTo] = useState(known?.id ?? "new");
  const [name, setName] = useState(r.fields.to ?? "");
  const [qty, setQty] = useState(num(r.fields.qty));
  const [price, setPrice] = useState(num(r.fields.price));
  const [why, setWhy] = useState("");
  const from = mine.find((x) => x.id === secId);
  const save = () => {
    if (!from) return setWhy("Pick the position it comes from.");
    if (!(qty > 0) || qty > from.qty) return setWhy(`Give a quantity up to ${N(from.qty)}.`);
    if (to === "new" && !name.trim()) return setWhy("Give the new owner's name.");
    if (to === r.holderId) return setWhy("It already belongs to them.");
    const fresh = to === "new" ? newHolder(name.trim(), { added: c.on, email: r.fields.toEmail ?? "", relationship: "other", kind: r.kind === "trust" ? "trust" : r.kind === "entity" ? "entity" : "individual", address: { street: r.fields.toAddress ?? "", city: "", state: "", zip: "", country: "US" } }) : null;
    const checks: TransferRequest["checks"] = {};
    for (const [k, from] of Object.entries(SAME)) {
      const d = from.map((x) => r.checks[x]).find(Boolean);
      if (d) checks[k] = d;
    }
    const t = { ...newRequest(book, { received: r.received, secId, qty, toId: fresh?.id ?? to, reason: s.reason ?? "Sale", price, notes: `From request R-${r.no}` }), checks };
    c.change((b) => ({ ...b, holders: fresh ? [...b.holders, fresh] : b.holders, requests: [...b.requests, t], service: b.service!.map((q) => (q.id === r.id ? { ...q, transferId: t.id, status: "review" as const } : q)) }), `Transfer T-${t.no}`, `Started from request R-${r.no}`);
    c.go("transfers", { transfer: t.id });
  };
  return (
    <Dialog title="Start the transfer" onClose={onClose}>
      <div className="lrgrid">
        <Pick label="Position" wide value={secId} set={setSec} options={[["", "Pick one"], ...mine.map((x) => [x.id, `${x.no}: ${N(x.qty)} ${secLabel(book, x)}`] as const)]} />
        <Pick label="New owner" wide value={to} set={setTo} options={[["new", "Someone new"], ...book.holders.filter((h) => h.id !== r.holderId).map((h) => [h.id, h.name] as const)]} />
        {to === "new" && <Text label="Registered as" wide value={name} set={setName} />}
        <Num label="How many" value={qty} set={setQty} />
        <Num label="Price each, $" value={price} set={setPrice} blank="None" />
      </div>
      <p className="lrdim">It opens on the transfer desk with the checks you have already made ticked. The holder's request closes when it is registered.</p>
      <Why>{why}</Why>
      <footer>
        <button type="button" className="primary" onClick={save}>
          Start it
        </button>
      </footer>
    </Dialog>
  );
}

// ---------- across every company ----------

type Row = QueueRow & { book: string; name: string; owner?: string; fresh?: boolean };
export function Everywhere({ session, list, who, on, open }: { session: Session | null; list: Kept[]; who: string; on: string; open: (id: string, owner?: string, request?: string) => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [why, setWhy] = useState("");
  const [which, setWhich] = useState<"all" | "mine" | "nobody" | "late">("all");
  const [agent, setAgent] = useState("");
  const [firm, setFirm] = useState("");
  useEffect(() => {
    let live = true;
    const local = () => list.filter((k) => !k.owner).flatMap((k): Row[] => {
      const b = readBook(localStorage, who, k.id);
      return b ? queueRows(b).map((r) => ({ ...r, book: k.id, name: k.name })) : [];
    });
    if (!session) {
      setRows(local());
      return;
    }
    const load = () =>
      queueAll(session).then(
        (bs: Waiting[]) => {
          if (!live) return;
          setWhy("");
          setRows(
            bs.flatMap((b) => {
              const at = { book: b.id, name: b.name, owner: b.owner };
              return [
                // Not numbered or assigned until someone opens the company.
                ...b.waiting.map((w): Row => ({ ...at, id: w.id, no: 0, kind: w.service, title: serviceOf(w.service).title, holder: "Just in: open it to see who", received: today(new Date(w.at * 1000)), due: serviceDue({ kind: w.service, received: today(new Date(w.at * 1000)) }), status: "received", agent: "", agentName: "", urgent: false, fresh: true })),
                ...b.rows.map((r) => ({ ...r, ...at })),
              ];
            }),
          );
        },
        (e: Error) => live && (setWhy(e.message), setRows((r) => r ?? [])),
      );
    void load();
    const t = window.setInterval(() => void load(), 60_000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [session, list, who]);
  const late = (r: Row) => r.status !== "waiting" && r.due < on;
  const all = rows ?? [];
  const shown = all
    .filter((r) => (which === "mine" ? r.agent === who && !!who : which === "nobody" ? !r.agent : which === "late" ? late(r) : true))
    .filter((r) => (!agent || r.agentName === agent) && (!firm || r.name === firm))
    .sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.due.localeCompare(b.due));
  const agents = [...new Set(all.map((r) => r.agentName).filter(Boolean))].sort();
  return (
    <section>
      <div className="lrhead">
        <h1>All requests</h1>
      </div>
      <div className="kpis">
        <Kpi label="Open, every company" value={N(all.length)} />
        <Kpi label="Late" value={N(all.filter(late).length)} />
        <Kpi label="No agent yet" value={N(all.filter((r) => !r.agent).length)} />
        <Kpi label="Waiting for a holder" value={N(all.filter((r) => r.status === "waiting").length)} />
      </div>
      <Why>{why}</Why>
      <div className="lrtools">
        <div className="lrchips" role="group" aria-label="Which requests">
          {([["all", "All"], ...(session ? [["mine", "Mine"] as const] : []), ["nobody", "Nobody's yet"], ["late", "Late"]] as const).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={which === k} className={which === k ? "on" : ""} onClick={() => setWhich(k)}>
              {l}
            </button>
          ))}
        </div>
        <select aria-label="Agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
          <option value="">Every agent</option>
          {agents.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        <select aria-label="Company" value={firm} onChange={(e) => setFirm(e.target.value)}>
          <option value="">Every company</option>
          {[...new Set(all.map((r) => r.name))].sort().map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
      </div>
      <div className="lrscroll">
        <table className="grid">
          <thead>
            <tr>
              <th>Request</th>
              <th>Company</th>
              <th>Holder</th>
              <th>Received</th>
              <th>Due</th>
              <th>Agent</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.book + r.id}>
                <td>
                  <button type="button" className="lrlink" onClick={() => open(r.book, r.owner, r.fresh ? undefined : r.id)}>
                    {r.fresh ? "New" : `R-${r.no}`}: {r.title}
                  </button>
                  {r.urgent && <Tag kind="bad">Urgent</Tag>}
                </td>
                <td>{r.name}</td>
                <td>{r.holder}</td>
                <td>{r.received}</td>
                <td>{r.due}</td>
                <td>{r.agentName || "Nobody yet"}</td>
                <td>{status(r as Pick<ServiceRequest, "status">, late(r), r.due)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!shown.length && <Empty>{rows ? "Nothing is waiting." : "Opening…"}</Empty>}
    </section>
  );
}

export function Team({ session, say, onChange }: { session: Session | null; say: (s: string) => void; onChange: () => void }) {
  const [t, setT] = useState<{ agents: DeskAgent[]; desks: { owner: string; desk: string; edits: boolean }[] } | null>(null);
  const [why, setWhy] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<"agent" | "viewer">("agent");
  const [link, setLink] = useState("");
  const load = () => session && myDesk(session).then(setT, (e: Error) => setWhy(e.message));
  useEffect(() => void load(), [session]);
  const run = (act: Record<string, unknown>, ok: string) =>
    session &&
    deskDo<{ code?: string }>(session, act).then(
      (r) => {
        setWhy("");
        if (r.code) setLink(`${location.origin}/corestake?desk=${r.code}`);
        else say(ok);
        void load();
        onChange();
      },
      (e: Error) => setWhy(e.message),
    );
  return (
    <section>
      <div className="lrhead">
        <h1>Agents</h1>
      </div>
      <Why>{why}</Why>
      {!session ? (
        <Empty>Sign in to invite agents. Until then, each company keeps a list of names to assign requests to: open one, then Requests, then Agents and rules.</Empty>
      ) : (
        <>
          <div className="panel lrcard">
            <h2>People on your desk</h2>
            <p className="lrdim">An agent works in all of your companies under their own sign-in: requests, transfers, holders and messages. A viewer sees everything and changes nothing. Neither can delete a company or invite others.</p>
            {t?.agents.map((a) => (
              <div key={a.id} className="lrrow">
                <b>{a.email}</b>
                <span>Joined {new Date(a.joined * 1000).toISOString().slice(0, 10)}</span>
                <select aria-label={`What ${a.email} may do`} value={a.role} onChange={(e) => void run({ do: "role", agent: a.id, role: e.target.value }, "Changed.")}>
                  <option value="agent">Agent</option>
                  <option value="viewer">Viewer</option>
                </select>
                <button type="button" className="danger" onClick={() => void run({ do: "remove", agent: a.id }, `${a.email} is off the desk.`)}>
                  Remove
                </button>
              </div>
            ))}
            {t && !t.agents.length && <Empty>Nobody yet. Requests come to you.</Empty>}
            <h3>Invite someone</h3>
            <div className="lrgrid">
              <Text label="Your desk's name, as they will see it" value={name} set={setName} placeholder="Red Mesa shareholder services" />
              <Pick label="As" value={role} set={setRole} options={[["agent", "Agent: does the work"], ["viewer", "Viewer: looks only"]]} />
            </div>
            <button type="button" className="primary" disabled={!name.trim()} onClick={() => void run({ do: "invite", role, desk: name.trim() }, "")}>
              Make an invitation link
            </button>
            {link && (
              <div className="lrnote">
                <p>Send this to one person. It works once, for 14 days. They sign in or make an account, and they are on your desk.</p>
                <p className="lrmono lrbody">{link}</p>
                <button type="button" onClick={() => void navigator.clipboard.writeText(link).then(() => say("Copied."))}>
                  Copy it
                </button>
              </div>
            )}
          </div>
          {!!t?.desks.length && (
            <div className="panel lrcard">
              <h2>Desks you work on</h2>
              {t.desks.map((d) => (
                <div key={d.owner} className="lrrow">
                  <b>{d.desk}</b>
                  <span>{d.edits ? "Agent" : "Viewer"}</span>
                  <button type="button" onClick={() => void run({ do: "leave", owner: d.owner }, `You have left ${d.desk}.`)}>
                    Leave
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
