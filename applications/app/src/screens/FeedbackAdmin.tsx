// Admin only: every request, idea, problem and question sent from inside the app. Set where each stands (received,
// planned, being built, live, not planned) and write the reply its sender sees under My requests. "Copy as a brief"
// puts one request on the clipboard, ready to paste into a build thread.
import { useEffect, useMemo, useState } from "react";
import { KINDS, STATUS_LABEL } from "../helpcontent.ts";
import { type AppRequest, allRequests, type RequestStatus, updateRequest } from "../live/api.ts";
import type { Session } from "../live/auth.ts";
import { when } from "./HelpPanel.tsx";

const STATUSES = Object.keys(STATUS_LABEL) as RequestStatus[];

export const brief = (r: AppRequest) =>
  [
    `App request ${r.id} (${r.kind}), sent ${new Date(r.at * 1000).toISOString().slice(0, 10)}${r.screen ? ` from the ${r.screen} screen` : ""}:`,
    r.title,
    r.detail ? `\n${r.detail}` : "",
  ]
    .filter(Boolean)
    .join("\n");

export function FeedbackAdmin({ session }: { session: Session }) {
  const [list, setList] = useState<AppRequest[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [status, setStatus] = useState<"" | "open" | RequestStatus>("open");
  const [kind, setKind] = useState("");
  const [q, setQ] = useState("");
  const load = () => {
    setErr(null);
    allRequests(session)
      .then(setList)
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "Could not load requests."));
  };
  useEffect(load, [session]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (list ?? []).filter(
      (r) =>
        (status === "" || (status === "open" ? !["live", "declined"].includes(r.status) : r.status === status)) &&
        (!kind || r.kind === kind) &&
        (!needle || `${r.title} ${r.detail} ${r.contact ?? ""} ${r.screen ?? ""}`.toLowerCase().includes(needle)),
    );
  }, [list, status, kind, q]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const r of list ?? []) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [list]);
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Requests from users</h1>
        </div>
        <p className="muted">
          {list
            ? STATUSES.map((s) => `${counts[s] ?? 0} ${STATUS_LABEL[s]?.toLowerCase()}`).join(" · ")
            : "Ideas, changes, problems and questions sent from the Help panel."}
        </p>
      </section>
      <section className="panel">
        <div className="reqfilters">
          <label className="field inline">
            <span>Status</span>
            <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="open">Open (not live or declined)</option>
              <option value="">All</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="field inline">
            <span>Kind</span>
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">All</option>
              {KINDS.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="field inline grow">
            <span>Search</span>
            <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Words, an email, a screen…" />
          </label>
          <button type="button" onClick={load}>
            Refresh
          </button>
        </div>
        {err ? (
          <p className="warn" role="alert">
            {err}
          </p>
        ) : !list ? (
          <p className="muted">Loading…</p>
        ) : !shown.length ? (
          <p className="muted">No requests match.</p>
        ) : (
          <ul className="helphits">
            {shown.map((r) => (
              <Row key={r.id} r={r} session={session} onSaved={(n) => setList((l) => (l ?? []).map((x) => (x.id === n.id ? n : x)))} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function Row({ r, session, onSaved }: { r: AppRequest; session: Session; onSaved: (r: AppRequest) => void }) {
  const [status, setStatus] = useState<RequestStatus>(r.status);
  const [reply, setReply] = useState(r.reply ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const dirty = status !== r.status || reply.trim() !== (r.reply ?? "");
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      onSaved(await updateRequest(session, r.id, status, reply.trim()));
      setMsg("Saved. The sender sees it under My requests.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <li>
      <p className="eyebrow">
        {KINDS.find(([k]) => k === r.kind)?.[1] ?? r.kind} · {when(r.at)}
        {r.screen ? ` · ${r.screen}` : ""}
        <span className={`tag st-${r.status}`}>{STATUS_LABEL[r.status] ?? r.status}</span>
      </p>
      <b>{r.title}</b>
      {r.detail ? <p className="muted pre">{r.detail}</p> : null}
      <p className="muted">
        From {r.contact ? <a href={`mailto:${r.contact}?subject=${encodeURIComponent(`Re: ${r.title}`)}`}>{r.contact}</a> : "a user with no email given"}
        <span className="sr"> (user {r.userId})</span>
      </p>
      <div className="row">
        <label className="field inline">
          <span>Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as RequestStatus)}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="field inline grow">
          <span>Reply the sender sees</span>
          <input value={reply} maxLength={2000} onChange={(e) => setReply(e.target.value)} placeholder="Thanks, this is planned for January." />
        </label>
        <button type="button" className="primary" disabled={!dirty || busy} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          title="Copy this request as a short brief, to paste into a build thread"
          onClick={() => void navigator.clipboard?.writeText(brief(r)).then(() => setMsg("Copied as a brief."))}
        >
          Copy as a brief
        </button>
      </div>
      {msg ? <p className="muted">{msg}</p> : null}
    </li>
  );
}
