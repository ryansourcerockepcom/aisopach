// Every well with coordinates on a map: surface location as a dot, the lateral to the bottom hole as a line,
// coloured by category, field, operator or formation. Wells without coordinates are listed to fix. Exports the
// locations for Google Earth (KML), GIS (GeoJSON) and spreadsheets (CSV).
import { type PointerEvent as RPointerEvent, useEffect, useMemo, useRef, useState, type WheelEvent as RWheelEvent } from "react";
import { bottomHole, type LatLon, toGeoJson, toKml, toLocationCsv, wellPoint } from "../coords.ts";
import { resourceClass } from "../engine/engine.ts";
import type { Book, WellCase } from "../workbench.ts";
import { download } from "../exportgate.ts";

/**
 * Background maps, all free to use in a paid product. USGS National Map services are US public domain (USGS asks
 * for the credit shown); NRCan's Canada Base Map is under the Open Government Licence – Canada, which needs the
 * credit shown. Neither covers the rest of the world, where the background stays blank. The tile servers see only
 * which map squares are shown, never the wells.
 */
const USGS = (svc: string) => (z: number, x: number, y: number) => [`https://basemap.nationalmap.gov/arcgis/rest/services/${svc}/MapServer/tile/${z}/${y}/${x}`];
const NRCAN = (svc: string) => `https://maps-cartes.services.geo.ca/server2_serveur2/rest/services/BaseMaps/${svc}/MapServer/tile`;
const USGS_CREDIT = "Map services and data available from U.S. Geological Survey, National Geospatial Program";
const BASES = {
  imagery: { label: "Satellite / aerial (USGS, US)", url: USGS("USGSImageryOnly"), credit: `Imagery: USDA, ${USGS_CREDIT}`, max: 16 },
  topo: { label: "Topographic (USGS, US)", url: USGS("USGSTopo"), credit: USGS_CREDIT, max: 16 },
  canada: {
    label: "Roads and places (NRCan, Canada)",
    url: (z: number, x: number, y: number) => [`${NRCAN("CBMT_CBCT_GEOM_3857")}/${z}/${y}/${x}`, `${NRCAN("CBMT_TXT_3857")}/${z}/${y}/${x}`],
    credit: "Contains information licensed under the Open Government Licence – Canada. © Natural Resources Canada",
    max: 15,
  },
  none: { label: "No background", url: null, credit: "", max: 20 },
} as const;
type Base = keyof typeof BASES;
const BASE_KEY = "ais.map.base";

type ColorBy = "category" | "field" | "operator" | "formation";
const COLOR_BY: [ColorBy, string][] = [
  ["category", "Category"],
  ["field", "Field"],
  ["operator", "Operator"],
  ["formation", "Formation"],
];
// Fixed colours, not the theme's: the dots sit on a map background in either look.
const PALETTE = ["#1f6fc4", "#e0651c", "#2e9e44", "#c2185b", "#d29a00", "#7b4fc4", "#138a8a", "#8c5a2b", "#5f6b73"];
const CATEGORY_COLOR: Record<string, string> = {
  PDP: "#2e9e44",
  PDNP: "#138a8a",
  PUD: "#1f6fc4",
  PROB: "#d29a00",
  POSS: "#e0651c",
};
const colorForCategory = (cat: string) => CATEGORY_COLOR[cat] ?? (resourceClass(cat as WellCase["category"]) === "contingent" ? "#7b4fc4" : "#c2185b");

// ---------- Web Mercator ----------

