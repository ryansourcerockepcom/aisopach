// A forecast made of segments, edited on its graph as in PHDWin: drag a segment's start or end (sideways changes how
// long it runs), Lock X / Lock Y, Lock Segs, walk along the curve and split there, add, remove and pick segments, force
// exponential, and the minor product's padlock (end with the major product). The keys work when the graph has focus.
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { addMonths, daysInMonth, type ProdMonth, type SegmentedStream, segmentRate } from "../engine/engine.ts";
import {
  addAfter,
  bounds,
  endAt,
  endRate,
  forceExponential,
  NEW_KIND_LABEL,
  type NewKind,
  nudgeEnd,
  nudgeStart,
  removeAt,
  segmentAt,
  setEnd,
  setLength,
  setStart,
  splitAt,
  startRate,
} from "../segedit.ts";

const W = 760;
const H = 300;
const PAD = { l: 58, r: 14, t: 12, b: 34 };

export function SegmentGraph({
  value,
  onChange,
  history,
  stream,
  startMonth,
  k,
  unit,
  minor,
}: {
  value: SegmentedStream;
  onChange: (s: SegmentedStream) => void;
  history: ProdMonth[];
  stream: "oil" | "gas" | "water";
  /** The first forecast month. */
  startMonth: string;
  /** Display scale for rates (bbl/d → shown units). */
  k: number;
  unit: string;
  /** A minor product: offer the padlock (end with the major product). */
  minor: boolean;
}) {
  const [sel, setSel] = useState(0);
  const [lockSegs, setLockSegs] = useState(true);
  const [lockAxis, setLockAxis] = useState<"x" | "y" | null>(null);
  const [walkT, setWalkT] = useState<number | null>(null);
  const [newKind, setNewKind] = useState<NewKind>("exponential");
  const [drag, setDrag] = useState<{ which: "start" | "end"; i: number; s: SegmentedStream } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const s = drag?.s ?? value;
  const n = s.segments.length;
  const i = Math.min(sel, n - 1);
  if (!n) return null;

  // History: the last three years, as daily rates.
  const hist = [...history]
    .sort((a, b) => a.month.localeCompare(b.month))
    .filter((h) => h.month < startMonth && h.month >= addMonths(startMonth, -36))
    .map((h) => {
      const back = monthsBetween(h.month, startMonth);
      const v = (h[stream] ?? 0) / (h.days && h.days > 0 ? h.days : daysInMonth(h.month));
      return { t: -back + 0.5, v };
    })
    .filter((p) => p.v > 0);
  const horizon = Math.max(120, ...s.segments.map((_, j) => endAt(s, j) + 24));
  const fc = Array.from({ length: horizon }, (_, j) => ({ t: j + 0.5, v: segmentRate(s, j + 0.5) })).filter((p) => p.v > 0);
  const xlo = hist.length ? Math.min(...hist.map((p) => p.t)) - 1 : 0;
  const xhi = horizon;
  const ys = [...hist.map((p) => p.v), ...fc.map((p) => p.v)].filter((v) => v > 0);
  const ylo = 10 ** Math.floor(Math.log10(Math.max(1e-3, Math.min(...ys)) * 0.8));
  const yhi = 10 ** Math.ceil(Math.log10(Math.max(...ys, 1) * 1.2));
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const x = (t: number) => PAD.l + (iw * (t - xlo)) / (xhi - xlo);
  const y = (v: number) => PAD.t + ih * (1 - (Math.log10(Math.max(v, ylo)) - Math.log10(ylo)) / (Math.log10(yhi) - Math.log10(ylo)));
  const tInv = (px: number) => xlo + ((px - PAD.l) / iw) * (xhi - xlo);
  const vInv = (py: number) => 10 ** (Math.log10(ylo) + (1 - (py - PAD.t) / ih) * (Math.log10(yhi) - Math.log10(ylo)));
  const pt = (e: PointerEvent<SVGElement>) => {
    const svg = svgRef.current;
    const m = svg?.getScreenCTM();
    if (!svg || !m) return { x: 0, y: 0 };
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  };
  const bs = bounds(s);
  const grab = (which: "start" | "end", j: number) => (e: PointerEvent<SVGCircleElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSel(j);
    setDrag({ which, i: j, s: value });
  };
  const pull = (e: PointerEvent<SVGCircleElement>) => {
    if (!drag) return;
    const p = pt(e);
    const v = vInv(p.y);
    if (!(v > 0)) return;
    if (drag.which === "start") {
      setDrag({ ...drag, s: setStart(value, drag.i, v, lockSegs) });
      return;
    }
    // The end: up and down sets the end rate (Lock Y holds it), sideways sets how long the segment runs (Lock X
    // holds the date). Changing the length keeps the end rate where it was dropped.
    let next = value;
    const b = bounds(value)[drag.i]!;
    if (lockAxis !== "x") {
      const months = Math.round(tInv(p.x) - b.start);
      if (months >= 1) next = setLength(next, drag.i, months);
    }
    const rate = lockAxis === "y" ? endRate(value, drag.i) : v;
    next = setEnd(next, drag.i, rate, lockSegs);
    setDrag({ ...drag, s: next });
  };
  const drop = () => {
    if (drag) onChange(drag.s);
    setDrag(null);
  };
  const walked = walkT != null ? { t: walkT, v: segmentRate(s, walkT + 0.5), seg: segmentAt(s, walkT) } : null;
  const cumTo = (t: number) => {
    let c = 0;
    for (let j = 0; j < t; j++) c += segmentRate(s, j + 0.5) * daysInMonth(addMonths(startMonth, j));
    return c;
  };
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const step = ctrl ? 0.03 : 0.05;
    let done = true;
    if (ctrl && e.key === "[") setSel(Math.max(0, i - 1));
    else if (ctrl && e.key === "]") setSel(Math.min(n - 1, i + 1));
    else if (ctrl && (e.key === "a" || e.key === "A")) {
      onChange(addAfter(value, i, e.shiftKey ? newKind : "exponential"));
      setSel(i + 1);
    } else if (ctrl && (e.key === "w" || e.key === "W")) setWalkT(walkT == null ? Math.round(endAt(s, i) / 2) : null);
    else if (ctrl && (e.key === "e" || e.key === "E")) onChange(forceExponential(value, i));
    else if (ctrl && (e.key === "m" || e.key === "M") && minor) togglePad();
    else if (e.key === "ArrowUp" && walkT == null) onChange(nudgeStart(value, i, step, lockSegs));
    else if (e.key === "ArrowDown" && walkT == null) onChange(nudgeStart(value, i, -step, lockSegs));
    // As in PHDWin, Left raises the end rate and Right lowers it.
    else if (e.key === "ArrowLeft" && walkT == null) onChange(nudgeEnd(value, i, step, lockSegs));
    else if (e.key === "ArrowRight" && walkT == null) onChange(nudgeEnd(value, i, -step, lockSegs));
    else if (e.key === "ArrowLeft" && walkT != null) setWalkT(Math.max(0, walkT - 1));
    else if (e.key === "ArrowRight" && walkT != null) setWalkT(walkT + 1);
    else if (e.key === "Delete" && n > 1) {
      onChange(removeAt(value, i));
      setSel(Math.max(0, i - 1));
    } else done = false;
    if (done) e.preventDefault();
  };
  const padLocked = value.endMonths == null;
  const togglePad = () => onChange({ ...value, endMonths: padLocked ? endAt(value, n - 1) : null });
  const segPath = (j: number) => {
    const b = bs[j]!;
    const end = b.months == null ? horizon : b.start + b.months;
    const pts = [];
    for (let t = b.start; t <= end; t += Math.max(1, Math.round((end - b.start) / 80))) pts.push({ t, v: segmentRate(s, Math.min(t, end - 1e-6)) });
    pts.push({ t: end, v: segmentRate(s, end - 1e-6) });
    return pts
      .filter((p) => p.v > 0)
      .map((p, q) => `${q ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`)
      .join("");
  };
  const yTicks: number[] = [];
  for (let d = ylo; d <= yhi * 1.0001; d *= 10) yTicks.push(d);
  const xTicks = Array.from({ length: Math.floor((xhi - Math.max(0, xlo)) / 12) + 1 }, (_, q) => q * 12).filter((t) => t >= xlo && t <= xhi);

  return (
    <div className="seggraph chart">
      <div className="row gtools" role="toolbar" aria-label="Segment tools">
        <span className="small">
          Segment {i + 1} of {n}
        </span>
        <button type="button" className="mini" onClick={() => setSel(Math.max(0, i - 1))} title="Previous segment (Ctrl+[)">
          ‹
        </button>
        <button type="button" className="mini" onClick={() => setSel(Math.min(n - 1, i + 1))} title="Next segment (Ctrl+])">
          ›
        </button>
        <button type="button" className={`mini${lockSegs ? " on" : ""}`} aria-pressed={lockSegs} onClick={() => setLockSegs(!lockSegs)} title="Lock Segs: each segment's end rate stays equal to the next one's start">
          Lock Segs
        </button>
        <button type="button" className={`mini${lockAxis === "x" ? " on" : ""}`} aria-pressed={lockAxis === "x"} onClick={() => setLockAxis(lockAxis === "x" ? null : "x")} title="Lock X: the end keeps its date">
          Lock X
        </button>
        <button type="button" className={`mini${lockAxis === "y" ? " on" : ""}`} aria-pressed={lockAxis === "y"} onClick={() => setLockAxis(lockAxis === "y" ? null : "y")} title="Lock Y: the end keeps its rate">
          Lock Y
        </button>
        <select className="mini" value={newKind} onChange={(e) => setNewKind(e.target.value as NewKind)} aria-label="Kind of segment to add">
          {(Object.keys(NEW_KIND_LABEL) as NewKind[]).map((kk) => (
            <option key={kk} value={kk}>
              {NEW_KIND_LABEL[kk]}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="mini"
          onClick={() => {
            onChange(addAfter(value, i, newKind));
            setSel(i + 1);
          }}
          title="Add a segment after this one (Ctrl+A; Ctrl+Shift+A adds the kind picked)"
        >
          Add segment
        </button>
        <button type="button" className="mini" disabled={n < 2} onClick={() => (onChange(removeAt(value, i)), setSel(Math.max(0, i - 1)))} title="Remove this segment (Delete)">
          Remove
        </button>
        <button type="button" className="mini" onClick={() => onChange(forceExponential(value, i))} title="Exponential: b = 0 (Ctrl+E)">
          Exponential
        </button>
        <button type="button" className={`mini${walkT != null ? " on" : ""}`} aria-pressed={walkT != null} onClick={() => setWalkT(walkT == null ? Math.round(endAt(s, i) / 2) : null)} title="Walk along the curve (Ctrl+W); click the graph or use Left/Right">
          Walk
        </button>
        {walked && (
          <button type="button" className="mini" onClick={() => onChange(splitAt(value, walked.t))} title="Split the segment at the walk point">
            Split here
          </button>
        )}
        {minor && (
          <button type="button" className={`mini${padLocked ? " on" : ""}`} aria-pressed={padLocked} onClick={togglePad} title="Padlock (Ctrl+M): end this product with the major product. Off: it ends at its own date.">
            {padLocked ? "🔒 Ends with the major product" : "🔓 Own end date"}
          </button>
        )}
      </div>
      {walked && (
        <p className="small">
          {addMonths(startMonth, walked.t)}: {(walked.v * k).toFixed(1)} {unit} in segment {walked.seg + 1}; produced to then {Math.round(cumTo(walked.t) * k).toLocaleString()}{" "}
          {unit.replace(/\/d|per day/, "")}
        </p>
      )}
      {minor && !padLocked && (
        <label className="field inline">
          <span>Ends after, months from the forecast start</span>
          <input type="number" min={1} value={value.endMonths ?? ""} onChange={(e) => onChange({ ...value, endMonths: e.target.value ? Math.max(1, Number(e.target.value)) : null })} />
        </label>
      )}
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        tabIndex={0}
        aria-label={`${stream} forecast by segment; keys: Ctrl+[ and Ctrl+] pick a segment, Up/Down start rate, Left/Right end rate, Ctrl+A add, Delete remove, Ctrl+W walk`}
        onKeyDown={key}
        onClick={(e) => {
          if (walkT == null) return;
          const m = svgRef.current?.getScreenCTM();
          if (!m) return;
          const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
          setWalkT(Math.max(0, Math.round(tInv(p.x))));
        }}
        className="plot"
      >
        {yTicks.map((d) => (
          <g key={d}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(d)} y2={y(d)} className="gridline" />
            <text x={PAD.l - 6} y={y(d) + 4} textAnchor="end" className="tick">
              {fmt(d * k)}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <text key={t} x={x(t)} y={H - PAD.b + 14} textAnchor="middle" className="tick">
            {addMonths(startMonth, t).slice(0, 4)}
          </text>
        ))}
        <line x1={x(0)} x2={x(0)} y1={PAD.t} y2={H - PAD.b} className="refline" strokeDasharray="3 3" />
        {hist.map((p, q) => (
          <circle key={q} cx={x(p.t)} cy={y(p.v)} r={2} className={`hist ${stream}`} />
        ))}
        {bs.map((_, j) => (
          <path key={j} d={segPath(j)} fill="none" className={`fc ${stream}${j === i ? " selected" : ""}`} strokeWidth={j === i ? 3 : 1.6} onClick={() => setSel(j)} />
        ))}
        {bs.map((b, j) => (
          <g key={`h${j}`}>
            <circle cx={x(b.start)} cy={y(startRate(s, j))} r={j === i ? 6 : 4.5} className="handle" onPointerDown={grab("start", j)} onPointerMove={pull} onPointerUp={drop}>
              <title>{`Segment ${j + 1} start: drag up or down`}</title>
            </circle>
            <circle cx={x(endAt(s, j))} cy={y(endRate(s, j))} r={j === i ? 6 : 4.5} className="handle end" onPointerDown={grab("end", j)} onPointerMove={pull} onPointerUp={drop}>
              <title>{`Segment ${j + 1} end: up or down sets the end rate, sideways how long it runs`}</title>
            </circle>
          </g>
        ))}
        {walked && <line x1={x(walked.t)} x2={x(walked.t)} y1={PAD.t} y2={H - PAD.b} className="walkline" />}
      </svg>
      <p className="muted small">
        Click the graph to use the keys: Ctrl+[ / Ctrl+] pick a segment, Up/Down move its start 5% (Ctrl 3%), Left/Right raise or lower its end, Ctrl+A add, Delete
        remove, Ctrl+E exponential, Ctrl+W walk{minor ? ", Ctrl+M padlock" : ""}.
      </p>
    </div>
  );
}

function monthsBetween(a: string, b: string): number {
  const [ya, ma] = a.split("-").map(Number);
  const [yb, mb] = b.split("-").map(Number);
  return (yb! - ya!) * 12 + (mb! - ma!);
}
const fmt = (v: number) => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : v >= 10 ? String(Math.round(v)) : v.toFixed(1));
