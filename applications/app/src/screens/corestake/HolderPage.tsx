// What a shareholder, an interest owner or a data room guest sees: sign in with an email and a code, then a small
// dashboard of everything shared with that address. A link in an email still opens one page with no sign-in. Corestake
// shows the company the same pages as a preview.

import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { INQUIRY_DAYS } from "../../corestake/compliance.ts";
import { longDate } from "../../corestake/dates.ts";
import { fileSize } from "../../corestake/library.ts";
import type { Choice } from "../../corestake/model.ts";
import { type Everything, holderCall, holderUpload, type HolderView, type RoomView, SENT_MAX } from "../../corestake/server.ts";
import { formFault, serviceOf } from "../../corestake/services.ts";
import { printPage } from "../../exportgate.ts";
import { ApiError } from "../../live/api.ts";
import { Disclaimer, PrintDisclaimer } from "../Disclaimer.tsx";
import { KindPick, ServiceFields } from "./Desk.tsx";
import { CorestakeMark } from "./Mark.tsx";
import { Lines } from "./People.tsx";
import { decimal } from "./Interests.tsx";
import { Empty, FileButton, KEYSTONE, N, pct, PRODUCT, Tag, Text, usd, Why } from "./ui.tsx";

const TOKEN = /^#?([0-9a-f]{64})$/;
const KEPT = "aisopach-corestake/holder";
/** Is this address a holder's page? Checked before sign-in, because holders have no AIsopach account. */
export const isHolderPath = (l: Pick<Location, "pathname">) => l.pathname.replace(/\/$/, "") === "/holder";
type Act = (a: Record<string, unknown>) => Promise<{ url?: string }>;

export function HolderSite() {
  const link = TOKEN.exec(location.hash)?.[1] ?? "";
  const [token, setToken] = useState(() => (link ? "" : (localStorage.getItem(KEPT) ?? "")));
  const [one, setOne] = useState<HolderView | null>(null);
  const [all, setAll] = useState<Everything | null>(null);
  const [open, setOpen] = useState("");
  const [why, setWhy] = useState("");
  useEffect(() => {
    document.title = "Your holdings";
    // The link is a key, so it should not travel on in a referrer or a search engine's index.
    for (const [name, content] of [["referrer", "no-referrer"], ["robots", "noindex"]] as const) {
      const m = document.createElement("meta");
      m.name = name;
      m.content = content;
      document.head.append(m);
    }
    if (link) holderCall(link, { do: "view" }).then(setOne, (e: Error) => setWhy(e.message));
  }, [link]);
  const load = useCallback(async () => {
    if (!token) return;
    try {
      setAll(await holderCall<Everything>(token, { do: "view" }));
    } catch (e) {
      // Out of reach is not signed out: the login is kept for the next try.
      if (!(e instanceof ApiError && e.status === 0)) localStorage.removeItem(KEPT);
      setToken("");
      setWhy(e instanceof Error ? e.message : "Sign in again.");
    }
  }, [token]);
  useEffect(() => void load(), [load]);
  const leave = () => {
    void holderCall(token, { do: "signout" }).catch(() => {});
    localStorage.removeItem(KEPT);
    setAll(null);
    setOpen("");
    setToken("");
  };
  const keys = all ? [...all.pages, ...all.rooms].map((x) => x.key) : [];
  const count = keys.length;
  // With one thing to see there is nothing to choose.
  const at = count === 1 ? keys[0] : open;
  const page = all?.pages.find((p) => p.key === at);
  const room = all?.rooms.find((r) => r.key === at);
  let inside;
  if (link && one) inside = <HolderPage view={one} act={async (a) => { const r = await holderCall<HolderView & { url?: string }>(link, a); setOne(r); return r; }} upload={(f) => holderUpload(link, undefined, f)} />;
  else if (link) inside = <div className="panel lrwait">{why ? <><p role="alert">{why}</p><a href="/holder" onClick={() => setTimeout(() => location.reload())}>Sign in with your email instead</a></> : <p>Opening your page…</p>}</div>;
  else if (!token)
    inside = (
      <SignIn
        why={why}
        done={(t) => {
          localStorage.setItem(KEPT, t);
          setWhy("");
          setToken(t);
        }}
      />
    );
  else if (!all) inside = <div className="panel lrwait">Opening…</div>;
  else if (page)
    inside = (
      <HolderPage
        key={page.key}
        view={page}
        act={async (a) => {
          const r = await holderCall<HolderView & { url?: string }>(token, { ...a, page: page.key });
          setAll((x) => x && { ...x, pages: x.pages.map((p) => (p.key === page.key ? { ...r, key: p.key } : p)) });
          return r;
        }}
        upload={(f) => holderUpload(token, page.key, f)}
      />
    );
  else if (room)
    inside = (
      <RoomPage
        key={room.key}
        view={room}
        act={async (a) => {
          const r = await holderCall<RoomView & { url?: string }>(token, { ...a, room: room.key });
          setAll((x) => x && { ...x, rooms: x.rooms.map((q) => (q.key === room.key ? { ...r, key: q.key } : q)) });
          return r;
        }}
      />
    );
  else inside = <Dashboard all={all} open={setOpen} />;
  return (
    <div className="shell lrshell">
      <header className="top">
        <div className="brand">
          <CorestakeMark size={28} />
          <span className="word">
            <b>AI</b>sopach
          </span>
          <span className="product">{PRODUCT}</span>
        </div>
        <nav className="crumbs" aria-label="Where you are">
          {(page || room) && count > 1 ? (
            <>
              <button type="button" className="link" onClick={() => setOpen("")}>
                Everything of mine
              </button>
              <span className="sep" aria-hidden="true">
                ›
              </span>
              <b>{page?.page.company.name ?? room?.name}</b>
            </>
          ) : null}
        </nav>
        {all && (
          <div className="topright">
            <span className="lrsync">{all.email}</span>
            <button type="button" className="helpbtn" onClick={leave}>
              Sign out
            </button>
          </div>
        )}
      </header>
      <main id="content" className="page lr lrholder">
        {inside}
        <Disclaimer />
        <PrintDisclaimer />
      </main>
    </div>
  );
}

