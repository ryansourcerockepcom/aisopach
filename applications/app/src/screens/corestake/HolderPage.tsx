// A holder's own page, opened from the link in their email with no account: their statement, their votes, payments and
// messages, and a way to write back. Corestake shows the company the same page as a preview.

import { useEffect, useState } from "react";
import { INQUIRY_DAYS } from "../../corestake/compliance.ts";
import { longDate } from "../../corestake/dates.ts";
import type { Choice } from "../../corestake/model.ts";
import { printPage } from "../../exportgate.ts";
import { holderCall, type HolderView } from "../../corestake/server.ts";
import { Disclaimer, PrintDisclaimer } from "../Disclaimer.tsx";
import { CorestakeMark } from "./Mark.tsx";
import { Lines } from "./People.tsx";
import { N, pct, PRODUCT, usd, Why } from "./ui.tsx";

const TOKEN = /^#?([0-9a-f]{64})$/;
/** Is this address a holder's page? Checked before sign-in, because holders have none. */
export const isHolderPath = (l: Pick<Location, "pathname">) => l.pathname.replace(/\/$/, "") === "/holder";

export function HolderSite() {
  const token = TOKEN.exec(location.hash)?.[1] ?? "";
  const [view, setView] = useState<HolderView | null>(null);
  const [why, setWhy] = useState(token ? "" : "This link is not complete. Open it again from the email, or ask the company for a new one.");
  useEffect(() => {
    document.title = "Your holding";
    // The link is a key, so it should not travel on in a referrer or a search engine's index.
    for (const [name, content] of [["referrer", "no-referrer"], ["robots", "noindex"]] as const) {
      const m = document.createElement("meta");
      m.name = name;
      m.content = content;
      document.head.append(m);
    }
    if (token) holderCall(token, { do: "view" }).then(setView, (e: Error) => setWhy(e.message));
  }, [token]);
  if (!view)
    return (
      <div className="lr lrholder">
        <div className="lrcard lrwait">{why ? <p role="alert">{why}</p> : <p>Opening your page…</p>}</div>
      </div>
    );
  return (
    <div className="lr lrholder">
      <main id="content">
        <HolderPage view={view} act={async (a) => setView(await holderCall(token, a))} />
      </main>
      <PrintDisclaimer />
    </div>
  );
}

export function HolderPage({ view, act }: { view: HolderView; act?: (a: Record<string, unknown>) => Promise<void> }) {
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
      <section className="lrcard">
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
      {p.payments.length > 0 && (
        <section className="lrcard">
          <h2>Payments to you</h2>
          <div className="lrscroll">
            <table>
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
      <section className="lrcard">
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
      <Write view={view} busy={busy || !act} send={send} />
      <footer className="lrdim">
        <p>
          {[p.company.contact, p.company.email, p.company.phone].filter(Boolean).join(" · ")}
        </p>
        <p className="lrby">
          <CorestakeMark size={18} /> {p.company.name} keeps this record with AIsopach {PRODUCT}. Keep your link to yourself: anyone who has it can see your holding and vote for you.
        </p>
        <Disclaimer />
      </footer>
    </div>
  );
}

function Ballot({ b, mine, busy, send }: { b: HolderView["page"]["ballots"][number]; mine: Record<string, Choice> | null; busy: boolean; send: (c: Record<string, Choice>) => Promise<boolean> }) {
  const [v, setV] = useState<Record<string, Choice>>(mine ?? {});
  const ready = b.proposals.every((p) => v[p.id]);
  const same = !!mine && b.proposals.every((p) => v[p.id] === mine[p.id]);
  return (
    <section className="lrcard lrballot">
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
    <section className="lrcard">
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
