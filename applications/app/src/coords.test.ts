import assert from "node:assert/strict";
import { test } from "node:test";
import {
  changeSystem,
  COORD_SYSTEMS,
  coordSystem,
  findSystem,
  fromLatLon,
  locate,
  metresBetween,
  placeLatLon,
  showIn,
  systemsFor,
  toGeoJson,
  toKml,
  toLatLon,
  toLocationCsv,
} from "./coords.ts";
import { bulkEdit } from "./wells.ts";
import { fieldOf } from "./massedit.ts";
import { demoBook, type WellCase } from "./workbench.ts";

const near = (a: number, b: number, tol: number, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} vs ${b}`);
const sys = (id: string) => {
  const s = coordSystem(id);
  assert.ok(s, id);
  return s;
};

test("every listed system can be read and round-trips a point inside it", () => {
  const ids = new Set<string>();
  for (const s of COORD_SYSTEMS) {
    assert.ok(!ids.has(s.id), `duplicate ${s.id}`);
    ids.add(s.id);
  }
  // A point in each Texas zone, Alberta, and a UTM zone.
  const cases: [string, number, number][] = [
    ["EPSG:2277", 31.95, -102.05],
    ["EPSG:32039", 31.95, -102.05],
    ["EPSG:32139", 31.95, -102.05],
    ["EPSG:2276", 32.3, -101.9],
    ["EPSG:3400", 54.4, -118.6],
    ["EPSG:26913", 31.95, -104.5],
    ["EPSG:32614", 31.95, -98.5],
    ["EPSG:32756", -27.5, 151.5],
  ];
  for (const [id, lat, lon] of cases) {
    const s = sys(id);
    const xy = fromLatLon(s, { lat, lon });
    assert.ok(xy, id);
    const back = toLatLon(s, xy.x, xy.y);
    assert.ok(back, id);
    near(back.lat, lat, 1e-8, id);
    near(back.lon, lon, 1e-8, id);
  }
});

test("State Plane: the zone origin lands where EPSG puts it", () => {
  // NAD83 / Texas Central (ftUS): origin 29°40'N 100°20'W at 700,000 m E, 3,000,000 m N.
  const ft = 1200 / 3937;
  const p = toLatLon(sys("EPSG:2277"), 700000 / ft, 3000000 / ft);
  assert.ok(p);
  near(p.lat, 29 + 40 / 60, 1e-6, "lat");
  near(p.lon, -(100 + 20 / 60), 1e-6, "lon");
  // UTM 14N: central meridian 99°W at 500,000 m E on the equator.
  const u = toLatLon(sys("EPSG:26914"), 500000, 0);
  assert.ok(u);
  near(u.lon, -99, 1e-9);
  near(u.lat, 0, 1e-9);
});

test("NAD27 is shifted to WGS84 by tens of metres, NAD83 by none", () => {
  const p = { lat: 31.95, lon: -102.05 };
  const n27 = toLatLon(sys("EPSG:4267"), p.lon, p.lat);
  const n83 = toLatLon(sys("EPSG:4269"), p.lon, p.lat);
  assert.ok(n27 && n83);
  const d27 = metresBetween(p, n27);
  assert.ok(d27 > 15 && d27 < 80, `NAD27 shift ${d27} m`);
  assert.ok(metresBetween(p, n83) < 0.01);
});

test("a well given in State Plane gets its WGS84 point and bottom hole; typing lat/long converts back", () => {
  const w = demoBook().cases[0] as WellCase;
  const s = sys("EPSG:32039");
  const surf = fromLatLon(s, { lat: 31.95, lon: -102.05 });
  const bh = fromLatLon(s, { lat: 31.93, lon: -102.05 });
  assert.ok(surf && bh);
  const { well, problem } = locate(w, { system: "EPSG:32039", x: surf.x, y: surf.y, bhX: bh.x, bhY: bh.y, legal: "Sec 12, Blk 37, T-2-S, T&P RR Co" });
  assert.equal(problem, null);
  near(well.lat ?? 0, 31.95, 1e-6);
  near(well.bhLat ?? 0, 31.93, 1e-6);
  const moved = placeLatLon(well, { lat: 31.96 });
  const xy = fromLatLon(s, { lat: 31.96, lon: well.lon ?? 0 });
  assert.ok(xy);
  near(moved.location?.x ?? 0, xy.x, 0.01);
  near(moved.location?.y ?? 0, xy.y, 0.01);
  assert.equal(moved.location?.legal, "Sec 12, Blk 37, T-2-S, T&P RR Co");
  // Numbers that cannot be in the zone are refused, and the point stays.
  const bad = locate(well, { system: "EPSG:32039", x: 1e12, y: 1e12 });
  assert.ok(bad.problem);
  near(bad.well.lat ?? 0, 31.95, 1e-6);
});

test("changing the system converts a placed well and rereads one that was not placed", () => {
  const w = { ...(demoBook().cases[0] as WellCase), lat: 31.95, lon: -102.05, location: { system: "EPSG:4326", x: -102.05, y: 31.95 } };
  const c = changeSystem(w, "EPSG:2277");
  near(c.lat ?? 0, 31.95, 1e-9);
  assert.ok((c.location?.x ?? 0) > 1e6);
  // Typed in State Plane feet while the well still said lat/long: nothing placed, so the numbers are reread.
  const s = sys("EPSG:2277");
  const xy = fromLatLon(s, { lat: 31.95, lon: -102.05 });
  assert.ok(xy);
  const typed = locate({ ...w, lat: null, lon: null, location: null }, { system: "EPSG:4326", x: xy.x, y: xy.y });
  assert.ok(typed.problem);
  const r = changeSystem(typed.well, "EPSG:2277");
  near(r.lat ?? 0, 31.95, 1e-7);
  // Asked to reread on purpose (the lat/long were NAD27 all along).
  const n27 = changeSystem(w, "EPSG:4267", undefined, "reread");
  assert.ok(metresBetween({ lat: 31.95, lon: -102.05 }, { lat: n27.lat ?? 0, lon: n27.lon ?? 0 }) > 15);
});

test("finding systems by code or name, by state, and a custom definition", () => {
  assert.equal(findSystem("2277")?.id, "EPSG:2277");
  assert.equal(findSystem("epsg:32039")?.id, "EPSG:32039");
  assert.equal(findSystem("NAD27 / Texas Central")?.id, "EPSG:32039");
  assert.equal(findSystem("nonsense"), null);
  const tx = systemsFor("TX").map((s) => s.name);
  assert.ok(tx.length >= 15 && tx.every((n) => n.includes("Texas")));
  assert.ok(systemsFor("VA").every((s) => !s.name.includes("West Virginia")));
  assert.ok(systemsFor("AB").some((s) => s.name.includes("Alberta")));
  const custom = coordSystem("custom", "+proj=tmerc +lat_0=0 +lon_0=-115 +k=0.9992 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m");
  assert.ok(custom && !custom.geographic);
  assert.equal(coordSystem("custom", "not a projection"), null);
});

test("the table and bulk edit set locations", () => {
  const book = demoBook();
  const id = book.cases[0]!.id;
  const s = sys("EPSG:2277");
  const xy = fromLatLon(s, { lat: 31.9, lon: -102.1 });
  assert.ok(xy);
  let b = bulkEdit(book, [id], "coordSystem", "2277");
  const x = fieldOf("locX")!;
  const y = fieldOf("locY")!;
  b = { ...b, cases: b.cases.map((c) => (c.id === id ? y.apply(x.apply(c, xy.x), xy.y) : c)) };
  const w = b.cases.find((c) => c.id === id)!;
  near(w.lat ?? 0, 31.9, 1e-6);
  near(w.lon ?? 0, -102.1, 1e-6);
  assert.equal(fieldOf("coordSystem")?.get?.(w), "EPSG:2277");
  const shown = showIn(w, "EPSG:32039");
  assert.ok(shown && shown.x > 1e6);
});

test("GeoJSON, KML and CSV carry every placed well", () => {
  const cases = demoBook().cases;
  const placed = cases.filter((c) => c.lat != null);
  assert.equal(placed.length, cases.length);
  const gj = JSON.parse(toGeoJson(cases)) as { features: { geometry: { type: string } }[] };
  assert.equal(gj.features.filter((f) => f.geometry.type === "Point").length, cases.length);
  assert.ok(gj.features.some((f) => f.geometry.type === "LineString"));
  const kml = toKml(cases, "Demo & co");
  assert.ok(kml.includes("<kml") && kml.includes("Demo &amp; co") && kml.includes("HENSLEY 1H"));
  const csv = toLocationCsv(cases).trim().split("\n");
  assert.equal(csv.length, cases.length + 1);
});
