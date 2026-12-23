// Writing to the ledger: issuing, granting, cancelling, converting, exercising, legends, stops and splits, each in one dialog.

import { useState } from "react";
import { addMonths } from "../../corestake/dates.ts";
import { exercisable, nextNo, PREFIX, prefixOf, poolLeft, q6, replay, type Security } from "../../corestake/ledger.ts";
import { type Action, type Form, type Holder, newHolder, newId } from "../../corestake/model.ts";
import { nameOf, secLabel } from "../../corestake/reports.ts";
import { LEDGER, type Ctx, Dialog, HolderPick, N, Num, Pick, price, Text, Tick, usd, Why } from "./ui.tsx";

export type Act = "issue" | "grant" | "note" | "cancel" | "repurchase" | "convert" | "exercise" | "replace" | "legend" | "stop" | "unstop" | "leave" | "split" | "authorize" | "pool";
export const ACT: Record<Act, string> = {
  issue: "Issue shares or units", grant: "Grant options, warrants or RSUs", note: "Add a SAFE or note", cancel: "Cancel", repurchase: "Buy back", convert: "Convert", exercise: "Exercise",
  replace: "Replace a lost certificate", legend: "Change legends", stop: "Place a stop", unstop: "Lift the stop", leave: "End vesting", split: "Split a class", authorize: "Change authorized", pool: "Change a plan's reserve",
};
const EXEMPT = ["Rule 506(b)", "Rule 506(c)", "Section 4(a)(2)", "Rule 701", "Regulation S", "Regulation A", "Rule 504", "Intrastate"];

