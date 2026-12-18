// Matching for Find anything (screens/Palette.tsx): every word typed must appear; labels that start with
// what was typed come first.
export interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  run: () => void;
}

export const matches = (q: string, item: Pick<PaletteItem, "label" | "hint" | "group">) => {
  const hay = `${item.label} ${item.hint ?? ""} ${item.group}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((t) => hay.includes(t));
};

/** Items whose label starts with the words typed come first, then the rest in their order. */
export function rank(q: string, items: PaletteItem[], max = 50): PaletteItem[] {
  const hits = items.filter((i) => matches(q, i));
  const lead = q.trim().toLowerCase();
  if (!lead) return hits.slice(0, max);
  const starts = hits.filter((i) => i.label.toLowerCase().startsWith(lead));
  return [...starts, ...hits.filter((i) => !starts.includes(i))].slice(0, max);
}

