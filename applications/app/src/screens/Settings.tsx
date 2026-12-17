import type { Market } from "../engine/engine.ts";
import type { Book, Settings } from "../workbench.ts";

const MARKET_FIELDS: [keyof Market, string][] = [
  ["oil_diff", "Oil differential, $/bbl"],
  ["gas_diff", "Gas differential, $/MMBtu"],
  ["btu_factor", "Gas BTU factor"],
  ["gathering_per_mcf", "Gathering, $/mcf"],
  ["transport_per_bbl", "Oil transport, $/bbl"],
  ["sev_tax_oil_pct", "Oil severance tax, fraction"],
  ["sev_tax_gas_pct", "Gas severance tax, fraction"],
  ["ad_val_pct", "Ad valorem, fraction"],
  ["water_disposal_per_bbl", "Water disposal, $/bbl"],
];

export function SettingsScreen({ book, setBook }: { book: Book; setBook: (f: (b: Book) => Book) => void }) {
  const s = book.settings;
  const set = (patch: Partial<Settings>) => setBook((b) => ({ ...b, settings: { ...b.settings, ...patch } }));
  const num = (v: string) => (v === "" ? 0 : Number(v));
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Settings</p>
          <h1>Effective date, prices and costs</h1>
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
            <span>WTI, $/bbl (flat)</span>
            <input type="number" step="any" value={s.wti} onChange={(e) => set({ wti: num(e.target.value) })} />
          </label>
          <label className="field">
            <span>Henry Hub, $/MMBtu (flat)</span>
            <input type="number" step="any" value={s.hh} onChange={(e) => set({ hh: num(e.target.value) })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={s.secPrices} onChange={(e) => set({ secPrices: e.target.checked })} />
            These are the SEC twelve-month first-day-of-month average prices
          </label>
          <label className="field">
            <span>Cost escalation, fraction per year (SEC holds costs flat)</span>
            <input
              type="number"
              step="any"
              value={s.costEscPct}
              onChange={(e) => set({ costEscPct: num(e.target.value) })}
            />
          </label>
        </section>
        <section className="panel">
          <h2>Market and taxes</h2>
          {MARKET_FIELDS.map(([k, label]) => (
            <label className="field" key={k}>
              <span>{label}</span>
              <input
                type="number"
                step="any"
                value={s.market[k] ?? 0}
                onChange={(e) => set({ market: { ...s.market, [k]: num(e.target.value) } })}
              />
            </label>
          ))}
        </section>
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
