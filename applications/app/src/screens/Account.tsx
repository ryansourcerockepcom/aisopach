import { useEffect, useState } from "react";
import { type Me, type Plan, checkout, dollars, me } from "../live/api.ts";
import { longDay } from "../exportgate.ts";
import type { Session } from "../live/auth.ts";
import { Bots } from "./Bots.tsx";
import type { Passkey, Profile } from "../../../../services/lambdas/shared-auth/ui/src/client.ts";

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
  // Back from Stripe: read once, then taken off the address so a reload or a later visit doesn't say it again.
  const [back] = useState(() => new URLSearchParams(location.search).get("checkout"));
  useEffect(() => {
    if (!back) return;
    const u = new URL(location.href);
    u.searchParams.delete("checkout");
    history.replaceState(history.state, "", u);
  }, [back]);

  useEffect(() => {
    me(session).then(setInfo, (e: Error) => setError(e.message));
  }, [session]);

  async function buy(product: string, plan?: string, seats?: number) {
    setBusy(true);
    setError(null);
    try {
      location.assign((await checkout(session, product, { plan, seats })).url);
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
          <h1>Your account</h1>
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
      {back === "cancelled" && <p className="notes">Checkout was cancelled. Nothing was charged.</p>}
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
                {lic.plan.id === "trial" && lic.paid_through ? (
                  <p>
                    {info.entitled
                      ? `Free trial, through ${longDay(lic.paid_through)}. After that you need a licence to get into your account.`
                      : `Your free trial ended on ${longDay(lic.paid_through)}.`}
                  </p>
                ) : (
                <p>
                  {lic.plan.name}, {lic.status.replace("_", " ")}
                  {lic.paid_through ? `, ${lic.plan.id === "free" ? "free" : "paid"} through ${lic.paid_through}` : ""}
                </p>
                )}
                {info.access?.state === "grace" && (
                  <p className="warn">
                    This licence has ended, so importing, exporting and printing are off.
                    {info.access.until &&
                      ` Renew by ${longDay(info.access.until)}, or your access will be blocked and your account and data can be deleted.`}
                  </p>
                )}
                {lic.plan.id !== "trial" && (
                  <p className="muted">
                    {lic.seats} seat{lic.seats === 1 ? "" : "s"}, {info.users} in
                    use.
                  </p>
                )}
              </>
            ) : (
              <p className="muted">
                {info.reason?.message ?? "No licence yet."}
              </p>
            )}
            {info.isAdmin && (
              <p className="muted small">You are the admin: the app is yours to use without a licence.</p>
            )}
            {(!info.entitled || lic?.plan.id === "trial") && !info.isAdmin && <Plans plans={info.plans ?? (info.plan ? [info.plan] : [])} busy={busy} buy={buy} />}
            {info.entitled && info.products && !info.products.reserves && (
              <p className="muted small">
                Your plan opens PayZone. AIsopach Reserves includes PayZone: to move up, cancel the PayZone plan under
                billing, then choose a Reserves plan here when it ends.
              </p>
            )}
          </section>
          <section className="panel">
            <h2>AI credit</h2>
            <p className="num big">{credit(info.creditMicros)}</p>
            <p className="muted">
              AI mapping, PDF and Word extraction and review draw on this
              balance.
            </p>
            {!info.entitled && info.packs.length > 0 && (
              <p className="muted small">Credit can be added once you have a licence.</p>
            )}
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
      <div className="two">
        <You session={session} />
        <Passkeys session={session} />
      </div>
      <Bots session={session} />
    </>
  );
}

/** The person: their name (shown to teammates and in the change history) and the e-mail they sign in with. A new
 * e-mail takes a code sent to the current address, then one sent to the new address. */
