import { useState, useSyncExternalStore } from "react";
import { type CurveEdit, type CurvePreview, DeclineChart, type GraphAnnot, type Overlay } from "../charts.tsx";
import { GraphSaver } from "../graphexport.tsx";
import { currentLayout, type Layout, paneIds, paneSetup, setLayout, setPane, subscribe, templates } from "../graphs.ts";
import type { DeclinePoint } from "../charts.tsx";

type Series = { history: DeclinePoint[]; forecast: DeclinePoint[] };

/** One or four graphs of a well. In four, every pane has its own template and a curve dragged in one moves in all. */
export function WellGraphs({
  name,
  series,
  edit,
  gasWell,
  annot,
  overlays,
}: {
  name: string;
  series: Series;
  edit: CurveEdit;
  gasWell: boolean;
  annot?: GraphAnnot;
  overlays?: Overlay[];
}) {
  const layout = useSyncExternalStore(subscribe, currentLayout);
  const ids = useSyncExternalStore(subscribe, paneIds);
  const list = useSyncExternalStore(subscribe, templates);
  const [preview, setPreview] = useState<CurvePreview | null>(null);
  // A pane blown up to fill the space; the other three come back with "All four".
  const [big, setBig] = useState<number | null>(null);
  const shared: CurveEdit = { ...edit, preview, onPreview: setPreview };
  if (layout === "none") return <p className="muted small noprint">Graphs are off in this view. Pick 1 or 4 graphs above to show them.</p>;
  if (layout === "one") {
    return (
      <GraphSaver name={`${name} graph`}>
        <DeclineChart history={series.history} forecast={series.forecast} edit={edit} annot={annot} overlays={overlays} />
      </GraphSaver>
    );
  }
  const shown = big == null ? [0, 1, 2, 3] : [big];
  return (
    <div className={`panes${big == null ? "" : " one"}`}>
      {shown.map((i) => {
        const id = ids[i] ?? "rate-time-semilog";
        const setup = paneSetup(id, gasWell);
        return (
          <section key={i} className="pane" aria-label={`Graph ${i + 1}: ${setup.name}`}>
            <header className="panetab">
              <label>
                <span className="sr">Graph {i + 1}</span>
                <select value={id} onChange={(e) => setPane(i, e.target.value)} title="What this pane draws">
                  <option value="cum">{gasWell ? "Rate vs cumulative gas" : "Rate vs cumulative oil"} (main stream)</option>
                  {list.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.builtIn ? "" : " (yours)"}
                    </option>
                  ))}
                </select>
              </label>
              <span className="grow" />
              <button type="button" className="panebtn" onClick={() => setBig(big == null ? i : null)} title={big == null ? "Fill the space with this graph" : "Back to all four graphs"}>
                {big == null ? "Enlarge" : "All four"}
              </button>
            </header>
            <DeclineChart history={series.history} forecast={series.forecast} edit={shared} setup={setup} overlays={overlays} compact annot={annot && { ...annot, titles: i === 0 ? annot.titles : undefined }} />
          </section>
        );
      })}
    </div>
  );
}

/** Switch between four graphs and one. */
export function LayoutSwitch() {
  const layout = useSyncExternalStore(subscribe, currentLayout);
  const opts: [Layout, string, string][] = [
    ["four", "4 graphs", "Four graphs side by side, each with its own template"],
    ["one", "1 graph", "One large graph with the template bar and curve styles"],
    ["none", "No graph", "Forms only, full width (PHDWin's Laptop and Blank views)"],
  ];
  return (
    <fieldset className="seg layoutswitch" aria-label="Graphs shown">
      {opts.map(([k, label, hint]) => (
        <label key={k} className={layout === k ? "on" : ""} title={hint}>
          <input type="radio" name="graph-layout" checked={layout === k} onChange={() => setLayout(k)} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}
