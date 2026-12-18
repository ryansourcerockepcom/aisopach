// Plain words for the industry's terms, and the small pieces every operator screen shares. A term is shown
// with a dotted underline; hovering or focusing it explains it in one sentence.
import type { ReactNode } from "react";
import { CASE_SET_LABEL, type CaseSet, caseSetsFor } from "./operators.ts";

export const GLOSSARY: Record<string, string> = {
  PV10: "Present value at 10%: future net cash flow, discounted at 10% a year, in today's money.",
  BOE: "Barrels of oil equivalent: gas converted at 6 mcf to 1 barrel so oil and gas add up.",
  "m³OE": "Cubic metres of oil equivalent: gas converted at the same 6 to 1 energy ratio as BOE.",
  "1P": "Proved reserves: reasonably certain to be produced (about a 90% chance of at least this much).",
  "2P": "Proved plus probable: the best estimate (about a 50% chance of at least this much).",
  "3P": "Proved, probable and possible: the high estimate (about a 10% chance of at least this much).",
  "1C": "Contingent resources, low estimate: discovered but not yet commercial.",
  "2C": "Contingent resources, best estimate.",
  "3C": "Contingent resources, high estimate.",
  "1U": "Prospective resources, low estimate: not yet discovered, before chance of discovery.",
  "2U": "Prospective resources, best estimate.",
  "3U": "Prospective resources, high estimate.",
  P90: "The low case: 90% of outcomes are at least this good.",
  P50: "The middle case: half the outcomes are better, half worse.",
  P10: "The high case: only 10% of outcomes are this good or better.",
  "Monte Carlo": "Run the book hundreds of times with prices, volumes and costs drawn at random within their ranges, and look at the spread.",
  Tornado: "Move one input at a time to its low and high value and see how far the value swings. Longest bar matters most.",
  "Type curve": "The typical production profile of a well in an area, built from wells already producing, used to forecast wells not yet drilled.",
  EUR: "Estimated ultimate recovery: everything a well will produce over its life.",
  "Net cash flow": "Revenue less taxes, operating costs and capital, your share, undiscounted.",
  Analog: "A producing well used as a guide for wells not yet drilled nearby.",
  PDP: "Proved developed producing: wells on production today.",
  PDNP: "Proved developed non-producing: wells drilled but shut in or waiting on a fix or pipeline.",
  PUD: "Proved undeveloped: locations not yet drilled that are reasonably certain to be.",
  "Contingent resources": "Oil and gas that has been found but is not yet commercial, for example waiting on a market or approval.",
  "Prospective resources": "Oil and gas not yet discovered, estimated before drilling and before the chance of finding it.",
  "Working interest": "A share of a well that pays its share of the costs and receives its share of production after royalties.",
  "NRI": "Net revenue interest: the share of production revenue an owner receives after royalties.",
  Royalty: "A share of production paid free of drilling and operating costs. Mineral owners hold royalties.",
  ORRI: "Overriding royalty: a royalty carved out of a working interest that ends when the lease ends.",
  "Borrowing base": "How much a bank will lend against the reserves: their value on the bank's prices, risked by category, times an advance rate.",
  Rollforward: "Last booking's reserves, plus every change since (revisions, new wells, purchases), less production and sales, equals today's.",
  Lookback: "Last year's forecast set against what the wells actually produced.",
  "Effective date": "The date the evaluation is as of. Production before it is history; after it is forecast.",
  "Decline curve": "How a well's rate falls over time. The app fits one to each well's history (Arps).",
  SEC: "The US Securities and Exchange Commission's rules for reporting reserves. Reserves only, on 12-month average prices.",
  "SPE-PRMS": "The industry's Petroleum Resources Management System: reserves, contingent and prospective resources.",
};

/** A term with its plain-words meaning on hover and focus. */
export function Term({ k, children }: { k: string; children?: ReactNode }) {
  const tip = GLOSSARY[k];
  if (!tip) return <>{children ?? k}</>;
  return (
    <span className="term" tabIndex={0} title={tip} aria-label={`${typeof children === "string" ? children : k}: ${tip}`}>
      {children ?? k}
    </span>
  );
}

/** Which cumulative class a screen runs on. */
export function CaseSetPicker({
  value,
  onChange,
  mode,
  counts,
}: {
  value: CaseSet;
  onChange: (s: CaseSet) => void;
  mode: "sec" | "prms";
  counts: Record<CaseSet, number>;
}) {
  return (
    <label className="field inline">
      <span>Which cases</span>
      <select value={value} onChange={(e) => onChange(e.target.value as CaseSet)}>
        {caseSetsFor(mode).map((s) => (
          <option key={s} value={s} disabled={!counts[s]}>
            {CASE_SET_LABEL[s]} · {counts[s]} case{counts[s] === 1 ? "" : "s"}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The answer, first and large, before any table. */
export function Answer({ children }: { children: ReactNode }) {
  return <p className="answer">{children}</p>;
}
