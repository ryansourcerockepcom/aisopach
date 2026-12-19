// A small picture for each project, like the project icons in Claude: an oil and gas symbol on a colour the user
// picks, shown wherever the project is named (the portfolio, the project switcher, project settings). Drawn here
// as 24×24 line art so it scales and needs no image files. A project with none chosen gets a pump jack in a colour
// worked out from its id, so older projects still look different from one another.

const circle = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

/** Each icon: its key, a name for screen readers and the picker, and its strokes (SVG path data). */
export const PROJECT_ICONS: { key: string; name: string; d: string }[] = [
  {
    key: "pumpjack",
    name: "Pump jack",
    d: `M2 21h20M7.5 21L11 9.5l3.5 11.5M3 8.5l15-3.5M18 5l2.6.2.4 3.8-1.6.7M20 9.4V19M18.5 19h3M4.5 8.2v3.3${circle(4.5, 13, 1.6)}${circle(11, 7.3, 1)}`,
  },
  { key: "derrick", name: "Drilling rig", d: "M3 21h18M7 21l4-18h2l4 18M10 3h4M9.6 9.5h4.8M8.6 14h6.8M7.6 18.5h8.8M9.6 9.5l5.8 4.5M8.6 14l7.8 4.5" },
  { key: "drop", name: "Oil drop", d: "M12 3c3.6 4.6 6 7.8 6 11.2a6 6 0 0 1-12 0C6 10.8 8.4 7.6 12 3zM9.2 14.5a2.8 2.8 0 0 0 2.8 2.8" },
  { key: "flame", name: "Gas flame", d: "M12 3c.6 3 4.6 5 4.6 9.6a4.6 4.6 0 0 1-9.2 0c0-2.2 1.1-3.6 2.3-4.6 0 1.8.8 3 2 3.2-.6-2.6-.4-5.4.3-8.2zM7 21h10" },
  { key: "barrel", name: "Barrel", d: "M7 3h10c.9 2.4 1.4 5.4 1.4 9s-.5 6.6-1.4 9H7c-.9-2.4-1.4-5.4-1.4-9S6.1 5.4 7 3zM5.9 8h12.2M5.9 16h12.2" },
  { key: "tank", name: "Storage tank", d: "M4 9c0-1.7 3.6-3 8-3s8 1.3 8 3v12H4zM4 9c0 1.7 3.6 3 8 3s8-1.3 8-3M2 21h20M16.5 12.5V21M18.5 12.2V21M16.5 15h2M16.5 18h2" },
  { key: "valve", name: "Pipeline valve", d: "M2 10h4v4H2M22 10h-4v4h4M6 12h2M16 12h2M8 9l8 6V9l-8 6zM12 12V6M9 6h6" },
  { key: "wellhead", name: "Wellhead", d: "M12 2.5v2M10 4.5h4v16h-4zM8 21h8M10 9H6.5M14 9h3.5M6.5 7.5v3M17.5 7.5v3M10 14H7M7 12.5v3" },
  {
    key: "offshore",
    name: "Offshore platform",
    d: "M2 20.5c1.7 0 1.7-1 3.3-1s1.7 1 3.4 1 1.6-1 3.3-1 1.7 1 3.3 1 1.7-1 3.4-1 1.6 1 3.3 1M6 19V11M18 19V11M4 11h16M6 15l12-4M6 11l12 4M10 11l2-8 2 8",
  },
  { key: "plant", name: "Gas plant", d: "M2 21h20M3 21v-9l5 3v-3l5 3V4h3v17M18 21V9h3v12M14.5 4c0-1.2 1-1.5 1-2.5" },
  { key: "bit", name: "Drill bit", d: "M8 3h8v3H8zM9 6l1 4h4l1-4M10 10l2 11 2-11M10.7 14h2.6M11.3 17.5h1.4" },
  { key: "gauge", name: "Pressure gauge", d: `${circle(12, 12, 8.5)}M12 12l4-4M12 5.5v1.3M5.5 12h1.3M17.2 12h1.3M7.4 7.4l.9.9M10 20.5h4` },
  { key: "pin", name: "Field location", d: `M12 21.5s-6.5-5.8-6.5-11.5a6.5 6.5 0 0 1 13 0c0 5.7-6.5 11.5-6.5 11.5z${circle(12, 10, 2.3)}` },
  { key: "target", name: "Well target", d: `${circle(12, 12, 7)}${circle(12, 12, 2.5)}M12 2v4M12 18v4M2 12h4M18 12h4` },
  { key: "layers", name: "Formations", d: "M3 7.5l9-4.5 9 4.5-9 4.5zM3 12l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5" },
  { key: "decline", name: "Decline curve", d: "M3 3v18h18M6 5.5c1.5 6.5 5.5 10.8 14 12M8 11h.01M11 14.3h.01M15 16.3h.01" },
  {
    key: "money",
    name: "Acquisition",
    d: `${circle(12, 12, 9)}M15 9.2c-.5-1-1.6-1.6-3-1.6-1.9 0-3 1-3 2.2 0 2.8 6 1.5 6 4.4 0 1.3-1.2 2.3-3 2.3-1.6 0-2.7-.6-3.2-1.6M12 6v1.6M12 16.5V18`,
  },
  { key: "bank", name: "Bank or lender", d: "M3 9.5L12 4l9 5.5zM5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 21h18M4 18h16" },
];

/** The colours to pick from, in picker order. Each reads with white line art on top, in both looks. */
export const PROJECT_COLORS: { key: string; name: string; hex: string }[] = [
  { key: "crude", name: "Crude", hex: "#3a3f44" },
  { key: "slate", name: "Slate", hex: "#5b6b7a" },
  { key: "red", name: "Red", hex: "#c0392b" },
  { key: "orange", name: "Orange", hex: "#d35400" },
  { key: "amber", name: "Amber", hex: "#b7860b" },
  { key: "olive", name: "Olive", hex: "#6b7d1f" },
  { key: "green", name: "Green", hex: "#1e8449" },
  { key: "teal", name: "Teal", hex: "#11806a" },
  { key: "blue", name: "Blue", hex: "#1f6fb2" },
  { key: "indigo", name: "Indigo", hex: "#3949ab" },
  { key: "purple", name: "Purple", hex: "#7d3c98" },
  { key: "pink", name: "Pink", hex: "#b03a75" },
];

export interface ProjectLook {
  icon: string;
  color: string;
}

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/** The look a project shows: the one chosen, else a pump jack on a colour from its id. Unknown keys fall back too. */
export function projectLook(p: { id: string; icon?: string; color?: string }): ProjectLook {
  const icon = PROJECT_ICONS.some((i) => i.key === p.icon) ? p.icon! : "pumpjack";
  const color = PROJECT_COLORS.some((c) => c.key === p.color) ? p.color! : PROJECT_COLORS[2 + (hash(p.id) % (PROJECT_COLORS.length - 2))]!.key;
  return { icon, color };
}

export const iconOf = (key: string) => PROJECT_ICONS.find((i) => i.key === key) ?? PROJECT_ICONS[0]!;
export const colorOf = (key: string) => PROJECT_COLORS.find((c) => c.key === key) ?? PROJECT_COLORS[0]!;
