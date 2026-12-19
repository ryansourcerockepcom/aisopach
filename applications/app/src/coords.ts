// Well locations in any coordinate system. A well's location is kept as it was given (a coordinate system and the
// numbers in it, the bottom hole, a legal description) and as WGS84 latitude and longitude (`lat`, `lon`,
// `bhLat`, `bhLon` on the well), which the map, distances and exports use. Changing either side updates the other.
import proj4 from "proj4";
import { PROJECTED } from "./coordsystems.ts";
import type { WellCase } from "./workbench.ts";

export type CoordGroup =
  | "Latitude and longitude"
  | "State Plane NAD83"
  | "State Plane NAD27"
  | "UTM"
  | "Canada"
  | "Custom";

export interface CoordSystem {
  /** "EPSG:2277", or "custom" for a definition typed on the well. */
  id: string;
  name: string;
  group: CoordGroup;
  /** A proj4 definition. */
  def: string;
  geographic: boolean;
  /** What X and Y are in, for labels. */
  units: "degrees" | "metres" | "US survey feet" | "feet";
}

/** Legal descriptions in use: US public land survey, Canada's Dominion Land Survey and NTS grid, Texas surveys. */
export type LegalSystem = "PLSS" | "DLS" | "NTS" | "Texas" | "Offshore" | "Other";
export const LEGAL_SYSTEMS: [LegalSystem, string, string][] = [
  ["PLSS", "Section, township, range (US)", "e.g. Sec 12-T2N-R3W, 6th PM"],
  ["DLS", "Dominion Land Survey (Canada)", "e.g. 04-12-045-23W4"],
  ["NTS", "NTS grid (BC)", "e.g. d-096-H/094-A-16"],
  ["Texas", "Texas survey and abstract", "e.g. Blk 33, T&P RR Co Sur, Sec 14, A-1234"],
  ["Offshore", "Offshore area and block", "e.g. GC 640"],
  ["Other", "Other", ""],
];

/** How a well's location was given. For a lat/long system X is longitude and Y latitude. */
export interface WellLocation {
  system: string;
  /** A proj4 or WKT definition, when `system` is "custom". */
  custom?: string;
  x?: number | null;
  y?: number | null;
  /** Bottom hole (end of the lateral), in the same system. */
  bhX?: number | null;
  bhY?: number | null;
  legalSystem?: LegalSystem;
  legal?: string;
  /** Ground elevation, feet. */
  elevationFt?: number | null;
}

const NAD27 = "+ellps=clrk66 +towgs84=-8,160,176,0,0,0,0";
const geo = (id: string, name: string, def: string): CoordSystem => ({ id, name, group: "Latitude and longitude", def, geographic: true, units: "degrees" });
const unitsOf = (def: string): CoordSystem["units"] =>
  /units=us-ft/.test(def) ? "US survey feet" : /units=ft/.test(def) ? "feet" : "metres";

function build(): CoordSystem[] {
  const out: CoordSystem[] = [
    geo("EPSG:4326", "WGS84 latitude and longitude (GPS)", "+proj=longlat +datum=WGS84"),
    geo("EPSG:4269", "NAD83 latitude and longitude", "+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0"),
    geo("EPSG:4267", "NAD27 latitude and longitude", `+proj=longlat ${NAD27}`),
    geo("EPSG:4617", "NAD83(CSRS) latitude and longitude (Canada)", "+proj=longlat +ellps=GRS80 +towgs84=-0.991,1.9072,0.5129,-1.25033e-07,-4.6785e-08,-5.6529e-08,0"),
  ];
  for (const [code, name, def] of PROJECTED) {
    const group: CoordGroup = /CSRS|Alberta/.test(name) ? "Canada" : /^NAD27/.test(name) ? "State Plane NAD27" : "State Plane NAD83";
    out.push({ id: `EPSG:${code}`, name, group, def, geographic: false, units: unitsOf(def) });
  }
  // UTM: NAD83 and NAD27 for North America, WGS84 everywhere.
  for (let z = 1; z <= 23; z++)
    out.push({ id: `EPSG:${26900 + z}`, name: `NAD83 / UTM zone ${z}N`, group: "UTM", def: `+proj=utm +zone=${z} +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m`, geographic: false, units: "metres" });
  for (let z = 1; z <= 22; z++)
    out.push({ id: `EPSG:${26700 + z}`, name: `NAD27 / UTM zone ${z}N`, group: "UTM", def: `+proj=utm +zone=${z} ${NAD27} +units=m`, geographic: false, units: "metres" });
  for (let z = 1; z <= 60; z++) {
    out.push({ id: `EPSG:${32600 + z}`, name: `WGS84 / UTM zone ${z}N`, group: "UTM", def: `+proj=utm +zone=${z} +datum=WGS84 +units=m`, geographic: false, units: "metres" });
    out.push({ id: `EPSG:${32700 + z}`, name: `WGS84 / UTM zone ${z}S`, group: "UTM", def: `+proj=utm +zone=${z} +south +datum=WGS84 +units=m`, geographic: false, units: "metres" });
  }
  return out;
}

