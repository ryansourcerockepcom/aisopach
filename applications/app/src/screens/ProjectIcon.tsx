// A project's picture (an oil and gas symbol on its colour) and the picker that chooses it.
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { colorOf, iconOf, PROJECT_COLORS, PROJECT_ICONS, type ProjectLook } from "../projecticons.ts";

export function ProjectBadge({ look, size = 28, label }: { look: ProjectLook; size?: number; label?: string }) {
  const icon = iconOf(look.icon);
  return (
    <span
      className="projbadge"
      style={{ width: size, height: size, background: colorOf(look.color).hex, borderRadius: Math.round(size * 0.26) }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      title={label}
    >
      <Glyph d={icon.d} size={Math.round(size * 0.68)} />
    </span>
  );
}

const Glyph = ({ d, size }: { d: string; size: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

/** Colour swatches over a grid of icons, each drawn in the chosen colour. Picking one calls `onChange` at once. */
export function IconPicker({ value, onChange }: { value: ProjectLook; onChange: (look: ProjectLook) => void }) {
  return (
    <div className="iconpick">
      <div className="swatches" role="radiogroup" aria-label="Colour">
        {PROJECT_COLORS.map((c) => (
          <button
            key={c.key}
            type="button"
            role="radio"
            aria-checked={value.color === c.key}
            aria-label={c.name}
            title={c.name}
            className={value.color === c.key ? "on" : ""}
            style={{ background: c.hex }}
            onClick={() => onChange({ ...value, color: c.key })}
          />
        ))}
      </div>
      <div className="icongrid" role="radiogroup" aria-label="Icon">
        {PROJECT_ICONS.map((i) => (
          <button
            key={i.key}
            type="button"
            role="radio"
            aria-checked={value.icon === i.key}
            aria-label={i.name}
            title={i.name}
            className={value.icon === i.key ? "on" : ""}
            style={{ "--c": colorOf(value.color).hex } as CSSProperties}
            onClick={() => onChange({ ...value, icon: i.key })}
          >
            <Glyph d={i.d} size={22} />
          </button>
        ))}
      </div>
    </div>
  );
}

/** The badge as a button that opens the picker in a small pop-over; closes on Escape or a click outside. */
export function BadgeButton({ look, onChange, size = 28, name }: { look: ProjectLook; onChange: (look: ProjectLook) => void; size?: number; name: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  // Under the badge, or above it when there is no room below, and never off the side of the window.
  useLayoutEffect(() => {
    const el = pop.current;
    if (!open || !el || !box.current) return;
    el.showPopover();
    const at = box.current.getBoundingClientRect();
    const below = at.bottom + 6;
    const top = below + el.offsetHeight > window.innerHeight - 8 ? at.top - 6 - el.offsetHeight : below;
    el.style.top = `${Math.max(8, top)}px`;
    el.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - el.offsetWidth - 8))}px`;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    // The picker does not move with the page, so scrolling the page or the table puts it away.
    const scrolled = (e: Event) => !pop.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    document.addEventListener("scroll", scrolled, true);
    return () => {
      document.removeEventListener("scroll", scrolled, true);
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <span className="badgebtn" ref={box}>
      <button type="button" className="badgehit" aria-expanded={open} title={`Change the icon and colour of ${name}`} onClick={() => setOpen((x) => !x)}>
        <ProjectBadge look={look} size={size} />
        <span className="sr">Change the icon and colour of {name}</span>
      </button>
      {open && (
        <div className="badgepop" ref={pop} popover="manual" role="dialog" aria-label={`Icon and colour of ${name}`}>
          <IconPicker value={look} onChange={onChange} />
        </div>
      )}
    </span>
  );
}
