import type { Market } from "../engine/engine.ts";
import {
  CURRENCIES,
  type Display,
  type PriceKind,
  priceFromDisplay,
  priceToDisplay,
  priceUnit,
  type Units,
} from "../format.ts";
import type { Book, Settings } from "../workbench.ts";

/** Market inputs; a price is entered in the evaluator's currency and units and stored per barrel/mcf in USD. */
export const MARKET_FIELDS: [keyof Market, string, PriceKind | "pct" | null][] = [
  ["oil_diff", "Oil differential (your price less WTI)", "per_bbl"],
  ["gas_diff", "Gas differential (your price less Henry Hub)", "per_mmbtu"],
  ["btu_factor", "Gas heat content factor", null],
  ["gathering_per_mcf", "Gathering", "per_mcf"],
  ["transport_per_bbl", "Oil transport", "per_bbl"],
  ["sev_tax_oil_pct", "Oil severance or production tax, %", "pct"],
  ["sev_tax_gas_pct", "Gas severance or production tax, %", "pct"],
  ["ad_val_pct", "Ad valorem or property tax, %", "pct"],
  ["water_disposal_per_bbl", "Water disposal", "per_bbl"],
];

const round = (v: number) => Math.round(v * 100) / 100;

export function SettingsScreen({ book, setBook }: { book: Book; setBook: (f: (b: Book) => Book) => void }) {
  const s = book.settings;
  const d = s.display;
  const set = (patch: Partial<Settings>) => setBook((b) => ({ ...b, settings: { ...b.settings, ...patch } }));
  const setDisplay = (patch: Partial<Display>) => set({ display: { ...d, ...patch } });
  const num = (v: string) => (v === "" ? 0 : Number(v));
  const shown = (kind: PriceKind | "pct" | null, v: number) =>
    kind === "pct" ? round(v * 100) : kind ? round(priceToDisplay(kind, v, d)) : v;
  const stored = (kind: PriceKind | "pct" | null, v: number) =>
    kind === "pct" ? v / 100 : kind ? priceFromDisplay(kind, v, d) : v;
  const usd = d.currency === "USD";
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Settings</p>
          <h1>Effective date, prices, costs and units</h1>
        </div>
      </section>
      <div className="two">
        <section className="panel">
          <h2>Evaluation</h2>
          <label className="field">
            <span>Effective date</span>
            <input type="month" value={s.asOf} onChange={(e) => e.target.value && set({ asOf: e.target.value })} />
          </label>
          <label className="field">
            <span>Oil price (WTI), {priceUnit("per_bbl", d)}, flat</span>
            <input
              type="number"
              step="any"
              value={shown("per_bbl", s.wti)}
              onChange={(e) => set({ wti: stored("per_bbl", num(e.target.value)) })}
            />
          </label>
          <label className="field">
            <span>Gas price (Henry Hub), {priceUnit("per_mmbtu", d)}, flat</span>
            <input
              type="number"
              step="any"
              value={shown("per_mmbtu", s.hh)}
              onChange={(e) => set({ hh: stored("per_mmbtu", num(e.target.value)) })}
            />
          </label>
          <label className="check">
            <input type="checkbox" checked={s.secPrices} onChange={(e) => set({ secPrices: e.target.checked })} />
            These are the SEC twelve-month first-day-of-month average prices
          </label>
          <label className="field">
            <span>Cost increase, % a year (SEC holds costs flat, so leave 0 for SEC)</span>
            <input
              type="number"
              step="any"
              value={round(s.costEscPct * 100)}
              onChange={(e) => set({ costEscPct: num(e.target.value) / 100 })}
            />
          </label>
        </section>
        <section className="panel">
          <h2>Units and currency</h2>
          <fieldset className="seg" aria-label="Units">
            {(
              [
                ["field", "Field (bbl, mcf)"],
                ["metric", "Metric (m³, e³m³)"],
              ] as [Units, string][]
            ).map(([k, label]) => (
              <label key={k} className={d.units === k ? "on" : ""}>
                <input type="radio" name="units" checked={d.units === k} onChange={() => setDisplay({ units: k })} />
                {label}
              </label>
            ))}
          </fieldset>
          <label className="field">
            <span>Currency</span>
            <select
              value={d.currency}
              onChange={(e) =>
                setDisplay({ currency: e.target.value, perUsd: e.target.value === "USD" ? 1 : d.perUsd })
              }
            >
              {CURRENCIES.map(([code, name]) => (
                <option key={code} value={code}>
                  {code}, {name}
                </option>
              ))}
            </select>
          </label>
          {!usd && (
            <label className="field">
              <span>Exchange rate: {d.currency} per US dollar</span>
              <input
                type="number"
                step="any"
                min="0"
                value={d.perUsd}
                onChange={(e) => {
                  const v = num(e.target.value);
                  if (v > 0) setDisplay({ perUsd: v });
                }}
              />
            </label>
          )}
          <p className="muted small">
            Changes how numbers are shown and entered. The engine works in barrels, mcf and US dollars underneath, so
            switching back and forth never changes a result.
          </p>
        </section>
        <details className="panel more">
          <summary>
            <h2>Market and taxes</h2>
            <span className="muted small">Differentials, gathering, transport, taxes. The defaults suit a Permian well.</span>
          </summary>
          {MARKET_FIELDS.map(([k, label, kind]) => (
            <label className="field" key={k}>
              <span>
                {label}
                {kind && kind !== "pct" ? `, ${priceUnit(kind, d)}` : ""}
              </span>
              <input
                type="number"
                step="any"
                value={shown(kind, s.market[k] ?? 0)}
                onChange={(e) => set({ market: { ...s.market, [k]: stored(kind, num(e.target.value)) } })}
              />
            </label>
          ))}
        </details>
        <section className="panel">
          <h2>This book</h2>
          <p className="muted small">
            Until sign-in is live your book is kept in this browser only. Clearing it cannot be undone.
          </p>
          <button
            type="button"
            className="danger"
            onClick={() => {
              if (window.confirm("Clear every case in this book?")) setBook((b) => ({ ...b, cases: [] }));
            }}
          >
            Clear all cases
          </button>
        </section>
      </div>
    </>
  );
}