export const COORD_SYSTEMS: CoordSystem[] = build();
const BY_ID = new Map(COORD_SYSTEMS.map((s) => [s.id, s]));
export const COORD_GROUPS: CoordGroup[] = ["Latitude and longitude", "State Plane NAD83", "State Plane NAD27", "UTM", "Canada"];
export const DEFAULT_SYSTEM = "EPSG:4326";

/** A system by id ("EPSG:2277", "2277", "epsg 2277"), or the well's own definition when it is custom. */
export function coordSystem(id: string | undefined | null, custom?: string): CoordSystem | null {
  if (!id) return null;
  if (id === "custom") {
    const def = (custom ?? "").trim();
    if (!def) return null;
    try {
      const p = proj4(def) as unknown as { oProj?: { projName?: string } };
      const geographic = /longlat|latlong/.test(def) || /^GEOGCS|^GEOGCRS/i.test(def) || p.oProj?.projName === "longlat";
      return { id: "custom", name: "Custom", group: "Custom", def, geographic, units: geographic ? "degrees" : unitsOf(def) };
    } catch {
      return null;
    }
  }
  const m = /(\d{4,5})/.exec(id);
  return BY_ID.get(id) ?? (m ? (BY_ID.get(`EPSG:${m[1]}`) ?? null) : null);
}

export interface LatLon {
  lat: number;
  lon: number;
}
const WGS84 = "+proj=longlat +datum=WGS84";
const ok = (p: LatLon) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;

/** X/Y in a system to WGS84; null when the numbers cannot be placed on the earth. */
export function toLatLon(sys: CoordSystem, x: number, y: number): LatLon | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  try {
    const [lon, lat] = proj4(sys.def, WGS84, [x, y]) as [number, number];
    const p = { lat, lon };
    if (!ok(p)) return null;
    // Numbers far outside the system can come back as a point; going back must give the same numbers.
    const [bx, by] = proj4(WGS84, sys.def, [lon, lat]) as [number, number];
    const tol = sys.geographic ? 1e-6 : 1;
    return Math.abs(bx - x) <= tol && Math.abs(by - y) <= tol ? p : null;
  } catch {
    return null;
  }
}

/** WGS84 to X/Y in a system. */
export function fromLatLon(sys: CoordSystem, p: LatLon): { x: number; y: number } | null {
  if (!ok(p)) return null;
  try {
    const [x, y] = proj4(WGS84, sys.def, [p.lon, p.lat]) as [number, number];
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  } catch {
    return null;
  }
}

const round = (v: number, sys: CoordSystem) => (sys.geographic ? Math.round(v * 1e7) / 1e7 : Math.round(v * 100) / 100);
const r7 = (v: number) => Math.round(v * 1e7) / 1e7;
const has = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

/**
 * Set a well's location as given and work out its WGS84 point and bottom hole from it. Numbers that do not land on
 * the earth leave the WGS84 point as it was and come back in `problem`.
 */
export function locate(c: WellCase, loc: WellLocation): { well: WellCase; problem: string | null } {
  const sys = coordSystem(loc.system, loc.custom);
  let well: WellCase = { ...c, location: loc };
  if (!sys) return { well, problem: loc.system === "custom" ? "The custom definition could not be read." : null };
  let problem: string | null = null;
  if (has(loc.x) && has(loc.y)) {
    const p = toLatLon(sys, loc.x, loc.y);
    if (p) well = { ...well, lat: r7(p.lat), lon: r7(p.lon) };
    else problem = `The surface X and Y do not land on the earth in ${sys.name}. Check the system and that X and Y are not swapped.`;
  } else if (loc.x == null && loc.y == null) well = { ...well, lat: null, lon: null };
  if (has(loc.bhX) && has(loc.bhY)) {
    const p = toLatLon(sys, loc.bhX, loc.bhY);
    if (p) well = { ...well, bhLat: r7(p.lat), bhLon: r7(p.lon) };
    else problem ??= `The bottom hole X and Y do not land on the earth in ${sys.name}.`;
  } else if (loc.bhX == null && loc.bhY == null) well = { ...well, bhLat: null, bhLon: null };
  return { well, problem };
}

