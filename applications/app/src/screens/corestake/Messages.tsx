// Writing to holders and answering them: pick a template, pick who, see each person's own copy, send, and follow what came of it.

import { useMemo, useState } from "react";
import { download } from "../../exportgate.ts";
import { INQUIRY_DAYS, inquiryDue } from "../../corestake/compliance.ts";
import { inOrder } from "../../corestake/ledger.ts";
import { type Audience, audience, BLANKS, channelFor, compose, type Context, describe, EVERYONE, fill, type Filter, FILTERS, problemsWith, subjectOf, TEMPLATES, unknownBlanks, values } from "../../corestake/messages.ts";
import type { Inquiry, Ledgerbook, Message, MessageState } from "../../corestake/model.ts";
import { lettersPdf } from "../../corestake/output.ts";
import { packetFor } from "../../corestake/portal.ts";
import { nameOf, RELATION, STATE } from "../../corestake/reports.ts";
import { BATCH, sendEmails } from "../../corestake/server.ts";
import { ApiError } from "../../live/api.ts";
import { type Ctx, Empty, Field, N, Pick, slug, Tag, Text, Tick, Why } from "./ui.tsx";

const contextOf = (book: Ledgerbook, m: Pick<Message, "meetingId" | "distributionId">, on: string): Context => {
  const meeting = book.meetings.find((x) => x.id === m.meetingId);
  const distribution = book.distributions.find((x) => x.id === m.distributionId);
  return { on, ...(meeting ? { meeting } : {}), ...(distribution ? { distribution } : {}) };
};

/** Sends every email of a message still waiting, a batch at a time. Returns why it stopped, or null when all were tried. */
async function sendWaiting(c: Ctx, get: () => Ledgerbook, m: Message): Promise<string | null> {
  if (!c.session) return "Sign in to send email.";
  // The server sends only for a company it has, so the record goes up first.
  if (!(await c.flush())) return "The company record has to be saved before anything can be sent. See the notice at the top.";
  const waiting = m.deliveries.filter((d) => d.channel === "email" && (d.state === "queued" || d.state === "failed")).map((d) => d.holderId);
  for (let i = 0; i < waiting.length; i += BATCH) {
    const b = get();
    const ctx = contextOf(b, m, m.created.slice(0, 10));
    const people = waiting.slice(i, i + BATCH).flatMap((id) => b.holders.filter((h) => h.id === id && h.email));
    if (!people.length) continue;
    try {
      const out = await sendEmails(
        c.session,
        c.sid(),
        m.id,
        b.company.contactEmail,
        people.map((h) => {
          const v = values(b, h, ctx);
          return { holder: h.id, to: h.email, subject: fill(m.subject, v), text: fill(m.body, v), packet: packetFor(b, h, c.on) };
        }),
      );
      const at = new Date().toISOString();
      const how = new Map(out.map((o) => [o.holder, o.sent]));
      c.change((x) => ({
        ...x,
        messages: x.messages.map((q) =>
          q.id !== m.id
            ? q
            : { ...q, deliveries: q.deliveries.map((d) => (how.has(d.holderId) && d.state !== "opened" ? { ...d, at, state: how.get(d.holderId) ? "sent" : "failed", error: how.get(d.holderId) ? undefined : "The email service refused it. Check the address, or send a letter." } : d)) },
        ),
      }));
    } catch (e) {
      return e instanceof ApiError ? e.message : "Sending stopped. Try again: nobody gets the same email twice.";
    }
  }
  return null;
}

