// A group case's own panel: its type, members, Compile (with Compiled / Unresolved), and the settings and results
// for its type (GEL costs and the group limit, waterflood inputs, the consolidated income tax).
import { useMemo, useState } from "react";
import { addMonths } from "../engine/engine.ts";
import { usd } from "../format.ts";
import {
  compileUnit,
  compiles,
  gelRuns,
  groupIncomeTax,
  membersOf,
  replacesMembers,
  UNIT_LABEL,
  UNIT_SHORT,
  type UnitSpec,
  type UnitType,
  unitStatus,
  type WaterfloodSpec,
} from "../units.ts";
import { type Book, type WellCase } from "../workbench.ts";
import { zoneReady } from "../zones.ts";
import { NumberField } from "./WellDetail.tsx";

export function UnitPanel({ book, c, set, openWell }: { book: Book; c: WellCase; set: (p: Partial<WellCase>) => void; openWell?: (id: string) => void }) {
  const u = c.unit!;
  const status = unitStatus(book, c);
  const members = membersOf(book, u);
  const [add, setAdd] = useState("");
  const putU = (p: Partial<UnitSpec>) => set({ unit: { ...u, ...p } });
  const runs = useMemo(() => gelRuns(book, zoneReady(book).runs), [book]);
  const gel = runs.results.get(c.id);
  const tax = useMemo(() => (u.type === "incomeTax" ? groupIncomeTax(book, c, runs.runs) : null), [book, c, u.type, runs]);
  const candidates = book.cases.filter((x) => x.id !== c.id && !x.unit && !u.members.includes(x.id));
  return (
    <section className={`panel unitpanel ${status}`}>
      <div className="report-head">
        <div>
          <h2>
            {UNIT_SHORT[u.type]} · {members.length} member{members.length === 1 ? "" : "s"}
          </h2>
          <p className="muted small">{UNIT_LABEL[u.type]}</p>
        </div>
        {compiles(u.type) && (
          <div className="row">
            <span className={`badge ${status === "compiled" ? "ok" : "warn"}`}>{status === "compiled" ? "Compiled" : status === "never" ? "Not compiled yet" : "Unresolved: a member changed"}</span>
            <button type="button" className={status === "compiled" ? "" : "primary"} onClick={() => set(compileUnit(book, c, zoneReady(book).runs))}>
              Compile
            </button>
          </div>
        )}
      </div>
      <div className="row">
        <label className="field">
          <span>Type</span>
          <select value={u.type} onChange={(e) => putU({ type: e.target.value as UnitType, compiled: null })}>
            {(Object.keys(UNIT_LABEL) as UnitType[]).map((t) => (
              <option key={t} value={t}>
                {UNIT_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        {(u.type === "projection" || u.type === "aggregate" || u.type === "nonGel" || u.type === "waterflood") && (
          <label className="check">
            <input type="checkbox" checked={replacesMembers(u)} onChange={(e) => putU({ replaceMembers: e.target.checked })} />
            Report the group instead of its members (keeps totals from counting twice)
          </label>
        )}
      </div>
      <table className="grid compact">
        <thead>
          <tr>
            <th>Member</th>
            <th>Category</th>
            {gel && (
              <>
                <th className="num">PV10 alone</th>
                <th className="num">PV10 in the group</th>
                <th>Ends alone</th>
                <th>Ends in the group</th>
              </>
            )}
            <th />
          </tr>
        </thead>
        <tbody>
          {members.map((m) => {
            const g = gel?.members.find((x) => x.id === m.id);
            return (
              <tr key={m.id}>
                <td>
                  <button type="button" className="link" onClick={() => openWell?.(m.id)}>
                    {m.name}
                  </button>
                </td>
                <td>{m.category}</td>
                {gel && (
                  <>
                    <td className="num">{g?.alone ? usd(g.alone.pv["10"] ?? 0) : ""}</td>
                    <td className="num">{g?.together ? usd(g.together.pv["10"] ?? 0) : ""}</td>
                    <td>{g?.alone?.lastMonth ?? ""}</td>
                    <td>{g?.together?.lastMonth ?? ""}</td>
                  </>
                )}
                <td>
                  <button type="button" className="link" onClick={() => putU({ members: u.members.filter((x) => x !== m.id) })}>
                    Remove
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="row">
        <select value={add} onChange={(e) => setAdd(e.target.value)} aria-label="Add a member">
          <option value="">Add a case to the group…</option>
          {candidates.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={!add}
          onClick={() => {
            putU({ members: [...u.members, add] });
            setAdd("");
          }}
        >
          Add
        </button>
      </div>
      {(u.type === "gel" || u.type === "allocGel") && (
        <>
          <h3>Group economic limit</h3>
          <div className="row">
            <NumberField label="Months in a row of loss" value={u.consecutiveMonths ?? book.settings.econLimit?.consecutiveMonths ?? 3} onChange={(v) => putU({ consecutiveMonths: Math.max(1, Math.round(v ?? book.settings.econLimit?.consecutiveMonths ?? 3)) })} />
            {u.type === "allocGel" && (
              <>
                <NumberField label="Group costs, $ a month (8/8)" value={u.sharedFixedPerMonth ?? 0} onChange={(v) => putU({ sharedFixedPerMonth: v ?? 0 })} />
                <NumberField label="Group plugging, $" value={u.aroUsd ?? 0} onChange={(v) => putU({ aroUsd: v ?? 0 })} />
                <label className="field">
                  <span>Allocate group costs by</span>
                  <select value={u.allocation ?? "boe"} onChange={(e) => putU({ allocation: e.target.value as UnitSpec["allocation"] })}>
                    <option value="boe">Each member's BOE</option>
                    <option value="equal">Equally</option>
                    <option value="nri">Revenue interest</option>
                  </select>
                </label>
              </>
            )}
          </div>
          {gel?.error ? (
            <p className="warn">{gel.error}</p>
          ) : gel ? (
            <p>
              {gel.limitMonth ? (
                <>
                  The group's last producing month is <b>{addMonths(gel.limitMonth, -1)}</b>: its losses start in {gel.limitMonth}.
                </>
              ) : (
                <>The group never reaches its limit: it runs to the end of the forecast.</>
              )}{" "}
              Together the members are worth <b>{usd(gel.pv10)}</b> PV10
              {u.type === "allocGel" ? `, after ${usd(gel.sharedCostTotal)} of group costs` : ""}.
            </p>
          ) : null}
        </>
      )}
      {u.type === "waterflood" && u.waterflood && <WaterfloodFields w={u.waterflood} set={(w) => putU({ waterflood: w, compiled: u.compiled ? { ...u.compiled, sig: "" } : null })} />}
      {u.type === "incomeTax" && tax && (
        <>
          <h3>Income tax on the combined return</h3>
          <p>
            Before tax <b>{usd(tax.netCf)}</b>, income tax <b>{usd(tax.total)}</b>, after tax <b>{usd(tax.atCf)}</b>. Taxed one by one (losses not shared) the members would pay{" "}
            <b>{usd(tax.separate)}</b>.
          </p>
          <div className="row">
            <NumberField label="Federal rate, %" value={Math.round(((u.tax?.federalRate ?? 0.21) * 100) * 100) / 100} onChange={(v) => putU({ tax: { ...(u.tax ?? {}), federalRate: (v ?? 21) / 100 } })} />
            <NumberField label="State rate, %" value={Math.round(((u.tax?.stateRate ?? 0) * 100) * 100) / 100} onChange={(v) => putU({ tax: { ...(u.tax ?? {}), stateRate: (v ?? 0) / 100 } })} />
            <NumberField label="Intangible share of capital, %" value={Math.round(((u.tax?.idcPct ?? 0.7) * 100) * 100) / 100} onChange={(v) => putU({ tax: { ...(u.tax ?? {}), idcPct: (v ?? 70) / 100 } })} />
          </div>
        </>
      )}
      {u.type === "sumPlot" && <p className="muted small">A sum plot adds its members' volumes for the graphs. It has no economics and stays out of totals.</p>}
      {u.type === "projection" && <p className="muted small">Compile sums the members' history; then forecast the group on its graph and set its costs and interest like any case.</p>}
      {(u.type === "aggregate" || u.type === "nonGel") && (
        <p className="muted small">
          Compile sums history and the members' forecasts{u.type === "aggregate" ? " to the end of each forecast" : ", each to its own economic limit"}. Set the group's costs, interest and prices
          like any case: its economics run on the summed volumes.
        </p>
      )}
      {replacesMembers(u) && <p className="muted small">The members stay in the project but are left out of totals: the group is counted instead.</p>}
    </section>
  );
}

function WaterfloodFields({ w, set }: { w: WaterfloodSpec; set: (w: WaterfloodSpec) => void }) {
  const wor0 = w.wor[0];
  return (
    <>
      <h3>Waterflood forecast</h3>
      <div className="row">
        <NumberField label="Total fluid per well, bbl/d" value={w.fluidPerWell.qi} onChange={(v) => set({ ...w, fluidPerWell: { ...w.fluidPerWell, qi: v ?? 0 } })} />
        <NumberField
          label="Fluid decline, % a year"
          value={Math.round(w.fluidPerWell.di * 10000) / 100}
          onChange={(v) => set({ ...w, fluidPerWell: { ...w.fluidPerWell, di: Math.max(0.0001, (v ?? 0) / 100) } })}
        />
        <NumberField label="GOR, scf/bbl" value={w.gorScf ?? 0} onChange={(v) => set({ ...w, gorScf: v ?? 0 })} />
      </div>
      <div className="row">
        <NumberField label="WOR now, bbl/bbl" value={wor0?.value ?? 0} onChange={(v) => set({ ...w, wor: [{ ...(wor0 ?? { months: 120 }), value: v ?? 0 }, ...w.wor.slice(1)] })} />
        <NumberField
          label="WOR later"
          value={wor0?.endValue ?? null}
          onChange={(v) => set({ ...w, wor: [{ ...(wor0 ?? { value: 0 }), endValue: v ?? undefined }, { value: v ?? wor0?.value ?? 0 }] })}
        />
        <NumberField label="Over months" value={wor0?.months ?? null} onChange={(v) => set({ ...w, wor: [{ ...(wor0 ?? { value: 0 }), months: v ?? undefined }, ...w.wor.slice(1)] })} />
      </div>
      <h3>Producing wells</h3>
      {w.wells.map((x, i) => (
        <div className="row" key={i}>
          <label className="field inline">
            <span>From</span>
            <input type="month" value={x.month} onChange={(e) => set({ ...w, wells: w.wells.map((y, j) => (j === i ? { ...y, month: e.target.value } : y)) })} />
          </label>
          <NumberField label="Wells" value={x.count} onChange={(v) => set({ ...w, wells: w.wells.map((y, j) => (j === i ? { ...y, count: Math.max(0, Math.round(v ?? 0)) } : y)) })} />
          <button type="button" className="link" onClick={() => set({ ...w, wells: w.wells.filter((_, j) => j !== i) })}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" onClick={() => set({ ...w, wells: [...w.wells, { month: w.wells.at(-1)?.month ?? "2027-01", count: (w.wells.at(-1)?.count ?? 0) + 1 }] })}>
        Add a well count change
      </button>
      <p className="muted small">Oil = total fluid ÷ (WOR + 1); water = oil × WOR. Compile to apply.</p>
    </>
  );
}
