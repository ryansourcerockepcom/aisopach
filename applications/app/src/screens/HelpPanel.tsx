// Help, from anywhere in the app: the Help button at the top, or F1. It opens on how to use the screen in hand, searches
// every guide, question and term, and lets anyone send us an idea, a change, a problem or a question, then see
// where each of theirs stands and our reply.
import { useEffect, useRef, useState } from "react";
import { GLOSSARY } from "../help.tsx";
import { FAQ, guideFor, KINDS, searchHelp, STATUS_LABEL } from "../helpcontent.ts";
import { type AppRequest, myRequests, type RequestKind, sendRequest } from "../live/api.ts";
import type { Session } from "../live/auth.ts";

export type HelpView = "help" | "send" | "mine";

const CONTACT = "access@aisopach.com";
const REMEMBER_KEY = "aisopach-forecast/remember-email";
const DRAFT_KEY = "aisopach-forecast/request-draft";

export const when = (s: number) => new Date(s * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export function HelpPanel({
  open,
  view,
  setView,
  onClose,
  session,
  screen,
  screenLabel,
  onGo,
}: {
  open: boolean;
  view: HelpView;
  setView: (v: HelpView) => void;
  onClose: () => void;
  session: Session | null;
  /** The screen in hand (App.tsx's tab, or "portfolio" / "new-project"). */
  screen: string;
  screenLabel: string;
  /** Opens a screen named by a guide. Absent on the projects list, where no project is open. */
  onGo?: (key: string) => void;
}) {
  const closeBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    setTimeout(() => closeBtn.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="drawer-back" onMouseDown={onClose} role="presentation">
      <aside className="drawer" role="dialog" aria-label="Help" onMouseDown={(e) => e.stopPropagation()}>
        <header className="drawer-head">
          <div className="helptabs" role="tablist" aria-label="Help">
            {(
              [
                ["help", "Help"],
                ["send", "Send a request"],
                ["mine", "My requests"],
              ] as [HelpView, string][]
            ).map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={view === k} className={view === k ? "on" : ""} onClick={() => setView(k)}>
                {l}
              </button>
            ))}
          </div>
          <button ref={closeBtn} type="button" className="link" onClick={onClose} aria-label="Close help" title="Close (Esc)">
            Close
          </button>
        </header>
        <div className="drawer-body">
          {view === "help" && <GuideView screen={screen} onGo={onGo && ((k) => (onGo(k), onClose()))} onSend={() => setView("send")} />}
          {view === "send" && <SendView session={session} screen={screenLabel} onSent={() => setView("mine")} />}
          {view === "mine" && <MineView session={session} onSend={() => setView("send")} />}
        </div>
      </aside>
    </div>
  );
}