/** Set the WGS84 point (typed, or from an import) and carry it into the well's own system. */
export function placeLatLon(c: WellCase, p: { lat?: number | null; lon?: number | null; bhLat?: number | null; bhLon?: number | null }): WellCase {
  const next: WellCase = { ...c, ...p };
  const loc = c.location;
  const sys = loc ? coordSystem(loc.system, loc.custom) : null;
  if (!loc || !sys) return next;
  const conv = (lat: number | null | undefined, lon: number | null | undefined) =>
    has(lat) && has(lon) ? fromLatLon(sys, { lat, lon }) : null;
  const s = conv(next.lat, next.lon);
  const b = conv(next.bhLat, next.bhLon);
  return {
    ...next,
    location: {
      ...loc,
      x: s ? round(s.x, sys) : null,
      y: s ? round(s.y, sys) : null,
      bhX: b ? round(b.x, sys) : null,
      bhY: b ? round(b.y, sys) : null,
    },
  };
}

/**
 * Change the system a well's location is given in. "convert" keeps the place and converts the numbers; "reread"
 * keeps the numbers and reads them in the new system (they were typed in it all along). By default a well already
 * on the map is converted and one whose numbers did not place it is reread.
 */
export function changeSystem(c: WellCase, system: string, custom?: string, mode?: "convert" | "reread"): WellCase {
  const loc: WellLocation = {
    ...(c.location ?? { system }),
    system,
    ...(system === "custom" ? { custom: custom ?? c.location?.custom ?? "" } : {}),
  };
  const sys = coordSystem(system, loc.custom);
  if (!sys) return { ...c, location: loc };
  const how = mode ?? (wellPoint(c) ? "convert" : "reread");
  return how === "convert" ? placeLatLon({ ...c, location: loc }, {}) : locate(c, loc).well;
}

/** A system from what someone typed: "EPSG:32039", "32039", or its name. */
export function findSystem(text: string): CoordSystem | null {
  const t = text.trim();
  if (!t) return null;
  const byCode = /^(?:epsg\s*:?\s*)?(\d{4,5})$/i.exec(t);
  if (byCode) return coordSystem(`EPSG:${byCode[1]}`);
  const n = t.toLowerCase();
  return COORD_SYSTEMS.find((s) => s.name.toLowerCase() === n) ?? null;
}

/** The well's place in another system, to read off (for a permit, a vendor, another program). */
export function showIn(c: WellCase, system: string): { x: number; y: number; bhX?: number; bhY?: number } | null {
  const sys = coordSystem(system);
  if (!sys || !has(c.lat) || !has(c.lon)) return null;
  const s = fromLatLon(sys, { lat: c.lat, lon: c.lon });
  if (!s) return null;
  const b = has(c.bhLat) && has(c.bhLon) ? fromLatLon(sys, { lat: c.bhLat, lon: c.bhLon }) : null;
  return { x: round(s.x, sys), y: round(s.y, sys), ...(b ? { bhX: round(b.x, sys), bhY: round(b.y, sys) } : {}) };
}

/** Labels for the X and Y boxes in a system. */
export function axisLabels(sys: CoordSystem | null): { x: string; y: string } {
  if (!sys || sys.geographic) return { x: "Longitude", y: "Latitude" };
  const u = sys.units === "US survey feet" ? "US ft" : sys.units === "feet" ? "ft" : "m";
  return { x: `X (easting), ${u}`, y: `Y (northing), ${u}` };
}

/**
 * State Plane zones that cover a state, so the picker can put them first. Matched on the zone name, so a well in
 * TX sees the Texas zones and a well in AB sees the Canadian ones.
 */
