// PHDWin's other case forms: ID Codes, Memo, Wellbore Completion, Daily Production and Production Tests.
import { useState } from "react";
import {
  dailyToMonthly,
  type DailyProd,
  type GraphNotes,
  idCodesOf,
  memoId,
  memosNewestFirst,
  mergeDaily,
  parseDaily,
  type ProdTest,
  testGor,
  testWaterCut,
  unassignedCodes,
  type Wellbore,
  WELL_STATUSES,
} from "../casedata.ts";
import type { Book, WellCase } from "../workbench.ts";

type Set = (p: Partial<WellCase>) => void;
const n = (v: string) => (v.trim() === "" ? null : Number(v));
const fmt = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? "" : v.toLocaleString(undefined, { maximumFractionDigits: d }));

export function IdCodesPanel({ book, c, set }: { book: Book; c: WellCase; set: Set }) {
  const codes = idCodesOf(book.settings);
  const extra = unassignedCodes(c, book.settings);
  const put = (k: string, v: string) => {
    const next = { ...(c.idCodes ?? {}), [k]: v };
    if (!v) delete next[k];
    set({ idCodes: next });
  };
  return (
    <section className="panel">
      <h2>ID codes</h2>
      <div className="kv">
        <span>Case ID</span>
        <code>{c.id}</code>
      </div>
      {codes.map((k) => (
        <label key={k} className="field">
          <span>{k}</span>
          <input value={c.idCodes?.[k] ?? ""} onChange={(e) => put(k, e.target.value)} />
        </label>
      ))}
      {extra.length > 0 && (
        <>
          <h3>Not in this project's list</h3>
          {extra.map((k) => (
            <label key={k} className="field">
              <span>{k}</span>
              <input value={c.idCodes?.[k] ?? ""} onChange={(e) => put(k, e.target.value)} />
            </label>
          ))}
        </>
      )}
      <p className="muted small">The codes listed here are set for the project in Project settings, ID codes. Imports and merges can match on any of them.</p>
    </section>
  );
}

