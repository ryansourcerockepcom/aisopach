// PHDWin's tax editor: the 33 state models with their rates (changeable per project), and the project's own tax
// models with percentages, dollar rates, local tax, sliding scales, tranches and a balance (credit) pool. A case picks
// a state or a model on its Costs tab. Models can be exported to a file and read back in.
import { useState } from "react";
import type { SeveranceRates, StreamBasis, Streams, TaxScale } from "../engine/engine.ts";
import { STATE_SEVERANCE } from "../engine/severance.ts";
import { type Settings, stateTaxTable, type TaxModel } from "../workbench.ts";
import { download } from "./Reports.tsx";

const pctIn = (v: number | null | undefined) => (v == null ? "" : +(v * 100).toFixed(6));
const pctOut = (s: string) => (s === "" ? null : Number(s) / 100);
const numOut = (s: string) => (s === "" ? null : Number(s));

/** The fields every model and state shares. */
function RatesEditor({ r, set }: { r: Partial<SeveranceRates>; set: (p: Partial<SeveranceRates>) => void }) {
  const scales = r.scales ?? [];
  const setScale = (i: number, sc: TaxScale | null) => set({ scales: sc ? scales.map((x, j) => (j === i ? sc : x)) : scales.filter((_, j) => j !== i) });
  return (
    <>
      <div className="row">
        <label className="field inline">
          <span>Oil, % of value</span>
          <input type="number" step="any" value={pctIn(r.oil)} onChange={(e) => set({ oil: pctOut(e.target.value) ?? 0 })} />
        </label>
        <label className="field inline">
          <span>Gas, % of value</span>
          <input type="number" step="any" value={pctIn(r.gas)} onChange={(e) => set({ gas: pctOut(e.target.value) ?? 0 })} />
        </label>
        <label className="field inline">
          <span>NGL, % (blank: oil's)</span>
          <input type="number" step="any" value={pctIn(r.ngl)} onChange={(e) => set({ ngl: pctOut(e.target.value) ?? undefined })} />
        </label>
        <label className="field inline">
          <span>Oil and NGL, $ a barrel</span>
          <input type="number" step="any" value={r.oilPerBbl ?? ""} onChange={(e) => set({ oilPerBbl: numOut(e.target.value) })} />
        </label>
        <label className="field inline">
          <span>Gas, $ an mcf</span>
          <input type="number" step="any" value={r.gasPerMcf ?? ""} onChange={(e) => set({ gasPerMcf: numOut(e.target.value) })} />
        </label>
        <label className="field inline">
          <span>Local tax, % of revenue</span>
          <input type="number" step="any" value={pctIn(r.local)} onChange={(e) => set({ local: pctOut(e.target.value) })} />
        </label>
        <label className="field inline">
          <span>Balance pool (tax credit), $</span>
          <input type="number" step="any" value={r.creditPool ?? ""} onChange={(e) => set({ creditPool: numOut(e.target.value) })} />
        </label>
      </div>
      <p className="muted small">
        Tax a month = volume × price × % + volume × dollar rate + revenue × local %, each times the case's revenue interest. A balance pool is used up
        before any of it is paid.
      </p>
      {scales.map((sc, i) => (
        <fieldset key={i} className="mgroup">
          <legend>
            {sc.kind === "sliding" ? "Sliding scale" : "Tranches"} on {sc.stream}, by {sc.by === "price" ? "price" : "daily rate"}{" "}
            <button type="button" className="link" onClick={() => setScale(i, null)}>
              Remove
            </button>
          </legend>
          <div className="row">
            <select value={sc.stream} onChange={(e) => setScale(i, { ...sc, stream: e.target.value as TaxScale["stream"] })} aria-label="Product">
              <option value="oil">Oil</option>
              <option value="gas">Gas</option>
            </select>
            <select value={sc.by} onChange={(e) => setScale(i, { ...sc, by: e.target.value as TaxScale["by"] })} aria-label="Set by">
              <option value="price">By price</option>
              <option value="rate">By gross daily rate</option>
            </select>
            <select value={sc.kind} onChange={(e) => setScale(i, { ...sc, kind: e.target.value as TaxScale["kind"] })} aria-label="Kind">
              <option value="sliding">Sliding: the whole volume at its tier's rate</option>
              <option value="tranche">Tranches: each slice of the rate at its own rate</option>
            </select>
          </div>
          <table className="grid">
            <thead>
              <tr>
                <th>Up to ({sc.by === "price" ? (sc.stream === "oil" ? "$/bbl" : "$/mcf") : sc.stream === "oil" ? "bbl/d" : "mcf/d"}; blank: no top)</th>
                <th>Rate, %</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sc.tiers.map((t, k) => (
                <tr key={k}>
                  <td>
                    <input type="number" step="any" value={t.upTo ?? ""} onChange={(e) => setScale(i, { ...sc, tiers: sc.tiers.map((x, j) => (j === k ? { ...x, upTo: numOut(e.target.value) } : x)) })} />
                  </td>
                  <td>
                    <input type="number" step="any" value={pctIn(t.rate)} onChange={(e) => setScale(i, { ...sc, tiers: sc.tiers.map((x, j) => (j === k ? { ...x, rate: pctOut(e.target.value) ?? 0 } : x)) })} />
                  </td>
                  <td>
                    <button type="button" className="link" onClick={() => setScale(i, { ...sc, tiers: sc.tiers.filter((_, j) => j !== k) })}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="mini" onClick={() => setScale(i, { ...sc, tiers: [...sc.tiers, { upTo: null, rate: 0 }] })}>
            Add a tier
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        className="mini"
        onClick={() => set({ scales: [...scales, { stream: "oil", by: "price", kind: "sliding", tiers: [{ upTo: 50, rate: 0.03 }, { upTo: null, rate: 0.05 }] }] })}
      >
        Add a sliding scale or tranches
      </button>
    </>
  );
}

export function TaxModelsPanel({ s, set }: { s: Settings; set: (p: Partial<Settings>) => void }) {
  const models = s.taxModels ?? [];
  const [open, setOpen] = useState<string>("");
  const table = stateTaxTable(s);
  const putModel = (m: TaxModel) => set({ taxModels: models.some((x) => x.id === m.id) ? models.map((x) => (x.id === m.id ? m : x)) : [...models, m] });
  const model = models.find((m) => m.id === open) ?? null;
  const state = open.startsWith("st:") ? open.slice(3) : null;
  const stRow = state ? table[state] : null;
  return (
    <details className="panel more">
      <summary>
        <h2>Tax models</h2>
        <span className="muted small">The 33 state models and your own, with dollar rates, local tax, sliding scales, tranches and balance pools.</span>
      </summary>
      <div className="row">
        <select value={open} onChange={(e) => setOpen(e.target.value)} aria-label="Model to edit">
          <option value="">Pick a model to edit…</option>
          {models.length > 0 && (
            <optgroup label="This project's models">
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="States">
            {Object.values(STATE_SEVERANCE).map((x) => (
              <option key={x.state} value={`st:${x.state}`}>
                {x.name}
                {s.stateTaxes?.[x.state] ? " (changed)" : ""}
              </option>
            ))}
          </optgroup>
        </select>
        <button
          type="button"
          onClick={() => {
            const name = prompt("Name of the new tax model", "Custom model");
            if (!name?.trim()) return;
            const from = stRow?.base ?? model ?? { oil: s.market.sev_tax_oil_pct, gas: s.market.sev_tax_gas_pct };
            const m: TaxModel = { ...from, id: `tm${Date.now().toString(36)}`, name: name.trim() };
            putModel(m);
            setOpen(m.id);
          }}
        >
          {model || stRow ? "Copy to a new model" : "New model"}
        </button>
        {models.length > 0 && (
          <button type="button" onClick={() => download("tax-models.json", JSON.stringify({ kind: "aisopach-tax-models", models }, null, 1), "application/json")}>
            Export models
          </button>
        )}
        <label className="button">
          Import models
          <input
            type="file"
            accept=".json"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                const j = JSON.parse(await f.text()) as { models?: TaxModel[] };
                const got = (j.models ?? []).filter((m) => m && typeof m.name === "string" && typeof m.oil === "number");
                const used = new Set(models.map((m) => m.name));
                const add = got.map((m) => ({ ...m, id: `tm${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, name: used.has(m.name) ? `${m.name} (imported)` : m.name }));
                set({ taxModels: [...models, ...add] });
                alert(`${add.length} model(s) read in.`);
              } catch {
                alert("That file isn't a tax models file.");
              }
              e.target.value = "";
            }}
          />
        </label>
      </div>
      {model && (
        <>
          <div className="row">
            <label className="field inline">
              <span>Name</span>
              <input value={model.name} onChange={(e) => putModel({ ...model, name: e.target.value })} />
            </label>
            <button
              type="button"
              className="mini danger"
              onClick={() => {
                if (!confirm(`Delete the tax model ${model.name}? Cases on it go back to the book's rates.`)) return;
                set({ taxModels: models.filter((m) => m.id !== model.id) });
                setOpen("");
              }}
            >
              Delete
            </button>
          </div>
          <RatesEditor r={model} set={(p) => putModel({ ...model, ...p } as TaxModel)} />
        </>
      )}
      {stRow && state && (
        <>
          <p className="small">
            {stRow.name}: shipped rates, not yet reviewed against the statute. {stRow.base.note}{" "}
            {s.stateTaxes?.[state] && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  const next = { ...(s.stateTaxes ?? {}) };
                  delete next[state];
                  set({ stateTaxes: next });
                }}
              >
                Back to the shipped rates
              </button>
            )}
          </p>
          <RatesEditor r={stRow.base} set={(p) => set({ stateTaxes: { ...(s.stateTaxes ?? {}), [state]: { ...(s.stateTaxes?.[state] ?? {}), ...p } } })} />
        </>
      )}
    </details>
  );
}

const STREAM_ROWS: { k: keyof Streams; label: string; def: StreamBasis }[] = [
  { k: "tax", label: "Severance and production taxes", def: "nri" },
  { k: "adVal", label: "Ad valorem tax", def: "nri" },
  { k: "opex", label: "Operating costs (LOE, water, overhead)", def: "wi" },
  { k: "capex", label: "Capital", def: "wi" },
];
const BASIS_LABEL: Record<StreamBasis, string> = { nri: "Revenue interest (NRI)", wi: "Working interest (WI)", gross: "8/8 (gross)" };

/** PHDWin's Streams settings: which interest each stream is figured on. `inherit` shows the project's choice as the default. */
export function StreamsEditor({ v, set, inherit }: { v: Streams | null | undefined; set: (next: Streams | null) => void; inherit?: Streams | null }) {
  const put = (k: keyof Streams, b: string) => {
    const next: Streams = { ...(v ?? {}), [k]: b || null };
    set(Object.values(next).some(Boolean) ? next : null);
  };
  return (
    <table className="tests">
      <tbody>
        {STREAM_ROWS.map((r) => {
          const fallback = inherit?.[r.k] ?? r.def;
          return (
            <tr key={r.k}>
              <td>{r.label}</td>
              <td>
                <select value={v?.[r.k] ?? ""} onChange={(e) => put(r.k, e.target.value)} aria-label={`${r.label} figured on`}>
                  <option value="">{inherit !== undefined ? "Project's" : "Standard"}: {BASIS_LABEL[fallback]}</option>
                  {(Object.keys(BASIS_LABEL) as StreamBasis[]).map((b) => (
                    <option key={b} value={b}>
                      {BASIS_LABEL[b]}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function StreamsPanel({ s, set }: { s: Settings; set: (p: Partial<Settings>) => void }) {
  return (
    <details className="panel more">
      <summary>
        <h2>Streams</h2>
        <span className="muted small">Which interest taxes, operating costs and capital are figured on. A well can change these on its Costs tab.</span>
      </summary>
      <StreamsEditor v={s.streams} set={(next) => set({ streams: next })} />
    </details>
  );
}
