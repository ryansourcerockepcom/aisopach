// Resolutions and corporate filings: say what was decided in one box, check the wording, have everyone sign, and the
// signed copy files itself by type and date. What has to be done next is listed, with its papers filled in.

import { useEffect, useRef, useState } from "react";
import { download, mayExport } from "../../exportgate.ts";
import type { Decision, Officer, Resolution, Role, Signer } from "../../corestake/model.ts";
import { newId } from "../../corestake/model.ts";
import { type Field as Blank, GROUPS, KINDS, kindOf, ROLES } from "../../corestake/resolutionkinds.ts";
import { HOW, resolutionDocx, resolutionPdf, stamp } from "../../corestake/resolutionout.ts";
import { PAPERS, paperOf } from "../../corestake/resolutionpapers.ts";
import { fieldsFrom, readBox } from "../../corestake/resolutionread.ts";
import { approver, blanks, document as wordingOf, draft, draftPaper, enact, FILED, file, filingFolders, isFiling, needed, newSigner, openTodos, reopen, seal, sendFault, settle, sign, signersFor, swap, tally, titleOf, yearly } from "../../corestake/resolutions.ts";
import { memberRun, officers, runs, serving, wordsFor } from "../../corestake/resolutionwords.ts";
import { askToSign, BATCH, callBack, FILE_MAX } from "../../corestake/server.ts";
import { bytesOf, filedXlsx, filedZip, ZIP_MAX } from "../../corestake/filed.ts";
import { newDoc } from "../../corestake/library.ts";
import { Drawn, PaperView, SignBox } from "./Signing.tsx";
import { type Ctx, Dialog, Empty, Field, FileButton, N, Num, Pick, slug, type Tab, Tag, Text, Tick, Why, XLSX_MIME } from "./ui.tsx";

type View = "start" | "todo" | "records" | "yearly" | "papers" | "people";
const VIEWS: [View, string][] = [["start", "Start"], ["todo", "To do"], ["records", "Filed records"], ["yearly", "Every year"], ["papers", "Templates"], ["people", "Board and officers"]];
const TRY = ["Appoint Jane Doe as CFO starting January 5", "Open a checking account at First Basin Bank and add Luis Ortega as a signer", "Change the company name to Red Mesa Resources, Inc.", "Borrow $2.5 million from Plains Capital Bank", "Declare a dividend of $0.05 a share payable January 31"];
/** Steps that are done on another screen. */
const GO: Record<string, [Tab, string]> = { ledger: ["securities", "Open Securities"], distribute: ["distributions", "Open Distributions"], loanrecord: ["banks", "Open Banks and loans"], orders: ["interests", "Open interests"], minutes: ["docs", "Open Documents"], sign: ["docs", "Open Documents"], holdercert: ["messages", "Write to holders"] };
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
type Props = { c: Ctx; get: () => Ctx["book"] };
type Open = (id: string) => void;
const STATUS = { draft: ["soft", "Draft"], signing: ["warn", "Out for signing"], adopted: ["good", "Signed"], cancelled: ["bad", "Called off"] } as const;
const Status = ({ r }: { r: Resolution }) => <Tag kind={STATUS[r.status][0]}>{STATUS[r.status][1]}</Tag>;

/** Files the signed copy of anything whose last signature came in, on whatever screen the person is. */
export function FileSigned({ c, get, edits }: Props & { edits: boolean }) {
  const busy = useRef(false);
  const [again, setAgain] = useState(0);
  const next = edits ? c.book.resolutions?.find((r) => r.status === "adopted" && !r.docId) : undefined;
  useEffect(() => {
    if (!next || busy.current) return;
    busy.current = true;
    let timer = 0;
    void (async () => {
      try {
        const v = await c.files.put(new File([resolutionPdf(get(), next) as BlobPart], `${next.no}-${slug(next.title).slice(0, 60)}.pdf`, { type: "application/pdf" }));
        const still = get().resolutions?.find((r) => r.id === next.id);
        if (still && !still.docId) {
          c.change((b) => file(b, b.resolutions!.find((r) => r.id === next.id)!, v), `${next.no} ${next.title}`, "Filed the signed copy");
          c.say(`${next.title}: signed by everyone it needs, and filed.`);
        }
      } catch {
        // Not stored (offline, or the storage is full): tried again in a minute.
        timer = window.setTimeout(() => setAgain((n) => n + 1), 60_000);
      }
      busy.current = false;
    })();
    return () => window.clearTimeout(timer);
  }, [next?.id, again]);
  return null;
}

export function Resolutions({ c, get }: Props) {
  const { book } = c;
  const [view, setView] = useState<View>("start");
  const [open, setOpen] = useState(c.aim.resolution ?? "");
  const r = book.resolutions?.find((x) => x.id === open);
  const show: Open = (id) => {
    setOpen(id);
    window.scrollTo(0, 0);
  };
  const start = (n: Resolution) => {
    c.change((b) => swap(b, n), `${n.no} ${n.title}`, "Started a draft");
    show(n.id);
  };
  if (r) return r.status === "draft" ? <Draft key={r.id} c={c} get={get} first={r} show={show} /> : <Sent key={r.id} c={c} get={get} r={r} show={show} start={start} />;
  const todo = openTodos(book);
  return (
    <section>
      <div className="lrhead">
        <h1>Resolutions and filings</h1>
      </div>
      <div className="lrchips" role="group" aria-label="Sections">
        {VIEWS.map(([k, l]) => (
          <button key={k} type="button" className={view === k ? "on" : ""} aria-pressed={view === k} onClick={() => setView(k)}>
            {l}
            {k === "todo" && todo.length > 0 ? ` (${todo.length})` : ""}
          </button>
        ))}
      </div>
      {view === "start" && <Start c={c} start={start} show={show} people={() => setView("people")} todo={() => setView("todo")} />}
      {view === "todo" && <Todo c={c} get={get} start={start} show={show} />}
      {view === "records" && <Records c={c} show={show} />}
      {view === "yearly" && <Year c={c} start={start} />}
      {view === "papers" && <Papers c={c} start={start} />}
      {view === "people" && <Seats c={c} />}
    </section>
  );
}

