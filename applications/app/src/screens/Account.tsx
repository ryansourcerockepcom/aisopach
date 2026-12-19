import { useEffect, useState } from "react";
import { type Me, type Plan, checkout, dollars, me } from "../live/api.ts";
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
  onAdmin,
}: {
  session: Session;
  onSignOut: () => void;
  /** Opens the admin panel; shown only to the admin. */
  onAdmin?: () => void;
}) {
  const [info, setInfo] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const back = new URLSearchParams(location.search).get("checkout");

  useEffect(() => {
    me(session).then(setInfo, (e: Error) => setError(e.message));
  }, [session]);

  async function buy(product: string, plan?: string) {
    setBusy(true);
    setError(null);
    try {
      location.assign((await checkout(session, product, { plan })).url);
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
        <div className="row">
          {info?.isAdmin && onAdmin && (
            <button type="button" onClick={onAdmin}>
              Admin panel
            </button>
          )}
          <button type="button" onClick={onSignOut}>
            Sign out
          </button>
        </div>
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
            {info.isAdmin && (
              <p className="muted small">You are the admin: the app is yours to use without a licence.</p>
            )}
            {!info.entitled && <Plans plans={info.plans ?? (info.plan ? [info.plan] : [])} busy={busy} buy={buy} />}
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

/** Monthly and annual side by side, with what the annual one saves; a promo code goes in on Stripe's page. */
function Plans({
  plans,
  busy,
  buy,
}: {
  plans: Plan[];
  busy: boolean;
  buy: (product: string, plan?: string) => void;
}) {
  if (!plans.length) return <p className="muted">Licences go on sale soon.</p>;
  const monthly = plans.find((p) => p.term === "monthly");
  const annual = plans.find((p) => p.term === "annual");
  const saves =
    monthly && annual && annual.price_cents < monthly.price_cents * 12
      ? Math.round((1 - annual.price_cents / (monthly.price_cents * 12)) * 100)
      : 0;
  return (
    <>
      <div className="row">
        {plans.map((p) => (
          <button key={p.id} type="button" className="primary" disabled={busy} onClick={() => buy("licence", p.id)}>
            {p.term === "annual" ? "Annual" : p.term === "monthly" ? "Monthly" : p.name}: {dollars(p.price_cents)}{" "}
            {TERM[p.term]}
            {p.term === "annual" && saves > 0 ? ` (save ${saves}%)` : ""}
          </button>
        ))}
      </div>
      {monthly && (
        <p className="muted small">
          Have a promo code? Choose Monthly, then enter the code on the checkout page under "Add promotion code". With a
          free month nothing is charged and no card is needed.
        </p>
      )}
    </>
  );
}
