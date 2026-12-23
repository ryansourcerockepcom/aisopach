// Every certificate, position, option, warrant, SAFE and note; the transfer desk; and the ledger itself.

import { useMemo, useState } from "react";
import { download } from "../../exportgate.ts";
import { rule144From } from "../../corestake/compliance.ts";
import { lineage, outstanding, replay, type Security, verify } from "../../corestake/ledger.ts";
import type { Form, TransferRequest } from "../../corestake/model.ts";
import { certificatePdf } from "../../corestake/output.ts";
import { nameOf, say, SEC_KIND, secLabel, TYPE } from "../../corestake/reports.ts";
import { CHECKS, complete, daysTaken, dueBy, isLate, isOpen, missing, newRequest } from "../../corestake/requests.ts";
import { ACT, type Act, ActDialog, actsFor } from "./Actions.tsx";
import { type Ctx, Dialog, Empty, HolderPick, N, Num, Pick, price, Tag, Text, Tick, usd, Why } from "./ui.tsx";

export function Securities({ c }: { c: Ctx }) {
  const { book, on } = c;
  const [act, setAct] = useState<{ a: Act; s?: Security } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [kind, setKind] = useState<"all" | Security["kind"]>("all");
  const [cls, setCls] = useState("");
  const [old, setOld] = useState(false);
  const [q, setQ] = useState("");
  const st = replay(book, on);
  const w = q.trim().toLowerCase();
  const list = useMemo(
    () =>
      (old ? [...st.secs.values()] : outstanding(st))
        .filter((s) => (kind === "all" || s.kind === kind) && (!cls || s.classId === cls) && (!w || [s.no, nameOf(book, s.holderId), s.exemption].some((x) => x.toLowerCase().includes(w))))
        .reverse(),
    [st, old, kind, cls, w, book],
  );
  const s = open ? st.secs.get(open) : undefined;
  return (
    <section>
      <div className="lrhead">
        <h1>Securities</h1>
        <div className="lracts">
          {(["issue", "grant", "note"] as const).map((a) => (
            <button key={a} type="button" className={a === "issue" ? "primary" : ""} disabled={a !== "note" && !book.classes.length} onClick={() => setAct({ a })}>
              {ACT[a]}
            </button>
          ))}
        </div>
      </div>
      {!book.classes.length && <Empty>Set up a share class first, in Setup.</Empty>}
      {c.aim.holder && <p className="lrdim">For {nameOf(book, c.aim.holder)}: pick what to issue above.</p>}
      <div className="lrtools">
        <input type="search" className="lrfind" placeholder="Number or holder" aria-label="Find a security" value={q} onChange={(e) => setQ(e.target.value)} />
        <Pick label="Kind" value={kind} set={setKind} options={[["all", "Everything"], ...(Object.entries(SEC_KIND) as [Security["kind"], string][])]} />
        <Pick label="Class" value={cls} set={setCls} options={[["", "Every class"], ...book.classes.map((k) => [k.id, k.name] as const)]} />
        <Tick label="Show closed ones too" on={old} set={setOld} />
      </div>
      <div className="lrtable">
        <div className="lrscroll">
          <table className="grid">
            <thead>
              <tr>
                <th>Number</th>
                <th>Security</th>
                <th>Holder</th>
                <th className="n">Quantity</th>
                <th className="n">Price</th>
                <th>Issued</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(0, 500).map((x) => (
                <tr key={x.id} className={x.closed ? "shut" : ""}>
                  <td>
                    <button type="button" className="lrlink" onClick={() => setOpen(x.id)}>
                      {x.no}
                    </button>
                  </td>
                  <td>{secLabel(book, x)}</td>
                  <td>{nameOf(book, x.holderId)}</td>
                  <td className="n">{x.kind === "safe" || x.kind === "note" ? usd(x.qty) : N(x.qty)}</td>
                  <td className="n">{x.price ? price(x.price) : ""}</td>
                  <td>{x.issued}</td>
                  <td>
                    {x.closed ? <Tag kind="soft">{x.how || "Closed"}</Tag> : x.stopped ? <Tag kind="bad">Stop</Tag> : x.legends.length ? <Tag>Restricted</Tag> : <Tag kind="good">{x.kind === "stock" ? "Free to trade" : "Outstanding"}</Tag>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!list.length && <Empty>Nothing here.</Empty>}
        {list.length > 500 && <p className="lrdim">The first 500 of {N(list.length)}.</p>}
      </div>
      {s && (
        <Dialog title={`${s.no}: ${secLabel(book, s)}`} onClose={() => setOpen(null)} wide>
          <dl className="lrdl">
            {(
              [
                ["Holder", nameOf(book, s.holderId)],
                ["Quantity", s.kind === "safe" || s.kind === "note" ? usd(s.qty) : `${N(s.qty)}${s.qty !== s.issuedQty ? ` of ${N(s.issuedQty)} issued` : ""}`],
                ["Issued", `${s.issued}${s.price ? ` at ${price(s.price)}` : ""}`],
                ["Board approved", s.approved],
                ["Held as", s.kind === "stock" ? (s.form === "cert" ? "Paper certificate" : "Book entry") : ""],
                ["Exemption", s.exemption],
                ["Vesting", s.vesting ? `${s.vesting.months} months from ${s.vesting.start}, ${s.vesting.cliff} month cliff${s.left ? `, stopped ${s.left}` : ""}` : ""],
                ["Expires", s.expires],
                ["Terms", s.kind === "safe" || s.kind === "note" ? [s.cap ? `cap ${usd(s.cap, 0)}` : "no cap", s.discount ? `${s.discount}% discount` : "", s.rate ? `${s.rate}% interest` : "", s.matures ? `matures ${s.matures}` : ""].filter(Boolean).join(", ") : ""],
                ["Legends", s.legends.map((l) => book.legends.find((x) => x.id === l)?.name ?? l).join("; ")],
                ["Rule 144 holding period ends", s.kind === "stock" && s.legends.length ? rule144From(book, s) : ""],
                ["Stop", s.stopped],
                ["Closed", s.closed && `${s.closed}: ${s.how}`],
                ["Traced back", lineage(st, s.id).map((x) => `${x.no} (${nameOf(book, x.holderId)}, ${x.issued})`).join(" from ")],
              ] as [string, string][]
            )
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
          </dl>
          <div className="lracts">
            {s.kind === "stock" && !s.closed && (
              <button type="button" className="primary" onClick={() => c.go("transfers", { sec: s.id })}>
                Transfer
              </button>
            )}
            {s.kind === "stock" && (
              <button
                type="button"
                onClick={() => {
                  const f = certificatePdf(book, s.id, on);
                  if (f) download(`certificate-${s.no}.pdf`, f, "application/pdf");
                }}
              >
                Certificate, PDF
              </button>
            )}
            {actsFor(s).map((a) => (
              <button
                key={a}
                type="button"
                className={a === "cancel" ? "danger" : ""}
                onClick={() => {
                  setOpen(null);
                  setAct({ a, s });
                }}
              >
                {ACT[a]}
              </button>
            ))}
          </div>
        </Dialog>
      )}
      {act && <ActDialog c={c} act={act.a} sec={act.s} onClose={() => setAct(null)} />}
    </section>
  );
}

const REASONS = ["Sale", "Gift", "Estate", "Divorce", "Trust or entity change", "Name change", "Court order", "Correction"];

export function Transfers({ c }: { c: Ctx }) {
  const { book, on } = c;
  const [adding, setAdding] = useState<string | null>(c.aim.sec ?? null);
  const [open, setOpen] = useState<string | null>(c.aim.transfer ?? null);
  const st = replay(book);
  const now = book.requests.filter(isOpen).sort((a, b) => a.received.localeCompare(b.received));
  const past = book.requests.filter((r) => !isOpen(r)).reverse();
  const inTime = past.filter((r) => !isLate(r, on)).length;
  const r = open ? book.requests.find((x) => x.id === open) : undefined;
  const row = (x: TransferRequest) => (
    <tr key={x.id}>
      <td>
        <button type="button" className="lrlink" onClick={() => setOpen(x.id)}>
          T-{x.no}
        </button>
      </td>
      <td>{x.received}</td>
      <td>{nameOf(book, st.secs.get(x.secId)?.holderId ?? "")}</td>
      <td>{nameOf(book, x.toId)}</td>
      <td className="n">{N(x.qty)}</td>
      <td>{st.secs.get(x.secId)?.no}</td>
      <td>
        {x.status === "done" ? <Tag kind="good">Registered</Tag> : x.status === "rejected" ? <Tag kind="soft">Refused</Tag> : isLate(x, on) ? <Tag kind="bad">Late: due {dueBy(x)}</Tag> : <Tag kind="warn">Due {dueBy(x)}</Tag>}
      </td>
      <td>{isOpen(x) ? `${CHECKS.length - missing(x).length} of ${CHECKS.length} checks` : `${daysTaken(x, on)} business day${daysTaken(x, on) === 1 ? "" : "s"}`}</td>
    </tr>
  );
  const table = (rows: TransferRequest[]) => (
    <div className="lrtable">
      <div className="lrscroll">
        <table className="grid">
          <thead>
            <tr>
              <th>No.</th>
              <th>Received</th>
              <th>From</th>
              <th>To</th>
              <th className="n">Quantity</th>
              <th>Position</th>
              <th>Status</th>
              <th>Progress</th>
            </tr>
          </thead>
          <tbody>{rows.map(row)}</tbody>
        </table>
      </div>
    </div>
  );
  return (
    <section>
      <div className="lrhead">
        <h1>Transfer desk</h1>
        <div className="lracts">
          <button type="button" className="primary" disabled={!book.classes.length} onClick={() => setAdding("")}>
            New transfer request
          </button>
        </div>
      </div>
      <p className="lrdim">
        Each request runs the same seven checks before it is registered. The clock is one business day from a complete request, the standard the SEC proposed for transfer agents in September 2026.
        {past.length > 0 && ` ${inTime} of ${past.length} closed requests met it.`}
      </p>
      <h2>On the desk</h2>
      {now.length ? table(now) : <Empty>Nothing is waiting.</Empty>}
      {past.length > 0 && (
        <>
          <h2>Closed</h2>
          {table(past.slice(0, 200))}
        </>
      )}
      {adding != null && <NewTransfer c={c} secId={adding} onClose={() => setAdding(null)} />}
      {r && <Request c={c} r={r} onClose={() => setOpen(null)} />}
    </section>
  );
}

function NewTransfer({ c, secId, onClose }: { c: Ctx; secId: string; onClose: () => void }) {
  const { book, on } = c;
  const st = replay(book);
  const [r, setR] = useState({ received: on, secId, qty: st.secs.get(secId)?.qty ?? 0, toId: "", reason: REASONS[0]!, price: 0, notes: "" });
  const [why, setWhy] = useState("");
  const s = st.secs.get(r.secId);
  const options = outstanding(st).filter((x) => x.kind === "stock").sort((a, b) => nameOf(book, a.holderId).localeCompare(nameOf(book, b.holderId)));
  return (
    <Dialog title="New transfer request" onClose={onClose}>
      <div className="lrgrid">
        <Pick
          label="From"
          wide
          value={r.secId}
          set={(id) => setR({ ...r, secId: id, qty: st.secs.get(id)?.qty ?? 0 })}
          options={[["", "Pick a position"], ...options.map((x) => [x.id, `${nameOf(book, x.holderId)}: ${x.no}, ${N(x.qty)} ${secLabel(book, x)}`] as const)]}
        />
        <HolderPick label="To" book={book} value={r.toId} set={(toId) => setR({ ...r, toId })} only={undefined} />
        <Num label="How many" value={r.qty} set={(qty) => setR({ ...r, qty })} />
        <Pick label="Reason" value={r.reason} set={(reason) => setR({ ...r, reason })} options={REASONS.map((x) => [x, x] as const)} />
        <Num label="Price each, $" value={r.price} set={(p) => setR({ ...r, price: p })} blank="None" />
        <Text label="Received, complete" type="date" value={r.received} set={(received) => setR({ ...r, received })} />
        <Text label="Notes" wide value={r.notes} set={(notes) => setR({ ...r, notes })} />
      </div>
      {s?.stopped && <Why>There is a stop on {s.no}: {s.stopped}. It has to be lifted before this can be registered.</Why>}
      <p className="lrdim">A new holder who is not listed is added on the Holders screen first.</p>
      <Why>{why}</Why>
      <footer>
        <button
          type="button"
          className="primary"
          onClick={() => {
            if (!s) return setWhy("Pick the position it comes from.");
            if (!r.toId) return setWhy("Pick who it goes to.");
            if (r.toId === s.holderId) return setWhy("It already belongs to them.");
            if (!(r.qty > 0) || r.qty > s.qty) return setWhy(`Give a quantity up to ${N(s.qty)}.`);
            const q = newRequest(book, r);
            c.change((b) => ({ ...b, requests: [...b.requests, q] }), `Transfer T-${q.no}`, `Received: ${N(q.qty)} of ${s.no} from ${nameOf(book, s.holderId)} to ${nameOf(book, q.toId)}`);
            onClose();
          }}
        >
          Log the request
        </button>
      </footer>
    </Dialog>
  );
}

function Request({ c, r, onClose }: { c: Ctx; r: TransferRequest; onClose: () => void }) {
  const { book, on } = c;
  const st = replay(book);
  const s = st.secs.get(r.secId);
  const [legends, setLegends] = useState<string[]>(s?.legends ?? []);
  const [form, setForm] = useState<Form>("book");
  const [tacks, setTacks] = useState(r.reason !== "Sale");
  const [refuse, setRefuse] = useState(false);
  const [bad, setBad] = useState({ why: "", cure: "" });
  const [why, setWhy] = useState("");
  const edit = (x: Partial<TransferRequest>, what: string) => c.change((b) => ({ ...b, requests: b.requests.map((q) => (q.id === r.id ? { ...q, ...x } : q)) }), `Transfer T-${r.no}`, what);
  const to = book.holders.find((h) => h.id === r.toId);
  return (
    <Dialog title={`Transfer T-${r.no}`} onClose={onClose} wide>
      <p>
        <b>{N(r.qty)}</b> {s ? secLabel(book, s) : ""} from <b>{nameOf(book, s?.holderId ?? "")}</b> ({s?.no}) to <b>{to?.name}</b>. {r.reason}
        {r.price ? ` at ${price(r.price)} each` : ""}. Received {r.received}.
      </p>
      {r.notes && <p className="lrdim">{r.notes}</p>}
      {s?.stopped && isOpen(r) && <Why>There is a stop on this position: {s.stopped}</Why>}
      <ul className="lrchecks">
        {CHECKS.map((k) => {
          const d = r.checks[k.id];
          return (
            <li key={k.id} className={d ? "done" : ""}>
              <Tick
                label={
                  <>
                    <b>{k.label}</b> <small>{k.hint}</small>
                    {d && (
                      <small className="lrok">
                        {d.by}, {d.at.slice(0, 10)}
                      </small>
                    )}
                  </>
                }
                on={!!d}
                set={(x) => isOpen(r) && edit({ status: "review", checks: { ...r.checks, [k.id]: x ? { by: c.by, at: new Date().toISOString() } : undefined } }, `${x ? "Checked" : "Unchecked"}: ${k.label.toLowerCase()}`)}
              />
            </li>
          );
        })}
      </ul>
      {!isOpen(r) ? (
        <p>
          {r.status === "done" ? <Tag kind="good">Registered {r.closed}</Tag> : <Tag kind="soft">Refused {r.closed}</Tag>} {r.rejectWhy}
          {r.rejectCure && ` To fix it: ${r.rejectCure}`}
        </p>
      ) : refuse ? (
        <>
          <div className="lrgrid">
            <Text label="Why it is refused" wide value={bad.why} set={(x) => setBad({ ...bad, why: x })} />
            <Text label="What would fix it" wide value={bad.cure} set={(x) => setBad({ ...bad, cure: x })} />
          </div>
          <Why>{why}</Why>
          <footer>
            <button
              type="button"
              className="danger"
              onClick={() => {
                if (!bad.why.trim() || !bad.cure.trim()) return setWhy("Give both: the holder is owed the reason and how to fix it.");
                edit({ status: "rejected", closed: on, rejectWhy: bad.why.trim(), rejectCure: bad.cure.trim() }, `Refused: ${bad.why.trim()}. To fix it: ${bad.cure.trim()}`);
                onClose();
              }}
            >
              Refuse it
            </button>
            <button type="button" onClick={() => setRefuse(false)}>
              Go back
            </button>
          </footer>
        </>
      ) : (
        <>
          <div className="lrgrid">
            <Pick label="New holder gets" value={form} set={setForm} options={[["book", "Book entry"], ["cert", "Paper certificate"]]} />
          </div>
          <fieldset className="lrset">
            <legend>Legends on the new position</legend>
            {book.legends.map((l) => (
              <Tick key={l.id} label={l.name} on={legends.includes(l.id)} set={(x) => setLegends((v) => (x ? [...v, l.id] : v.filter((i) => i !== l.id)))} />
            ))}
          </fieldset>
          <Tick label="The holding period carries over (usual for a gift or an estate, not for a sale by an affiliate)" on={tacks} set={setTacks} />
          <Why>{why}</Why>
          <footer>
            <button
              type="button"
              className="primary"
              onClick={() => {
                const x = complete(book, r.id, on, c.by, { legends, form, tacks });
                if ("why" in x) return setWhy(x.why);
                c.replace(x);
                c.say(`Registered. ${to?.name ?? "The new holder"} is now on the ledger.`);
                onClose();
                c.go("messages", { only: [r.toId], template: form === "book" ? "uncertificated" : "welcome" });
              }}
            >
              Register the transfer
            </button>
            <button type="button" onClick={() => setRefuse(true)}>
              Refuse it
            </button>
            {missing(r).length > 0 && <span className="lrdim">{missing(r).length} checks left</span>}
          </footer>
        </>
      )}
    </Dialog>
  );
}

export function LedgerTab({ c }: { c: Ctx }) {
  const { book } = c;
  const [act, setAct] = useState<Act | null>(null);
  const [undo, setUndo] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [why, setWhy] = useState("");
  const [q, setQ] = useState("");
  const st = replay(book);
  const seal = useMemo(() => verify(book.entries), [book.entries]);
  const w = q.trim().toLowerCase();
  const list = [...book.entries].reverse().filter((e) => !w || `${e.date} ${TYPE[e.type]} ${say(book, e, st)} ${e.memo ?? ""} ${e.by}`.toLowerCase().includes(w));
  const u = book.entries.find((e) => e.id === undo);
  return (
    <section>
      <div className="lrhead">
        <h1>Ledger</h1>
        <div className="lracts">
          {(["split", "authorize", "pool"] as const).map((a) => (
            <button key={a} type="button" disabled={a === "pool" ? !book.plans.length : !book.classes.length} onClick={() => setAct(a)}>
              {ACT[a]}
            </button>
          ))}
        </div>
      </div>
      <p className={seal.ok ? "lrok" : "lrerr"}>
        {seal.ok
          ? `${N(book.entries.length)} entries, every seal checks out. Each entry is sealed with the one before it, so a changed or missing entry would show.`
          : `Entry ${seal.badAt?.seq} does not match its seal: it was changed after it was written.`}
      </p>
      <div className="lrtools">
        <input type="search" className="lrfind" placeholder="Holder, number, kind or date" aria-label="Find an entry" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="lrtable">
        <div className="lrscroll">
          <table className="grid">
            <thead>
              <tr>
                <th className="n">No.</th>
                <th>Effective</th>
                <th>Kind</th>
                <th>What</th>
                <th>Written</th>
                <th>Seal</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.slice(0, 500).map((e) => {
                const gone = st.voided.has(e.id);
                return (
                  <tr key={e.id} className={gone ? "shut" : ""}>
                    <td className="n">{e.seq}</td>
                    <td>{e.date}</td>
                    <td>{TYPE[e.type]}</td>
                    <td className="long">
                      {say(book, e, st)}
                      {e.memo && <small className="lrdim"> {e.memo}</small>} {gone && <Tag kind="soft">Void</Tag>}
                    </td>
                    <td>
                      {e.by}, {e.at.slice(0, 10)}
                    </td>
                    <td className="lrmono">{e.hash.slice(0, 8)}</td>
                    <td>
                      {!gone && e.type !== "void" && (
                        <button
                          type="button"
                          onClick={() => {
                            setUndo(e.id);
                            setReason("");
                            setWhy("");
                          }}
                        >
                          Void
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!list.length && <Empty>No entries yet.</Empty>}
      </div>
      {act && <ActDialog c={c} act={act} onClose={() => setAct(null)} />}
      {u && (
        <Dialog title={`Void entry ${u.seq}`} onClose={() => setUndo(null)}>
          <p>{say(book, u, st)}</p>
          <p className="lrdim">The entry stays on the ledger, marked void with your reason. Positions are worked out as if it had not happened.</p>
          <Text label="Why" wide value={reason} set={setReason} />
          <Why>{why}</Why>
          <footer>
            <button
              type="button"
              className="danger"
              onClick={() => {
                const no = c.post([{ type: "void", date: c.on, entryId: u.id, reason: reason.trim() }]);
                if (no) return setWhy(no);
                setUndo(null);
              }}
            >
              Void it
            </button>
          </footer>
        </Dialog>
      )}
    </section>
  );
}