function GuideView({ screen, onGo, onSend }: { screen: string; onGo?: (key: string) => void; onSend: () => void }) {
  const [q, setQ] = useState("");
  const g = guideFor(screen);
  const hits = searchHelp(q, GLOSSARY);
  return (
    <>
      <label className="field">
        <span>Search help</span>
        <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="How do I… (e.g. backup, type curve, NRI)" autoFocus />
      </label>
      {q.trim() ? (
        hits.length ? (
          <ul className="helphits">
            {hits.map((h) => (
              <li key={`${h.kind}:${h.title}`}>
                <p className="eyebrow">{h.kind === "guide" ? "Screen" : h.kind === "faq" ? "Question" : "Word"}</p>
                <b>{h.title}</b>
                <p className="muted">{h.text}</p>
                {h.kind === "guide" && h.key && onGo && !["portfolio", "new-project", "modules"].includes(h.key) ? (
                  <button type="button" className="link" onClick={() => onGo(h.key as string)}>
                    Go to {h.title}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">
            Nothing in help matches that.{" "}
            <button type="button" className="link" onClick={onSend}>
              Ask us instead
            </button>
          </p>
        )
      ) : (
        <>
          <p className="eyebrow">On this screen</p>
          <h2>{g.title}</h2>
          <p>{g.what}</p>
          <ol className="helpsteps">
            {g.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          {g.tips?.map((t) => (
            <p key={t} className="muted">
              Tip: {t}
            </p>
          ))}
          <h3>Common questions</h3>
          <dl className="glossary">
            {FAQ.map((f) => (
              <div key={f.q}>
                <dt>{f.q}</dt>
                <dd>{f.a}</dd>
              </div>
            ))}
          </dl>
          <div className="helpcta">
            <p>Can't find it, or want something changed?</p>
            <button type="button" className="primary" onClick={onSend}>
              Send us a request or idea
            </button>
          </div>
        </>
      )}
    </>
  );
}

interface Draft {
  kind: RequestKind;
  title: string;
  detail: string;
}

function SendView({ session, screen, onSent }: { session: Session | null; screen: string; onSent: () => void }) {
  const [d, setD] = useState<Draft>(() => {
    try {
      const s = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null") as Draft | null;
      if (s && typeof s.title === "string") return s;
    } catch {
      // no draft
    }
    return { kind: "idea", title: "", detail: "" };
  });
  const [contact, setContact] = useState(() => localStorage.getItem(REMEMBER_KEY) ?? "");
  const [about, setAbout] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<AppRequest | null>(null);
  // An unsent request survives closing the panel.
  useEffect(() => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
  }, [d]);
  const ok = d.title.trim().length >= 3 && d.title.trim().length <= 140;
  const submit = async () => {
    if (!ok) return;
    if (!session) {
      // The app on its own (no sign-in): the request goes by email instead.
      const body = `${d.detail}\n\nKind: ${d.kind}${about ? `\nScreen: ${screen}` : ""}`;
      location.href = `mailto:${CONTACT}?subject=${encodeURIComponent(`[AIsopach ${d.kind}] ${d.title.trim()}`)}&body=${encodeURIComponent(body)}`;
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const r = await sendRequest(session, {
        kind: d.kind,
        title: d.title.trim(),
        detail: d.detail.trim(),
        screen: about ? screen : undefined,
        contact: contact.trim() || undefined,
      });
      setDone(r);
      setD({ kind: "idea", title: "", detail: "" });
      localStorage.removeItem(DRAFT_KEY);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not send it. Try again.");
    } finally {
      setBusy(false);
    }
  };
  if (done)
    return (
      <div className="helpcta">
        <h2>Thank you. We have it.</h2>
        <p>
          “{done.title}” is in. We read every request, and you can see where it stands, and our reply, under My requests.
        </p>
        <div className="row">
          <button type="button" className="primary" onClick={onSent}>
            See my requests
          </button>
          <button type="button" onClick={() => setDone(null)}>
            Send another
          </button>
        </div>
      </div>
    );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="muted">Tell us what would make the app better for you. We read every one, and the good ones get built.</p>
      <fieldset className="kinds" aria-label="What is it?">
        {KINDS.map(([k, label, hint]) => (
          <label key={k} className={d.kind === k ? "on" : ""} title={hint}>
            <input type="radio" name="kind" checked={d.kind === k} onChange={() => setD({ ...d, kind: k })} />
            <b>{label}</b>
            <small>{hint}</small>
          </label>
        ))}
      </fieldset>
      <label className="field">
        <span>In a few words</span>
        <input
          value={d.title}
          maxLength={140}
          onChange={(e) => setD({ ...d, title: e.target.value })}
          placeholder={
            d.kind === "problem" ? "The chart is blank after import" : d.kind === "question" ? "How do I…" : "Show wells on a map"
          }
          required
        />
      </label>
      <label className="field">
        <span>The detail (what you did, what you expected, why it matters)</span>
        <textarea rows={7} maxLength={4000} value={d.detail} onChange={(e) => setD({ ...d, detail: e.target.value })} />
      </label>
      <label className="check">
        <input type="checkbox" checked={about} onChange={(e) => setAbout(e.target.checked)} />
        <span>It's about the screen I'm on ({screen})</span>
      </label>
      {session ? (
        <label className="field">
          <span>Email to reach you on (optional)</span>
          <input type="email" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="you@company.com" />
        </label>
      ) : (
        <p className="muted">This opens your email app with the request filled in, addressed to {CONTACT}.</p>
      )}
      {err ? (
        <p className="warn" role="alert">
          {err}
        </p>
      ) : null}
      <button type="submit" className="primary" disabled={!ok || busy}>
        {busy ? "Sending…" : session ? "Send" : "Send by email"}
      </button>
    </form>
  );
}

function MineView({ session, onSend }: { session: Session | null; onSend: () => void }) {
  const [list, setList] = useState<AppRequest[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!session) return;
    myRequests(session)
      .then(setList)
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "Could not load your requests."));
  }, [session]);
  if (!session) return <p className="muted">Sign in to see the requests you have sent and our replies.</p>;
  if (err)
    return (
      <p className="warn" role="alert">
        {err}
      </p>
    );
  if (!list) return <p className="muted">Loading…</p>;
  if (!list.length)
    return (
      <div className="helpcta">
        <p>You haven't sent any yet.</p>
        <button type="button" className="primary" onClick={onSend}>
          Send a request or idea
        </button>
      </div>
    );
  return (
    <ul className="helphits">
      {list.map((r) => (
        <li key={r.id}>
          <p className="eyebrow">
            {KINDS.find(([k]) => k === r.kind)?.[1] ?? r.kind} · {when(r.at)}
            <span className={`tag st-${r.status}`}>{STATUS_LABEL[r.status] ?? r.status}</span>
          </p>
          <b>{r.title}</b>
          {r.detail ? <p className="muted pre">{r.detail}</p> : null}
          {r.reply ? (
            <p className="reply">
              <b>Our reply:</b> {r.reply}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