const STATE_NAMES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AR: "Arkansas", CA: "California", CO: "Colorado", IL: "Illinois", IN: "Indiana",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", MI: "Michigan", MS: "Mississippi", MT: "Montana", NE: "Nebraska",
  NM: "New Mexico", NY: "New York", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", PA: "Pennsylvania",
  SD: "South Dakota", TX: "Texas", UT: "Utah", VA: "Virginia", WV: "West Virginia", WY: "Wyoming",
};
export function systemsFor(state: string | undefined | null): CoordSystem[] {
  const s = (state ?? "").trim().toUpperCase();
  const name = STATE_NAMES[s];
  if (name) return COORD_SYSTEMS.filter((x) => new RegExp(`/ ${name}\\b`).test(x.name) && !(name === "Virginia" && /West Virginia/.test(x.name)));
  if (["AB", "BC", "SK", "MB", "ON", "QC", "NB", "NS", "NL", "PE", "YT", "NT", "NU"].includes(s))
    return COORD_SYSTEMS.filter((x) => x.group === "Canada");
  return [];
}

/** Distance between two points, metres (haversine). */
export function metresBetween(a: LatLon, b: LatLon): number {
  const R = 6371008.8;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The point a well is drawn at, or null when it has none. */
export const wellPoint = (c: WellCase): LatLon | null => (has(c.lat) && has(c.lon) && ok({ lat: c.lat, lon: c.lon }) ? { lat: c.lat, lon: c.lon } : null);
export const bottomHole = (c: WellCase): LatLon | null =>
  has(c.bhLat) && has(c.bhLon) && ok({ lat: c.bhLat, lon: c.bhLon }) ? { lat: c.bhLat, lon: c.bhLon } : null;

// ---------- export for GIS: GeoJSON, KML (Google Earth), CSV ----------

const props = (c: WellCase) => ({
  name: c.name,
  api: c.api,
  lease: c.lease,
  field: c.field ?? "",
  operator: c.operator,
  county: c.county ?? "",
  state: c.state ?? "",
  category: c.category,
  formation: c.formation ?? "",
  system: c.location?.system ?? "",
  x: c.location?.x ?? null,
  y: c.location?.y ?? null,
  legal: c.location?.legal ?? "",
});

export function toGeoJson(cases: WellCase[]): string {
  const features = [];
  for (const c of cases) {
    const p = wellPoint(c);
    if (!p) continue;
    features.push({ type: "Feature", properties: { ...props(c), part: "surface" }, geometry: { type: "Point", coordinates: [p.lon, p.lat] } });
    const b = bottomHole(c);
    if (b)
      features.push({
        type: "Feature",
        properties: { ...props(c), part: "lateral" },
        geometry: { type: "LineString", coordinates: [[p.lon, p.lat], [b.lon, b.lat]] },
      });
  }
  return JSON.stringify({ type: "FeatureCollection", features }, null, 1);
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export function toKml(cases: WellCase[], title: string): string {
  const marks: string[] = [];
  for (const c of cases) {
    const p = wellPoint(c);
    if (!p) continue;
    const desc = [c.api && `API/UWI ${c.api}`, c.operator, c.field, c.category, c.location?.legal].filter(Boolean).join(" · ");
    const b = bottomHole(c);
    const geom = b
      ? `<MultiGeometry><Point><coordinates>${p.lon},${p.lat},0</coordinates></Point><LineString><coordinates>${p.lon},${p.lat},0 ${b.lon},${b.lat},0</coordinates></LineString></MultiGeometry>`
      : `<Point><coordinates>${p.lon},${p.lat},0</coordinates></Point>`;
    marks.push(`<Placemark><name>${xml(c.name)}</name><description>${xml(desc)}</description>${geom}</Placemark>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xml(title)}</name>\n${marks.join("\n")}\n</Document></kml>\n`;
}

export function toLocationCsv(cases: WellCase[]): string {
  const q = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["Well", "API/UWI", "Lease", "Field", "Operator", "County", "State", "Category", "Latitude (WGS84)", "Longitude (WGS84)",
    "Bottom hole latitude", "Bottom hole longitude", "Coordinate system", "X", "Y", "Bottom hole X", "Bottom hole Y", "Legal system", "Legal description", "Elevation (ft)"];
  const rows = cases.map((c) => {
    const l = c.location;
    return [c.name, c.api, c.lease, c.field, c.operator, c.county, c.state, c.category, c.lat, c.lon, c.bhLat, c.bhLon,
      l ? (coordSystem(l.system, l.custom)?.name ?? l.system) : "", l?.x, l?.y, l?.bhX, l?.bhY, l?.legalSystem, l?.legal, l?.elevationFt].map(q).join(",");
  });
  return [head.join(","), ...rows].join("\n") + "\n";
}
