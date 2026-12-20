// Icons for the project tree: one small picture for each kind of thing in it, so a row says what it is before
// it is clicked. A project, field and lease; a well (by whether it is producing, shut in or still to drill); the
// formation it produces from; each behind-pipe zone (numbered, so zone 1 and zone 2 look different too); and each
// kind of job done on the well (workover, recompletion, refrac, lift and the rest, from PROJECT_KINDS).
//
// Drawn as inline SVG in currentColor, so they follow the look; each kind has its own colour in styles.css
// (.ticon.k-<kind>) and its own shape, so the two never lean on colour alone.
import type { ReactNode } from "react";
import type { WellCase } from "./workbench.ts";

export type TreeIconKind =
  | "project"
  | "field"
  | "nofield"
  | "lease"
  | "well"
  | "well-shut"
  | "well-drill"
  | "formation"
  | "behindpipe"
  | "workover"
  | "recompletion"
  | "refrac"
  | "new_drill"
  | "conversion"
  | "artificial_lift"
  | "facility"
  | "job";

/** What each icon means, for hover text and the key under the tree. */
export const TREE_ICON_LABEL: Record<TreeIconKind, string> = {
  project: "Project",
  field: "Field",
  nofield: "Not in a field yet",
  lease: "Lease",
  well: "Producing well",
  "well-shut": "Well shut in or not producing",
  "well-drill": "Well to drill, or not yet proved",
  formation: "Producing formation",
  behindpipe: "Behind-pipe zone, numbered",
  workover: "Workover",
  recompletion: "Recompletion",
  refrac: "Refrac",
  new_drill: "New drill",
  conversion: "Conversion",
  artificial_lift: "Artificial lift",
  facility: "Facility",
  job: "Other job on the well",
};

/** The icon for a well: a pumpjack when producing, a struck pumpjack when not, a rig when it is still to drill (or is probable, possible or a resource). */
export function wellIconKind(c: Pick<WellCase, "category">): TreeIconKind {
  if (c.category === "PDP") return "well";
  if (c.category === "PDNP") return "well-shut";
  return "well-drill";
}

/** The icon for a job on a well (WellProject.kind). */
export function jobIconKind(kind: string): TreeIconKind {
  return kind in TREE_ICON_LABEL && !["project", "field", "nofield", "lease", "well", "well-shut", "well-drill", "formation", "behindpipe"].includes(kind)
    ? (kind as TreeIconKind)
    : "job";
}

