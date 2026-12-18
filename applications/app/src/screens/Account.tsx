import { useEffect, useState } from "react";
import { type Me, checkout, dollars, me } from "../live/api.ts";
import type { Session } from "../live/auth.ts";

const TERM = {
  one_time: "one-time",
  annual: "per year",
  monthly: "per month",
} as const;
const credit = (micros: number) => dollars(Math.floor(micros / 10_000));

/** The licence, the AI credit balance, and buying either through Stripe Checkout. */
export function Account({
  session,
  onSignOut,
}: {
  session: Session;
  onSignOut: () => void;
}) {
  const [info, setInfo] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const back = new URLSearchParams(location.search).get("checkout");

  useEffect(() => {
    me(session).then(setInfo, (e: Error) => setError(e.message));
  }, [session]);

  async function buy(product: string) {
    setBusy(true);
    setError(null);
    try {
      location.assign((await checkout(session, product)).url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const lic = info?.licence;
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Account</p>
          <h1>Licence and AI credit</h1>
        </div>
        <button type="button" onClick={onSignOut}>
          Sign out
        </button>
      </section>
      {back === "done" && (
        <p className="notes">
          Thank you. Your purchase shows here once Stripe confirms it.
        </p>
      )}
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      {!info && !error && <p className="muted">Loading…</p>}
      {info && (
        <div className="two">
          <section className="panel">
            <h2>Licence</h2>
            {lic ? (
              <>
                <p>
                  {lic.plan.name}, {lic.status.replace("_", " ")}
                  {lic.paid_through ? `, paid through ${lic.paid_through}` : ""}
                </p>
                <p className="muted">
                  {lic.seats} seat{lic.seats === 1 ? "" : "s"}, {info.users} in
                  use.
                </p>
              </>
            ) : (
              <p className="muted">
                {info.reason?.message ?? "No licence yet."}
              </p>
            )}
            {!info.entitled &&
              (info.plan ? (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void buy("licence")}
                >
                  Buy {info.plan.name}, {dollars(info.plan.price_cents)}{" "}
                  {TERM[info.plan.term]}
                </button>
              ) : (
                <p className="muted">Licences go on sale soon.</p>
              ))}
          </section>
          <section className="panel">
            <h2>AI credit</h2>
            <p className="num big">{credit(info.creditMicros)}</p>
            <p className="muted">
              AI mapping, PDF and Word extraction and review draw on this
              balance.
            </p>
            <div className="row">
              {info.packs.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={busy || !info.entitled}
                  onClick={() => void buy(p.id)}
                >
                  Add {credit(p.credit_micros)} for {dollars(p.price_cents)}
                </button>
              ))}
            </div>
          </section>
        </div>
      )}
    </>
  );
}