export function ActDialog({ c, act, sec, onClose }: { c: Ctx; act: Act; sec?: Security; onClose: () => void }) {
  const { book, on } = c;
  const st = replay(book);
  const stockClasses = book.classes;
  const [date, setDate] = useState(on);
  const [memo, setMemo] = useState("");
  const [holderId, setHolder] = useState(c.aim.holder ?? "");
  const [fresh, setFresh] = useState("");
  const [classId, setClass] = useState(act === "convert" ? (book.classes.find((k) => k.id === sec?.classId)?.convertsTo || (book.classes[0]?.id ?? "")) : (book.classes[0]?.id ?? ""));
  const from = book.classes.find((k) => k.id === sec?.classId);
  const [qty, setQty] = useState(sec ? (act === "exercise" ? exercisable(sec, on) : sec.qty) : 0);
  const [each, setEach] = useState(act === "repurchase" ? (sec?.price ?? 0) : 0);
  const [into, setInto] = useState(sec && from?.kind === "preferred" ? q6(sec.qty * from.ratio) : 0);
  const [form, setForm] = useState<Form>("book");
  const [legends, setLegends] = useState<string[]>(act === "legend" || act === "convert" ? (sec?.legends ?? []) : ["restricted"]);
  const [exemption, setExemption] = useState(EXEMPT[0]!);
  const [approved, setApproved] = useState("");
  const [planId, setPlan] = useState(act === "grant" || act === "pool" ? (book.plans[0]?.id ?? "") : "");
  const [vest, setVest] = useState(act === "grant");
  const [v, setV] = useState({ start: on, months: 48, cliff: 12, every: 1 });
  const [kind, setKind] = useState<"iso" | "nso" | "warrant" | "rsu">("iso");
  const [paper, setPaper] = useState<"safe" | "note">("safe");
  const [more, setMore] = useState({ expires: addMonths(on, 120), fair: 0, cap: 0, discount: 0, rate: 0, matures: "", num: 2, den: 1, limit: 0 });
  const [who, setWho] = useState(book.company.authorized[0] ?? "");
  const [reason, setReason] = useState("");
  const [why, setWhy] = useState("");
  const set = <K extends keyof typeof more>(k: K) => (x: (typeof more)[K]) => setMore((m) => ({ ...m, [k]: x }));
  const units = book.classes.find((k) => k.id === classId)?.kind;
  const word = units === "units" || units === "profits" ? "Units" : "Shares";
  const part = !!sec && qty < sec.qty;
  const newSec = (prefix: string, skip = 0) => ({ secId: newId("s"), no: nextNo(book, prefix, skip) });

  const save = () => {
    let hid = holderId;
    let add: Holder | null = null;
    if (["issue", "grant", "note"].includes(act)) {
      if (fresh.trim()) {
        add = newHolder(fresh.trim(), { added: on, relationship: act === "grant" ? "employee" : "investor" });
        hid = add.id;
      }
      if (!hid) return setWhy("Pick a holder, or type a new one's name.");
    }
    const base = { date, ...(memo.trim() ? { memo: memo.trim() } : {}) };
    const vesting = vest ? { vesting: v } : {};
    const k = book.classes.find((x) => x.id === classId);
    let a: Action;
    if (act === "issue") a = { type: "issue", sec: newSec(k?.prefix ?? "CS"), holderId: hid, classId, qty, price: each, form, legends, exemption, approved, ...(planId ? { planId } : {}), ...vesting };
    else if (act === "grant") a = { type: "grant", sec: newSec(PREFIX[kind]!), holderId: hid, kind, classId, qty, strike: kind === "rsu" ? 0 : each, expires: more.expires, approved, ...(planId && kind !== "warrant" ? { planId } : {}), ...vesting, fairValue: more.fair };
    else if (act === "note") a = { type: "note", sec: newSec(PREFIX[paper]!), holderId: hid, kind: paper, amount: qty, cap: more.cap, discount: more.discount, rate: paper === "note" ? more.rate : 0, matures: paper === "note" ? more.matures : "", approved };
    else if (act === "split") a = { type: "split", classId, num: more.num, den: more.den };
    else if (act === "authorize") a = { type: "authorize", classId, authorized: more.limit || null, approved };
    else if (act === "pool") a = { type: "pool", planId, reserved: more.limit, approved };
    else {
      if (!sec) return;
      const p = prefixOf(book, sec);
      const balance = part ? { balance: newSec(p, act === "convert" && k?.prefix === p ? 1 : 0) } : {};
      if (act === "cancel") a = { type: "cancel", secId: sec.id, qty, reason, ...(sec.kind === "stock" ? balance : {}) };
      else if (act === "repurchase") a = { type: "repurchase", secId: sec.id, qty, price: each, ...balance };
      else if (act === "convert") a = { type: "convert", secId: sec.id, qty, classId, newQty: into, sec: newSec(k?.prefix ?? "CS"), form, legends, ...(sec.kind === "stock" ? balance : {}) };
      else if (act === "exercise") a = { type: "exercise", secId: sec.id, qty, sec: newSec(from?.prefix ?? "CS"), form, legends, paid: q6(qty * sec.price) };
      else if (act === "replace") a = { type: "replace", secId: sec.id, sec: newSec(p), form, reason };
      else if (act === "legend") a = { type: "legend", secId: sec.id, legends, basis: reason, instructedBy: who };
      else if (act === "stop" || act === "unstop") a = { type: act, secId: sec.id, reason };
      else a = { type: "leave", secId: sec.id };
      if (["cancel", "replace", "legend", "stop", "unstop"].includes(act) && !reason.trim()) return setWhy("Say why. It stays on the record.");
      if (act === "legend" && !who.trim()) return setWhy("Say who directed the change.");
    }
    if (add) {
      const h = add;
      c.change((b) => ({ ...b, holders: [...b.holders, h] }), h.name, "Added as a holder");
    }
    const no = c.post([{ ...a, ...base }]);
    if (no) {
      if (add) {
        const id = add.id;
        c.change((b) => ({ ...b, holders: b.holders.filter((h) => h.id !== id), activity: b.activity.slice(0, -1) }));
      }
      return setWhy(no);
    }
    c.say(`Written to the ${LEDGER} ledger.`);
    onClose();
  };
  const isNew = act === "issue" || act === "grant" || act === "note";
  const partOf = !!sec && ["cancel", "repurchase", "convert", "exercise"].includes(act);
  const classes = <Pick label="Class" value={classId} set={setClass} options={stockClasses.map((k) => [k.id, k.name] as const)} />;
  const legendBox = (
    <fieldset className="lrset">
      <legend>Legends</legend>
      {book.legends.map((l) => (
        <Tick key={l.id} label={l.name} on={legends.includes(l.id)} set={(x) => setLegends((s) => (x ? [...s, l.id] : s.filter((i) => i !== l.id)))} />
      ))}
    </fieldset>
  );
  return (
    <Dialog title={sec ? `${ACT[act]}: ${sec.no}` : ACT[act]} onClose={onClose}>
      {sec && (
        <p className="lrdim">
          {N(sec.qty)} {secLabel(book, sec)} held by {nameOf(book, sec.holderId)}
        </p>
      )}
      <div className="lrgrid">
        {isNew && (
          <>
            <HolderPick label="Holder" book={book} value={holderId} set={setHolder} />
            <Text label="Or a new holder" value={fresh} set={setFresh} wide placeholder="Name exactly as registered" />
          </>
        )}
        {act === "grant" && <Pick label="Kind" value={kind} set={setKind} options={[["iso", "Incentive stock option"], ["nso", "Option (NSO)"], ["rsu", "RSU"], ["warrant", "Warrant"]]} />}
        {act === "note" && <Pick label="Kind" value={paper} set={setPaper} options={[["safe", "SAFE"], ["note", "Convertible note"]]} />}
        {(act === "issue" || act === "grant" || act === "split" || act === "authorize" || act === "convert") && classes}
        {(act === "issue" || act === "grant") && <Num label={act === "grant" ? "How many" : word} value={qty} set={setQty} blank="0" />}
        {act === "note" && <Num label="Amount, $" value={qty} set={setQty} blank="0" />}
        {partOf && <Num label={`How many of ${N(sec.qty)}`} value={qty} set={(x) => { setQty(x); if (from?.kind === "preferred") setInto(q6(x * from.ratio)); }} hint={act === "exercise" ? `${N(exercisable(sec, date))} can be exercised` : part && sec.kind === "stock" ? "The rest gets a new number" : undefined} />}
        {act === "issue" && <Num label="Price each, $" value={each} set={setEach} blank="0" />}
        {act === "grant" && kind !== "rsu" && <Num label="Strike price, $" value={each} set={setEach} blank="0" />}
        {act === "repurchase" && <Num label="Price each, $" value={each} set={setEach} />}
        {act === "convert" && <Num label="Into how many" value={into} set={setInto} hint={from?.kind === "preferred" ? `Ratio ${from.ratio}` : "The Modeling screen works this out for a round"} />}
        {act === "exercise" && <p className="lrwide">Pays {usd(qty * sec!.price)} at {price(sec!.price)} each.</p>}
        <Text label="Takes effect" type="date" value={date} set={setDate} />
        {["issue", "convert", "exercise", "replace"].includes(act) && <Pick label="Held as" value={form} set={setForm} options={[["book", "Book entry"], ["cert", "Paper certificate"]]} />}
        {act === "issue" && (
          <>
            <Text label="Exemption" value={exemption} set={setExemption} list="lr-exempt" />
            <datalist id="lr-exempt">{EXEMPT.map((e) => <option key={e} value={e} />)}</datalist>
          </>
        )}
        {(act === "issue" || (act === "grant" && kind !== "warrant") || act === "pool") && book.plans.length > 0 && (
          <Pick label="Plan" value={planId} set={setPlan} options={[...(act === "pool" ? [] : [["", "Not from a plan"] as const]), ...book.plans.map((p) => [p.id, `${p.name} (${N(poolLeft(st, p.id))} left)`] as const)]} />
        )}
        {act === "grant" && (
          <>
            <Text label="Expires" type="date" value={more.expires} set={set("expires")} />
            <Num label="Fair value each, $" value={more.fair} set={set("fair")} blank="0" hint="For the expense report" />
          </>
        )}
        {act === "note" && (
          <>
            <Num label="Valuation cap, $" value={more.cap} set={set("cap")} blank="No cap" />
            <Num label="Discount, %" value={more.discount} set={set("discount")} blank="None" />
            {paper === "note" && <Num label="Interest, % a year" value={more.rate} set={set("rate")} blank="None" />}
            {paper === "note" && <Text label="Matures" type="date" value={more.matures} set={set("matures")} />}
          </>
        )}
        {act === "split" && (
          <>
            <Num label="New shares" value={more.num} set={set("num")} />
            <Num label="For every old" value={more.den} set={set("den")} hint="1 for 10 is a reverse split" />
          </>
        )}
        {(act === "authorize" || act === "pool") && <Num label={act === "pool" ? "Reserve in total" : "Authorized in total"} value={more.limit} set={set("limit")} blank={act === "pool" ? "0" : "No limit"} />}
        {(isNew || act === "authorize" || act === "pool") && <Text label="Board approved" type="date" value={approved} set={setApproved} />}
        {["cancel", "replace", "legend", "stop", "unstop"].includes(act) && <Text label={act === "legend" ? "Basis (opinion, rule, your reasoning)" : "Why"} value={reason} set={setReason} wide />}
        {act === "legend" && <Text label="Directed by" value={who} set={setWho} list="lr-auth" hint="Someone allowed to direct it, from Setup" />}
        <datalist id="lr-auth">{book.company.authorized.map((a) => <option key={a} value={a} />)}</datalist>
        {act === "leave" && <p className="lrwide">Vesting stops on this date. What has not vested can then be cancelled and goes back to the plan.</p>}
        {act === "replace" && <p className="lrwide">The old certificate ends and a new one takes its place. Get a lost-certificate affidavit, and an indemnity bond when the value warrants it, first.</p>}
        <Text label="Note for the record" value={memo} set={setMemo} wide />
      </div>
      {(act === "issue" || act === "grant") && (
        <>
          <Tick label="Vests over time" on={vest} set={setVest} />
          {vest && (
            <div className="lrgrid">
              <Text label="From" type="date" value={v.start} set={(x) => setV({ ...v, start: x })} />
              <Num label="Months in all" value={v.months} set={(x) => setV({ ...v, months: x })} />
              <Num label="Cliff, months" value={v.cliff} set={(x) => setV({ ...v, cliff: x })} blank="0" />
              <Num label="Then every, months" value={v.every} set={(x) => setV({ ...v, every: x })} />
            </div>
          )}
        </>
      )}
      {["issue", "convert", "exercise", "legend"].includes(act) && legendBox}
      <Why>{why}</Why>
      <footer>
        <button type="button" className="primary" onClick={save}>
          Write to the {LEDGER} ledger
        </button>
        <span className="lrdim">Entries are never edited. A mistake is voided with a reason and entered again.</span>
      </footer>
    </Dialog>
  );
}

/** Every change a position can have, given what it is. */
export function actsFor(s: Security): Act[] {
  if (s.closed) return [];
  if (s.kind === "stock") return ["repurchase", "convert", "legend", s.stopped ? "unstop" : "stop", ...(s.form === "cert" ? (["replace"] as const) : []), ...(s.vesting && !s.left ? (["leave"] as const) : []), "cancel"];
  if (s.kind === "safe" || s.kind === "note") return ["convert", "cancel"];
  return ["exercise", ...(s.vesting && !s.left ? (["leave"] as const) : []), "cancel"];
}
