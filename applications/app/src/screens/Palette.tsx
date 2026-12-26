// Find anything: one box, opened with Ctrl+K (⌘K) or "/", that jumps to any screen, any well or any action.
// Type a few letters of any word; arrows choose, Enter goes, Esc closes.
import { useEffect, useMemo, useRef, useState } from "react";
import { type PaletteItem, rank } from "../search.ts";

export type { PaletteItem };

export function Palette({ open, onClose, items }: { open: boolean; onClose: () => void; items: PaletteItem[] }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const shown = useMemo(() => rank(q, items), [q, items]);
  useEffect(() => {
    if (open) {
      setQ("");
      setAt(0);
      setTimeout(() => input.current?.focus(), 0);
    }
  }, [open]);
  useEffect(() => {
    list.current?.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);
  if (!open) return null;
  const choose = (i: PaletteItem | undefined) => {
    if (!i) return;
    onClose();
    i.run();
  };
  return (
    <div className="palette-back" onMouseDown={onClose} role="presentation">
      <div className="palette" role="dialog" aria-label="Find anything" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={input}
          value={q}
          placeholder="Find a well, a screen or an action…"
          aria-label="Find anything"
          onChange={(e) => {
            setQ(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setAt((a) => Math.min(shown.length - 1, a + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setAt((a) => Math.max(0, a - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              choose(shown[at]);
            } else if (e.key === "Escape") onClose();
          }}
        />
        <ul ref={list} role={shown.length ? "listbox" : undefined} aria-label="Matches">
          {shown.map((i, k) => (
            <li key={i.id} data-i={k} role="option" aria-selected={k === at}>
              <button type="button" className={k === at ? "on" : ""} onMouseEnter={() => setAt(k)} onClick={() => choose(i)}>
                <span className="pgroup">{i.group}</span>
                <span className="plabel">{i.label}</span>
                {i.hint && <span className="phint">{i.hint}</span>}
              </button>
            </li>
          ))}
          {!shown.length && <li className="muted small pempty">Nothing matches "{q}".</li>}
        </ul>
        <p className="pkeys muted small">↑ ↓ to choose · Enter to go · Esc to close</p>
      </div>
    </div>
  );
}
