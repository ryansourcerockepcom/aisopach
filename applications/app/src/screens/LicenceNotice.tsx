import { useEffect, useState, useSyncExternalStore } from "react";
import { closeNotice, daysTo, gateNow, guardImports, longDay, onGate } from "../exportgate.ts";
import { moduleName } from "../modules.ts";
import { me } from "../live/api.ts";
import type { Session } from "../live/auth.ts";
import { Account } from "./Account.tsx";

const HOUR = 3_600_000;

/**
 * Keeps the licence's standing current while the app is open. Once a licence has ended it says so at every sign-in, with
 * the last day to renew, and again when an import, export or print is stopped.
 */
export function LicenceNotice({ session, onAccount }: { session: Session; onAccount: () => void }) {
  const { state, module, why, until, notice } = useSyncExternalStore(onGate, gateNow);
  // Back from paying: Stripe's word can take a few seconds to reach the account, so ask often for a couple of minutes.
  const [paid] = useState(() => new URLSearchParams(location.search).get("checkout") === "done");
  useEffect(() => guardImports(document), []);
  // A licence can run out, or be renewed in another tab, while this one stays open. `me` notes each answer.
  useEffect(() => {
    let last = Date.now();
    const check = () => {
      if (document.hidden || Date.now() - last < HOUR) return;
      last = Date.now();
      void me(session).catch(() => {});
    };
    const t = setInterval(check, HOUR / 6);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", check);
    };
  }, [session]);
  // Whatever they bought, ask until the account says every module it had is good again.
  const over = state !== "open" || !!module;
  useEffect(() => {
    if (!paid || !over) return;
    let n = 0;
    const t = setInterval(() => {
      if (++n > 40) clearInterval(t);
      else void me(session).catch(() => {});
    }, 3000);
    return () => clearInterval(t);
  }, [paid, over, session]);
  // Just renewed? Ask again before turning someone away; a good licence closes the notice by itself.
  useEffect(() => {
    if (!notice) return;
    if (notice === "stopped") void me(session).catch(() => {});
    const k = (e: KeyboardEvent) => e.key === "Escape" && closeNotice();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [notice, session]);
  if (state === "locked" || !module || !notice || (paid && notice === "sign-in")) return null;
  const name = moduleName(module);
  const left = until ? daysTo(until) : null;
  return (
    <div
      className="modal"
      role="dialog"
      aria-modal="true"
      aria-label="Licence ended"
      onMouseDown={(e) => e.target === e.currentTarget && closeNotice()}
    >
      <div className="modal-box licencenotice">
        <h2>{notice === "stopped" ? `Importing, exporting and printing need a current ${name} licence` : `Your ${name} licence has ended`}</h2>
        {until ? (
          <p>
            <b>
              Renew by {longDay(until)} ({left ? `${left} day${left === 1 ? "" : "s"} left` : "today is the last day"}).
            </b>{" "}
            After that {name} will be blocked, and once nothing on your account is licensed, the account and its data can be deleted.
          </p>
        ) : (
          <p>{why}</p>
        )}
        <p className="muted">
          Until you renew, you can open and edit your work in {name}, but importing, exporting and printing are off there.
        </p>
        <div className="row end">
          <button type="button" onClick={closeNotice}>
            Not now
          </button>
          <button
            type="button"
            className="primary"
            autoFocus
            onClick={() => {
              closeNotice();
              onAccount();
            }}
          >
            Renew the licence
          </button>
        </div>
      </div>
    </div>
  );
}

/** All that opens once a trial, or the days to renew a licence, have run out: why, and the account page to buy on. */
export function LockedScreen({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  const { why } = useSyncExternalStore(onGate, gateNow);
  return (
    <div className="shell">
      <header className="top">
        <div className="brand">
          <img src="/mark.svg" alt="" width={28} height={28} />
          <span className="word">
            <b>AI</b>sopach
          </span>
        </div>
      </header>
      <main className="page" id="content" tabIndex={-1}>
        <section className="panel lockedpanel" role="status">
          <h1>Your account is locked</h1>
          <p>{why}</p>
          <p className="muted">You get back in as soon as you have a licence for any module. Choose one below.</p>
        </section>
        <Account session={session} onSignOut={onSignOut} />
      </main>
    </div>
  );
}