function Start({ c, start, show, people, todo }: { c: Ctx; start: (r: Resolution) => void; show: Open; people: () => void; todo: () => void }) {
  const { book, on, by } = c;
  const [said, setSaid] = useState("");
  const [q, setQ] = useState("");
  const names = [...new Set([...(book.officers ?? []).map((o) => o.name), ...book.holders.map((h) => h.name)])];
  const go = (text: string) => {
    const x = readBox(text, on, names);
    if (x.items.length) start(draft(book, x.items, { said: text.trim(), date: x.date, on, by }));
  };
  const all = [...(book.resolutions ?? [])].reverse();
  const live = all.filter((r) => r.status === "signing" || r.status === "draft");
  const steps = openTodos(book);
  const w = q.trim().toLowerCase();
  const fits = KINDS.filter((k) => !w || `${k.title} ${k.what} ${k.group}`.toLowerCase().includes(w));
  const nobody = !officers(book, on).some(runs) && !memberRun(book, on);
  return (
    <>
      <form
        className="panel lrask"
        onSubmit={(e) => {
          e.preventDefault();
          go(said);
        }}
      >
        <label htmlFor="lrsaid">What did the company decide?</label>
        <textarea
          id="lrsaid"
          rows={2}
          value={said}
          placeholder="Appoint Jane Doe as CFO starting January 5"
          onChange={(e) => setSaid(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              go(said);
            }
          }}
        />
        <div className="lracts">
          <button type="submit" className="primary" disabled={!said.trim()}>
            Write the resolution
          </button>
          <span className="lrdim">Say it in your own words. Several decisions can go in one.</span>
        </div>
        <div className="lrtry">
          {TRY.map((t) => (
            <button key={t} type="button" className="lrlink" onClick={() => setSaid(t)}>
              {t}
            </button>
          ))}
        </div>
      </form>
      {nobody && (
        <div className="lrnote lrfirst">
          <p>
            <b>Say who runs the company.</b> Add its {wordsFor(book, on).directors} and officers once, and every resolution knows who has to sign.
          </p>
          <button type="button" className="primary" onClick={people}>
            Add them
          </button>
        </div>
      )}
      {(live.length > 0 || steps.length > 0) && (
        <div className="lrtwo">
          <div className="panel lrcard">
            <h2>In progress</h2>
            {!live.length && <Empty>Nothing is waiting for a signature.</Empty>}
            {live.map((r) => (
              <RowOf key={r.id} c={c} r={r} show={show} />
            ))}
          </div>
          <div className="panel lrcard">
            <h2>Next steps</h2>
            {!steps.length && <Empty>Nothing left to do.</Empty>}
            {steps.slice(0, 5).map(({ r, t }) => (
              <div key={r.id + t.id} className="lrrow">
                <button type="button" className="lrlink" onClick={() => show(r.id)}>
                  {t.title}
                </button>
                <span>{r.title}</span>
                <Due due={t.due} on={on} />
              </div>
            ))}
            {steps.length > 5 && (
              <button type="button" onClick={todo}>
                See all {steps.length}
              </button>
            )}
          </div>
        </div>
      )}
      <div className="lrhead small">
        <h2>Or pick from the list</h2>
        <input type="search" className="lrfind" placeholder={`Find in ${KINDS.length} kinds of resolution`} aria-label="Find a kind of resolution" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {GROUPS.map((g) => {
        const l = fits.filter((k) => k.group === g);
        return l.length ? (
          <section key={g} className="lrkinds">
            <h3>{g}</h3>
            <div className="lrcards">
              {l.map((k) => (
                <button key={k.id} type="button" className="lritem" onClick={() => start(draft(book, [{ kind: k.id, fields: fieldsFrom(k, "", on) }], { on, by }))}>
                  <b>{k.title}</b>
                  <span>{k.what}</span>
                </button>
              ))}
            </div>
          </section>
        ) : null;
      })}
      {!fits.length && <Empty>Nothing by that name. Type it in the box above and it is written in your own words.</Empty>}
    </>
  );
}
const Due = ({ due, on }: { due: string; on: string }) => (due ? <Tag kind={due < on ? "bad" : due === on ? "warn" : "soft"}>{due < on ? `Late: ${due}` : due === on ? "Today" : due}</Tag> : <Tag kind="soft">No fixed day</Tag>);
function RowOf({ c, r, show }: { c: Ctx; r: Resolution; show: Open }) {
  const done = r.signers.filter((s) => s.signed).length;
  return (
    <div className="lrrow">
      <button type="button" className="lrlink" onClick={() => show(r.id)}>
        {r.title}
      </button>
      <span>
        {r.no}
        {r.status === "signing" && `, ${done} of ${r.signers.length} signed`}
        {r.status === "adopted" && `, signed ${r.adopted}`}
      </span>
      <Status r={r} />
      {r.status === "draft" && (
        <button type="button" onClick={() => c.change((b) => ({ ...b, resolutions: b.resolutions!.filter((x) => x.id !== r.id) }), `${r.no} ${r.title}`, "Threw away the draft")}>
          Delete
        </button>
      )}
    </div>
  );
}

// ---------- a draft ----------

function Ask({ a, value, set, say }: { a: Blank; value: string; set: (v: string) => void; say?: string }) {
  const label = `${a.label}${a.need ? "" : " (if any)"}`;
  if (a.type === "pick") return <Pick label={label} value={value} set={set} options={[...(value ? [] : [["", "Pick one"] as const]), ...a.options!.map((o) => [o, o] as const)]} hint={say ?? a.hint} />;
  if (a.type === "money" || a.type === "count") return <Num label={`${label}${a.type === "money" ? ", $" : ""}`} value={value ? Number(value) : null} blank={a.hint ?? ""} set={(n) => set(n ? String(n) : "")} />;
  if (a.type === "long")
    return (
      <Field label={label} wide>
        <textarea rows={3} value={value} placeholder={a.hint} onChange={(e) => set(e.target.value)} />
      </Field>
    );
  return <Text label={label} value={value} set={set} type={a.type === "date" ? "date" : "text"} placeholder={a.hint} />;
}