export function Messages({ c, get }: { c: Ctx; get: () => Ledgerbook }) {
  const { book } = c;
  const asked = book.inquiries.filter((q) => !q.closed);
  const [view, setView] = useState<"write" | "sent" | "questions">(c.aim.template || c.aim.only ? "write" : asked.length ? "questions" : book.messages.length ? "sent" : "write");
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section>
      <div className="lrhead">
        <h1>Messages</h1>
      </div>
      <div className="lrchips" role="group" aria-label="Messages">
        {([["write", "Write"], ["sent", `Sent and letters (${book.messages.length})`], ["questions", `Questions (${asked.length} open)`]] as const).map(([k, l]) => (
          <button key={k} type="button" aria-pressed={view === k} className={view === k ? "on" : ""} onClick={() => setView(k)}>
            {l}
          </button>
        ))}
      </div>
      {!c.live && <p className="lrnote">Email and holders' own pages work once you are signed in. Until then you can write messages here and print them as letters.</p>}
      {view === "write" && (
        <Compose
          c={c}
          get={get}
          onSent={(id) => {
            setOpen(id);
            setView("sent");
          }}
        />
      )}
      {view === "sent" && <Sent c={c} get={get} open={open} setOpen={setOpen} />}
      {view === "questions" && <Questions c={c} get={get} />}
    </section>
  );
}

