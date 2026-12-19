// Walk through the wells' forecasts one at a time, the way evaluators review a reserves run: look at the graph and
// the fit, then mark it right, refit it, try another model, or flag it to come back to. Keys: A right, F flag,
// R refit, S SEDM, D Duong, arrows or [ ] to move.
import { useEffect, useMemo, useState } from "react";
import { DeclineChart } from "../charts.tsx";
import { arpsOf, isSegmented } from "../engine/engine.ts";
import { fitDuong, fitSedm, logLogSlope, ratePoints, segmentFromFit } from "../forecasttools.ts";
import { boe, getDisplay, oil, rateUnit, usd, volumeScale } from "../format.ts";
import { type Book, type CaseRun, declineSeries, type WellCase } from "../workbench.ts";

type Filter = "todo" | "flag" | "all";

export function ReviewScreen({
  book,
  setBook,
  runs,
  onOpen,
}: {
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  runs: Map<string, CaseRun>;
  onOpen: (id: string) => void;
}) {
  const asOf = book.settings.asOf;
  const reviewed = (c: WellCase) => !!c.review && c.review.asOf === asOf;
  const [filter, setFilter] = useState<Filter>("todo");
  const list = useMemo(
    () =>
      book.cases.filter((c) =>
        filter === "all" ? true : filter === "flag" ? reviewed(c) && c.review?.status === "flag" : !reviewed(c),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [book.cases, filter, asOf],
  );
  const [id, setId] = useState<string | null>(null);
  const at = Math.max(0, list.findIndex((c) => c.id === id));
  const c = list[at];
  const [note, setNote] = useState("");
  useEffect(() => setNote(c?.review?.note ?? ""), [c?.id, c?.review?.note]);
  const done = book.cases.filter(reviewed).length;
  const flagged = book.cases.filter((x) => reviewed(x) && x.review?.status === "flag").length;

  const save = (patch: Partial<WellCase>, advance = true) => {
    if (!c) return;
    const next = advance ? (list[at + 1] ?? list[at - 1] ?? null) : c;
    setBook((b) => ({ ...b, cases: b.cases.map((x) => (x.id === c.id ? { ...x, ...patch } : x)) }));
    // In "still to review" the well leaves the list when marked, so stay on the same position.
    if (advance && next) setId(next.id);
  };
  const mark = (status: "ok" | "flag") => save({ review: { status, note: note.trim() || undefined, at: new Date().toISOString(), asOf } });
  const refit = () => {
    if (!c) return;
    const f = c.forecast ?? {};
    save({ oilOverride: null, gasOverride: null, forecast: { ...f, oil: "fit", gas: f.gas === "ratio" ? "ratio" : "fit" } }, false);
  };
  const model = (kind: "sedm" | "duong") => {
    if (!c) return;
    const stream = c.history.some((h) => h.oil > 0) ? "oil" : "gas";
    const pts = ratePoints(c.history, stream, c.forecast?.fitFrom ?? null);
    const fit = kind === "sedm" ? fitSedm(pts) : fitDuong(pts);
    if (!fit) return;
    const tStart = runs.get(c.id)?.forecast?.tStart ?? pts.length;
    const f = c.forecast ?? {};
    save({ forecast: { ...f, [stream]: "segments", segments: { ...(f.segments ?? {}), [stream]: { segments: [segmentFromFit(fit, tStart)] } } } }, false);
  };
  const move = (d: number) => {
    const n = list[at + d];
    if (n) setId(n.id);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (typing || e.ctrlKey || e.metaKey || e.altKey || document.querySelector(".palette")) return;
      const k = e.key.toLowerCase();
      if (k === "a") mark("ok");
      else if (k === "f") mark("flag");
      else if (k === "r") refit();
      else if (k === "s") model("sedm");
      else if (k === "d") model("duong");
      else if (k === "arrowright" || k === "]") move(1);
      else if (k === "arrowleft" || k === "[") move(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const run = c ? runs.get(c.id) : undefined;
  const series = c ? declineSeries(c, run) : null;
  const disp = getDisplay();
  const stream = c && c.history.some((h) => h.oil > 0) ? "oil" : "gas";
  const pts = c ? ratePoints(c.history, stream) : [];
  const regime = logLogSlope(pts);
  const fm = run?.forecast?.[stream];
  const fit = fm && !isSegmented(fm) ? arpsOf(fm) : null;
  const econ = run?.econ;
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Review forecasts</p>
          <h1>
            {done} of {book.cases.length} wells reviewed for {asOf}
            {flagged ? `, ${flagged} flagged` : ""}
          </h1>
          <p className="muted">
            One well at a time: look at the graph, then press A if it is right, F to flag it, R to refit, S or D to try SEDM or Duong. Arrows
            move between wells.
          </p>
        </div>
      </section>
      <div className="row">
        <fieldset className="seg" aria-label="Which wells">
          {(
            [
              ["todo", `Still to review (${book.cases.length - done})`],
              ["flag", `Flagged (${flagged})`],
              ["all", `All (${book.cases.length})`],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className={filter === k ? "on" : ""}>
              <input type="radio" checked={filter === k} onChange={() => setFilter(k)} />
              {label}
            </label>
          ))}
        </fieldset>
        <progress max={book.cases.length || 1} value={done} aria-label="Reviewed" />
      </div>
      {!c ? (
        <section className="panel">
          <p>{filter === "todo" ? "Every well is reviewed for this effective date." : "No wells here."}</p>
        </section>
      ) : (
        <>
          <section className="panel">
            <div className="row">
              <button type="button" onClick={() => move(-1)} disabled={at === 0}>
                ‹ Previous
              </button>
              <h2 className="grow">
                {c.name} <span className="muted small">{c.category} · {c.lease || c.field || ""} · {at + 1} of {list.length}</span>
              </h2>
              <button type="button" className="link" onClick={() => onOpen(c.id)}>
                Open the well
              </button>
              <button type="button" onClick={() => move(1)} disabled={at >= list.length - 1}>
                Next ›
              </button>
            </div>
            {series && <DeclineChart history={series.history} forecast={series.forecast} />}
            <table className="grid kv">
              <tbody>
              <tr>
                <th>Forecast</th>
                <td>{run?.forecast?.notes[0] ?? (run?.error ? `Not run: ${run.error}` : "")}</td>
              </tr>
              {fit && (
                <tr>
                  <th>{stream === "oil" ? "Oil" : "Gas"} decline</th>
                  <td>
                    qi {(fit.qi * volumeScale(stream, disp)).toFixed(1)} {rateUnit(stream, disp)}, Di {(fit.di * 100).toFixed(1)}%, b {fit.b.toFixed(2)}, terminal{" "}
                    {(fit.dmin * 100).toFixed(1)}%{fit.r2 != null ? `, r² ${fit.r2.toFixed(3)}` : ""}
                  </td>
                </tr>
              )}
              {regime && (
                <tr>
                  <th>Flow regime now</th>
                  <td>
                    {regime.regime} (log-log slope {regime.slope.toFixed(2)})
                  </td>
                </tr>
              )}
              {econ && (
                <>
                  <tr>
                    <th>EUR oil</th>
                    <td>{oil(econ.eur.oil)}</td>
                  </tr>
                  <tr>
                    <th>Net reserves</th>
                    <td>{boe(econ.net.boe)}</td>
                  </tr>
                  <tr>
                    <th>PV10</th>
                    <td>{usd(econ.pv["10"] ?? 0)}</td>
                  </tr>
                </>
              )}
              {c.review && reviewed(c) && (
                <tr>
                  <th>Reviewed</th>
                  <td>
                    {c.review.status === "ok" ? "Right" : "Flagged"} {c.review.at.slice(0, 10)}
                  </td>
                </tr>
              )}
              </tbody>
            </table>
          </section>
          <section className="panel">
            <div className="row">
              <button type="button" className="primary" onClick={() => mark("ok")} title="A">
                Looks right (A)
              </button>
              <button type="button" onClick={() => mark("flag")} title="F">
                Flag to come back (F)
              </button>
              <button type="button" onClick={refit} title="R">
                Refit automatically (R)
              </button>
              <button type="button" onClick={() => model("sedm")} title="S">
                Try SEDM (S)
              </button>
              <button type="button" onClick={() => model("duong")} title="D">
                Try Duong (D)
              </button>
              <label className="field inline grow">
                <span>Note</span>
                <input value={note} placeholder="Why it is flagged, or what was changed" onChange={(e) => setNote(e.target.value)} />
              </label>
            </div>
          </section>
        </>
      )}
    </>
  );
}