function Draft({ c, get, first, show }: Props & { first: Resolution; show: Open }) {
  const { book, on } = c;
  const [r, setR] = useState(first);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [more, setMore] = useState(false);
  const [hand, setHand] = useState(!!first.text);
  // Kept as it is typed, a moment later; leaving the page keeps it at once.
  const last = useRef(r);
  const gone = useRef(false);
  last.current = r;
  const keep = () => {
    if (!gone.current && get().resolutions?.some((x) => x.id === first.id && x !== last.current)) c.change((b) => swap(b, last.current));
  };
  useEffect(() => {
    if (r === first) return;
    const t = window.setTimeout(keep, 600);
    return () => window.clearTimeout(t);
  }, [r]);
  useEffect(() => () => keep(), []);
  const paper = r.sort === "paper";
  const text = wordingOf(book, r);
  const left = blanks(text);
  const known = [...new Set([...(book.officers ?? []).map((o) => o.name), ...book.holders.map((h) => h.name)])];
  const signers = (n: Resolution) => ({ ...n, signers: signersFor(book, n, on) });
  /** New answers. The people who sign follow what is decided, unless the kind of approval stayed the same. */
  const items = (l: Decision[]) => {
    const by = approver(book, l, on);
    const changed = l.map((i) => i.kind).join() !== r.items.map((i) => i.kind).join();
    const n = { ...r, items: l, title: paper ? r.title : titleOf(l), text: hand ? r.text : "" };
    setR(changed ? signers({ ...n, by, need: needed(book, l).need }) : paper && paperOf(l[0]!.kind).signs === "person" ? signers(n) : n);
  };
  const field = (i: number, id: string, v: string) => items(r.items.map((x, k) => (k === i ? { ...x, fields: { ...x.fields, [id]: v } } : x)));
  const alt = r.said && r.items.length === 1 ? readBox(r.said, on, known).also : [];
  const w = wordsFor(book, r.date || on);
  const members = memberRun(book, on);
  const rule = needed(book, r.items);
  const t = tally(book, r);

  const send = async (email: boolean) => {
    setWhy("");
    const fault = sendFault(book, r);
    if (fault) return setWhy(fault);
    const bad = email ? r.signers.filter((s) => !/^\S+@\S+\.\S+$/.test(s.email)) : [];
    if (bad.length === r.signers.length && email) return setWhy("Nobody here has an email address. Add one, or have them sign on this screen.");
    if (email && !book.company.contactEmail) return setWhy("Give the company a reply address first, under Setup. Questions from signers go there.");
    setBusy(true);
    const s = seal(book, r);
    gone.current = true;
    c.change((b) => swap(b, s), `${s.no} ${s.title}`, email ? "Sent it for signing" : "Opened it for signing");
    if (email) {
      const no = await mail(c, get, s, s.signers.filter((x) => !bad.includes(x)).map((x) => x.id), note);
      if (no) c.say(no);
    }
    setBusy(false);
  };
  return (
    <section>
      <button type="button" className="lrback" onClick={() => show("")}>
        ‹ Resolutions and filings
      </button>
      <div className="lrhead">
        <h1>{r.title}</h1>
        <div className="lracts">
          <span className="lrdim">{r.no}</span>
          <Status r={r} />
        </div>
      </div>
      {r.said && <blockquote>{r.said}</blockquote>}
      {alt.length > 0 && (
        <div className="lrchips">
          <span className="lrdim">Meant something else?</span>
          {alt.map((k) => (
            <button key={k.id} type="button" onClick={() => items([{ kind: k.id, fields: fieldsFrom(k, r.said, on, known) }])}>
              {k.title}
            </button>
          ))}
        </div>
      )}
      <div className="lrtwo lrdraft">
        <div>
          {r.items.map((d, i) => {
            const k = paper ? paperOf(d.kind) : kindOf(d.kind);
            const care = paper ? undefined : kindOf(d.kind).care;
            return (
              <div key={i} className="panel lrcard">
                <div className="lrhead small">
                  <h2>{k.title}</h2>
                  {r.items.length > 1 && (
                    <button type="button" onClick={() => items(r.items.filter((_, n) => n !== i))}>
                      Take out
                    </button>
                  )}
                </div>
                <div className="lrgrid">
                  {k.asks.map((a) => (
                    <Ask key={`${d.kind}${a.id}`} a={a} value={d.fields[a.id] ?? ""} set={(v) => field(i, a.id, v)} />
                  ))}
                </div>
                {care && <p className="lrnote">{care}</p>}
              </div>
            );
          })}
          {!paper && (
            <div className="lracts">
              <button type="button" onClick={() => setMore(true)}>
                Add another decision
              </button>
            </div>
          )}
          <div className="panel lrcard">
            <h2>Who signs</h2>
            {!paper && (
              <div className="lrgrid">
                <Text label="Takes effect" type="date" value={r.date} set={(date) => setR({ ...r, date })} />
                <Pick
                  label="Decided by"
                  value={r.by}
                  set={(by) => setR(signers({ ...r, by }))}
                  options={members ? [["holders", w.board.replace(/^t/, "T")]] : [["board", w.board.replace(/^t/, "T")], ["holders", `The ${w.holders}`], ["both", "Both of them"]]}
                />
                <Pick label="How" value={r.how} set={(how) => setR(signers({ ...r, how }))} options={[["consent", "Signed, without a meeting"], ["meeting", "Decided at a meeting"]]} />
                {r.how === "consent" && r.by !== "board" && <Num label="Percent of the votes needed" value={r.need} set={(need) => setR({ ...r, need: Math.max(1, Math.min(100, need)) })} hint={r.need === 50 ? "50 means more than half" : undefined} />}
              </div>
            )}
            {!paper && r.how === "consent" && r.by !== "holders" && <p className="lrdim">Every {w.director} has to sign when there is no meeting.</p>}
            {!paper && r.how === "consent" && r.by !== "board" && <p className="lrdim">{rule.why}</p>}
            {!paper && r.how === "meeting" && <p className="lrdim">The secretary signs to certify what the meeting decided. The meeting date is the day it takes effect.</p>}
            <Signers r={r} set={(l) => setR({ ...r, signers: l })} />
            {t.directors === 0 && r.by !== "holders" && !paper && r.how === "consent" && <Why>No {w.directors} are on record. Go back and add them under Board and officers, or add them here.</Why>}
            <div className="lracts">
              <button type="button" onClick={() => setR({ ...r, signers: [...r.signers, newSigner({ as: paper || r.how === "meeting" ? "officer" : r.by === "holders" ? "holder" : "director", title: paper || r.how === "meeting" ? "" : r.by === "holders" ? w.holder : w.director })] })}>
                Add a person
              </button>
              <button type="button" onClick={() => setR(signers(r))}>
                Start again from the record
              </button>
            </div>
            {c.live && (
              <Field label="A note in the email (if any)" wide>
                <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
            )}
            <Why>{why}</Why>
            {left.length > 0 && <p className="lrdim">{left.length === 1 ? "One blank is" : `${left.length} blanks are`} still to fill in, marked in the document.</p>}
            <footer>
              {c.live && (
                <button type="button" className="primary" disabled={busy} onClick={() => void send(true)}>
                  {busy ? "Sending…" : "Email it for signing"}
                </button>
              )}
              <button type="button" className={c.live ? "" : "primary"} disabled={busy} onClick={() => void send(false)}>
                Sign it on this screen
              </button>
            </footer>
            {!c.live && <p className="lrdim">Signing links are emailed once the company is saved in your account. Here, people sign on this screen or on paper.</p>}
          </div>
        </div>
        <div className="lrpreview">
          <div className="lracts">
            {!hand ? (
              <button
                type="button"
                onClick={() => {
                  setHand(true);
                  setR({ ...r, text });
                }}
              >
                Edit the wording
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setHand(false);
                  setR({ ...r, text: "" });
                }}
              >
                Go back to the form's wording
              </button>
            )}
            <Copies c={c} r={r} />
          </div>
          {hand ? <textarea className="lredit" aria-label="Wording" rows={32} value={r.text} onChange={(e) => setR({ ...r, text: e.target.value })} /> : <PaperView text={text} />}
        </div>
      </div>
      {more && (
        <Dialog title="Add another decision" wide onClose={() => setMore(false)}>
          {GROUPS.map((g) => (
            <div key={g}>
              <h3>{g}</h3>
              <div className="lrchips">
                {KINDS.filter((k) => k.group === g).map((k) => (
                  <button
                    key={k.id}
                    type="button"
                    onClick={() => {
                      items([...r.items, { kind: k.id, fields: fieldsFrom(k, "", on) }]);
                      setMore(false);
                    }}
                  >
                    {k.title}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </Dialog>
      )}
    </section>
  );
}
function Signers({ r, set }: { r: Resolution; set: (l: Signer[]) => void }) {
  const put = (id: string, x: Partial<Signer>) => set(r.signers.map((s) => (s.id === id ? { ...s, ...x } : s)));
  return (
    <div className="lrsigners">
      {r.signers.map((s) => (
        <div key={s.id}>
          <input aria-label="Name" placeholder="Name" value={s.name} onChange={(e) => put(s.id, { name: e.target.value })} />
          <input aria-label={`Title of ${s.name || "signer"}`} placeholder="Title" value={s.title} onChange={(e) => put(s.id, { title: e.target.value })} />
          <input aria-label={`Email of ${s.name || "signer"}`} type="email" placeholder="Email" value={s.email} onChange={(e) => put(s.id, { email: e.target.value })} />
          <button type="button" aria-label={`Take out ${s.name || "signer"}`} onClick={() => set(r.signers.filter((x) => x.id !== s.id))}>
            ×
          </button>
          {s.as === "holder" && s.votes > 0 && <small className="lrdim">{N(s.votes)} votes</small>}
        </div>
      ))}
      {!r.signers.length && <Empty>Nobody yet.</Empty>}
    </div>
  );
}
function Copies({ c, r }: { c: Ctx; r: Resolution }) {
  const name = `${r.no}-${slug(r.title).slice(0, 60)}`;
  return (
    <>
      <button type="button" onClick={() => download(`${name}.pdf`, resolutionPdf(c.book, r), "application/pdf")}>
        PDF
      </button>
      <button type="button" onClick={() => download(`${name}.docx`, resolutionDocx(c.book, r), DOCX)}>
        Word
      </button>
    </>
  );
}
/** Emails links to some of the signers, and marks who was sent one. Says what went wrong, or null. */
async function mail(c: Ctx, get: Props["get"], r: Resolution, ids: string[], note: string): Promise<string | null> {
  if (!c.session) return "Sign in to send it by email.";
  if (!(await c.flush())) return "It was not emailed: the company has to be saved first. Try again from the resolution.";
  const all = r.signers.filter((s) => ids.includes(s.id) && !s.signed);
  const no: string[] = [];
  let why = "";
  for (let i = 0; i < all.length && !why; i += BATCH) {
    const some = all.slice(i, i + BATCH);
    try {
      const out = await askToSign(c.session, c.sid(), { paper: r.id, title: r.title, text: r.text, seal: r.hash, replyTo: get().company.contactEmail, note, signers: some.map((s) => ({ id: s.id, name: s.name, email: s.email.trim(), role: s.title })) });
      const sent = new Set(out.filter((x) => x.sent).map((x) => x.id));
      no.push(...some.filter((s) => !sent.has(s.id)).map((s) => s.name));
      const at = new Date().toISOString();
      c.change((b) => { const x = b.resolutions?.find((q) => q.id === r.id); return x ? swap(b, { ...x, signers: x.signers.map((s) => (sent.has(s.id) ? { ...s, sent: at, declined: undefined } : s)) }) : b; });
    } catch (e) {
      why = e instanceof Error ? e.message : "The email did not go.";
    }
  }
  return why || (no.length ? `The email did not go to ${no.join(", ")}. Check the address, then send it again.` : null);
}

// ---------- out for signing, and signed ----------

function Sent({ c, get, r, show, start }: Props & { r: Resolution; show: Open; start: (r: Resolution) => void }) {
  const { book, on, by } = c;
  const [here, setHere] = useState<Signer | null>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const [why, setWhy] = useState("");
  const t = tally(book, r);
  const done = r.signers.filter((s) => s.signed).length;
  const doc = book.docs?.find((d) => d.id === r.docId);
  // Signatures can still come in after it passed; the filed copy is then a version behind.
  const late = doc ? r.signers.filter((s) => s.signed && s.signed.at > doc.versions[0]!.at) : [];
  const refile = async () => {
    const v = await c.files.put(new File([resolutionPdf(get(), r) as BlobPart], `${r.no}-${slug(r.title).slice(0, 60)}.pdf`, { type: "application/pdf" }));
    c.change((b) => ({ ...b, docs: b.docs!.map((d) => (d.id === r.docId ? { ...d, versions: [v, ...d.versions] } : d)) }), `${r.no} ${r.title}`, "Filed a new copy with the later signatures");
  };
  const parent = book.resolutions?.find((x) => x.id === r.parent);
  const kids = (book.resolutions ?? []).filter((x) => x.parent === r.id);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setWhy("");
    try {
      await f();
    } catch (e) {
      setWhy(e instanceof Error ? e.message : "That did not work. Try again.");
    }
    setBusy(false);
  };
  const signed = (s: Signer, v: NonNullable<Signer["signed"]>, what: string) => c.change((b) => { const x = b.resolutions!.find((q) => q.id === r.id)!; return swap(b, settle(b, sign(x, s.id, v), on)); }, `${r.no} ${r.title}`, `${s.name}: ${what}`);
  /** Called back: links stop first, so nobody signs what is no longer asked. */
  const recall = (then: "draft" | "cancelled") =>
    run(async () => {
      if (c.live && c.session && r.signers.some((s) => s.sent)) await callBack(c.session, c.sid(), r.id);
      if (then === "cancelled") return c.change((b) => swap(b, { ...b.resolutions!.find((x) => x.id === r.id)!, status: "cancelled" }), `${r.no} ${r.title}`, "Called it off");
      const n = reopen(r);
      c.change((b) => ({ ...b, resolutions: b.resolutions!.map((x) => (x.id === r.id ? n : x)) }), `${r.no} ${r.title}`, "Called it back to change it: signatures start again");
      show(n.id);
    });
  return (
    <section>
      <button type="button" className="lrback" onClick={() => show("")}>
        ‹ Resolutions and filings
      </button>
      <div className="lrhead">
        <h1>{r.title}</h1>
        <div className="lracts">
          <span className="lrdim">{r.no}</span>
          <Status r={r} />
          {doc && (
            <button type="button" className="primary" onClick={() => void c.files.open(doc.versions[0]!.id, doc.versions[0]!.file)}>
              Open the signed copy
            </button>
          )}
          <Copies c={c} r={r} />
        </div>
      </div>
      {parent && (
        <p className="lrdim">
          Follows{" "}
          <button type="button" className="lrlink" onClick={() => show(parent.id)}>
            {parent.no} {parent.title}
          </button>
        </p>
      )}
      <Why>{why}</Why>
      <div className="lrtwo lrdraft">
        <div>
          {r.todos.length > 0 && (
            <div className="panel lrcard">
              <h2>What to do next</h2>
              <Steps c={c} get={get} r={r} start={start} show={show} />
            </div>
          )}
          <div className="panel lrcard">
            <h2>
              Signatures: {done} of {r.signers.length}
            </h2>
            {r.status === "signing" && t.left && <p className="lrdim">Still needed: {t.left}.</p>}
            {r.status === "adopted" && <p className="lrok">Complete on {r.adopted}.{doc ? ` Filed under ${doc.folder}.` : " Filing the signed copy…"}</p>}
            {late.length > 0 && (
              <div className="lracts">
                <span className="lrdim">{late.map((s) => s.name).join(", ")} signed after it was filed.</span>
                <button type="button" disabled={busy} onClick={() => void run(refile)}>
                  File a new copy
                </button>
              </div>
            )}
            {r.signers.map((s) => (
              <div key={s.id} className="lrrow lrsigner">
                <div>
                  <b>{s.name}</b>
                  <small>
                    {s.title}
                    {s.as === "holder" && s.votes > 0 && `, ${N(s.votes)} votes`}
                  </small>
                  {s.signed ? (
                    <small>
                      Signed {stamp(s.signed.at)}, {HOW[s.signed.how]}
                    </small>
                  ) : s.declined ? (
                    <small className="lrbad">
                      Declined {stamp(s.declined.at)}
                      {s.declined.why && `: ${s.declined.why}`}
                    </small>
                  ) : (
                    <small>{s.opened ? `Opened ${stamp(s.opened)}` : s.sent ? `Emailed to ${s.email} ${stamp(s.sent)}` : "Not emailed"}</small>
                  )}
                </div>
                {s.signed ? s.signed.mark.length ? <Drawn mark={s.signed.mark} /> : <Tag kind="good">Signed</Tag> : null}
                {!s.signed && (r.status === "signing" || r.status === "adopted") && (
                  <div className="lracts">
                    {c.live && s.email && (
                      <button type="button" disabled={busy} onClick={() => void run(async () => { const no = await mail(c, get, r, [s.id], ""); c.say(no ?? `A signing link went to ${s.name}.`); })}>
                        {s.sent ? "Email again" : "Email a link"}
                      </button>
                    )}
                    <button type="button" onClick={() => setHere(s)}>
                      Sign here
                    </button>
                    <FileButton
                      disabled={busy}
                      onFiles={([f]) =>
                        void run(async () => {
                          if (f!.size > FILE_MAX) throw new Error("That file is over 100 MB.");
                          const v = await c.files.put(f!);
                          c.change((b) => ({ ...b, docs: [...(b.docs ?? []), newDoc(`${r.no} signed page, ${s.name}`, r.sort === "paper" ? filingFolders().at(-1)! : FILED + kindOf(r.items[0]!.kind).group, v)] }));
                          signed(s, { at: new Date().toISOString(), how: "paper", name: s.name, mark: [], by, fileId: v.id }, "stored the page they signed on paper");
                        })
                      }
                    >
                      Signed on paper
                    </FileButton>
                  </div>
                )}
              </div>
            ))}
            {r.status === "signing" && (
              <footer>
                <button type="button" disabled={busy} onClick={() => void recall("draft")}>
                  Change the wording
                </button>
                {sure ? (
                  <button type="button" className="danger" disabled={busy} onClick={() => void recall("cancelled")}>
                    Yes, call it off
                  </button>
                ) : (
                  <button type="button" onClick={() => setSure(true)}>
                    Call it off
                  </button>
                )}
              </footer>
            )}
            {r.status === "signing" && done > 0 && <p className="lrdim">Changing the wording drops the signatures given so far, because they were for the old words.</p>}
          </div>
          {kids.length > 0 && (
            <div className="panel lrcard">
              <h2>Papers that go with it</h2>
              {kids.map((k) => (
                <RowOf key={k.id} c={c} r={k} show={show} />
              ))}
            </div>
          )}
        </div>
        <PaperView text={wordingOf(book, r)}>
          <p className="lrseal">
            Seal of this wording (SHA-256)
            <br />
            <span className="lrmono">{r.hash}</span>
          </p>
        </PaperView>
      </div>
      {here && (
        <Dialog title={`Signature of ${here.name}`} onClose={() => setHere(null)}>
          <p>
            {here.name} signs here in person. The record will say it was signed on this screen, with {by === "You" ? "you" : by} present.
          </p>
          <SignBox
            name={here.name}
            busy={false}
            why=""
            onSign={(v) => {
              signed(here, { at: new Date().toISOString(), how: "person", ...v, by }, "signed in person");
              setHere(null);
            }}
          />
        </Dialog>
      )}
    </section>
  );
}

function Steps({ c, get, r, start, show }: Props & { r: Resolution; start: (r: Resolution) => void; show: Open }) {
  const { on, by } = c;
  const tick = (id: string, yes: boolean) =>
    c.change((b) => { const x = b.resolutions!.find((q) => q.id === r.id)!; return swap(b, { ...x, todos: x.todos.map((t) => (t.id === id ? { ...t, done: yes ? { by, at: new Date().toISOString() } : null } : t)) }); }, `${r.no} ${r.title}`, `${yes ? "Done" : "Not done after all"}: ${r.todos.find((t) => t.id === id)!.title}`);
  return (
    <ul className="lrchecks">
      {r.todos.map((t) => {
        const made = c.book.resolutions?.find((x) => x.parent === r.id && x.items[0]?.kind === t.paper && x.status !== "cancelled");
        return (
          <li key={t.id} className={t.done ? "done" : ""}>
            <Tick
              on={!!t.done}
              set={(v) => tick(t.id, v)}
              label={
                <>
                  <b>{t.title}</b>
                  <small className={t.done ? "lrok" : ""}>{t.done ? `${t.done.by}, ${t.done.at.slice(0, 10)}` : t.hint}</small>
                </>
              }
            />
            {!t.done && (
              <div className="lracts">
                {t.due && <Due due={t.due} on={on} />}
                {t.id === "record" && (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      const { book, did } = enact(get(), r);
                      if (did.length) c.change(() => book, `${r.no} ${r.title}`, did.join("; "));
                      tick(t.id, true);
                      c.say(did.length ? `${did.join(". ")}.` : "The record already says so.");
                    }}
                  >
                    Update it now
                  </button>
                )}
                {t.paper && (
                  <button type="button" onClick={() => (made ? show(made.id) : start(draftPaper(get(), t.paper, { parent: r.id, on, by })))}>
                    {made ? "Open the paper" : "Write the paper"}
                  </button>
                )}
                {GO[t.id] && (
                  <button type="button" onClick={() => c.go(GO[t.id]![0])}>
                    {GO[t.id]![1]}
                  </button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
function Todo({ c, get, start, show }: Props & { start: (r: Resolution) => void; show: Open }) {
  const ids = [...new Set(openTodos(c.book).map(({ r }) => r.id))];
  if (!ids.length) return <Empty>Nothing left to do. When a resolution is signed, what follows from it is listed here with its dates.</Empty>;
  return (
    <>
      {ids.map((id) => {
        const r = c.book.resolutions!.find((x) => x.id === id)!;
        return (
          <div key={id} className="panel lrcard">
            <div className="lrhead small">
              <h2>{r.title}</h2>
              <button type="button" onClick={() => show(id)}>
                Open {r.no}
              </button>
            </div>
            <Steps c={c} get={get} r={r} start={start} show={show} />
          </div>
        );
      })}
    </>
  );
}

// ---------- the filed records ----------

function Records({ c, show }: { c: Ctx; show: Open }) {
  const { book, on } = c;
  const [sort, setSort] = useState<"type" | "date">("type");
  const [q, setQ] = useState("");
  const [old, setOld] = useState<{ f: File; name: string; folder: string; date: string } | null>(null);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const w = q.trim().toLowerCase();
  const list = (book.docs ?? []).filter((d) => isFiling(d) && (!w || `${d.name} ${d.note} ${d.folder}`.toLowerCase().includes(w))).sort((a, b) => b.date.localeCompare(a.date) || b.name.localeCompare(a.name));
  const key = (d: (typeof list)[number]) => (sort === "type" ? d.folder.slice(FILED.length) : d.date.slice(0, 4));
  const [got, setGot] = useState<number | null>(null);
  const all = async () => {
    if (!mayExport()) return;
    if (bytesOf(list) > ZIP_MAX) return c.say("These add up to more than 500 MB, too much for one download. Search for a year or a type, then download those.");
    setGot(0);
    try {
      const { data, missing } = await filedZip(book, list, on, c.files.get, setGot);
      if (data) download(`${slug(book.company.name)}-filed-records-${on}.zip`, data, "application/zip");
      if (missing.length) c.say(`${data ? "Downloaded, but without" : "Nothing was downloaded. These could not be fetched:"} ${missing.slice(0, 3).map((d) => d.name).join("; ")}${missing.length > 3 ? ` and ${missing.length - 3} more` : ""}`);
    } catch {
      c.say("The download could not be put together. Try fewer records at once.");
    }
    setGot(null);
  };
  const heads = [...new Set(list.map(key))].sort((a, b) => (sort === "date" ? b.localeCompare(a) : filingFolders().indexOf(FILED + a) - filingFolders().indexOf(FILED + b)));
  return (
    <>
      <div className="lrtools">
        <Pick label="Sort by" value={sort} set={setSort} options={[["type", "Type, newest first"], ["date", "Date"]]} />
        <input type="search" className="lrfind" placeholder="Name, person or type" aria-label="Find a filed record" value={q} onChange={(e) => setQ(e.target.value)} />
        <FileButton onFiles={([f]) => setOld({ f: f!, name: f!.name.replace(/\.[^.]+$/, ""), folder: filingFolders()[0]!, date: on })}>Add an older record</FileButton>
      </div>
      {list.length > 0 && (
        <div className="lracts">
          <button type="button" title="Date, number, type, who signed and file name, in Excel" onClick={() => download(`${slug(book.company.name)}-filed-records-${on}.xlsx`, filedXlsx(book, list, on), XLSX_MIME)}>
            Download the list
          </button>
          <button type="button" title="Every PDF and other file, in a folder for each type, with the list inside" disabled={got !== null} onClick={() => void all()}>
            {got === null ? "Download all the PDFs" : `Fetching ${got} of ${list.length}…`}
          </button>
          {w && <span className="lrdim">Only the {list.length} found by your search.</span>}
        </div>
      )}
      {!list.length && <Empty>{w ? "Nothing matches." : "Nothing filed yet. A resolution files itself here once everyone has signed, and you can add older ones."}</Empty>}
      {heads.map((h) => (
        <div key={h} className="panel lrcard">
          <h2>{h}</h2>
          <div className="lrscroll">
            <table className="grid lrfiled">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Record</th>
                  <th>{sort === "type" ? "Signed by" : "Type"}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.filter((d) => key(d) === h).map((d) => {
                  const r = book.resolutions?.find((x) => x.docId === d.id);
                  return (
                    <tr key={d.id}>
                      <td>{d.date}</td>
                      <td>
                        {r ? (
                          <button type="button" className="lrlink" onClick={() => show(r.id)}>
                            {d.name}
                          </button>
                        ) : (
                          d.name
                        )}
                      </td>
                      <td className="long">{sort === "type" ? d.note : d.folder.slice(FILED.length)}</td>
                      <td>
                        <button type="button" onClick={() => void c.files.open(d.versions[0]!.id, d.versions[0]!.file)}>
                          Open
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      {list.length > 0 && <p className="lrdim">These are also under Documents, in one folder a type, where they can be shared with holders or put in a data room.</p>}
      {old && (
        <Dialog title="Add an older record" onClose={() => setOld(null)}>
          <div className="lrgrid">
            <Text label="Name" wide value={old.name} set={(name) => setOld({ ...old, name })} />
            <Pick label="Type" value={old.folder} set={(folder) => setOld({ ...old, folder })} options={filingFolders().map((f) => [f, f.slice(FILED.length)] as const)} />
            <Text label="Date" type="date" value={old.date} set={(date) => setOld({ ...old, date })} />
          </div>
          <Why>{why}</Why>
          <footer>
            <button
              type="button"
              className="primary"
              disabled={busy || !old.name.trim() || !old.date}
              onClick={() => {
                if (old.f.size > FILE_MAX) return setWhy("That file is over 100 MB.");
                setBusy(true);
                c.files.put(old.f).then(
                  (v) => {
                    c.change((b) => ({ ...b, docs: [...(b.docs ?? []), newDoc(old.name.trim(), old.folder, v, { date: old.date })] }), old.name.trim(), `Filed under ${old.folder}`);
                    setOld(null);
                    setBusy(false);
                    setWhy("");
                  },
                  (e: Error) => {
                    setWhy(e.message);
                    setBusy(false);
                  },
                );
              }}
            >
              {busy ? "Storing…" : "File it"}
            </button>
          </footer>
        </Dialog>
      )}
    </>
  );
}

// ---------- every year, templates, and who runs the company ----------

function Year({ c, start }: { c: Ctx; start: (r: Resolution) => void }) {
  const { book, on, by } = c;
  const [year, setYear] = useState(Number(on.slice(0, 4)) + (on.slice(5, 7) === "12" ? 1 : 0));
  const list = yearly(book, year);
  return (
    <div className="panel lrcard">
      <div className="lrhead small">
        <h2>What every year asks for</h2>
        <Pick label="Year" value={String(year)} set={(y) => setYear(Number(y))} options={[-1, 0, 1].map((n) => String(Number(on.slice(0, 4)) + n)).map((y) => [y, y] as const)} />
      </div>
      <p className="lrdim">Dates are for a calendar tax year. When one falls on a weekend or a holiday, the next business day usually counts. Check each with the agency.</p>
      <ul className="lrchecks">
        {list.map((y) => {
          const k = `${year}:${y.id}`;
          const done = book.yearly?.[k];
          return (
            <li key={k} className={done ? "done" : ""}>
              <Tick
                on={!!done}
                set={(v) =>
                  c.change(
                    (b) => {
                      const { [k]: _, ...rest } = b.yearly ?? {};
                      return { ...b, yearly: v ? { ...rest, [k]: { by, at: new Date().toISOString() } } : rest };
                    },
                    `Yearly list ${year}`,
                    `${v ? "Done" : "Not done after all"}: ${y.title}`,
                  )
                }
                label={
                  <>
                    <b>{y.title}</b>
                    <small className={done ? "lrok" : ""}>{done ? `${done.by}, ${done.at.slice(0, 10)}` : y.hint}</small>
                  </>
                }
              />
              {!done && (
                <div className="lracts">
                  {y.due && <Due due={y.due} on={on} />}
                  {y.kind && (
                    <button type="button" onClick={() => start(draft(book, [{ kind: y.kind!, fields: { ...fieldsFrom(kindOf(y.kind!), "", on), ...(y.kind === "annualreport" ? { year: String(year) } : {}) } }], { on, by }))}>
                      Write the resolution
                    </button>
                  )}
                  {y.paper && (
                    <button type="button" onClick={() => start(draftPaper(book, y.paper!, { on, by }))}>
                      Write the paper
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
function Papers({ c, start }: { c: Ctx; start: (r: Resolution) => void }) {
  return (
    <>
      <p className="lrdim">{PAPERS.length} papers that go with resolutions, filled in from the company's record. Drafts of government filings name the official form where there is one: copy the facts onto it.</p>
      {[...new Set(PAPERS.map((p) => p.group))].map((g) => (
        <section key={g} className="lrkinds">
          <h3>{g}</h3>
          <div className="lrcards">
            {PAPERS.filter((p) => p.group === g).map((p) => (
              <button key={p.id} type="button" className="lritem" onClick={() => start(draftPaper(c.book, p.id, { on: c.on, by: c.by }))}>
                <b>{p.title}</b>
                <span>{p.what}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
function Seats({ c }: { c: Ctx }) {
  const { book, on } = c;
  const w = wordsFor(book, on);
  const role: Role = w.entity === "corporation" ? "director" : w.entity === "llc" ? "manager" : "partner";
  const name = Object.fromEntries(ROLES) as Record<Role, string>;
  const blank = (r: Role): Officer => ({ id: newId("o"), name: "", email: "", role: r, title: r === "officer" ? "" : r === "partner" ? "General Partner" : r === "manager" ? "Manager" : "Director", from: on, until: "" });
  const [d, setD] = useState<Officer | null>(null);
  const all = [...(book.officers ?? [])].sort((a, b) => ROLES.findIndex((x) => x[0] === a.role) - ROLES.findIndex((x) => x[0] === b.role) || a.from.localeCompare(b.from));
  const now = all.filter((o) => serving(o, on) || o.from > on);
  const past = all.filter((o) => !now.includes(o));
  const table = (l: Officer[]) => (
    <div className="lrscroll">
      <table className="grid">
        <thead>
          <tr>
            <th>Name</th>
            <th>Office</th>
            <th>Email</th>
            <th>From</th>
            <th>Until</th>
          </tr>
        </thead>
        <tbody>
          {l.map((o) => (
            <tr key={o.id}>
              <td>
                <button type="button" className="lrlink" onClick={() => setD(o)}>
                  {o.name}
                </button>
              </td>
              <td>{o.title || name[o.role]}</td>
              <td>{o.email || "None"}</td>
              <td>{o.from}</td>
              <td>{o.until || (o.from > on ? "Not yet in office" : "In office")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <div className="panel lrcard">
      <div className="lrhead small">
        <h2>Who runs the company</h2>
        <div className="lracts">
          <button type="button" className="primary" onClick={() => setD(blank(role))}>
            Add a {role === "partner" ? "general partner" : role}
          </button>
          <button type="button" onClick={() => setD(blank("officer"))}>
            Add an officer
          </button>
        </div>
      </div>
      {w.entity === "llc" && <p className="lrdim">{memberRun(book, on) ? "With no managers here, resolutions go to the members to sign." : "Resolutions go to the managers to sign."}</p>}
      {now.length ? table(now) : <Empty>Nobody yet.</Empty>}
      {past.length > 0 && (
        <details>
          <summary>Past ({past.length})</summary>
          {table(past)}
        </details>
      )}
      {d && (
        <Dialog title={d.name || "Add a person"} onClose={() => setD(null)}>
          <div className="lrgrid">
            <Text label="Name" wide value={d.name} set={(v) => setD({ ...d, name: v })} />
            <Pick label="Serves as" value={d.role} set={(v) => setD({ ...d, role: v, title: v === "officer" ? "" : blank(v).title })} options={ROLES} />
            <Text label="Title" value={d.title} set={(title) => setD({ ...d, title })} placeholder="Chief Financial Officer" />
            <Text label="Email" type="email" value={d.email} set={(email) => setD({ ...d, email })} hint="Signing links go here" />
            <Text label="From" type="date" value={d.from} set={(from) => setD({ ...d, from })} />
            <Text label="Until" type="date" value={d.until} set={(until) => setD({ ...d, until })} hint="Empty while in office" />
          </div>
          <p className="lrdim">Someone with two offices goes in twice, once for each.</p>
          <footer>
            <button
              type="button"
              className="primary"
              disabled={!d.name.trim() || !d.title.trim()}
              onClick={() => {
                const o = { ...d, name: d.name.trim(), title: d.title.trim(), email: d.email.trim() };
                c.change((b) => ({ ...b, officers: b.officers?.some((x) => x.id === o.id) ? b.officers.map((x) => (x.id === o.id ? o : x)) : [...(b.officers ?? []), o] }), "Board and officers", `Saved ${o.name}, ${o.title}`);
                setD(null);
              }}
            >
              Save
            </button>
            {book.officers?.some((x) => x.id === d.id) && (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  c.change((b) => ({ ...b, officers: b.officers!.filter((x) => x.id !== d.id) }), "Board and officers", `Took out ${d.name}, entered by mistake`);
                  setD(null);
                }}
              >
                Entered by mistake
              </button>
            )}
          </footer>
        </Dialog>
      )}
    </div>
  );
}
