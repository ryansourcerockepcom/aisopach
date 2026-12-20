// Release 8: teams. Share this project with a team, save new versions, open what others saved, invite people.
import { useCallback, useEffect, useState } from "react";
import type { Session } from "../live/auth.ts";
import {
  Conflict,
  createTeam,
  invite,
  type Invite,
  join,
  myTeams,
  openShared,
  removeMember,
  type Role,
  ROLE_LABEL,
  saveShared,
  setRole,
  sharedId,
  type TeamView,
  unshare,
} from "../live/teams.ts";
import type { Book } from "../workbench.ts";

const when = (s: number) => new Date(s * 1000).toLocaleString();

export function TeamScreen({
  session,
  book,
  setBook,
  projectName,
  onOpenCopy,
}: {
  session: Session;
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  projectName: string;
  /** Opens a downloaded book as a project in this browser. */
  onOpenCopy: (book: Book, name: string) => void;
}) {
  const [teams, setTeams] = useState<TeamView[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState("");
  const [code, setCode] = useState("");
  const [shareTo, setShareTo] = useState("");
  const [invites, setInvites] = useState<Record<string, Invite>>({});
  const reload = useCallback(
    () =>
      myTeams(session)
        .then(setTeams)
        .catch((e: Error) => setMsg(e.message)),
    [session],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  const act = async (f: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await f();
      if (done) setMsg(done);
      await reload();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const link = book.shared;
  // People are named by email. The server knows an email only when the sign-in sent one, so the signed-in person is
  // named from their own sign-in, and anyone else without one by a short member number rather than a long id.
  const me = session.who();
  const person = (id: string, email?: string | null) =>
    email ?? (me && id === me.id ? (me.email ? `${me.email} (you)` : "You") : `Member ${id.slice(0, 8)}`);
  const myTeam = link ? teams?.find((t) => t.team.id === link.teamId) : undefined;
  const latest = link ? myTeam?.projects.find((p) => p.id === link.projectId) : undefined;
  const canSave = myTeam && myTeam.role !== "viewer";
  const behind = latest && link && latest.version > link.version;
  const editors = (teams ?? []).filter((t) => t.role !== "viewer");
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Team</p>
          <h1>Work on projects together</h1>
          <p className="muted">
            Share this project with your team. Each save is a new version; if someone saved since you opened it, you are told before
            anything is overwritten. Invite people with a code; they can open, or open and save.
          </p>
        </div>
      </section>
      {msg && <p className="panel small">{msg}</p>}

      <section className="panel">
        <h2>This project</h2>
        {link ? (
          <>
            <p>
              Shared with <b>{link.teamName}</b>. Your copy is version {link.version}, saved by {person(link.savedBy)} on {when(link.savedAt)}.
              {behind && (
                <>
                  {" "}
                  <b className="warn">
                    Version {latest.version} is newer, saved by {person(latest.savedBy, latest.savedByEmail)} on {when(latest.savedAt)}.
                  </b>
                </>
              )}
            </p>
            <div className="row">
              {canSave && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !!behind}
                  title={behind ? "Open the newer version first" : ""}
                  onClick={() =>
                    void act(async () => {
                      try {
                        const l = await saveShared(session, { id: link.teamId, name: link.teamName }, link.projectId, projectName, book, link.version);
                        setBook((b) => ({ ...b, shared: l }));
                        setMsg(`Saved as version ${l.version}.`);
                      } catch (e) {
                        if (e instanceof Conflict) setMsg(e.message);
                        else throw e;
                      }
                    })
                  }
                >
                  Save to {link.teamName}
                </button>
              )}
              {behind && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => {
                    if (!confirm(`Replace your copy here with version ${latest.version}? Changes you have not saved to the team are lost.`)) return;
                    void act(async () => {
                      const r = await openShared(session, { id: link.teamId, name: link.teamName }, link.projectId);
                      setBook(() => r.book);
                    }, `Opened version ${latest.version}.`);
                  }}
                >
                  Open version {latest.version}
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => void act(reload)}>
                Check for changes
              </button>
              <button type="button" disabled={busy} onClick={() => setBook((b) => ({ ...b, shared: null }))} title="This copy stops saving to the team">
                Stop sharing this copy
              </button>
            </div>
            {!canSave && myTeam && <p className="muted small">You can open this team's projects but not save them.</p>}
          </>
        ) : editors.length ? (
          <div className="row">
            <select aria-label="Team" value={shareTo || editors[0]!.team.id} onChange={(e) => setShareTo(e.target.value)}>
              {editors.map((t) => (
                <option key={t.team.id} value={t.team.id}>
                  {t.team.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => {
                const t = editors.find((x) => x.team.id === (shareTo || editors[0]!.team.id))!;
                void act(async () => {
                  const l = await saveShared(session, t.team, sharedId(), projectName, book, 0);
                  setBook((b) => ({ ...b, shared: l }));
                }, `Shared with ${t.team.name} as version 1.`);
              }}
            >
              Share this project
            </button>
          </div>
        ) : (
          <p className="muted">Make a team or join one below to share this project.</p>
        )}
      </section>

      <section className="panel">
        <h2>Your teams</h2>
        <div className="row">
          <input aria-label="New team name" placeholder="New team name" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <button
            type="button"
            disabled={busy || !newName.trim()}
            onClick={() => void act(() => createTeam(session, newName.trim()).then(() => setNewName("")), "Team made.")}
          >
            Make a team
          </button>
          <input aria-label="Invite code" placeholder="Invite code" value={code} onChange={(e) => setCode(e.target.value)} />
          <button type="button" disabled={busy || !code.trim()} onClick={() => void act(() => join(session, code.trim()).then(() => setCode("")), "Joined.")}>
            Join with a code
          </button>
        </div>
        {teams === null ? (
          <p className="muted">Loading…</p>
        ) : teams.length === 0 ? (
          <p className="muted">No teams yet.</p>
        ) : (
          teams.map((t) => (
            <div key={t.team.id} className="panel">
              <h3>
                {t.team.name} <span className="muted small">{ROLE_LABEL[t.role]}</span>
              </h3>
              <table className="grid">
                <thead>
                  <tr>
                    <th>Person</th>
                    <th>Can</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {t.members.map((m) => (
                    <tr key={m.userId}>
                      <td>{person(m.userId, m.email)}</td>
                      <td>
                        {t.role === "owner" ? (
                          <select
                            aria-label={`Role of ${person(m.userId, m.email)}`}
                            value={m.role}
                            disabled={busy}
                            onChange={(e) => void act(() => setRole(session, t.team.id, m.userId, e.target.value as Role))}
                          >
                            {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
                              <option key={r} value={r}>
                                {ROLE_LABEL[r]}
                              </option>
                            ))}
                          </select>
                        ) : (
                          ROLE_LABEL[m.role]
                        )}
                      </td>
                      <td>
                        {t.role === "owner" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => confirm(`Remove ${person(m.userId, m.email)} from ${t.team.name}?`) && void act(() => removeMember(session, t.team.id, m.userId))}
                          >
                            Remove
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {t.role === "owner" && (
                <div className="row">
                  {(["editor", "viewer"] as Role[]).map((r) => (
                    <button
                      key={r}
                      type="button"
                      disabled={busy}
                      onClick={() => void act(() => invite(session, t.team.id, r).then((i) => setInvites((x) => ({ ...x, [t.team.id]: i }))))}
                    >
                      Invite someone who {r === "editor" ? "can save" : "can only open"}
                    </button>
                  ))}
                  {invites[t.team.id] && (
                    <span>
                      Code <b className="mono">{invites[t.team.id]!.code}</b>, good for one person until {when(invites[t.team.id]!.expiresAt)}.
                    </span>
                  )}
                </div>
              )}
              <h4>Shared projects</h4>
              {t.projects.length === 0 ? (
                <p className="muted small">None yet.</p>
              ) : (
                <table className="grid">
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th className="num">Wells</th>
                      <th>Version</th>
                      <th>Last saved</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {t.projects.map((p) => (
                      <tr key={p.id}>
                        <td>{p.name}</td>
                        <td className="num">{p.wells}</td>
                        <td>{p.version}</td>
                        <td>
                          {person(p.savedBy, p.savedByEmail)}, {when(p.savedAt)}
                        </td>
                        <td className="rowacts">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void act(async () => {
                              const r = await openShared(session, t.team, p.id);
                              onOpenCopy(r.book, r.name);
                            })}
                          >
                            Open
                          </button>
                          {t.role === "owner" && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                confirm(`Take ${p.name} out of ${t.team.name}? Copies people have keep working, but can no longer save.`) &&
                                void act(async () => {
                                  await unshare(session, t.team.id, p.id);
                                  // This copy was the one shared: it no longer saves to the team, so stop saying it does.
                                  if (link && link.teamId === t.team.id && link.projectId === p.id) setBook((b) => ({ ...b, shared: null }));
                                })
                              }
                            >
                              Take out of team
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {t.role !== "owner" && (
                <button type="button" disabled={busy} onClick={() => confirm(`Leave ${t.team.name}?`) && void act(() => removeMember(session, t.team.id, "me"))}>
                  Leave this team
                </button>
              )}
            </div>
          ))
        )}
      </section>
    </>
  );
}