function SignIn({ why: first, done }: { why: string; done: (token: string) => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(0);
  const [why, setWhy] = useState(first);
  const [busy, setBusy] = useState(false);
  const go = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setWhy("");
    try {
      if (!sent) setSent((await holderCall<{ minutes: number }>("", { do: "code", email: email.trim() })).minutes);
      else done((await holderCall<{ token: string }>("", { do: "signin", email: email.trim(), code: code.trim() })).token);
    } catch (x) {
      setWhy(x instanceof Error ? x.message : "That did not work. Try again.");
    }
    setBusy(false);
  };
  return (
    <form className="panel lrwait" onSubmit={(e) => void go(e)}>
      <h2>Shareholder and data room sign-in</h2>
      {!sent ? (
        <>
          <p>Use the email address the company has for you. We send it a code. There is no password.</p>
          <label className="lrfield">
            <span>Your email</span>
            <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
        </>
      ) : (
        <>
          <p>If a company has shared anything with {email}, a six-digit code is on its way. It works for {sent} minutes.</p>
          <label className="lrfield">
            <span>Code</span>
            <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} autoFocus />
          </label>
        </>
      )}
      <Why>{why}</Why>
      <div className="lracts">
        <button type="submit" className="primary" disabled={busy}>
          {sent ? "Sign in" : "Send me a code"}
        </button>
        {sent > 0 && (
          <button type="button" onClick={() => (setSent(0), setCode(""), setWhy(""))}>
            Use another address, or a new code
          </button>
        )}
      </div>
    </form>
  );
}

