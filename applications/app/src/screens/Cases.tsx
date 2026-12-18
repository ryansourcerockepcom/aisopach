import { useState } from "react";
import { DeclineChart } from "../charts.tsx";
import {
  type ArpsParams,
  addMonths,
  arpsOf,
  daysInMonth,
  isSegmented,
  RESOURCE_CATEGORIES,
  RESOURCE_CATEGORY_LABEL,
  type ResourceCategory,
  resourceClass,
  type StreamModel,
} from "../engine/engine.ts";
import { boe, boeUnit, currencySymbol, getDisplay, int, oil, pct, priceFromDisplay, priceToDisplay, priceUnit, usd } from "../format.ts";
import { IRR_CEILING } from "../engine/engine.ts";
import { Term } from "../help.tsx";
import { type Book, type CaseRun, INTEREST_LABEL, type Interest, isCostFree, type WellCase } from "../workbench.ts";

type Props = {
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  runs: Map<string, CaseRun>;
  open: string | null;
  setOpen: (id: string | null) => void;
};

export function Cases({ book, setBook, runs, open, setOpen }: Props) {
  const [filter, setFilter] = useState("");
  const c = book.cases.find((x) => x.id === open);
  if (c)
    return (
      <CaseDetail
        c={c}
        run={runs.get(c.id)}
        mode={book.settings.mode}
        back={() => setOpen(null)}
        save={(next) => setBook((b) => ({ ...b, cases: b.cases.map((x) => (x.id === next.id ? next : x)) }))}
        remove={() => {
          setBook((b) => ({ ...b, cases: b.cases.filter((x) => x.id !== c.id) }));
          setOpen(null);
        }}
      />
    );
  // Wells the engine could not run come first, so nothing that needs attention hides at the bottom.
  const shown = book.cases
    .filter((x) => `${x.name} ${x.api} ${x.lease} ${x.category}`.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => Number(!!runs.get(b.id)?.error) - Number(!!runs.get(a.id)?.error));
  const failing = book.cases.filter((x) => runs.get(x.id)?.error).length;
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Wells</p>
          <h1>{book.cases.length} wells and projects</h1>
          <p className="muted">
            {failing
              ? `${failing} need${failing === 1 ? "s" : ""} attention: the engine could not forecast ${failing === 1 ? "it" : "them"}. They are listed first.`
              : "Every well has a forecast. Click one to see it, change its forecast, costs or interest."}
          </p>
        </div>
        <input
          className="search"
          placeholder="Filter by name, API, lease or category"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Filter cases"
        />
      </section>
      <section className="panel">
        <table className="grid">
          <thead>
            <tr>
              <th>Well</th>
              <th>Category</th>
              <th>Interest (WI / NRI)</th>
              <th>History</th>
              <th>Net {boeUnit(getDisplay())}</th>
              <th>
                <Term k="PV10" />
              </th>
              <th>Return (IRR)</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((x) => {
              const r = runs.get(x.id);
              return (
                <tr key={x.id}>
                  <td>
                    <button type="button" className="link" onClick={() => setOpen(x.id)}>
                      {x.name}
                    </button>
                    <div className="muted small">{x.api}</div>
                  </td>
                  <td>
                    <Term k={x.category}>{x.category}</Term>
                  </td>
                  <td>
                    {isCostFree(x) ? `${x.interest === "orri" ? "ORRI" : "Royalty"} ${pct(x.nri)}` : `${pct(x.wi)} / ${pct(x.nri)}`}
                  </td>
                  <td>{x.history.length ? `${x.history.length} mo` : "none"}</td>
                  {r?.econ ? (
                    <>
                      <td>{boe(r.econ.net.boe)}</td>
                      <td>{usd(r.econ.pv["10"] ?? 0)}</td>
                      <td title={r.econ.irr == null || r.econ.irr >= IRR_CEILING ? "No money to invest, so no return to measure." : undefined}>
                        {r.econ.irr == null || r.econ.irr >= IRR_CEILING ? "no investment" : pct(r.econ.irr)}
                      </td>
                    </>
                  ) : (
                    <td colSpan={3} className="warn">
                      {r?.error ?? "Not run"}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </>
  );
}

/** Fitted values shown to a sensible precision; what the user types is kept as typed. */
const round = (k: keyof ArpsParams, v: number | undefined) =>
  v == null ? v : k === "qi" ? Math.round(v * 10) / 10 : Math.round(v * 1000) / 1000;

function fitted(s: StreamModel | undefined): ArpsParams | null {
  if (!s || isSegmented(s)) return null;
  const a = arpsOf(s);
  return a.refused ? null : a;
}

function NumberField({
  label,
  value,
  step = "any",
  onChange,
}: {
  label: string;
  value: number | null | undefined;
  step?: string;
  onChange: (v: number | null) => void;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        step={step}
        value={value == null || Number.isNaN(value) ? "" : value}
        onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
      />
    </label>
  );
}

function CaseDetail({
  c,
  run,
  mode,
  back,
  save,
  remove,
}: {
  c: WellCase;
  run: CaseRun | undefined;
  mode: string;
  back: () => void;
  save: (c: WellCase) => void;
  remove: () => void;
}) {
  const econ = run?.econ;
  const oilFit = fitted(run?.forecast?.oil);
  const gasFit = fitted(run?.forecast?.gas);
  const rc = resourceClass(c.category);
  const set = (patch: Partial<WellCase>) => save({ ...c, ...patch });
  // Costs are entered in the evaluator's currency and stored in US dollars.
  const disp = getDisplay();
  const sym = currencySymbol(disp.currency);
  const money = (vUsd: number) => Math.round(vUsd * disp.perUsd * 100) / 100;
  const unmoney = (v: number) => v / (disp.perUsd > 0 ? disp.perUsd : 1);
  const setOil = (k: keyof ArpsParams, v: number | null) => {
    const o = { ...(c.oilOverride ?? {}) } as Record<string, number>;
    if (v == null) delete o[k];
    else o[k] = v;
    set({ oilOverride: Object.keys(o).length ? o : null });
  };
  // Daily rates: monthly volumes would saw-tooth with the length of each month.
  const history = c.history.map((h) => {
    const d = h.days || daysInMonth(h.month);
    return { month: h.month, oil: h.oil / d, gas: h.gas / d };
  });
  // Twenty years past the last history month keeps the history readable on the same axis.
  const lastShown = addMonths(c.history.at(-1)?.month ?? c.startMonth ?? "2000-01", 240);
  const forecast = (econ?.rows ?? [])
    .filter((r) => r.month <= lastShown)
    .map((r) => ({ month: r.month, oil: r.oil / daysInMonth(r.month), gas: r.gas / daysInMonth(r.month) }));

  return (
    <>
      <section className="head">
        <div>
          <button type="button" className="link" onClick={back}>
            All wells
          </button>
          <h1>{c.name}</h1>
          <p className="muted">
            {[
              c.api,
              c.lease,
              c.operator,
              c.county && `${c.county} ${c.state ?? ""}`,
              c.basin,
              c.typeCurveName && `Type curve: ${c.typeCurveName}`,
              c.source,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {econ && (
          <div className="kpis compact">
            <div className="kpi">
              <span className="label">Net {boeUnit(getDisplay())}</span>
              <span className="num">{boe(econ.net.boe)}</span>
            </div>
            <div className="kpi">
              <span className="label">PV10</span>
              <span className="num">{usd(econ.pv["10"] ?? 0)}</span>
            </div>
            <div className="kpi">
              <span className="label">EUR oil</span>
              <span className="num">{oil(econ.eur.oil)}</span>
            </div>
          </div>
        )}
      </section>

      {run?.error && <p className="warn panel">{run.error}</p>}

      <section className="panel">
        <h2>Decline</h2>
        <DeclineChart history={history} forecast={forecast} />
        {run?.forecast?.notes.length ? (
          <ul className="notes">
            {run.forecast.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </section>

      <div className="two">
        <section className="panel">
          <h2>Classification</h2>
          <label className="field">
            <span>Category</span>
            <select value={c.category} onChange={(e) => set({ category: e.target.value as ResourceCategory })}>
              {RESOURCE_CATEGORIES.map((k) => (
                <option key={k} value={k}>
                  {k}: {RESOURCE_CATEGORY_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          {c.category === "PUD" && (
            <label className="field">
              <span>First booked as PUD (SEC five-year rule)</span>
              <input
                type="month"
                value={c.meta.bookedMonth ?? ""}
                onChange={(e) => set({ meta: { ...c.meta, bookedMonth: e.target.value || null } })}
              />
            </label>
          )}
          {rc !== "reserves" && (
            <>
              <NumberField
                label="Chance of development (0 to 1)"
                value={c.meta.chanceOfDevelopment}
                onChange={(v) => set({ meta: { ...c.meta, chanceOfDevelopment: v } })}
              />
              {rc === "prospective" && (
                <NumberField
                  label="Chance of discovery (0 to 1)"
                  value={c.meta.chanceOfDiscovery}
                  onChange={(v) => set({ meta: { ...c.meta, chanceOfDiscovery: v } })}
                />
              )}
              <label className="field">
                <span>Project maturity sub-class</span>
                <input
                  value={c.meta.subclass ?? ""}
                  placeholder={rc === "contingent" ? "Development Pending" : "Prospect"}
                  onChange={(e) => set({ meta: { ...c.meta, subclass: e.target.value || null } })}
                />
              </label>
              {mode === "sec" && <p className="muted small">Left out of SEC reports: resources are not disclosed.</p>}
            </>
          )}
          <label className="field">
            <span>What is owned</span>
            <select
              value={c.interest ?? "wi"}
              onChange={(e) => {
                const interest = e.target.value as Interest;
                set(interest === "wi" ? { interest, wi: c.wi || 1 } : { interest, deductions: c.deductions ?? "bears" });
              }}
            >
              {(Object.keys(INTEREST_LABEL) as Interest[]).map((k) => (
                <option key={k} value={k}>
                  {INTEREST_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          {isCostFree(c) ? (
            <>
              <NumberField
                label="Decimal interest (paid on this share of production)"
                value={c.nri}
                onChange={(v) => set({ nri: v ?? 0 })}
              />
              <fieldset className="seg" aria-label="Post-production costs">
                {(
                  [
                    ["bears", "Pays gathering and transport"],
                    ["free", "Free of deductions"],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className={(c.deductions ?? "bears") === k ? "on" : ""}>
                    <input
                      type="radio"
                      name={`ded-${c.id}`}
                      checked={(c.deductions ?? "bears") === k}
                      onChange={() => set({ deductions: k })}
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
              <NumberField
                label="Net mineral or royalty acres"
                value={c.netAcres}
                onChange={(v) => set({ netAcres: v })}
              />
              <p className="muted small">No operating costs or capital are charged to this interest.</p>
            </>
          ) : (
            <>
              <NumberField label="Working interest" value={c.wi} onChange={(v) => set({ wi: v ?? 0 })} />
              <NumberField label="Net revenue interest" value={c.nri} onChange={(v) => set({ nri: v ?? 0 })} />
            </>
          )}
          <label className="field">
            <span>Lease ends{c.interest === "orri" ? " (an ORRI stops here)" : ", if it does"}</span>
            <input type="month" value={c.leaseEnd ?? ""} onChange={(e) => set({ leaseEnd: e.target.value || null })} />
          </label>
        </section>

        <section className="panel">
          <h2>Oil forecast</h2>
          <p className="muted small">
            {c.history.length
              ? "Fitted to history. Enter a value to override it; clear it to go back to the fit."
              : "No history: the type curve below sets the forecast from first production."}
          </p>
          {(["qi", "di", "b", "dmin"] as const).map((k) => (
            <NumberField
              key={k}
              label={
                {
                  qi: "qi, bbl/day",
                  di: "Di, nominal per year",
                  b: "b-factor",
                  dmin: "Terminal decline, per year",
                }[k]
              }
              value={c.oilOverride?.[k] ?? round(k, c.history.length ? oilFit?.[k] : c.typeCurve?.oil[k])}
              onChange={(v) =>
                c.history.length || !c.typeCurve
                  ? setOil(k, v)
                  : set({ typeCurve: { ...c.typeCurve, oil: { ...c.typeCurve.oil, [k]: v ?? 0 } } })
              }
            />
          ))}
          {gasFit && (
            <p className="muted small">
              Gas fit: qi {int(gasFit.qi)} mcf/d, Di {gasFit.di.toFixed(2)}, b {gasFit.b.toFixed(2)}
            </p>
          )}
          {!c.history.length && (
            <label className="field">
              <span>First production</span>
              <input type="month" value={c.startMonth ?? ""} onChange={(e) => set({ startMonth: e.target.value })} />
            </label>
          )}
        </section>

        <section className="panel">
          <h2>Costs</h2>
          <NumberField
            label={`Fixed LOE, ${sym} per month`}
            value={money(c.loeFixed)}
            onChange={(v) => set({ loeFixed: unmoney(v ?? 0) })}
          />
          <NumberField
            label={`Variable LOE, ${priceUnit("per_boe", disp)}`}
            value={Math.round(priceToDisplay("per_boe", c.loeVarBoe, disp) * 100) / 100}
            onChange={(v) => set({ loeVarBoe: priceFromDisplay("per_boe", v ?? 0, disp) })}
          />
          {c.capex.map((x, i) => (
            <div className="row" key={`${x.month}-${i}`}>
              <label className="field">
                <span>Capital month</span>
                <input
                  type="month"
                  value={x.month}
                  onChange={(e) =>
                    set({ capex: c.capex.map((y, j) => (j === i ? { ...y, month: e.target.value } : y)) })
                  }
                />
              </label>
              <NumberField
                label={`Capital, ${sym} (8/8)`}
                value={money(x.usd)}
                onChange={(v) => set({ capex: c.capex.map((y, j) => (j === i ? { ...y, usd: unmoney(v ?? 0) } : y)) })}
              />
            </div>
          ))}
          <div className="row">
            <button
              type="button"
              onClick={() => set({ capex: [...c.capex, { month: c.startMonth ?? c.history.at(-1)?.month ?? "", usd: 0 }] })}
            >
              Add capital
            </button>
            <button type="button" className="danger" onClick={remove}>
              Delete case
            </button>
          </div>
        </section>
      </div>
    </>
  );
}
