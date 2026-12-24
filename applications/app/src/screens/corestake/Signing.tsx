// What a signer sees, wherever they sign: the document as it reads, and the place to sign it.

import { type PointerEvent, useRef, useState } from "react";
import { Why } from "./ui.tsx";

/** The document: "# " centered headings, "## " section headings, blank lines between paragraphs. */
export function PaperView({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <article className="lrpaper">
      {text.split(/\n{2,}/).map((p, i) => (p.startsWith("# ") ? <h2 key={i}>{p.slice(2)}</h2> : p.startsWith("## ") ? <h3 key={i}>{p.slice(3)}</h3> : <p key={i}>{p.split(/(\[[^\][]{2,80}\])/).map((x, k) => (k % 2 ? <mark key={k}>{x}</mark> : x))}</p>))}
      {children}
    </article>
  );
}
export function Drawn({ mark }: { mark: number[][] }) {
  return (
    <svg className="lrdrawn" viewBox="0 0 1000 232" aria-hidden="true">
      {mark.map((k, i) => (
        <polyline key={i} points={k.reduce((a, n, j) => a + (j % 2 ? `${(n * 0.232).toFixed(1)} ` : `${n},`), "")} />
      ))}
    </svg>
  );
}
const POINTS = 2_000;
/** Type a name, draw if you like, agree, and sign. */
export function SignBox({ name: first, busy, why, label = "Sign", onSign }: { name: string; busy: boolean; why: string; label?: string; onSign: (s: { name: string; mark: number[][] }) => void }) {
  const [name, setName] = useState(first);
  const [mark, setMark] = useState<number[][]>([]);
  const [yes, setYes] = useState(false);
  const down = useRef(false);
  const at = (e: PointerEvent<SVGSVGElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const n = (v: number) => Math.max(0, Math.min(1000, Math.round(v * 1000)));
    return [n((e.clientX - b.left) / b.width), n((e.clientY - b.top) / b.height)];
  };
  return (
    <form
      className="lrsign"
      onSubmit={(e) => {
        e.preventDefault();
        if (yes && name.trim() && !busy) onSign({ name: name.trim(), mark: mark.filter((k) => k.length > 2) });
      }}
    >
      <label className="lrfield">
        <span>Your full name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
      </label>
      <div className="lrfield">
        <span>Draw your signature, if you like. Your typed name signs either way.</span>
        <svg
          className="lrpad"
          viewBox="0 0 1000 232"
          preserveAspectRatio="none"
          role="img"
          aria-label="Space to draw a signature"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            down.current = true;
            const p = at(e);
            setMark((m) => (m.length < 50 ? [...m, p] : m));
          }}
          onPointerMove={(e) => {
            if (!down.current) return;
            const p = at(e);
            setMark((m) => (m.reduce((a, k) => a + k.length, 0) < POINTS * 2 ? [...m.slice(0, -1), [...m.at(-1)!, ...p]] : m));
          }}
          onPointerUp={() => (down.current = false)}
          onPointerCancel={() => (down.current = false)}
        >
          <line x1="40" x2="960" y1="188" y2="188" />
          {mark.map((k, i) => (
            <polyline key={i} points={k.reduce((a, n, j) => a + (j % 2 ? `${(n * 0.232).toFixed(1)} ` : `${n},`), "")} />
          ))}
          {!mark.length && name && (
            <text x="50" y="170">
              {name}
            </text>
          )}
        </svg>
      </div>
      <label className="lrtick">
        <input type="checkbox" checked={yes} onChange={(e) => setYes(e.target.checked)} />
        <span>I have read this document, I mean to sign it, and I agree to sign it and receive it electronically.</span>
      </label>
      <Why>{why}</Why>
      <div className="lracts">
        <button type="submit" className="primary" disabled={!yes || !name.trim() || busy}>
          {busy ? "Signing…" : label}
        </button>
        {mark.length > 0 && (
          <button type="button" onClick={() => setMark([])}>
            Clear the drawing
          </button>
        )}
      </div>
    </form>
  );
}
