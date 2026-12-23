// The first page after sign-in: the modules this account has, and the ones it can add. One account, one sign-in; each
// module is an add-on with its own licence.
import { type ReactNode, useEffect, useState } from "react";
import { daysTo, longDay } from "../exportgate.ts";
import { type Me, dollars, me } from "../live/api.ts";
import type { Session } from "../live/auth.ts";
import { COMING, invited, MODULES, type ModuleId, type ModuleState, moduleStates, plansFor, usable } from "../modules.ts";
import { CorestakeMark } from "./corestake/Mark.tsx";
import { PayZoneMark } from "./PayZone.tsx";

/** Forecast's mark: a well's decline. */
function ForecastMark({ size }: { size: number }) {
  return (
    <svg className="pzmark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="8" fill="#0e1613" stroke="#34e27a" strokeWidth="2" />
      <path d="M7 6v19h19" fill="none" stroke="#4a5f55" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M9 8c2 9 7 12.5 16 13.5" fill="none" stroke="#34e27a" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}
const MARK: Record<ModuleId, (size: number) => ReactNode> = {
  reserves: (n) => <ForecastMark size={n} />,
  payzone: (n) => <PayZoneMark size={n} />,
  corestake: (n) => <CorestakeMark size={n} />,
};
export const ModuleMark = ({ id, size = 40 }: { id: ModuleId; size?: number }) => MARK[id](size);

/** Where a module stands on this account, in a few words. */
export function standing(m: ModuleState, info: Me): { text: string; tone: "" | "green" | "amber" } {
  if (info.isAdmin) return { text: "Yours as the admin", tone: "green" };
  if (invited(info, m)) return { text: "Invited to a company's desk", tone: "green" };
  const l = m.licence;
  if (m.state === "grace") return { text: m.until ? `Ended. Renew by ${longDay(m.until)}` : "Ended", tone: "amber" };
  if (m.state === "locked" || !m.entitled) return { text: l ? (l.plan.id === "trial" ? "Trial over" : "Ended") : "Not added", tone: l ? "amber" : "" };
  if (l?.plan.id === "trial" && l.paid_through) {
    const left = daysTo(l.paid_through);
    return { text: `Free trial, ${left ? `${left} day${left === 1 ? "" : "s"} left` : "last day"}`, tone: "amber" };
  }
  if (l && m.id === "payzone" && (l.plan.product ?? "reserves") === "reserves") return { text: "Included with Forecast", tone: "green" };
  if (l?.plan.id === "free") return { text: l.paid_through ? `Free through ${longDay(l.paid_through)}` : "Free", tone: "green" };
  return { text: l?.paid_through ? `Paid through ${longDay(l.paid_through)}` : "Active", tone: "green" };
}

export function ModulesScreen({ session, onOpen, onAdd }: { session: Session; onOpen: (m: ModuleId) => void; onAdd: (m: ModuleId) => void }) {
  const [info, setInfo] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    me(session).then(setInfo, (e: Error) => setError(e.message));
  }, [session]);
  const can = info ? usable(info) : [];
  const states = info ? moduleStates(info) : [];
  const card = (m: (typeof MODULES)[number]) => {
    const s = states.find((x) => x.id === m.id);
    if (!info || !s) return null;
    const mine = can.includes(m.id);
    const at = standing(s, info);
    const plans = plansFor(info.plans ?? [], m.id);
    const from = plans.find((p) => p.term === "monthly") ?? plans[0];
    // PayZone that came with Forecast comes back with it: Forecast's own card has the button.
    const own = !s.licence || (s.licence.plan.product ?? "reserves") === m.id;
    return (
      <li key={m.id} className={`panel modcard${mine ? "" : " modoff"}`} data-module={m.id}>
        <ModuleMark id={m.id} />
        <h3>{m.name}</h3>
        <p>{m.what}</p>
        <span className={`chip ${at.tone}`}>{at.text}</span>
        <div className="row">
          {mine && (
            <button type="button" className="primary" onClick={() => onOpen(m.id)}>
              Open {m.name}
            </button>
          )}
          {from && (!mine || (s.state === "grace" && own)) && (
            <button type="button" className={mine ? "" : "primary"} onClick={() => onAdd(m.id)}>
              {s.licence && s.licence.plan.id !== "trial" ? "Renew" : "Add"} {m.name}
            </button>
          )}
          {!mine && <span className="muted small">{from ? `${dollars(from.price_cents)} ${from.term === "annual" ? "a year" : "a month"}${from.seats === "per_user" ? " per user" : ""}` : "On sale soon"}</span>}
        </div>
      </li>
    );
  };
  const others = MODULES.filter((m) => !can.includes(m.id));
  return (
    <>
      <section className="head">
        <div>
          <h1>Your modules</h1>
          <p className="lede">One account for all of AIsopach. Open what you have, and add another whenever you need it.</p>
        </div>
      </section>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      {!info && !error && <p className="muted">Loading…</p>}
      {info && (
        <>
          <ul className="modgrid">{MODULES.filter((m) => can.includes(m.id)).map(card)}</ul>
          {others.length > 0 && (
            <>
              <h2>Add a module</h2>
              <ul className="modgrid">{others.map(card)}</ul>
            </>
          )}
          <h2>Coming soon</h2>
          <ul className="modsoon">
            {COMING.map((c) => (
              <li key={c.name}>
                <b>{c.name}</b> <span className="muted">{c.what}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