function You({ session }: { session: Session }) {
  const [p, setP] = useState<Profile | null>(null);
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Changing e-mail: the new address typed, then the code from the current inbox, then the code from the new one.
  const [mail, setMail] = useState<{ at: "idle" | "new" | "current" | "verify-new"; to: string; code: string }>({ at: "idle", to: "", code: "" });

  const load = () =>
    session.client.profile().then((x) => {
      setP(x);
      setFirst(x.firstName);
      setLast(x.lastName);
    });
  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [session]);

  async function run(f: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await f();
    } catch (e) {
      setError((e as Error).message || "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  const changed = !!p && (first.trim() !== p.firstName || last.trim() !== p.lastName);
  return (
    <section className="panel" aria-labelledby="you-h">
      <h2 id="you-h">You</h2>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      {note && <p className="notes">{note}</p>}
      {!p ? (
        !error && <p className="muted">Loading…</p>
      ) : (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await session.client.saveProfile(first.trim(), last.trim());
                await load();
                setNote("Name saved.");
              });
            }}
          >
            <div className="row">
              <label className="field">
                <span>First name</span>
                <input value={first} maxLength={100} autoComplete="given-name" onChange={(e) => setFirst(e.target.value)} />
              </label>
              <label className="field">
                <span>Last name</span>
                <input value={last} maxLength={100} autoComplete="family-name" onChange={(e) => setLast(e.target.value)} />
              </label>
            </div>
            <button type="submit" disabled={busy || !changed || !first.trim()}>
              Save name
            </button>
          </form>
          <p>
            <span className="muted">Signs in as</span> <b>{p.email}</b>
          </p>
          {mail.at === "idle" && (
            <button type="button" className="link" onClick={() => setMail({ at: "new", to: "", code: "" })}>
              Change e-mail
            </button>
          )}
          {mail.at !== "idle" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  if (mail.at === "new") {
                    await session.client.startEmailChange(mail.to.trim());
                    setMail({ ...mail, at: "current", code: "" });
                    setNote(`We sent a code to ${p.email}. Enter it to confirm the change is yours.`);
                  } else if (mail.at === "current") {
                    await session.client.verifyEmailChange("verify-current", mail.code.trim());
                    setMail({ ...mail, at: "verify-new", code: "" });
                    setNote(`Now enter the code we sent to ${mail.to.trim()}.`);
                  } else {
                    await session.client.verifyEmailChange("verify-new", mail.code.trim());
                    setMail({ at: "idle", to: "", code: "" });
                    await load();
                    setNote("E-mail changed. Use the new address next time you sign in.");
                  }
                });
              }}
            >
              {mail.at === "new" ? (
                <label className="field">
                  <span>New e-mail</span>
                  <input type="email" required autoComplete="email" value={mail.to} onChange={(e) => setMail({ ...mail, to: e.target.value })} />
                </label>
              ) : (
                <label className="field">
                  <span>Code sent to {mail.at === "current" ? p.email : mail.to.trim()}</span>
                  <input
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    autoComplete="one-time-code"
                    value={mail.code}
                    onChange={(e) => setMail({ ...mail, code: e.target.value })}
                  />
                </label>
              )}
              <div className="row">
                <button type="submit" className="primary" disabled={busy}>
                  {mail.at === "new" ? "Send a code to my current e-mail" : "Confirm code"}
                </button>
                {mail.at !== "new" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await session.client.verifyEmailChange(mail.at === "current" ? "resend-current" : "resend-new");
                        setNote("A new code is on its way.");
                      })
                    }
                  >
                    Send a new code
                  </button>
                )}
                <button type="button" className="link" disabled={busy} onClick={() => setMail({ at: "idle", to: "", code: "" })}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}

/** A name the person will recognise in the list, from the device the passkey is made on. */
function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /Windows/.test(ua)
    ? "Windows"
    : /iPhone|iPad/.test(ua)
      ? "iPhone or iPad"
      : /Mac/.test(ua)
        ? "Mac"
        : /Android/.test(ua)
          ? "Android"
          : /Linux/.test(ua)
            ? "Linux"
            : "This device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return browser ? `${os}, ${browser}` : os;
}

const day = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};

/** Passkeys for signing in: the ones this account has, add one on this device (Windows Hello, Touch ID, a phone or a
 * security key), or remove one. The shared sign-in module keeps them; the sign-in page offers them first. */
