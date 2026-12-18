// Differentials by area: oil and gas differentials, heat content, shrink, NGL, fees and water by basin, state,
// county, formation or operator. A well takes its area's terms over the book's, and its own over both.
import { useState } from "react";
import type { Market } from "../engine/engine.ts";
import { getDisplay, priceFromDisplay, priceToDisplay, priceUnit } from "../format.ts";
import { areaFor, areaMatches, type Book, type MarketArea, newId } from "../workbench.ts";
import { MARKET_BLANK, MARKET_FIELDS, MARKET_GROUPS } from "./Settings.tsx";

type SetBook = (f: (b: Book) => Book) => void;
const MATCH: [keyof MarketArea["match"], string][] = [
  ["basin", "Basin"],
  ["state", "State or province"],
  ["county", "County"],
  ["formation", "Formation"],
  ["operator", "Operator"],
];
const r4 = (v: number) => Math.round(v * 10000) / 10000;

export function AreasPanel({ book, setBook }: { book: Book; setBook: SetBook }) {
  const s = book.settings;
  const areas = s.areas ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const setAreas = (f: (a: MarketArea[]) => MarketArea[]) =>
    setBook((b) => ({ ...b, settings: { ...b.settings, areas: f(b.settings.areas ?? []) } }));
  const count = (a: MarketArea) => book.cases.filter((c) => areaFor(c, s)?.id === a.id).length;
  const unassigned = book.cases.filter((c) => !areaFor(c, s)).length;
  const basins = [...new Set(book.cases.map((c) => (c.basin ?? "").trim()).filter(Boolean))].filter(
    (bn) => !areas.some((a) => (a.match.basin ?? "").toLowerCase() === bn.toLowerCase()),
  );
  const add = (a: MarketArea) => {
    setAreas((l) => [...l, a]);
    setOpen(a.id);
  };
  return (
    <section className="panel">
      <div className="report-head">
        <div>
          <h2>Differentials by area</h2>
          <p className="muted small">
            Each area's differentials, heat content, shrink, NGL, fees and water costs apply to the wells it matches. The
            first matching area wins; a well can pick its own on its Costs, prices and taxes tab. {unassigned} of{" "}
            {book.cases.length} wells take the book's terms from Settings.
          </p>
        </div>
        <div className="row">
          {basins.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setAreas((l) => [...l, ...basins.map((bn) => ({ id: newId(), name: bn, match: { basin: bn }, market: {} }))])
              }
            >
              One area per basin ({basins.length})
            </button>
          )}
          <button type="button" className="primary" onClick={() => add({ id: newId(), name: `Area ${areas.length + 1}`, match: {}, market: {} })}>
            + Add an area
          </button>
        </div>
      </div>
      {areas.length > 0 && (
        <table className="grid">
          <thead>
            <tr>
              <th>Area</th>
              <th>Matches</th>
              <th>Terms set</th>
              <th className="num">Wells</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {areas.map((a, i) => (
              <tr key={a.id}>
                <td>{a.name}</td>
                <td className="muted">
                  {MATCH.filter(([k]) => a.match[k]?.trim())
                    .map(([k, l]) => `${l}: ${a.match[k]}`)
                    .join(" · ") || "only wells set to it"}
                </td>
                <td className="muted">{Object.keys(a.market).length || "none yet"}</td>
                <td className="num">{count(a)}</td>
                <td>
                  <div className="row">
                    <button type="button" className="link" onClick={() => setOpen(open === a.id ? null : a.id)}>
                      {open === a.id ? "Close" : "Edit"}
                    </button>
                    {i > 0 && (
                      <button
                        type="button"
                        className="link"
                        title="Earlier areas win when two match"
                        onClick={() => setAreas((l) => [...l.slice(0, i - 1), a, l[i - 1] as MarketArea, ...l.slice(i + 1)])}
                      >
                        Move up
                      </button>
                    )}
                    <button
                      type="button"
                      className="link danger"
                      onClick={() => {
                        if (confirm(`Delete the area "${a.name}"?`)) setAreas((l) => l.filter((x) => x.id !== a.id));
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {areas
        .filter((a) => a.id === open)
        .map((a) => (
          <AreaEditor key={a.id} book={book} area={a} onChange={(n) => setAreas((l) => l.map((x) => (x.id === a.id ? n : x)))} />
        ))}
    </section>
  );
}

function AreaEditor({ book, area, onChange }: { book: Book; area: MarketArea; onChange: (a: MarketArea) => void }) {
  const d = getDisplay();
  const base = book.settings.market;
  const shown = (kind: string | null, v: number) => (kind === "pct" ? r4(v * 100) : kind ? r4(priceToDisplay(kind as never, v, d)) : v);
  const stored = (kind: string | null, v: number) => (kind === "pct" ? v / 100 : kind ? priceFromDisplay(kind as never, v, d) : v);
  const matched = book.cases.filter((c) => areaMatches(area, c));
  return (
    <div className="editor">
      <div className="fieldgrid">
        <label className="field">
          <span>Name</span>
          <input value={area.name} onChange={(e) => onChange({ ...area, name: e.target.value })} />
        </label>
        {MATCH.map(([k, l]) => (
          <label key={k} className="field">
            <span>{l} (blank: any)</span>
            <input
              value={area.match[k] ?? ""}
              list={`area-${k}`}
              onChange={(e) => onChange({ ...area, match: { ...area.match, [k]: e.target.value } })}
            />
            <datalist id={`area-${k}`}>
              {[...new Set(book.cases.map((c) => c[k] ?? "").filter(Boolean))].map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          </label>
        ))}
      </div>
      <p className="muted small">
        Matches {matched.length} well{matched.length === 1 ? "" : "s"}
        {matched.length ? `: ${matched.slice(0, 6).map((c) => c.name).join(", ")}${matched.length > 6 ? "…" : ""}` : ""}. Blank terms
        use the book's (shown faintly).
      </p>
      <div className="mgroups">
        {MARKET_GROUPS.map((g) => (
          <fieldset key={g} className="mgroup">
            <legend>{g}</legend>
            {MARKET_FIELDS.filter((f) => f[3] === g).map(([k, label, kind]) => {
              const own = area.market[k] as number | null | undefined;
              return (
                <label key={k} className="field">
                  <span>
                    {label}
                    {kind && kind !== "pct" ? `, ${priceUnit(kind, d)}` : ""}
                  </span>
                  <input
                    type="number"
                    step="any"
                    placeholder={String(shown(kind, (base[k] as number | null | undefined) ?? MARKET_BLANK[k] ?? 0))}
                    value={own == null ? "" : shown(kind, own)}
                    onChange={(e) => {
                      const m = { ...area.market } as Partial<Market>;
                      if (e.target.value === "") delete m[k];
                      else (m as Record<string, number>)[k] = stored(kind, Number(e.target.value));
                      onChange({ ...area, market: m });
                    }}
                  />
                </label>
              );
            })}
          </fieldset>
        ))}
      </div>
    </div>
  );
}
