import { useEffect, useState } from "react";
import { DISCLAIMER_SHORT } from "../disclaimers.ts";
import { API_BASE } from "../live/api.ts";
import { AuthenticationError, type Session } from "../live/auth.ts";
import { BOTS, allConnections, botAddress, live } from "../live/bots.ts";
import type { OAuthConnection, OAuthConsent } from "../../../../services/lambdas/shared-auth/ui/src/client.ts";

const date = (s: number) => new Date(s * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/** A bot asks to connect: who it is, what it could do and until when. Nothing is approved without the button. */
export function ApproveBot({ session, request, onClose }: { session: Session; request: string; onClose: () => void }) {
  const [view, setView] = useState<OAuthConsent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const failed = (e: unknown) => {
    // A company that may not use this bot: the bot is told no, at the address it is registered with.
    if (e instanceof AuthenticationError && e.redirectUri) location.assign(e.redirectUri);
    else setError("This request has expired or was already answered. Start again from your bot.");
  };
  useEffect(() => {
    session.client.oauthConsent(request).then(setView, failed);
  }, [session, request]);

  async function decide(approve: boolean) {
    if (!view) return;
    setBusy(true);
    try {
      location.assign((await session.client.decideOAuthConsent(view, approve)).redirectUri);
    } catch (e) {
      // Whether or not it went through, this view can't be used twice.
      setView(null);
      failed(e);
      setBusy(false);
    }
  }

  return (
    <main className="signin">
      <section className="panel approve" aria-labelledby="approve-h">
        <div className="brand">
          <img src="/favicon.svg" alt="" width={28} height={28} />
          <span className="word">
            <b>AI</b>sopach
          </span>
        </div>
        {error ? (
          <>
            <h1 id="approve-h">That did not work</h1>
            <p className="warn" role="alert">
              {error}
            </p>
            <button type="button" onClick={onClose}>
              Open AIsopach
            </button>
          </>
        ) : !view ? (
          <h1 id="approve-h" className="muted">
            Loading…
          </h1>
        ) : (
          <>
            <h1 id="approve-h">Let {view.clientName} use your AIsopach?</h1>
            <p>It will be able to:</p>
            <ul>
              {view.scopes.map((s) => (
                <li key={s.value}>{s.description}</li>
              ))}
            </ul>
            <p>It cannot change, save or delete anything, see another person's projects, or buy anything.</p>
            <p className="muted">
              What you approve lasts until {date(view.connectionExpiresAt)}; then the bot asks again. You can disconnect it
              sooner under Account. Signed in as {session.who()?.email ?? "you"}.
            </p>
            <p className="warn">
              Approve only if you just asked {view.clientName} to connect. What it reads goes to the company that runs it.
            </p>
            <div className="row">
              <button type="button" className="primary" disabled={busy} onClick={() => void decide(true)}>
                Approve
              </button>
              <button type="button" disabled={busy} onClick={() => void decide(false)}>
                Do not allow
              </button>
            </div>
            <p className="muted small">{DISCLAIMER_SHORT}</p>
          </>
        )}
      </section>
    </main>
  );
}

/** The bots this person connected, and how to connect one. */
export function Bots({ session }: { session: Session }) {
  const [list, setList] = useState<OAuthConnection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(BOTS[0]!.id);
  const load = () =>
    allConnections((c) => session.client.oauthConnections(c)).then(
      (l) => setList(l.filter((c) => live(c))),
      () => {
        setList([]);
        setError("Your connected bots could not be read. Try again in a minute.");
      },
    );
  useEffect(() => {
    void load();
  }, [session]);

  async function disconnect(c: OAuthConnection) {
    const name = c.clientName ?? c.oauthClientId;
    if (!confirm(`Disconnect ${name}? It stops working with your projects at once.`)) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await session.client.revokeOAuthConnection(c.id);
      setNote(`${name} is disconnected.`);
      await load();
    } catch {
      setError(`${name} could not be disconnected. Try again.`);
    } finally {
      setBusy(false);
    }
  }

  const bot = BOTS.find((b) => b.id === pick) ?? BOTS[0]!;
  const address = botAddress(API_BASE);
  return (
    <section className="panel" aria-labelledby="bots-h">
      <h2 id="bots-h">Connected bots</h2>
      <p className="muted">
        Your own bot can look through your projects and run reserves, cash flow, scenarios and reports on them. It can
        read and run, never change or save.
      </p>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      {note && <p className="notes">{note}</p>}
      {list === null ? (
        <p className="muted">Loading…</p>
      ) : list.length === 0 ? (
        !error && <p className="muted">No bot is connected.</p>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>Bot</th>
              <th>Connected</th>
              <th>Lasts until</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.id}>
                <td>{c.clientName ?? c.oauthClientId}</td>
                <td>{date(c.createdAt)}</td>
                <td>{date(c.expiresAt)}</td>
                <td>
                  <button type="button" disabled={busy} onClick={() => void disconnect(c)}>
                    Disconnect
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h3>Connect a bot</h3>
      <label className="field inline">
        <span>Which bot</span>
        <select value={pick} onChange={(e) => setPick(e.target.value)}>
          {BOTS.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      <p>
        Address <code>{address}</code>
        <br />
        Client ID <code>{bot.id}</code>
      </p>
      <ol>
        {bot.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <p className="muted small">Each approval lasts up to five days; the bot then asks again.</p>
    </section>
  );
}
