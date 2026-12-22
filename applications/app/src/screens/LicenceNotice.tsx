import { useEffect, useSyncExternalStore } from "react";
import { closeNotice, forgetLicence, gateNow, onGate } from "../exportgate.ts";
import { me } from "../live/api.ts";
import type { Session } from "../live/auth.ts";

const HOUR = 3_600_000;

/** Keeps the licence's standing current while the app is open, and says why when an export or print is stopped. */
export function LicenceNotice({ session, onAccount }: { session: Session; onAccount: () => void }) {
  const { ended, asked } = useSyncExternalStore(onGate, gateNow);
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
    void me(session).catch(() => {});
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", check);
      forgetLicence();
    };
  }, [session]);
  // Just renewed? Ask again before turning someone away; a good licence closes the notice by itself.
  useEffect(() => {
    if (!asked) return;
    void me(session).catch(() => {});
    const k = (e: KeyboardEvent) => e.key === "Escape" && closeNotice();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [asked, session]);
  if (!ended || !asked) return null;
  return (
    <div
      className="modal"
      role="dialog"
      aria-modal="true"
      aria-label="Licence ended"
      onMouseDown={(e) => e.target === e.currentTarget && closeNotice()}
    >
      <div className="modal-box licencenotice">
        <h2>Exporting and printing need a current licence</h2>
        <p>{ended}</p>
        <p className="muted">Your projects are safe, and you can still open and edit them.</p>
        <div className="row end">
          <button type="button" onClick={closeNotice}>
            Close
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