export function WellborePanel({ c, set }: { c: WellCase; set: Set }) {
  const w: Wellbore = c.wellbore ?? {};
  const put = (p: Partial<Wellbore>) => set({ wellbore: { ...w, ...p } });
  const numF = (label: string, k: keyof Wellbore) => (
    <label className="field">
      <span>{label}</span>
      <input type="number" step="any" value={(w[k] as number | null | undefined) ?? ""} onChange={(e) => put({ [k]: n(e.target.value) })} />
    </label>
  );
  const dateF = (label: string, k: keyof Wellbore) => (
    <label className="field">
      <span>{label}</span>
      <input type="date" value={(w[k] as string | null | undefined) ?? ""} onChange={(e) => put({ [k]: e.target.value || null })} />
    </label>
  );
  return (
    <section className="panel">
      <h2>Wellbore and completion</h2>
      <div className="row">
        <label className="field">
          <span>Well number</span>
          <input value={w.wellNumber ?? ""} onChange={(e) => put({ wellNumber: e.target.value })} />
        </label>
        <label className="field">
          <span>Status</span>
          <select value={w.status ?? ""} onChange={(e) => put({ status: e.target.value || undefined })}>
            <option value="">—</option>
            {WELL_STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Major phase</span>
          <select value={c.majorPhase ?? ""} onChange={(e) => set({ majorPhase: (e.target.value || null) as WellCase["majorPhase"] })}>
            <option value="">From the forecast</option>
            <option value="oil">Oil</option>
            <option value="gas">Gas</option>
          </select>
        </label>
      </div>
      <div className="row">
        {dateF("Spud date", "spudDate")}
        {dateF("Completion date", "completionDate")}
        {dateF("First production", "firstProdDate")}
      </div>
      <div className="row">
        {numF("Total depth (MD), ft", "totalDepthFt")}
        {numF("True vertical depth, ft", "tvdFt")}
        {numF("Elevation, ft", "elevationFt")}
      </div>
      <div className="row">
        {numF("Perforations top, ft", "perfTopFt")}
        {numF("Perforations bottom, ft", "perfBottomFt")}
        {numF("Frac stages", "stages")}
      </div>
      <div className="row">
        {numF("Proppant, lb", "proppantLbs")}
        {numF("Fluid, bbl", "fluidBbl")}
      </div>
    </section>
  );
}

export function MemoPanel({ c, set, who }: { c: WellCase; set: Set; who?: string }) {
  const [text, setText] = useState("");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const memos = memosNewestFirst(c);
  const put = (id: string, p: Partial<NonNullable<WellCase["memos"]>[number]>) =>
    set({ memos: (c.memos ?? []).map((m) => (m.id === id ? { ...m, ...p } : m)) });
  return (
    <section className="panel">
      <h2>Memo</h2>
      <div className="row">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
        <input className="grow" value={text} placeholder="A dated note: what changed, why, who said so" onChange={(e) => setText(e.target.value)} aria-label="Note" />
        <button
          type="button"
          disabled={!text.trim() || !date}
          onClick={() => {
            set({ memos: [...(c.memos ?? []), { id: memoId(), date, text: text.trim(), ...(who ? { by: who } : {}) }] });
            setText("");
          }}
        >
          Add note
        </button>
      </div>
      {memos.length === 0 ? (
        <p className="muted small">No notes yet.</p>
      ) : (
        <table className="grid compact">
          <thead>
            <tr>
              <th>Date</th>
              <th>Note</th>
              <th title="Print on reports">On reports</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {memos.map((m) => (
              <tr key={m.id}>
                <td>
                  <input type="date" value={m.date} onChange={(e) => put(m.id, { date: e.target.value })} aria-label="Date" />
                </td>
                <td className="grow">
                  <textarea rows={1} value={m.text} onChange={(e) => put(m.id, { text: e.target.value })} aria-label="Note" />
                  {m.by && <div className="muted small">{m.by}</div>}
                </td>
                <td>
                  <input type="checkbox" checked={!!m.onReports} onChange={(e) => put(m.id, { onReports: e.target.checked })} aria-label="On reports" />
                </td>
                <td>
                  <button type="button" className="link" onClick={() => set({ memos: (c.memos ?? []).filter((x) => x.id !== m.id) })}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function DailyPanel({ c, set }: { c: WellCase; set: Set }) {
  const [paste, setPaste] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const rows = [...(c.daily ?? [])].reverse();
  const shown = rows.slice(0, 120);
  return (
    <section className="panel">
      <div className="report-head">
        <div>
          <h2>Daily production, gross</h2>
          <p className="muted small">{(c.daily ?? []).length} days. Paste rows from Excel: date, oil, gas, water, hours (a header row is fine).</p>
        </div>
        {(c.daily ?? []).length > 0 && (
          <div className="row">
            <button
              type="button"
              title="Replace the monthly history for these months with the daily totals"
              onClick={() => {
                const months = dailyToMonthly(c.daily ?? []);
                const keep = c.history.filter((h) => !months.some((m) => m.month === h.month));
                set({ history: [...keep, ...months].sort((a, b) => a.month.localeCompare(b.month)) });
                setMsg(`${months.length} months of history set from the daily figures.`);
              }}
            >
              Sum to monthly history
            </button>
            <button type="button" className="link danger" onClick={() => confirm("Remove every daily figure for this well?") && set({ daily: [] })}>
              Clear
            </button>
          </div>
        )}
      </div>
      <textarea rows={3} value={paste} placeholder={"2026-01-01\t120\t340\t60\n2026-01-02\t118\t335\t62"} onChange={(e) => setPaste(e.target.value)} aria-label="Paste daily production" />
      <div className="row">
        <button
          type="button"
          disabled={!paste.trim()}
          onClick={() => {
            const add = parseDaily(paste);
            set({ daily: mergeDaily(c.daily ?? [], add) });
            setMsg(add.length ? `${add.length} days added.` : "No rows with a date were found.");
            setPaste("");
          }}
        >
          Add these days
        </button>
        {msg && <span className="muted small">{msg}</span>}
      </div>
      {shown.length > 0 && (
        <div className="tablewrap short">
          <table className="grid compact">
            <thead>
              <tr>
                <th>Date</th>
                <th className="num">Oil, bbl</th>
                <th className="num">Gas, mcf</th>
                <th className="num">Water, bbl</th>
                <th className="num">Hours</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((d: DailyProd) => (
                <tr key={d.date}>
                  <td>{d.date}</td>
                  <td className="num">{fmt(d.oil)}</td>
                  <td className="num">{fmt(d.gas)}</td>
                  <td className="num">{fmt(d.water)}</td>
                  <td className="num">{fmt(d.hours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > shown.length && <p className="muted small">Newest 120 of {rows.length} days shown.</p>}
        </div>
      )}
    </section>
  );
}

export function TestsPanel({ c, set }: { c: WellCase; set: Set }) {
  const tests = [...(c.tests ?? [])].sort((a, b) => b.date.localeCompare(a.date));
  const put = (id: string, p: Partial<ProdTest>) => set({ tests: (c.tests ?? []).map((t) => (t.id === id ? { ...t, ...p } : t)) });
  return (
    <section className="panel">
      <div className="report-head">
        <div>
          <h2>Production tests</h2>
          <p className="muted small">Rates per day over each test. GOR and water cut are worked out from them. Tests plot on the rate graphs.</p>
        </div>
        <button
          type="button"
          onClick={() => set({ tests: [...(c.tests ?? []), { id: memoId(), date: new Date().toISOString().slice(0, 10), oil: 0, gas: 0, water: 0, hours: 24 }] })}
        >
          Add a test
        </button>
      </div>
      {tests.length > 0 && (
        <div className="tablewrap">
          <table className="grid compact tests">
            <thead>
              <tr>
                <th>Date</th>
                <th className="num">Oil, bbl/d</th>
                <th className="num">Gas, mcf/d</th>
                <th className="num">Water, bbl/d</th>
                <th className="num">Hours</th>
                <th>Choke</th>
                <th className="num">Tubing psi</th>
                <th className="num">Casing psi</th>
                <th className="num">GOR, scf/bbl</th>
                <th className="num">Water cut</th>
                <th>Note</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {tests.map((t) => (
                <tr key={t.id}>
                  <td>
                    <input type="date" value={t.date} onChange={(e) => put(t.id, { date: e.target.value })} aria-label="Date" />
                  </td>
                  {(["oil", "gas", "water", "hours"] as const).map((k) => (
                    <td key={k} className="num">
                      <input type="number" step="any" value={t[k] ?? ""} onChange={(e) => put(t.id, { [k]: n(e.target.value) ?? 0 })} aria-label={k} />
                    </td>
                  ))}
                  <td>
                    <input value={t.choke ?? ""} onChange={(e) => put(t.id, { choke: e.target.value })} aria-label="Choke" />
                  </td>
                  {(["tubingPsi", "casingPsi"] as const).map((k) => (
                    <td key={k} className="num">
                      <input type="number" step="any" value={t[k] ?? ""} onChange={(e) => put(t.id, { [k]: n(e.target.value) })} aria-label={k} />
                    </td>
                  ))}
                  <td className="num">{fmt(testGor(t), 0)}</td>
                  <td className="num">{testWaterCut(t) == null ? "" : `${fmt((testWaterCut(t) ?? 0) * 100)}%`}</td>
                  <td>
                    <input value={t.note ?? ""} onChange={(e) => put(t.id, { note: e.target.value })} aria-label="Note" />
                  </td>
                  <td>
                    <button type="button" className="link" onClick={() => set({ tests: (c.tests ?? []).filter((x) => x.id !== t.id) })}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** PHDWin's Graph Properties for one well: title lines above and below the graph, notes and reference lines. */
export function GraphNotesPanel({ c, set }: { c: WellCase; set: Set }) {
  const g: GraphNotes = c.graph ?? {};
  const put = (patch: Partial<GraphNotes>) => set({ graph: { ...g, ...patch } });
  const titles = g.titles ?? { top: ["{name}", "{field} · {county}, {state}"], bottom: [] };
  const notes = g.notes ?? [];
  const refs = g.refs ?? [];
  const streams = ["oil", "gas", "water"] as const;
  return (
    <details className="panel gnotes">
      <summary>
        Graph titles, notes and lines
        <span className="muted small">
          {" "}
          {notes.length} notes · {refs.length} lines
        </span>
      </summary>
      <div className="cols2">
        <label>
          Title lines above the graph (one per line)
          <textarea rows={3} value={titles.top.join("\n")} onChange={(e) => put({ titles: { ...titles, top: e.target.value.split("\n") } })} />
        </label>
        <label>
          Title lines below the graph
          <textarea rows={3} value={titles.bottom.join("\n")} onChange={(e) => put({ titles: { ...titles, bottom: e.target.value.split("\n") } })} />
        </label>
      </div>
      <p className="muted small">Fill-ins: {"{name} {field} {lease} {operator} {county} {state} {asOf}"}. Tests, the report date and the economic limit are drawn on their own.</p>
      <h4>Notes on the graph</h4>
      <table className="tests">
        <thead>
          <tr>
            <th>Month</th>
            <th>Rate /d</th>
            <th>Stream</th>
            <th>Text</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {notes.map((n0, i) => {
            const upd = (p: Partial<typeof n0>) => put({ notes: notes.map((q, k) => (k === i ? { ...q, ...p } : q)) });
            return (
              <tr key={i}>
                <td>
                  <input type="month" value={n0.month} onChange={(e) => upd({ month: e.target.value })} />
                </td>
                <td>
                  <input type="number" value={n0.rate} onChange={(e) => upd({ rate: Number(e.target.value) })} />
                </td>
                <td>
                  <select value={n0.stream ?? "oil"} onChange={(e) => upd({ stream: e.target.value as (typeof streams)[number] })}>
                    {streams.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <input value={n0.text} onChange={(e) => upd({ text: e.target.value })} />
                </td>
                <td>
                  <button type="button" className="mini" onClick={() => put({ notes: notes.filter((_, k) => k !== i) })} aria-label="Remove note">
                    ×
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <button type="button" className="mini" onClick={() => put({ notes: [...notes, { month: new Date().toISOString().slice(0, 7), rate: 100, text: "Note", stream: "oil" }] })}>
        Add note
      </button>
      <h4>Reference lines</h4>
      <table className="tests">
        <thead>
          <tr>
            <th>Rate /d</th>
            <th>Stream</th>
            <th>Label</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {refs.map((r, i) => {
            const upd = (p: Partial<typeof r>) => put({ refs: refs.map((q, k) => (k === i ? { ...q, ...p } : q)) });
            return (
              <tr key={i}>
                <td>
                  <input type="number" value={r.rate} onChange={(e) => upd({ rate: Number(e.target.value) })} />
                </td>
                <td>
                  <select value={r.stream ?? "oil"} onChange={(e) => upd({ stream: e.target.value as (typeof streams)[number] })}>
                    {streams.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <input value={r.label} onChange={(e) => upd({ label: e.target.value })} />
                </td>
                <td>
                  <button type="button" className="mini" onClick={() => put({ refs: refs.filter((_, k) => k !== i) })} aria-label="Remove line">
                    ×
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <button type="button" className="mini" onClick={() => put({ refs: [...refs, { rate: 10, label: "Economic rate", stream: "oil" }] })}>
        Add line
      </button>
    </details>
  );
}
