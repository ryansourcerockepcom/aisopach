// Project lists (exchange rates over time, reservoirs, investment categories, hurdles) and the person's own
// preferences (keyboard shortcuts, what graphs show), for the Project settings screen.
import { useState, useSyncExternalStore } from "react";
import {
  clashes,
  comboOf,
  DEFAULT_INVEST_CATS,
  type FxPoint,
  fxAt,
  graphPrefs,
  type GraphPrefs,
  type Hurdles,
  investCatsOf,
  FIXED_KEYS,
  KEY_ACTIONS,
  type KeyAction,
  keyOf,
  keysVersion,
  setGraphPrefs,
  setKey,
  subscribeGraphPrefs,
  subscribeKeys,
} from "../prefs.ts";
import type { Settings } from "../workbench.ts";

const num = (v: string) => (v.trim() === "" ? null : Number(v));

export function ProjectLists({ s, set }: { s: Settings; set: (p: Partial<Settings>) => void }) {
  const fx = s.fxTable ?? [];
  const cats = investCatsOf(s);
  const h: Hurdles = s.hurdles ?? {};
  const putFx = (t: FxPoint[]) => set({ fxTable: t.length ? t : null });
  const putCats = (c: typeof cats) => set({ investCats: c });
  const usd = s.display.currency === "USD";
  const now = fxAt(fx, s.asOf);
  return (
    <section className="panel">
      <h2>Lists and hurdles</h2>
      <h3>Exchange rates over time</h3>
      <p className="muted small">
        {usd ? "Pick a currency other than US dollars under Units and currency to use these." : `${s.display.currency} per US dollar, from each month on.`}
      </p>
      <table className="tests">
        <thead>
          <tr>
            <th>From month</th>
            <th>{s.display.currency} per US$</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {fx.map((p, i) => (
            <tr key={i}>
              <td>
                <input type="month" value={p.month} onChange={(e) => putFx(fx.map((q, k) => (k === i ? { ...q, month: e.target.value } : q)))} />
              </td>
              <td>
                <input type="number" step="any" value={p.perUsd} onChange={(e) => putFx(fx.map((q, k) => (k === i ? { ...q, perUsd: Number(e.target.value) } : q)))} />
              </td>
              <td>
                <button type="button" className="mini" aria-label="Remove rate" onClick={() => putFx(fx.filter((_, k) => k !== i))}>
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <button type="button" className="mini" onClick={() => putFx([...fx, { month: s.asOf, perUsd: s.display.perUsd || 1 }])}>
          Add a rate
        </button>
        <label className="check">
          <input type="checkbox" checked={!!s.fxFollow} disabled={usd || !fx.length} onChange={(e) => set({ fxFollow: e.target.checked })} />
          Use the rate in effect at the effective date{now != null && !usd ? ` (${now})` : ""}
        </label>
      </div>

      <h3>Reservoirs</h3>
      <label className="field">
        <span>Offered when a well's formation is typed, one per line</span>
        <textarea
          rows={3}
          defaultValue={(s.reservoirs ?? []).join("\n")}
          onBlur={(e) => {
            const xs = [...new Set(e.target.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean))];
            set({ reservoirs: xs.length ? xs : null });
          }}
        />
      </label>

      <h3>Investment categories</h3>
      <p className="muted small">Each category's intangible share is where a new line starts (it feeds the income tax IDC). A line's own split wins.</p>
      <table className="tests">
        <thead>
          <tr>
            <th>Category</th>
            <th>Intangible %</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {cats.map((c, i) => (
            <tr key={i}>
              <td>
                <input aria-label={`Category ${i + 1} name`} value={c.name} onChange={(e) => putCats(cats.map((q, k) => (k === i ? { ...q, name: e.target.value } : q)))} />
              </td>
              <td>
                <input
                  type="number"
                  aria-label={`Intangible % of ${c.name}`}
                  min={0}
                  max={100}
                  value={Math.round(c.intangiblePct * 1000) / 10}
                  onChange={(e) => putCats(cats.map((q, k) => (k === i ? { ...q, intangiblePct: Math.max(0, Math.min(100, Number(e.target.value))) / 100 } : q)))}
                />
              </td>
              <td>
                <button type="button" className="mini" aria-label="Remove category" onClick={() => putCats(cats.filter((_, k) => k !== i))}>
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <button type="button" className="mini" onClick={() => putCats([...cats, { name: "New category", intangiblePct: 0.7 }])}>
          Add a category
        </button>
        {s.investCats && (
          <button type="button" className="mini" onClick={() => set({ investCats: null })} title={`Back to ${DEFAULT_INVEST_CATS.length} built-in categories`}>
            Use the built-in list
          </button>
        )}
      </div>

      <h3>Hurdles for case selection</h3>
      <p className="muted small">Cases that miss any hurdle set here are marked "below hurdle" in the case list and the status bar.</p>
      <div className="row">
        <label className="field inline">
          <span>Least return, %</span>
          <input type="number" value={h.minIrr == null ? "" : Math.round(h.minIrr * 1000) / 10} onChange={(e) => set({ hurdles: { ...h, minIrr: num(e.target.value) == null ? null : num(e.target.value)! / 100 } })} />
        </label>
        <label className="field inline">
          <span>Least PV10 / capital</span>
          <input type="number" step="0.1" value={h.minPvRatio ?? ""} onChange={(e) => set({ hurdles: { ...h, minPvRatio: num(e.target.value) } })} />
        </label>
        <label className="field inline">
          <span>Longest payout, years</span>
          <input type="number" step="0.5" value={h.maxPayoutYears ?? ""} onChange={(e) => set({ hurdles: { ...h, maxPayoutYears: num(e.target.value) } })} />
        </label>
        <label className="field inline">
          <span>Least PV10, US$</span>
          <input type="number" value={h.minPv10 ?? ""} onChange={(e) => set({ hurdles: { ...h, minPv10: num(e.target.value) } })} />
        </label>
      </div>
      <SubcategoryHurdles s={s} set={set} />
    </section>
  );
}

const GP_LABEL: [Exclude<keyof GraphPrefs, "gridDark" | "testMonths">, string][] = [
  ["titles", "Titles above and below"],
  ["reportLine", "Report date line"],
  ["eclLine", "Economic limit line"],
  ["tests", "Production tests"],
  ["notes", "Notes"],
  ["grid", "Grid lines"],
  ["cutAtLimit", "Cut the forecast at the economic limit"],
];

export function PersonalPrefs() {
  useSyncExternalStore(subscribeKeys, keysVersion);
  const gp = useSyncExternalStore(subscribeGraphPrefs, graphPrefs);
  const [listening, setListening] = useState<KeyAction | null>(null);
  const clash = clashes();
  return (
    <>
      <h3>Graphs show</h3>
      <div className="row">
        {GP_LABEL.map(([k, label]) => (
          <label key={k} className="check">
            <input type="checkbox" checked={gp[k]} onChange={(e) => setGraphPrefs({ [k]: e.target.checked })} />
            {label}
          </label>
        ))}
        <label className="field inline">
          <span>Grid darkness</span>
          <input type="range" min={0.05} max={0.8} step={0.05} value={gp.gridDark} onChange={(e) => setGraphPrefs({ gridDark: Number(e.target.value) })} />
        </label>
        <label className="field inline">
          <span>Months of tests to plot (0: all)</span>
          <input type="number" min={0} value={gp.testMonths} onChange={(e) => setGraphPrefs({ testMonths: Math.max(0, Number(e.target.value) || 0) })} />
        </label>
      </div>
      <details>
        <summary>Keyboard shortcuts</summary>
        <p className="muted small">Click Change, then press the keys. Graph keys work once you click the graph with "Adjust by hand" on.</p>
        {clash.length > 0 && <p className="warn small">Same keys for: {clash.join("; ")}.</p>}
        <table className="tests">
          <tbody>
            {KEY_ACTIONS.map((k) => (
              <tr key={k.id}>
                <td className="muted">{k.group}</td>
                <td>{k.label}</td>
                <td>
                  <kbd>{listening === k.id ? "Press keys…" : keyOf(k.id)}</kbd>
                </td>
                <td>
                  <button
                    type="button"
                    className="mini"
                    onClick={() => setListening(k.id)}
                    onKeyDown={(e) => {
                      if (listening !== k.id) return;
                      if (["Control", "Shift", "Alt", "Meta", "Tab"].includes(e.key)) return;
                      e.preventDefault();
                      setKey(k.id, comboOf(e));
                      setListening(null);
                    }}
                    onBlur={() => setListening(null)}
                  >
                    Change
                  </button>
                  {keyOf(k.id) !== k.def && (
                    <button type="button" className="mini" onClick={() => setKey(k.id, null)} title={`Back to ${k.def}`}>
                      Reset
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">These keys are fixed:</p>
        <table className="tests">
          <tbody>
            {FIXED_KEYS.map(([keys, what]) => (
              <tr key={keys}>
                <td>
                  <kbd>{keys}</kbd>
                </td>
                <td>{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}

/** Subcategories under the reserve categories, and hurdles set by subcategory (they replace the project's). */
function SubcategoryHurdles({ s, set }: { s: Settings; set: (p: Partial<Settings>) => void }) {
  const subs = s.subcategories ?? [];
  const [pick, setPick] = useState(subs[0] ?? "");
  const by = s.hurdlesBySub ?? {};
  const h: Hurdles = (pick && by[pick]) || {};
  const put = (next: Hurdles) => set({ hurdlesBySub: { ...by, [pick]: next } });
  return (
    <>
      <h3>Subcategories and their hurdles</h3>
      <p className="muted small">Subcategories sit under the reserve categories (a case picks one on its Interest tab). Hurdles set for a subcategory replace the project's for its cases.</p>
      <label className="field">
        <span>Subcategories, one a line</span>
        <textarea rows={3} defaultValue={subs.join("\n")} onBlur={(e) => set({ subcategories: e.target.value.split(/\n|,/).map((x) => x.trim()).filter(Boolean) })} />
      </label>
      {subs.length > 0 && (
        <div className="row">
          <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Subcategory">
            {subs.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <label className="field inline">
            <span>Least return, %</span>
            <input type="number" value={h.minIrr == null ? "" : Math.round(h.minIrr * 1000) / 10} onChange={(e) => put({ ...h, minIrr: num(e.target.value) == null ? null : num(e.target.value)! / 100 })} />
          </label>
          <label className="field inline">
            <span>Least PV10 / capital</span>
            <input type="number" step="0.1" value={h.minPvRatio ?? ""} onChange={(e) => put({ ...h, minPvRatio: num(e.target.value) })} />
          </label>
          <label className="field inline">
            <span>Longest payout, years</span>
            <input type="number" step="0.5" value={h.maxPayoutYears ?? ""} onChange={(e) => put({ ...h, maxPayoutYears: num(e.target.value) })} />
          </label>
          <label className="field inline">
            <span>Least PV10, US$</span>
            <input type="number" value={h.minPv10 ?? ""} onChange={(e) => put({ ...h, minPv10: num(e.target.value) })} />
          </label>
        </div>
      )}
    </>
  );
}