const TILE = 256;
const worldPx = (p: LatLon, z: number) => {
  const n = TILE * 2 ** z;
  const lat = Math.max(-85.05112878, Math.min(85.05112878, p.lat));
  const s = Math.sin((lat * Math.PI) / 180);
  return { x: ((p.lon + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
};
const fromWorldPx = (x: number, y: number, z: number): LatLon => {
  const n = TILE * 2 ** z;
  const lon = (x / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  return { lat, lon };
};

/** The view that fits every point, with a margin; one point alone is shown close in. */
export function fitView(points: LatLon[], w: number, h: number, maxZoom = 17): { center: LatLon; zoom: number } {
  if (!points.length) return { center: { lat: 39.5, lon: -98.5 }, zoom: 4 };
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  const box = { n: Math.max(...lats), s: Math.min(...lats), e: Math.max(...lons), w: Math.min(...lons) };
  const center = { lat: (box.n + box.s) / 2, lon: (box.e + box.w) / 2 };
  let zoom = maxZoom;
  for (; zoom > 1; zoom--) {
    const a = worldPx({ lat: box.n, lon: box.w }, zoom);
    const b = worldPx({ lat: box.s, lon: box.e }, zoom);
    if (b.x - a.x <= w * 0.8 && b.y - a.y <= h * 0.8) break;
  }
  return { center, zoom: Math.min(zoom, 15) };
}

/** A round number of feet or miles for the scale bar, and its length in pixels. */
function scaleBar(center: LatLon, zoom: number): { px: number; label: string } {
  const mPerPx = (156543.03392 * Math.cos((center.lat * Math.PI) / 180)) / 2 ** zoom;
  const ftPerPx = mPerPx / 0.3048;
  const target = ftPerPx * 120;
  const steps = [100, 250, 500, 1000, 2500, 5280 / 2, 5280, 2 * 5280, 5 * 5280, 10 * 5280, 25 * 5280, 50 * 5280, 100 * 5280, 250 * 5280, 500 * 5280];
  const ft = steps.reduce((best, s) => (Math.abs(s - target) < Math.abs(best - target) ? s : best), steps[0]!);
  return { px: ft / ftPerPx, label: ft >= 5280 ? `${ft / 5280} mi` : `${ft.toLocaleString()} ft` };
}

export function WellMapScreen({ book, title, onOpen, onTable }: { book: Book; title: string; onOpen: (id: string) => void; onTable: () => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 900, h: 560 });
  const [base, setBase] = useState<Base>(() => {
    const b = localStorage.getItem(BASE_KEY) as Base | null;
    if (b && b in BASES) return b;
    // Canadian wells get the Canadian map; everything else starts on US aerial imagery.
    const ca = book.cases.filter((c) => c.lat != null && (c.country === "CA" || (c.lat ?? 0) > 49.2)).length;
    return ca > book.cases.filter((c) => c.lat != null).length / 2 ? "canada" : "imagery";
  });
  const [colorBy, setColorBy] = useState<ColorBy>("category");
  const [field, setField] = useState("");
  const [names, setNames] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);

  const cases = useMemo(() => book.cases.filter((c) => !c.zone && (!field || (c.field ?? "") === field)), [book.cases, field]);
  const placed = useMemo(() => cases.filter((c) => wellPoint(c)), [cases]);
  const missing = cases.filter((c) => !wellPoint(c));
  const fields = useMemo(() => [...new Set(book.cases.map((c) => c.field ?? "").filter(Boolean))].sort(), [book.cases]);

  const [view, setView] = useState(() => fitView([], 900, 560));
  const fitted = useRef(false);
  const fit = () => setView(fitView(placed.flatMap((c) => [wellPoint(c)!, ...(bottomHole(c) ? [bottomHole(c)!] : [])]), size.w, size.h));

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  // Fit the wells once the map has its size, and again when the filter changes.
  useEffect(() => {
    if (size.w > 0) {
      fit();
      fitted.current = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field, placed.length, size.w > 0]);

  const maxZoom = BASES[base].max;
  const z = Math.min(view.zoom, maxZoom);
  const c0 = worldPx(view.center, z);
  const origin = { x: c0.x - size.w / 2, y: c0.y - size.h / 2 };
  const toScreen = (p: LatLon) => {
    const w = worldPx(p, z);
    return { x: w.x - origin.x, y: w.y - origin.y };
  };

  // Colours
  const keyOf = (c: WellCase) => (colorBy === "category" ? c.category : colorBy === "field" ? (c.field ?? "") : colorBy === "operator" ? c.operator : (c.formation ?? "")) || "(blank)";
  const keys = useMemo(() => [...new Set(placed.map(keyOf))].sort(), [placed, colorBy]); // eslint-disable-line react-hooks/exhaustive-deps
  const colorOf = (c: WellCase) => (colorBy === "category" ? colorForCategory(c.category) : (PALETTE[keys.indexOf(keyOf(c)) % PALETTE.length] ?? "#5f6b73"));

  // Pan and zoom
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null);
  const onDown = (e: RPointerEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest("button, a, .mapcard")) return;
    drag.current = { x: e.clientX, y: e.clientY, cx: c0.x, cy: c0.y, moved: false };
  };
  const onMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) > 3) {
      // Capture only once it is a drag, so a plain click still reaches the well under the pointer.
      d.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (!d.moved) return;
    setView({ zoom: z, center: fromWorldPx(d.cx - dx, d.cy - dy, z) });
  };
  const dragged = useRef(false);
  const onUp = () => {
    dragged.current = !!drag.current?.moved;
    drag.current = null;
  };
  const zoomAt = (dz: number, sx = size.w / 2, sy = size.h / 2) => {
    const nz = Math.max(2, Math.min(maxZoom, z + dz));
    if (nz === z) return;
    const at = fromWorldPx(origin.x + sx, origin.y + sy, z);
    const a = worldPx(at, nz);
    setView({ zoom: nz, center: fromWorldPx(a.x - sx + size.w / 2, a.y - sy + size.h / 2, nz) });
  };
  const onWheel = (e: RWheelEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? 1 : -1, e.clientX - r.left, e.clientY - r.top);
  };

  // Tiles in view
  const tiles: { key: string; src: string; x: number; y: number }[] = [];
  const url = BASES[base].url;
  if (url) {
    const n = 2 ** z;
    const x0 = Math.floor(origin.x / TILE);
    const y0 = Math.floor(origin.y / TILE);
    const x1 = Math.floor((origin.x + size.w) / TILE);
    const y1 = Math.floor((origin.y + size.h) / TILE);
    for (let ty = Math.max(0, y0); ty <= Math.min(n - 1, y1); ty++)
      for (let tx = x0; tx <= x1; tx++) {
        const wx = ((tx % n) + n) % n;
        url(z, wx, ty).forEach((src, i) => tiles.push({ key: `${i}/${z}/${tx}/${ty}`, src, x: tx * TILE - origin.x, y: ty * TILE - origin.y }));
      }
  }

  const labelled = new Set<string>();
  if (names) {
    const boxes: { x: number; y: number; w: number }[] = [];
    for (const c of placed) {
      const p = toScreen(wellPoint(c)!);
      const w = c.name.length * 7 + 12;
      if (boxes.some((b) => Math.abs(b.y - p.y) < 15 && p.x < b.x + b.w && b.x < p.x + w)) continue;
      boxes.push({ x: p.x, y: p.y, w });
      labelled.add(c.id);
    }
  }
  const pick = picked ? book.cases.find((c) => c.id === picked) : null;
  const sb = scaleBar(view.center, z);
  const fileBase = (title || "wells").replace(/[^\w-]+/g, "-").toLowerCase();
  const setBaseSaved = (b: Base) => {
    setBase(b);
    localStorage.setItem(BASE_KEY, b);
  };

  return (
    <>
      <div className="mapbar">
        <label className="field inline">
          <span>Field</span>
          <select value={field} onChange={(e) => setField(e.target.value)}>
            <option value="">All fields</option>
            {fields.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
        <label className="field inline">
          <span>Colour by</span>
          <select value={colorBy} onChange={(e) => setColorBy(e.target.value as ColorBy)}>
            {COLOR_BY.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="field inline">
          <span>Background</span>
          <select value={base} onChange={(e) => setBaseSaved(e.target.value as Base)}>
            {(Object.keys(BASES) as Base[]).map((k) => (
              <option key={k} value={k}>
                {BASES[k].label}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={names} onChange={(e) => setNames(e.target.checked)} /> Well names
        </label>
        <span className="grow" />
        <button type="button" onClick={() => download(`${fileBase}-wells.kml`, toKml(cases, title), "application/vnd.google-earth.kml+xml")} disabled={!placed.length}>
          Google Earth (KML)
        </button>
        <button type="button" onClick={() => download(`${fileBase}-wells.geojson`, toGeoJson(cases), "application/geo+json")} disabled={!placed.length}>
          GeoJSON
        </button>
        <button type="button" onClick={() => download(`${fileBase}-well-locations.csv`, toLocationCsv(cases), "text/csv")}>CSV</button>
      </div>
      <div
        className={`wellmap ${base === "none" ? "nobase" : ""}`}
        ref={wrap}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onWheel={onWheel}
        role="application"
        aria-label={`Map of ${placed.length} wells`}
      >
        {tiles.map((t) => (
          <img
            key={t.key}
            className="tile"
            src={t.src}
            alt=""
            draggable={false}
            style={{ left: t.x, top: t.y }}
            onError={(e) => {
              e.currentTarget.style.visibility = "hidden";
            }}
          />
        ))}
        <svg width={size.w} height={size.h} className="wells">
          {/* Names where they do not run into one already drawn. */}
          {placed.map((c) => {
            const p = toScreen(wellPoint(c)!);
            const b = bottomHole(c);
            const q = b ? toScreen(b) : null;
            return q ? <line key={`l-${c.id}`} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke={colorOf(c)} strokeWidth={z >= 13 ? 3 : 2} strokeLinecap="round" opacity={0.9} /> : null;
          })}
          {placed.map((c) => {
            const p = toScreen(wellPoint(c)!);
            if (p.x < -20 || p.y < -20 || p.x > size.w + 20 || p.y > size.h + 20) return null;
            const on = c.id === picked;
            return (
              <g
                key={c.id}
                className="well"
                onClick={() => {
                  if (!dragged.current) setPicked(c.id);
                }}
              >
                <title>{`${c.name} · ${c.category}${c.field ? ` · ${c.field}` : ""}`}</title>
                <circle cx={p.x} cy={p.y} r={on ? 8 : 6} fill={colorOf(c)} stroke={on ? "#ffffff" : "#10181a"} strokeWidth={on ? 3 : 1.5} />
                {names && labelled.has(c.id) && (
                  <text x={p.x + 9} y={p.y + 4} className="wlabel">
                    {c.name}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        <div className="mapzoom">
          <button type="button" onClick={() => zoomAt(1)} aria-label="Zoom in">
            +
          </button>
          <button type="button" onClick={() => zoomAt(-1)} aria-label="Zoom out">
            −
          </button>
          <button type="button" onClick={fit} title="Fit every well" aria-label="Fit every well">
            ⤢
          </button>
        </div>
        <div className="mapscale" aria-hidden="true">
          <span style={{ width: sb.px }} />
          {sb.label}
        </div>
        {BASES[base].credit && <div className="mapcredit">{BASES[base].credit}</div>}
        {pick && (
          <div className="mapcard panel">
            <button type="button" className="link close" onClick={() => setPicked(null)} aria-label="Close">
              ×
            </button>
            <h3>{pick.name}</h3>
            <p className="small">
              {[pick.category, pick.field, pick.lease, pick.operator, pick.formation].filter(Boolean).join(" · ")}
              {pick.api ? <><br />API/UWI {pick.api}</> : null}
              <br />
              {pick.lat?.toFixed(6)}, {pick.lon?.toFixed(6)}
              {pick.location?.legal ? <><br />{pick.location.legal}</> : null}
            </p>
            <button type="button" className="primary" onClick={() => onOpen(pick.id)}>
              Open well
            </button>
          </div>
        )}
        {!placed.length && (
          <div className="mapempty panel">
            <h3>No wells with coordinates yet</h3>
            <p className="small">
              Give wells a location on their Well facts tab, in any coordinate system, or paste X and Y (or latitude and
              longitude) into Edit as a table.
            </p>
            <button type="button" onClick={onTable}>
              Edit as a table
            </button>
          </div>
        )}
      </div>
      <div className="maplegend">
        {keys.map((k) => (
          <span key={k}>
            <i style={{ background: colorBy === "category" ? colorForCategory(k) : PALETTE[keys.indexOf(k) % PALETTE.length] }} /> {k}
          </span>
        ))}
        <span className="muted">
          {placed.length} of {cases.length} wells on the map{placed.some((c) => bottomHole(c)) ? "; lines run to the bottom hole" : ""}.
        </span>
      </div>
      {missing.length > 0 && placed.length > 0 && (
        <details className="panel">
          <summary>
            {missing.length} well{missing.length === 1 ? "" : "s"} without coordinates
          </summary>
          <p className="small muted">Open a well to give its location in any coordinate system, or paste them all at once in Edit as a table.</p>
          <ul className="plainlist">
            {missing.slice(0, 200).map((c) => (
              <li key={c.id}>
                <button type="button" className="link" onClick={() => onOpen(c.id)}>
                  {c.name}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