function Passkeys({ session }: { session: Session }) {
  const [keys, setKeys] = useState<Passkey[] | null>(null);
  const [name, setName] = useState(deviceName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const supported = typeof window !== "undefined" && "PublicKeyCredential" in window && !!navigator.credentials;

  const load = () =>
    session.client.passkeys().then(setKeys, (e: Error) => {
      setKeys([]);
      setError(e.message);
    });
  useEffect(() => {
    void load();
  }, [session]);

  async function run(f: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await f();
      await load();
    } catch (e) {
      const m = (e as Error).message || "That did not work.";
      // The browser's own "cancelled" or "not allowed" when the person closes the prompt.
      setError(/NotAllowed|cancel|abort|timed out/i.test(`${(e as Error).name} ${m}`) ? "The passkey prompt was closed before it finished. Nothing was changed." : m);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="passkeys-h">
      <h2 id="passkeys-h">Passkeys</h2>
      <p className="muted">
        A passkey signs you in with your fingerprint, face, PIN or phone instead of an e-mailed code. Add one on each
        computer or phone you use. The sign-in page offers it first; the e-mailed code still works.
      </p>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      {note && <p className="notes">{note}</p>}
      {keys === null ? (
        <p className="muted">Loading…</p>
      ) : keys.length === 0 ? (
        <p className="muted">No passkeys yet.</p>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>Name</th>
              <th>Added</th>
              <th>Last used</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.credentialId}>
                <td>{k.friendlyName}</td>
                <td>{day(k.createdAt)}</td>
                <td>{k.lastUsedAt ? day(k.lastUsedAt) : "Not yet"}</td>
                <td>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (!confirm(`Remove the passkey "${k.friendlyName}"? You can still sign in with an e-mailed code.`)) return;
                      void run(async () => {
                        await session.client.removePasskey(k.credentialId);
                        setNote(`Removed "${k.friendlyName}".`);
                      });
                    }}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {supported ? (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            const n = name.trim() || deviceName();
            void run(async () => {
              await session.client.registerPasskey(n);
              setNote(`Passkey "${n}" added. Next time, choose "Use a passkey" on the sign-in page.`);
            });
          }}
        >
          <label className="field inline">
            <span>Name</span>
            <input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
          </label>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Waiting for your device…" : "Add a passkey on this device"}
          </button>
        </form>
      ) : (
        <p className="muted small">This browser cannot make passkeys. Try a current Chrome, Edge, Safari or Firefox.</p>
      )}
    </section>
  );
}

/** Monthly and annual side by side, priced per user, with what the annual one saves; a promo code goes in on
 * Stripe's page. */
function Plans({
  plans,
  busy,
  buy,
}: {
  plans: Plan[];
  busy: boolean;
  buy: (product: string, plan?: string, seats?: number) => void;
}) {
  const [users, setUsers] = useState(1);
  if (!plans.length) return <p className="muted">Licences go on sale soon.</p>;
  const payzone = plans.find((p) => p.product === "payzone");
  plans = plans.filter((p) => p.product !== "payzone");
  const monthly = plans.find((p) => p.term === "monthly");
  const annual = plans.find((p) => p.term === "annual");
  const perUser = plans.some((p) => p.seats === "per_user");
  const saves =
    monthly && annual && annual.price_cents < monthly.price_cents * 12
      ? Math.round((1 - annual.price_cents / (monthly.price_cents * 12)) * 100)
      : 0;
  const each = (p: Plan) => (p.seats === "per_user" ? " per user" : "");
  return (
    <>
      {perUser && (
        <label className="field inline">
          <span>Users</span>
          <input
            type="number"
            min={1}
            max={500}
            style={{ width: "6em" }}
            value={users}
            onChange={(e) => setUsers(Math.min(500, Math.max(1, Math.floor(Number(e.target.value) || 1))))}
          />
        </label>
      )}
      <div className="row">
        {plans.map((p) => (
          <button
            key={p.id}
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => buy("licence", p.id, p.seats === "per_user" ? users : undefined)}
          >
            {p.term === "annual" ? "Annual" : p.term === "monthly" ? "Monthly" : p.name}: {dollars(p.price_cents)}
            {each(p)} {TERM[p.term]}
            {p.term === "annual" && saves > 0 ? ` (save ${saves}%)` : ""}
          </button>
        ))}
      </div>
      {perUser && users > 1 && (
        <p className="muted small">
          For {users} users:{" "}
          {plans
            .map((p) => `${dollars(p.price_cents * (p.seats === "per_user" ? users : 1))} ${TERM[p.term]}`)
            .join(" or ")}
          .
        </p>
      )}
      {payzone && (
        <div className="pzplan">
          <p>
            <b>PayZone only.</b> Just the AI data-room evaluations, without the reserves app. Each evaluation is charged
            from your AI credit as it runs. Reserves plans include PayZone.
          </p>
          <button
            type="button"
            className="pzbtn"
            disabled={busy}
            onClick={() => buy("licence", payzone.id, payzone.seats === "per_user" ? users : undefined)}
          >
            PayZone: {dollars(payzone.price_cents)}
            {each(payzone)} {TERM[payzone.term]}
          </button>
        </div>
      )}
      {monthly && (
        <p className="muted small">
          Have a promo code? Choose Monthly, then enter the code on the checkout page under "Add promotion code". With a
          free month nothing is charged and no card is needed.
        </p>
      )}
    </>
  );
}