function Compose({ c, get, onSent }: { c: Ctx; get: () => Ledgerbook; onSent: (id: string) => void }) {
  const { book, on } = c;
  const first = TEMPLATES.find((t) => t.id === c.aim.template) ?? TEMPLATES[0]!;
  const [tid, setTid] = useState(first.id);
  const t = TEMPLATES.find((x) => x.id === tid) ?? TEMPLATES[0]!;
  const [subject, setSubject] = useState(first.subject);
  const [body, setBody] = useState(first.body);
  const [ack, setAck] = useState(!!first.ack);
  const [statement, setStatement] = useState(!!first.statement);
  const [who, setWho] = useState<Audience>({ ...EVERYONE, ...first.audience, only: c.aim.only ?? [], ...(first.id === "payment" ? { filter: "payees" as const } : {}) });
  const [meetingId, setMeeting] = useState(c.aim.meetingId ?? book.meetings.filter((m) => !m.closed).at(-1)?.id ?? "");
  const [distributionId, setDistribution] = useState(c.aim.distributionId ?? book.distributions.at(-1)?.id ?? "");
  const [at, setAt] = useState(0);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const link = { ...(t.needs === "meeting" ? { meetingId } : {}), ...(t.needs === "distribution" ? { distributionId } : {}) };
  const ctx = contextOf(book, link, on);
  const to = useMemo(() => audience(book, who, ctx), [book, who, meetingId, distributionId, tid, on]);
  const h = to[Math.min(at, to.length - 1)];
  const v = h ? values(book, h, ctx) : null;
  const odd = v ? unknownBlanks(`${subject} ${body}`, v) : [];
  const email = to.filter((x) => channelFor(x) === "email").length;
  const states = [...new Set(book.holders.map((x) => x.address.state).filter(Boolean))].sort();
  const tags = [...new Set(book.holders.flatMap((x) => x.tags))].sort();
  const pick = (id: string) => {
    const n = TEMPLATES.find((x) => x.id === id)!;
    setTid(id);
    setSubject(n.subject);
    setBody(n.body);
    setAck(!!n.ack);
    setStatement(!!n.statement);
    setAt(0);
    setWho((w) => ({ ...EVERYONE, only: w.only, ...n.audience, ...(id === "payment" ? { filter: "payees" as const } : {}) }));
  };
  const make = () => {
    const no = problemsWith(book.company, subject, body, to.length);
    if (t.needs === "meeting" && !ctx.meeting) no.push("Pick the meeting.");
    if (t.needs === "distribution" && !ctx.distribution) no.push("Pick the distribution.");
    if (odd.length) no.push(`Nothing fills ${odd.map((x) => `{{${x}}}`).join(", ")}. Take it out or fix the spelling.`);
    if (no.length) {
      setWhy(no.join(" "));
      return null;
    }
    const m = compose(book, { subject: subject.trim(), body, template: t.name, ack, statement, ...link }, who, ctx, new Date().toISOString());
    c.change((b) => ({ ...b, messages: [...b.messages, m] }), "Messages", `Wrote "${subjectOf(book, m)}" to ${m.deliveries.length} (${m.audience})`);
    return m;
  };
  return (
    <div className="lrtwo">
      <div className="panel lrcard">
        <div className="lrgrid">
          <Field label="Start from" wide hint={t.what}>
            <select value={tid} onChange={(e) => pick(e.target.value)}>
              {[...new Set(TEMPLATES.map((x) => x.group))].map((g) => (
                <optgroup key={g} label={g}>
                  {TEMPLATES.filter((x) => x.group === g).map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
          {t.needs === "meeting" && <Pick label="Meeting" wide value={meetingId} set={setMeeting} options={[["", "Pick one"], ...book.meetings.map((m) => [m.id, `${m.title}, ${m.date}`] as const)]} />}
          {t.needs === "distribution" && <Pick label="Distribution" wide value={distributionId} set={setDistribution} options={[["", "Pick one"], ...book.distributions.map((d) => [d.id, `${d.name}, ${d.pay}`] as const)]} />}
        </div>
        <fieldset className="lrset">
          <legend>Who gets it</legend>
          {who.only.length > 0 ? (
            <p>
              {describe(book, who)}{" "}
              <button type="button" onClick={() => setWho({ ...who, only: [] })}>
                Choose a group instead
              </button>
            </p>
          ) : (
            <div className="lrgrid">
              <Pick label="Group" wide value={who.filter} set={(filter) => setWho({ ...who, filter })} options={(Object.entries(FILTERS) as [Filter, string][]).filter(([k]) => (k !== "payees" || t.needs === "distribution") && (k !== "notvoted" || t.needs === "meeting"))} />
              <Pick label="With" value={who.classId} set={(classId) => setWho({ ...who, classId })} options={[["", "Any class"], ...book.classes.map((k) => [k.id, k.name] as const)]} />
              <Pick label="Relationship" value={who.relationship} set={(relationship) => setWho({ ...who, relationship })} options={[["", "Any"], ...(Object.entries(RELATION) as [Exclude<Audience["relationship"], "">, string][])]} />
              <Pick label="State" value={who.state} set={(state) => setWho({ ...who, state })} options={[["", "Any"], ...states.map((s) => [s, s] as const)]} />
              <Pick label="Tag" value={who.tag} set={(tag) => setWho({ ...who, tag })} options={[["", "Any"], ...tags.map((s) => [s, s] as const)]} />
            </div>
          )}
          <p>
            <b>{N(to.length)}</b> {to.length === 1 ? "holder" : "holders"}: {N(email)} by email, {N(to.length - email)} by letter. Letters go to anyone with no email, or who has not agreed to email.
          </p>
        </fieldset>
        <Text label="Subject" wide value={subject} set={setSubject} />
        <label className="lrfield wide">
          <span>Message</span>
          <textarea rows={16} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <select className="lrinsert" aria-label="Insert a blank that fills itself in" value="" onChange={(e) => e.target.value && setBody((b) => `${b}{{${e.target.value}}}`)}>
          <option value="">Insert something about the holder…</option>
          {BLANKS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <div className="lrticks">
          <Tick label="Ask them to confirm they read it" on={ack} set={setAck} />
          <Tick label="Add their statement to letters" on={statement} set={setStatement} />
        </div>
        <Why>{why}</Why>
        <footer>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={async () => {
              const m = make();
              if (!m) return;
              if (c.live && email) {
                setBusy(true);
                const no = await sendWaiting(c, get, m);
                setBusy(false);
                c.say(no ?? "Sent. Letters, if any, are ready to print.");
              } else c.say("Written. Its letters are ready to print.");
              onSent(m.id);
            }}
          >
            {busy ? "Sending…" : c.live && email ? `Send ${N(email)} email${email === 1 ? "" : "s"}${to.length > email ? ` and make ${N(to.length - email)} letter${to.length - email === 1 ? "" : "s"}` : ""}` : `Make ${N(to.length)} letter${to.length === 1 ? "" : "s"}`}
          </button>
          <span className="lrdim">Each email carries a private link to that holder's own page.</span>
        </footer>
      </div>
      <div className="panel lrcard lrpreview">
        <div className="lrhead small">
          <h2>What each one reads</h2>
          {to.length > 1 && (
            <div className="lracts">
              <button type="button" aria-label="The holder before" onClick={() => setAt((i) => (Math.min(i, to.length - 1) - 1 + to.length) % to.length)}>
                Back
              </button>
              <button type="button" aria-label="The next holder" onClick={() => setAt((i) => (Math.min(i, to.length - 1) + 1) % to.length)}>
                Next
              </button>
            </div>
          )}
        </div>
        {h && v ? (
          <>
            <p className="lrdim">
              {h.name}, {channelFor(h) === "email" ? h.email : "by letter"} ({Math.min(at, to.length - 1) + 1} of {to.length})
            </p>
            <h3>{fill(subject, v)}</h3>
            <p className="lrbody">{fill(body, v)}</p>
          </>
        ) : (
          <Empty>Nobody matches.</Empty>
        )}
      </div>
    </div>
  );
}

function Sent({ c, get, open, setOpen }: { c: Ctx; get: () => Ledgerbook; open: string | null; setOpen: (id: string | null) => void }) {
  const { book } = c;
  const [busy, setBusy] = useState(false);
  const m = book.messages.find((x) => x.id === open);
  const count = (x: Message, f: (s: Message["deliveries"][number]) => boolean) => x.deliveries.filter(f).length;
  if (m) {
    const ctx = contextOf(book, m, m.created.slice(0, 10));
    const letters = m.deliveries.filter((d) => d.channel === "letter" || (d.channel === "email" && (!c.live || d.state === "failed")));
    const waiting = count(m, (d) => d.channel === "email" && (d.state === "queued" || d.state === "failed"));
    return (
      <div>
        <button type="button" className="lrback" onClick={() => setOpen(null)}>
          Back to every message
        </button>
        <h2>{subjectOf(book, m)}</h2>
        <p className="lrdim">
          {m.created.slice(0, 10)}, {m.template}. To: {m.audience}.
        </p>
        <div className="lracts">
          {c.live && waiting > 0 && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const no = await sendWaiting(c, get, m);
                setBusy(false);
                c.say(no ?? "Done.");
              }}
            >
              {busy ? "Sending…" : `Send the ${N(waiting)} still waiting`}
            </button>
          )}
          {letters.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const ids = letters.map((d) => d.holderId);
                if (!download(`${slug(subjectOf(book, m))}-letters.pdf`, lettersPdf(book, m, ids, ctx), "application/pdf")) return;
                const at = new Date().toISOString();
                c.change((b) => ({ ...b, messages: b.messages.map((x) => (x.id !== m.id ? x : { ...x, deliveries: x.deliveries.map((d) => (ids.includes(d.holderId) ? { ...d, channel: "letter" as const, state: "printed" as MessageState, at } : d)) })) }), "Messages", `Made ${ids.length} letters for "${subjectOf(book, m)}"`);
              }}
            >
              {N(letters.length)} letter{letters.length === 1 ? "" : "s"}, PDF
            </button>
          )}
        </div>
        <div className="lrtable">
          <div className="lrscroll">
            <table className="grid">
              <thead>
                <tr>
                  <th>Holder</th>
                  <th>By</th>
                  <th>Status</th>
                  <th>Opened</th>
                  {m.ack && <th>Confirmed</th>}
                </tr>
              </thead>
              <tbody>
                {m.deliveries.map((d) => (
                  <tr key={d.holderId}>
                    <td>{nameOf(book, d.holderId)}</td>
                    <td>{d.channel === "email" ? "Email" : "Letter"}</td>
                    <td>
                      <Tag kind={d.state === "failed" ? "bad" : d.opened ? "good" : d.state === "queued" ? "warn" : "soft"}>{STATE[d.state]}</Tag> {d.error}
                    </td>
                    <td>{d.opened?.slice(0, 10)}</td>
                    {m.ack && <td>{d.acknowledged?.slice(0, 10) ?? "Not yet"}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <details>
          <summary>The message as written</summary>
          <p className="lrbody">{m.body}</p>
        </details>
      </div>
    );
  }
  if (!book.messages.length) return <Empty>Nothing yet.</Empty>;
  return (
    <div className="lrtable">
      <div className="lrscroll">
        <table className="grid">
          <thead>
            <tr>
              <th>Date</th>
              <th>Subject</th>
              <th>To</th>
              <th className="n">Emailed</th>
              <th className="n">Opened</th>
              <th className="n">Confirmed</th>
              <th className="n">Letters</th>
              <th className="n">Waiting</th>
            </tr>
          </thead>
          <tbody>
            {[...book.messages].reverse().map((x) => (
              <tr key={x.id}>
                <td>{x.created.slice(0, 10)}</td>
                <td>
                  <button type="button" className="lrlink" onClick={() => setOpen(x.id)}>
                    {subjectOf(book, x)}
                  </button>
                </td>
                <td>{x.audience}</td>
                <td className="n">{count(x, (d) => d.channel === "email" && ["sent", "opened", "answered"].includes(d.state))}</td>
                <td className="n">{count(x, (d) => !!d.opened)}</td>
                <td className="n">{x.ack ? count(x, (d) => !!d.acknowledged) : ""}</td>
                <td className="n">{count(x, (d) => d.channel === "letter")}</td>
                <td className="n">{count(x, (d) => d.state === "queued" || d.state === "failed")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Questions({ c, get }: { c: Ctx; get: () => Ledgerbook }) {
  const { book, on } = c;
  const [text, setText] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  const [n, setN] = useState({ holderId: "", kind: "other", text: "", source: "phone" as Inquiry["source"] });
  const [busy, setBusy] = useState("");
  const list = [...book.inquiries].sort((a, b) => Number(!!a.closed) - Number(!!b.closed) || inquiryDue(a).localeCompare(inquiryDue(b)));
  const answer = async (q: Inquiry, close: boolean) => {
    const t = (text[q.id] ?? "").trim();
    const at = new Date().toISOString();
    const h = book.holders.find((x) => x.id === q.holderId);
    c.change(
      (b) => ({ ...b, inquiries: b.inquiries.map((x) => (x.id === q.id ? { ...x, replies: t ? [...x.replies, { at, by: c.by, text: t }] : x.replies, closed: close ? on : "" } : x)) }),
      "Questions",
      `${t ? "Answered" : "Closed"} a question from ${nameOf(book, q.holderId)}${t && close ? " and closed it" : ""}`,
    );
    setText({ ...text, [q.id]: "" });
    if (!t || !h) return;
    const m = compose(get(), { subject: `Re: ${INQUIRY_DAYS[q.kind]?.label ?? "your question"}`, body: `Dear {{first name}},\n\n${t}\n\n{{contact}}\n{{company}}\n\nYou wrote on ${q.received}:\n${q.text}`, template: "Answer", ack: false, statement: false }, { ...EVERYONE, only: [h.id] }, { on }, at);
    c.change((b) => ({ ...b, messages: [...b.messages, m] }));
    if (c.live && channelFor(h) === "email" && book.company.contactEmail) {
      setBusy(q.id);
      c.say((await sendWaiting(c, get, m)) ?? "Your answer was emailed, and it is on their page.");
      setBusy("");
    } else c.say("Recorded. A letter with your answer is ready under Sent and letters.");
  };
  return (
    <div>
      <p className="lrdim">What holders write on their page lands here. Calls and letters can be logged too. The dates to answer by follow the times registered transfer agents are held to.</p>
      <button type="button" onClick={() => setAdding(!adding)}>
        Log a call or letter
      </button>
      {adding && (
        <div className="panel lrcard">
          <div className="lrgrid">
            <Pick label="From" wide value={n.holderId} set={(holderId) => setN({ ...n, holderId })} options={[["", "Pick a holder"], ...[...book.holders].sort((a, b) => a.name.localeCompare(b.name)).map((h) => [h.id, h.name] as const)]} />
            <Pick label="About" value={n.kind} set={(kind) => setN({ ...n, kind })} options={Object.entries(INQUIRY_DAYS).map(([k, x]) => [k, x.label] as const)} />
            <Pick label="Came by" value={n.source} set={(source) => setN({ ...n, source })} options={[["phone", "Phone"], ["letter", "Letter"], ["email", "Email"]]} />
            <Text label="What they asked" wide value={n.text} set={(t) => setN({ ...n, text: t })} />
          </div>
          <button
            type="button"
            className="primary"
            disabled={!n.holderId || !n.text.trim()}
            onClick={() => {
              c.change((b) => ({ ...b, inquiries: [...b.inquiries, { ...n, text: n.text.trim(), id: `q-${crypto.randomUUID().slice(0, 12)}`, received: on, replies: [], closed: "" }], holders: b.holders.map((h) => (h.id === n.holderId ? { ...h, lastContact: on } : h)) }), "Questions", `Logged a question from ${nameOf(book, n.holderId)} by ${n.source}`);
              setAdding(false);
              setN({ holderId: "", kind: "other", text: "", source: "phone" });
            }}
          >
            Log it
          </button>
        </div>
      )}
      {!list.length && <Empty>No questions yet.</Empty>}
      {list.map((q) => (
        <div key={q.id} className={`lrcard${q.closed ? " shut" : ""}`}>
          <div className="lrhead small">
            <h3>
              {nameOf(book, q.holderId)}: {INQUIRY_DAYS[q.kind]?.label ?? q.kind}
            </h3>
            {q.closed ? <Tag kind="soft">Closed {q.closed}</Tag> : inquiryDue(q) < on ? <Tag kind="bad">Was due {inquiryDue(q)}</Tag> : <Tag kind="warn">Answer by {inquiryDue(q)}</Tag>}
          </div>
          <p className="lrbody">
            <time>{q.received}</time> {q.text}
          </p>
          {q.replies.map((r) => (
            <blockquote key={r.at} className="lrbody">
              <time>{r.at.slice(0, 10)}</time> {r.by}: {r.text}
            </blockquote>
          ))}
          {!q.closed && (
            <>
              <label className="lrfield wide">
                <span>Your answer</span>
                <textarea rows={3} value={text[q.id] ?? ""} onChange={(e) => setText({ ...text, [q.id]: e.target.value })} />
              </label>
              <div className="lracts">
                <button type="button" className="primary" disabled={!text[q.id]?.trim() || !!busy} onClick={() => void answer(q, true)}>
                  {busy === q.id ? "Sending…" : "Answer and close"}
                </button>
                <button type="button" disabled={!text[q.id]?.trim() || !!busy} onClick={() => void answer(q, false)}>
                  Answer, keep open
                </button>
                <button type="button" onClick={() => void answer({ ...q }, true)} disabled={!!text[q.id]?.trim()}>
                  Close it
                </button>
                {q.kind === "address" && (
                  <button type="button" onClick={() => c.go("holders", { holder: q.holderId })}>
                    Open their details
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
/** The day the first entry took effect: where "everything so far" starts. */
export const firstDay = (b: Ledgerbook, on: string) => inOrder(b.entries)[0]?.date ?? on;
