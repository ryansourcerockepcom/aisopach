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
export type MarketGroup = "Oil" | "Gas" | "NGL" | "Water" | "Taxes";
export const MARKET_FIELDS: [keyof Market, string, PriceKind | "pct" | null, MarketGroup][] = [
  ["oil_diff", "Oil differential (your price less WTI)", "per_bbl", "Oil"],
  ["transport_per_bbl", "Oil transport", "per_bbl", "Oil"],
  ["gas_diff", "Gas basis differential (your hub less Henry Hub)", "per_mmbtu", "Gas"],
  ["btu_factor", "Gas heat content factor (MMBtu per mcf)", null, "Gas"],
  ["shrink_pct", "Gas shrink: fuel, flare and processing, %", "pct", "Gas"],
  ["gathering_per_mcf", "Gathering and compression", "per_mcf", "Gas"],
  ["processing_per_mcf", "Processing fee, per wellhead mcf", "per_mcf", "Gas"],
  ["pop_pct", "Percent of proceeds you keep (100 for a fee contract), %", "pct", "Gas"],
  ["ngl_yield_bbl_per_mmcf", "NGL yield, bbl per MMcf of wellhead gas", null, "NGL"],
  ["ngl_pct_wti", "NGL price, % of WTI", "pct", "NGL"],
  ["ngl_tf_per_bbl", "NGL transport and fractionation", "per_bbl", "NGL"],
  ["water_disposal_per_bbl", "Water disposal and hauling", "per_bbl", "Water"],
  ["sev_tax_oil_pct", "Oil severance or production tax, %", "pct", "Taxes"],
  ["sev_tax_gas_pct", "Gas severance or production tax, %", "pct", "Taxes"],
  ["ad_val_pct", "Ad valorem or property tax, %", "pct", "Taxes"],
];
export const MARKET_GROUPS: MarketGroup[] = ["Oil", "Gas", "NGL", "Water", "Taxes"];
/** A blank field means this, not zero. */
export const MARKET_BLANK: Partial<Record<keyof Market, number>> = { pop_pct: 1, btu_factor: 1 };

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
            <span className="muted small">Differentials, gas shrink and fees, NGL, water, taxes. The defaults suit a Permian well.</span>
          </summary>
          <p className="muted small">
            The book's defaults. Differentials that vary by basin, county or formation go in areas on the Prices and
            differentials screen; a single well's own terms go on the well.
          </p>
          <div className="mgroups">
            {MARKET_GROUPS.map((g) => (
              <fieldset key={g} className="mgroup">
                <legend>{g}</legend>
                {MARKET_FIELDS.filter((f) => f[3] === g).map(([k, label, kind]) => (
                  <label className="field" key={k}>
                    <span>
                      {label}
                      {kind && kind !== "pct" ? `, ${priceUnit(kind, d)}` : ""}
                    </span>
                    <input
                      type="number"
                      step="any"
                      value={shown(kind, (s.market[k] as number | null | undefined) ?? MARKET_BLANK[k] ?? 0)}
                      onChange={(e) => set({ market: { ...s.market, [k]: stored(kind, num(e.target.value)) } })}
                    />
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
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
