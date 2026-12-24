// The parts of the top bar that every module shares.

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { daysTo, gateNow, onGate } from "../exportgate.ts";
import type { HelpView } from "./HelpPanel.tsx";

/** The logo and the module's name. Pressing it goes to the person's modules, where there is such a page to go to. */
export function Brand({ product, onClick }: { product?: string; onClick?: () => void }) {
  const inside = (
    <>
      <img src="/mark.svg" alt="" width={28} height={28} />
      <span className="word">
        <b>AI</b>sopach
      </span>
      {product && <span className="product">{product}</span>}
    </>
  );
  return onClick ? (
    <button type="button" className="brand badgehit" onClick={onClick} title="Your modules">
      {inside}
    </button>
  ) : (
    <div className="brand">{inside}</div>
  );
}

/** Help, from anywhere: the Help button or F1 opens it on the screen in hand. */
export function useHelp() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<HelpView>("help");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F1") {
        e.preventDefault();
        setView("help");
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const show = (v: HelpView = "help") => {
    setView(v);
    setOpen(true);
  };
  return { open, view, setView, show, close: useCallback(() => setOpen(false), []) };
}

/** The person's account (licence, AI credit, passkeys, sign out), on every screen once signed in. */
export function AccountButton({ onClick, current }: { onClick: () => void; current?: boolean }) {
  const { trialEnds } = useSyncExternalStore(onGate, gateNow);
  const left = trialEnds ? daysTo(trialEnds) : 0;
  return (
    <button
      type="button"
      className="helpbtn"
      aria-current={current ? "page" : undefined}
      onClick={onClick}
      title="Your modules, AI credit, passkeys and sign out"
    >
      Account
      {trialEnds && <span className="trialdays">Trial: {left ? `${left} day${left === 1 ? "" : "s"} left` : "last day"}</span>}
    </button>
  );
}

export function HelpButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="helpbtn" onClick={onClick} title="How to use this screen, and send us a request or idea (F1)">
      <span aria-hidden="true">?</span> Help
    </button>
  );
}