const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const PATHS: Record<TreeIconKind, ReactNode> = {
  // A folder.
  project: <path {...S} d="M1.5 4.5v8h13v-7H8L6.5 3.5h-5z" />,
  // An oil drop.
  field: <path {...S} fill="currentColor" fillOpacity={0.25} d="M8 1.5C6 5 3.8 7.2 3.8 10a4.2 4.2 0 0 0 8.4 0C12.2 7.2 10 5 8 1.5z" />,
  // A drop with a question mark: no field.
  nofield: (
    <>
      <path {...S} strokeDasharray="2 1.6" d="M8 1.5C6 5 3.8 7.2 3.8 10a4.2 4.2 0 0 0 8.4 0C12.2 7.2 10 5 8 1.5z" />
      <path {...S} d="M8 12.2v.1" />
    </>
  ),
  // A tract of land with a corner pin.
  lease: (
    <>
      <path {...S} d="M2 4l5-2 7 2.5v9L9 12 2 13.5z" />
      <path {...S} d="M7 2v10M9 12V4.6" strokeDasharray="1.5 1.5" />
    </>
  ),
  // A pumpjack: walking beam, horse head, Samson post, base.
  well: (
    <>
      <path {...S} d="M2.5 5.5l9-2.2" />
      <path {...S} fill="currentColor" d="M11.5 2.6l2.2-.5.4 3.2-2 .4z" />
      <path {...S} d="M5.5 14.5l2-9.8 2 9.8M13 5.5v9M1.5 14.5h13M4 5v3.2" />
    </>
  ),
  // The same pumpjack, struck through: not producing.
  "well-shut": (
    <>
      <path {...S} d="M2.5 5.5l9-2.2M5.5 14.5l2-9.8 2 9.8M13 5.5v9M1.5 14.5h13" opacity={0.75} />
      <path {...S} d="M11.5 2.6l2.2-.5.4 3.2-2 .4z" opacity={0.75} />
      <path {...S} strokeWidth={1.8} d="M2 2l12 11" />
    </>
  ),
  // A drilling rig: derrick with cross-bracing and a crown block.
  "well-drill": (
    <>
      <path {...S} d="M4 14.5L7 2h2l3 12.5M1.5 14.5h13M5.3 9h5.4M6.2 5.5h3.6M5.3 9l4.5-3.5M6.2 5.5L10.7 9" />
    </>
  ),
  // Rock layers with the wellbore producing up out of them.
  formation: (
    <>
      <path {...S} d="M1.5 10.5c2-1 4 1 6.5 0s4.5-1 6.5 0M1.5 13.5c2-1 4 1 6.5 0s4.5-1 6.5 0" />
      <path {...S} fill="currentColor" fillOpacity={0.3} d="M1.5 10.5c2-1 4 1 6.5 0s4.5-1 6.5 0v3c-2-1-4 1-6.5 0s-4.5-1-6.5 0z" />
      <path {...S} d="M8 11.5V2M5.5 4.5L8 2l2.5 2.5" />
    </>
  ),
  // Rock layers behind the casing, not yet open: a dashed bore and a closed valve.
  behindpipe: (
    <>
      <path {...S} d="M1.5 10.5c2-1 4 1 6.5 0s4.5-1 6.5 0M1.5 13.5c2-1 4 1 6.5 0s4.5-1 6.5 0" />
      <path {...S} d="M6 1.5v12M10 1.5v12" />
      <path {...S} strokeDasharray="1.6 1.6" d="M8 4v6" />
      <path {...S} d="M6 3h4" strokeWidth={2} />
    </>
  ),
  // A wrench.
  workover: <path {...S} d="M10.2 1.8a3.3 3.3 0 0 0-3.6 4.5L1.8 11.1a1.5 1.5 0 0 0 2.1 2.1l4.8-4.8a3.3 3.3 0 0 0 4.5-3.6l-2 2-2-.5-.5-2z" />,
  // A turn-around arrow coming back up into a new layer.
  recompletion: (
    <>
      <path {...S} d="M1.5 13.5c2-1 4 1 6.5 0s4.5-1 6.5 0" />
      <path {...S} d="M4.5 10.5V6a3.5 3.5 0 0 1 7 0v3" />
      <path {...S} d="M9.3 7.2l2.2 2.3 2.2-2.3" />
    </>
  ),
  // A fracture: a lightning crack out of the wellbore.
  refrac: (
    <>
      <path {...S} d="M3 1.5v13" />
      <path {...S} fill="currentColor" fillOpacity={0.3} d="M9.5 1.5L6 8h3.5L7 14.5 13 6.5H9.5L12 1.5z" />
    </>
  ),
  // A drill bit going down.
  new_drill: (
    <>
      <path {...S} d="M8 1.5v4M5 5.5h6v3l-3 6-3-6z" />
      <path {...S} d="M5.6 8.5h4.8M6.6 10.8h2.8" />
    </>
  ),
  // Swap arrows: the well changes job (to injector, to gas, and so on).
  conversion: <path {...S} d="M2 5h10.5M10 2.5L12.5 5 10 7.5M14 11H3.5M6 8.5L3.5 11 6 13.5" />,
  // A rod pump: plunger in a barrel lifting fluid up.
  artificial_lift: (
    <>
      <path {...S} d="M5 6.5v8h6v-8" />
      <path {...S} d="M8 12.5V1.5M5.5 4L8 1.5 10.5 4M6.5 10h3" />
    </>
  ),
  // A tank battery: a cylinder tank with a ladder.
  facility: (
    <>
      <ellipse {...S} cx="7" cy="4" rx="4.5" ry="1.8" />
      <path {...S} d="M2.5 4v8.5c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8V4M13.5 5v9.5M13.5 7.5h-2M13.5 10.5h-2" />
    </>
  ),
  // A gear: any other job.
  job: (
    <>
      <circle {...S} cx="8" cy="8" r="2.3" />
      <path {...S} d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
    </>
  ),
};

/** One tree icon. `n` puts a small number on it (behind-pipe zone 1, 2, 3…). */
export function TreeIcon({ kind, n, title }: { kind: TreeIconKind; n?: number; title?: string }) {
  return (
    <span className={`ticon k-${kind}`} title={title ?? TREE_ICON_LABEL[kind]} aria-hidden="true">
      <svg viewBox="0 0 16 16" width="16" height="16" focusable="false">
        {PATHS[kind]}
      </svg>
      {n ? <b className="tnum">{n}</b> : null}
    </span>
  );
}

/** The key: every icon and what it means, in tree order. */
export const TREE_ICON_KEY: TreeIconKind[] = [
  "project",
  "field",
  "lease",
  "well",
  "well-shut",
  "well-drill",
  "formation",
  "behindpipe",
  "recompletion",
  "workover",
  "refrac",
  "artificial_lift",
  "conversion",
  "facility",
  "new_drill",
];