/** Everything companies share with one address: what is held, what is waiting, and data rooms. */
function Dashboard({ all, open }: { all: Everything; open: (key: string) => void }) {
  return (
    <div className="lrhp">
      <h1>Everything of yours</h1>
      {!all.pages.length && !all.rooms.length && <Empty>Nothing is shared with {all.email} now. Ask the company to check the address it has for you.</Empty>}
      {all.pages.length > 0 && <h2>What you own</h2>}
      <div className="lrcards">
        {all.pages.map(({ key, page: p, votes, acks }) => {
          const todo = p.ballots.filter((b) => !votes[b.id] && !b.mine).length + p.messages.filter((m) => m.ack && !acks.includes(m.id)).length + (p.requests ?? []).filter((r) => r.needs.length && r.status === "Waiting for you").length;
          return (
            <button key={key} type="button" className="lritem" onClick={() => open(key)}>
              <b>{p.company.name}</b>
              <span>{p.name}</span>
              <span>{[p.percent > 0 && `${pct(p.percent)} of the company`, p.interests?.length && `${p.interests.length} oil and gas interest${p.interests.length === 1 ? "" : "s"}`].filter(Boolean).join(", ")}</span>
              {todo > 0 && <Tag kind="warn">{todo} waiting for you</Tag>}
            </button>
          );
        })}
      </div>
      {all.rooms.length > 0 && <h2>{KEYSTONE} data rooms</h2>}
      <div className="lrcards">
        {all.rooms.map((r) => (
          <button key={r.key} type="button" className="lritem" onClick={() => open(r.key)}>
            <b>{r.name}</b>
            <span>{r.company}</span>
            <span>{r.until ? `Open to you until ${longDate(r.until)}` : "Open to you"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** A link opens in its own tab, which has to be made on the press itself. */
async function show(act: Act, a: Record<string, unknown>) {
  const w = window.open("about:blank");
  if (w) w.opener = null;
  try {
    const { url } = await act(a);
    if (url && w) w.location.href = url;
    else if (url) location.assign(url);
    else w?.close();
  } catch (e) {
    w?.close();
    throw e;
  }
}

export function RoomPage({ view: r, act }: { view: RoomView; act?: Act }) {
  const [yes, setYes] = useState(false);
  const [q, setQ] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setWhy("");
    try {
      await f();
    } catch (e) {
      setWhy(e instanceof Error ? e.message : "That did not work. Try again.");
    }
    setBusy(false);
  };
  useEffect(() => {
    if (act && r.agreed) void act({ do: "enter" }).catch((e: Error) => setWhy(e.message));
    // Once, when the room opens.
  }, []);
  const docs = r.documents ?? [];
  if (!r.agreed)
    return (
      <div className="lrhp">
        <h1>{r.name}</h1>
        <div className="panel lrcard">
          <h2>Before you go in</h2>
          <p className="lrbody">{r.terms}</p>
          <label className="lrtick">
            <input type="checkbox" checked={yes} onChange={(e) => setYes(e.target.checked)} />
            <span>I have read this and agree to it, for myself and the company I act for.</span>
          </label>
          <Why>{why}</Why>
          <button type="button" className="primary" disabled={!yes || !act || busy} onClick={() => void run(() => act!({ do: "agree" }))}>
            Go in
          </button>
        </div>
      </div>
    );
  return (
    <div className="lrhp">
      <p className="lrdim">
        {r.company}
        {r.until && `. Open to you until ${longDate(r.until)}`}
      </p>
      <h1>{r.name}</h1>
      {r.welcome && <p className="lrbody">{r.welcome}</p>}
      <Why>{why}</Why>
      {!docs.length && <Empty>No documents yet.</Empty>}
      {[...new Set(docs.map((d) => d.folder))].sort((a, b) => a.localeCompare(b, "en", { numeric: true })).map((f) => (
        <section key={f} className="panel lrcard">
          <h2>{f}</h2>
          {docs.filter((d) => d.folder === f).map((d) => (
            <div key={d.id} className="lrrow">
              <b>{d.name}</b>
              <span>
                {d.date}, {fileSize(d.size)}
              </span>
              <button type="button" disabled={!act || busy} onClick={() => void run(() => show(act!, { do: "doc", document: d.id }))}>
                Open
              </button>
              {r.download && (
                <button type="button" disabled={!act || busy} onClick={() => void run(async () => { const { url } = await act!({ do: "doc", document: d.id, save: true }); if (url) location.assign(url); })}>
                  Download
                </button>
              )}
            </div>
          ))}
        </section>
      ))}
      <section className="panel lrcard">
        <h2>Questions</h2>
        {(r.questions ?? []).map((x) => (
          <div key={x.date + x.text}>
            <p className="lrbody">
              <time>{x.date}</time> {x.text}
              {x.mine && <Tag kind="soft">Yours</Tag>}
            </p>
            {x.answer ? <blockquote className="lrbody">{x.answer}</blockquote> : <p className="lrdim">Not answered yet.</p>}
          </div>
        ))}
        <label className="lrfield wide">
          <span>Ask the company</span>
          <textarea rows={3} maxLength={4000} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <button type="button" className="primary" disabled={!q.trim() || !act || busy} onClick={() => void run(async () => { await act!({ do: "ask", text: q.trim() }); setQ(""); })}>
          Ask
        </button>
      </section>
    </div>
  );
}

type Sent = { id: string; paper: string; name: string };
/** Papers waiting to go with a request. */
function Papers({ papers, files, set, upload, disabled }: { papers: { id: string; label: string; need?: boolean }[]; files: Sent[]; set: (f: (was: Sent[]) => Sent[]) => void; upload?: (f: File) => Promise<string>; disabled: boolean }) {
  const [busy, setBusy] = useState("");
  const [why, setWhy] = useState("");
  const take = async (fs: File[], paper: string) => {
    setWhy("");
    for (const f of fs) {
      if (f.size > SENT_MAX) {
        setWhy(`${f.name} is over 25 MB.`);
        continue;
      }
      setBusy(paper || "-");
      try {
        const id = await upload!(f);
        set((was) => [...was, { id, paper, name: f.name }]);
      } catch (e) {
        setWhy(e instanceof Error ? e.message : "That file did not go. Try again.");
      }
    }
    setBusy("");
  };
  return (
    <>
      {[...papers, { id: "", label: "Anything else" }].map((p) => (
        <div key={p.id} className="lrrow">
          <span>
            {p.label}
            {!("need" in p && p.need) && p.id ? " (if you have it)" : ""}
            {files.filter((f) => f.paper === p.id).map((f) => (
              <Tag key={f.id} kind="good">
                {f.name}
              </Tag>
            ))}
          </span>
          <FileButton many disabled={disabled || !upload || !!busy} onFiles={(f) => void take(f, p.id)}>
            {busy === (p.id || "-") ? "Sending…" : "Add"}
          </FileButton>
        </div>
      ))}
      <Why>{why}</Why>
    </>
  );
}

/** Ask for a transfer or a change, with the papers it takes. */
function Ask({ view, busy, send, upload }: { view: HolderView; busy: boolean; send: Send; upload?: (f: File) => Promise<string> }) {
  const p = view.page;
  const [kind, setKind] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Sent[]>([]);
  const [why, setWhy] = useState("");
  const s = serviceOf(kind);
  const positions = useMemo(() => p.lines.map((l) => ({ no: l.no, label: `${l.no}: ${N(l.qty)} ${l.what}` })), [p.lines]);
  const short = s.papers.filter((x) => x.need && !files.some((f) => f.paper === x.id));
  return (
    <section className="panel lrcard">
      <h2>Ask for a transfer or a change</h2>
      <KindPick kind={kind} set={(k) => (setKind(k), setFields({}), setFiles([]), setWhy(""))} />
      {kind && (
        <>
          <ServiceFields kind={kind} fields={fields} set={setFields} positions={positions} properties={(p.interests ?? []).map((i) => i.property)} />
          <Text label="Anything else we should know (optional)" wide value={fields.words ?? ""} set={(words) => setFields({ ...fields, words })} />
          <h3>Papers</h3>
          <p className="lrdim">A photo or a PDF, up to 25 MB each. Mail any original certificate to the company; ask first how to insure it.</p>
          <Papers papers={s.papers} files={files} set={setFiles} upload={upload} disabled={busy} />
          <Why>{why}</Why>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => {
              const no = formFault(s, fields, positions.length);
              if (no) return setWhy(no);
              setWhy("");
              void send({ do: "submit", service: kind, fields, files: files.map(({ id, paper }) => ({ id, paper })) }, "Sent. You can follow it below.").then((ok) => ok && (setKind(""), setFields({}), setFiles([])));
            }}
          >
            Send the request
          </button>
          {short.length > 0 && <p className="lrdim">You can send it now and add what is missing later: {short.map((x) => x.label).join("; ")}.</p>}
        </>
      )}
    </section>
  );
}
function Asked({ view, busy, send, upload }: { view: HolderView; busy: boolean; send: Send; upload?: (f: File) => Promise<string> }) {
  const list = view.page.requests ?? [];
  const fresh = (view.asked ?? []).filter((a) => !list.some((r) => r.id === a.id));
  const [text, setText] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, Sent[]>>({});
  if (!list.length && !fresh.length) return null;
  return (
    <section className="panel lrcard">
      <h2>Your requests</h2>
      {fresh.map((a) => (
        <p key={a.id}>
          <b>{serviceOf(a.service).title}</b> <Tag kind="soft">Sent</Tag> <span className="lrdim">{new Date(a.at * 1000).toISOString().slice(0, 10)}</span>
        </p>
      ))}
      {list.map((r) => (
        <details key={r.id} open={r.status === "Waiting for you"}>
          <summary>
            <b>{r.title}</b> <span className="lrdim">R-{r.no}, {r.date}</span> <Tag kind={r.status === "Done" ? "good" : r.status === "Waiting for you" ? "warn" : r.status === "Refused" ? "bad" : "soft"}>{r.status}</Tag>
          </summary>
          {r.outcome && <p className="lrbody">{r.outcome}</p>}
          {r.needs.length > 0 && <p>Still needed: {r.needs.join("; ")}.</p>}
          {r.words.map((w) => (
            <blockquote key={w.date + w.text} className="lrbody">
              <b>{w.us ? "You" : view.page.company.name}</b> <time>{w.date}</time>
              <br />
              {w.text}
            </blockquote>
          ))}
          {r.open && (
            <>
              <label className="lrfield wide">
                <span>Reply</span>
                <textarea rows={2} maxLength={4000} value={text[r.id] ?? ""} onChange={(e) => setText({ ...text, [r.id]: e.target.value })} disabled={busy} />
              </label>
              <Papers papers={[]} files={files[r.id] ?? []} set={(f) => setFiles((was) => ({ ...was, [r.id]: f(was[r.id] ?? []) }))} upload={upload} disabled={busy} />
              <button
                type="button"
                className="primary"
                disabled={busy || (!text[r.id]?.trim() && !files[r.id]?.length)}
                onClick={() => void send({ do: "reply", request: r.id, text: text[r.id]?.trim() ?? "", files: (files[r.id] ?? []).map(({ id, paper }) => ({ id, paper })) }, "Sent.").then((ok) => ok && (setText({ ...text, [r.id]: "" }), setFiles({ ...files, [r.id]: [] })))}
              >
                Send
              </button>
            </>
          )}
        </details>
      ))}
    </section>
  );
}
type Send = (a: Record<string, unknown>, ok: string) => Promise<boolean>;

export function HolderPage({ view, act, upload }: { view: HolderView; act?: Act; upload?: (f: File) => Promise<string> }) {
  const p = view.page;
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const send = async (a: Record<string, unknown>, ok: string) => {
    if (!act || busy) return false;
    setBusy(true);
    setWhy("");
    setDone("");
    try {
      await act(a);
      setDone(ok);
      return true;
    } catch (e) {
      setWhy(e instanceof Error ? e.message : "That did not work. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="lrhp">
      <header>
        <p className="lrdim">{p.company.name}</p>
        <h1>{p.name}</h1>
        <p className="lrdim">Your record as of {longDate(p.on)}</p>
      </header>
      {!act && <p className="lrdim">A preview. Buttons work only for the holder.</p>}
      <div aria-live="polite">{done && <p className="lrok">{done}</p>}</div>
      <Why>{why}</Why>
      {p.ballots.map((b) => (
        <Ballot key={b.id} b={b} mine={view.votes[b.id] ?? b.mine ?? null} busy={busy || !act} send={(choices) => send({ do: "vote", meeting: b.id, choices }, "Your vote is recorded.")} />
      ))}
      <section className="panel lrcard">
        <h2>What you hold</h2>
        <Lines rows={p.lines} />
        <p>
          You own <b>{pct(p.percent)}</b> of the company, counting every share, option and plan reserve{p.votes > 0 ? <>, with <b>{pct(p.votes)}</b> of the votes</> : null}.
        </p>
        <p className="lrdim">This is a record of your rights as of the date shown. It is not a security or a negotiable instrument, and it is not a statement of value.</p>
        {act && (
          <button type="button" onClick={printPage}>
            Print this statement
          </button>
        )}
      </section>
      {!!p.interests?.length && (
        <section className="panel lrcard">
          <h2>Your oil and gas interests</h2>
          <div className="lrscroll">
            <table className="grid">
              <thead>
                <tr>
                  <th>Property</th>
                  <th>Interest</th>
                  <th>Decimal before payout</th>
                  <th>Decimal after payout</th>
                  <th>Stage</th>
                </tr>
              </thead>
              <tbody>
                {p.interests.map((i, k) => (
                  <tr key={k}>
                    <td>
                      {i.property}
                      <small className="lrdim block">{i.place}</small>
                    </td>
                    <td>{i.kind}</td>
                    <td>{i.profit ? `${i.profit}% of profit` : `${decimal(i.revenue)}${i.cost ? ` (pays ${decimal(i.cost)} of costs)` : ""}`}</td>
                    <td>{i.profitAfter ? `${i.profitAfter}% of profit` : `${decimal(i.revenueAfter)}${i.costAfter ? ` (pays ${decimal(i.costAfter)} of costs)` : ""}`}</td>
                    <td>{i.payout ? `Paid out ${i.payout}` : "Before payout"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!!p.months?.length && (
            <details>
              <summary>By month of production</summary>
              <div className="lrscroll">
                <table className="grid">
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th>Property</th>
                      <th>Interest</th>
                      <th className="n">Revenue</th>
                      <th className="n">Costs</th>
                      <th className="n">Net</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.months.map((m, k) => (
                      <tr key={k}>
                        <td>{m.month}</td>
                        <td>{m.property}</td>
                        <td>{m.kind}</td>
                        <td className="n">{usd(m.revenue)}</td>
                        <td className="n">{usd(m.costs)}</td>
                        <td className="n">{usd(m.net)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </section>
      )}
      {p.payments.length > 0 && (
        <section className="panel lrcard">
          <h2>Payments to you</h2>
          <div className="lrscroll">
            <table className="grid">
              <thead>
                <tr>
                  <th>Paid</th>
                  <th>For</th>
                  <th className="n">Gross</th>
                  <th className="n">Tax held back</th>
                  <th className="n">To you</th>
                </tr>
              </thead>
              <tbody>
                {p.payments.map((x) => (
                  <tr key={x.date + x.name}>
                    <td>{x.date}</td>
                    <td>
                      {x.name}
                      {x.status === "returned" ? " (came back: please contact us)" : ""}
                    </td>
                    <td className="n">{usd(x.gross)}</td>
                    <td className="n">{usd(x.withheld)}</td>
                    <td className="n">{usd(x.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <section className="panel lrcard">
        <h2>Messages</h2>
        {!p.messages.length && <p className="lrdim">None yet.</p>}
        {p.messages.map((m, i) => (
          <details key={m.id} open={i === 0}>
            <summary>
              <b>{m.subject}</b> <time>{m.date}</time>
            </summary>
            <p className="lrbody">{m.body}</p>
            {m.ack &&
              (view.acks.includes(m.id) ? (
                <p className="lrok">You confirmed this message.</p>
              ) : (
                <button type="button" className="primary" disabled={busy || !act} onClick={() => void send({ do: "ack", message: m.id }, "Thank you. Your confirmation is recorded.")}>
                  I received and read this
                </button>
              ))}
          </details>
        ))}
      </section>
      {!!p.documents?.length && (
        <section className="panel lrcard">
          <h2>Documents</h2>
          {p.documents.map((d) => (
            <div key={d.id} className="lrrow">
              <b>{d.name}</b>
              <span>
                {d.folder}, {d.date}, {fileSize(d.size)}
              </span>
              <button type="button" disabled={busy || !act} onClick={() => void show(act!, { do: "doc", document: d.id }).catch((e: Error) => setWhy(e.message))}>
                Open
              </button>
            </div>
          ))}
        </section>
      )}
      <Ask view={view} busy={busy || !act} send={send} upload={upload} />
      <Asked view={view} busy={busy || !act} send={send} upload={upload} />
      <Write view={view} busy={busy || !act} send={send} />
      <footer className="lrdim">
        <p>
          {[p.company.contact, p.company.email, p.company.phone].filter(Boolean).join(" · ")}
        </p>
        <p className="lrby">
          <CorestakeMark size={18} /> {p.company.name} keeps this record with AIsopach {PRODUCT}. Keep your link or your codes to yourself: anyone who has them can see your holding and vote for you.
        </p>
      </footer>
    </div>
  );
}

function Ballot({ b, mine, busy, send }: { b: HolderView["page"]["ballots"][number]; mine: Record<string, Choice> | null; busy: boolean; send: (c: Record<string, Choice>) => Promise<boolean> }) {
  const [v, setV] = useState<Record<string, Choice>>(mine ?? {});
  const ready = b.proposals.every((p) => v[p.id]);
  const same = !!mine && b.proposals.every((p) => v[p.id] === mine[p.id]);
  return (
    <section className="panel lrcard lrballot">
      <h2>Your vote: {b.title}</h2>
      <p className="lrdim">
        You have {N(b.votes)} votes. Voting closes at the end of {longDate(b.closes)}.
      </p>
      {b.proposals.map((p, i) => (
        <fieldset key={p.id}>
          <legend>
            {i + 1}. {p.title}
          </legend>
          {p.text && <p>{p.text}</p>}
          <div className="lrchoices">
            {(["for", "against", "abstain"] as const).map((c) => (
              <label key={c} className={v[p.id] === c ? "on" : ""}>
                <input type="radio" name={`${b.id}-${p.id}`} checked={v[p.id] === c} disabled={busy} onChange={() => setV({ ...v, [p.id]: c })} />
                {c === "for" ? "For" : c === "against" ? "Against" : "Abstain"}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <button type="button" className="primary" disabled={busy || !ready || same} onClick={() => void send(v)}>
        {mine ? "Change my vote" : "Cast my vote"}
      </button>
      {same && <p className="lrok">Your vote is in. You can change it until voting closes.</p>}
    </section>
  );
}

function Write({ view, busy, send }: { view: HolderView; busy: boolean; send: (a: Record<string, unknown>, ok: string) => Promise<boolean> }) {
  const p = view.page;
  const [kind, setKind] = useState("other");
  const [text, setText] = useState("");
  const newest = p.questions[0]?.date ?? "";
  // What they wrote since the company last took their messages in.
  const waiting = view.wrote.filter((w) => !p.questions.some((q) => q.text === w.text));
  return (
    <section className="panel lrcard">
      <h2>Write to {p.company.name}</h2>
      <div className="lrgrid">
        <label className="lrfield wide">
          <span>About</span>
          <select value={kind} onChange={(e) => setKind(e.target.value)} disabled={busy}>
            {Object.entries(INQUIRY_DAYS).map(([k, x]) => (
              <option key={k} value={k}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        <label className="lrfield wide">
          <span>{kind === "address" ? "Your new details" : "Your message"}</span>
          <textarea rows={4} value={text} maxLength={kind === "address" ? 1000 : 4000} onChange={(e) => setText(e.target.value)} disabled={busy} />
          <small>Do not send tax or bank account numbers here.</small>
        </label>
      </div>
      <button
        type="button"
        className="primary"
        disabled={busy || !text.trim()}
        onClick={() => void send(kind === "address" ? { do: "details", text } : { do: "write", kind, text }, "Sent. The company has your message.").then((ok) => ok && setText(""))}
      >
        Send
      </button>
      <label className="lrtick">
        <input type="checkbox" checked={p.emailOk} disabled={busy} onChange={(e) => void send({ do: "consent", yes: e.target.checked }, e.target.checked ? "Notices will come by email." : "Notices will come by post.")} />
        <span>Send my notices by email instead of paper. I can change this at any time.</span>
      </label>
      {(waiting.length > 0 || newest) && <h3>What you wrote before</h3>}
      {waiting.map((w) => (
        <p key={w.at} className="lrbody">
          <time>{new Date(w.at * 1000).toISOString().slice(0, 10)}</time> {w.text} <span className="lrdim">(received)</span>
        </p>
      ))}
      {p.questions.map((q) => (
        <div key={q.date + q.text}>
          <p className="lrbody">
            <time>{q.date}</time> {q.text}
          </p>
          {q.replies.map((r) => (
            <blockquote key={r.date + r.text} className="lrbody">
              <time>{r.date}</time> {r.text}
            </blockquote>
          ))}
        </div>
      ))}
    </section>
  );
}
