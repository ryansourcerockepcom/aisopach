// A well's coordinates: the system they were given in (State Plane, UTM, NAD27 or NAD83 lat/long, Canadian systems,
// or any definition pasted in), surface and bottom hole, a legal description, and the same place in any other system.
import { useState } from "react";
import {
  axisLabels,
  changeSystem,
  COORD_GROUPS,
  COORD_SYSTEMS,
  coordSystem,
  DEFAULT_SYSTEM,
  LEGAL_SYSTEMS,
  type LegalSystem,
  locate,
  metresBetween,
  showIn,
  systemsFor,
  type WellLocation,
} from "../coords.ts";
import type { WellCase } from "../workbench.ts";
import { NumberField } from "./WellDetail.tsx";

type Patch = Partial<WellCase>;
const placeOf = (w: WellCase): Patch => ({ lat: w.lat ?? null, lon: w.lon ?? null, bhLat: w.bhLat ?? null, bhLon: w.bhLon ?? null, location: w.location ?? null });

/** The system picker: the well's own state or province first, then every group, then a custom definition. */
export function SystemSelect({ value, state, onChange, label = "Coordinate system", allowCustom = true }: {
  value: string;
  state?: string;
  onChange: (id: string) => void;
  label?: string;
  allowCustom?: boolean;
}) {
  const local = systemsFor(state);
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {local.length > 0 && (
          <optgroup label={`For ${state?.toUpperCase()}`}>
            {local.map((s) => (
              <option key={`l-${s.id}`} value={s.id}>
                {s.name} ({s.id})
              </option>
            ))}
          </optgroup>
        )}
        {COORD_GROUPS.map((g) => (
          <optgroup key={g} label={g}>
            {COORD_SYSTEMS.filter((s) => s.group === g && !local.includes(s)).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.id})
              </option>
            ))}
          </optgroup>
        ))}
        {allowCustom && (
          <optgroup label="Anything else">
            <option value="custom">Custom: paste a proj4 or WKT definition</option>
          </optgroup>
        )}
      </select>
    </label>
  );
}

const fix = (v: number | null | undefined, d: number) => (v == null ? "" : v.toFixed(d));

export function LocationPanel({ c, set }: { c: WellCase; set: (p: Patch) => void }) {
  const loc: WellLocation = c.location ?? { system: DEFAULT_SYSTEM, x: c.lon ?? null, y: c.lat ?? null, bhX: c.bhLon ?? null, bhY: c.bhLat ?? null };
  const sys = coordSystem(loc.system, loc.custom);
  const ax = axisLabels(sys);
  const [mode, setMode] = useState<"convert" | "reread">("convert");
  const [problem, setProblem] = useState<string | null>(null);
  const [other, setOther] = useState<string>(() => (loc.system === DEFAULT_SYSTEM ? (systemsFor(c.state)[0]?.id ?? "EPSG:4267") : DEFAULT_SYSTEM));

  const edit = (p: Partial<WellLocation>) => {
    const r = locate(c, { ...loc, ...p });
    setProblem(r.problem);
    set(placeOf(r.well));
  };
  const pick = (id: string) => {
    const placed = c.lat != null && c.lon != null;
    const w = changeSystem({ ...c, location: loc }, id, undefined, placed ? mode : "reread");
    setProblem(null);
    set(placeOf(w));
  };
  // Never the system the numbers are already in.
  const shown = other !== loc.system ? other : loc.system === DEFAULT_SYSTEM ? (systemsFor(c.state)[0]?.id ?? "EPSG:4267") : DEFAULT_SYSTEM;
  const seen = showIn(c, shown);
  const otherSys = coordSystem(shown);
  const lateral =
    c.lat != null && c.lon != null && c.bhLat != null && c.bhLon != null
      ? metresBetween({ lat: c.lat, lon: c.lon }, { lat: c.bhLat, lon: c.bhLon }) / 0.3048
      : null;

  return (
    <section className="panel">
      <h2>Coordinates</h2>
      <p className="muted small">
        Type the location in whatever system you have it in: State Plane (NAD27 or NAD83, feet or metres), UTM, lat/long on
        any datum, or paste a definition for anything else. The well is placed on the map from it.
      </p>
      <SystemSelect value={loc.system} state={c.state} onChange={pick} />
      {c.lat != null && (
        <fieldset className="radios small">
          <legend className="muted">When I change the system</legend>
          <label>
            <input type="radio" checked={mode === "convert"} onChange={() => setMode("convert")} /> convert the numbers (same place)
          </label>
          <label>
            <input type="radio" checked={mode === "reread"} onChange={() => setMode("reread")} /> keep the numbers (they were in that system)
          </label>
        </fieldset>
      )}
      {loc.system === "custom" && (
        <label className="field">
          <span>Definition (proj4 or WKT)</span>
          <textarea
            rows={3}
            value={loc.custom ?? ""}
            placeholder="+proj=tmerc +lat_0=0 +lon_0=-115 +k=0.9992 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m"
            onChange={(e) => edit({ custom: e.target.value })}
          />
          {!sys && loc.custom ? <small className="warn">This definition could not be read.</small> : null}
        </label>
      )}
      <div className="row">
        <NumberField label={`Surface ${ax.x}`} value={loc.x} onChange={(v) => edit({ x: v })} />
        <NumberField label={`Surface ${ax.y}`} value={loc.y} onChange={(v) => edit({ y: v })} />
      </div>
      <div className="row">
        <NumberField label={`Bottom hole ${ax.x}`} value={loc.bhX} onChange={(v) => edit({ bhX: v })} />
        <NumberField label={`Bottom hole ${ax.y}`} value={loc.bhY} onChange={(v) => edit({ bhY: v })} />
      </div>
      {problem && <p className="warn small">{problem}</p>}
      {c.lat != null && c.lon != null ? (
        <p className="small">
          On the map at {fix(c.lat, 6)}, {fix(c.lon, 6)} (WGS84)
          {lateral != null ? `, bottom hole ${Math.round(lateral).toLocaleString()} ft away` : ""}
          {lateral != null && c.lateralFt ? ` (lateral length on file ${c.lateralFt.toLocaleString()} ft)` : ""}.{" "}
          <a href={`https://www.google.com/maps?q=${c.lat},${c.lon}`} target="_blank" rel="noreferrer">
            Open in Google Maps
          </a>
        </p>
      ) : (
        <p className="muted small">Not on the map yet: give the surface X and Y.</p>
      )}
      <div className="row">
        <label className="field">
          <span>Legal description system</span>
          <select value={loc.legalSystem ?? ""} onChange={(e) => edit({ legalSystem: (e.target.value || undefined) as LegalSystem | undefined })}>
            <option value="">—</option>
            {LEGAL_SYSTEMS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Legal description</span>
          <input
            value={loc.legal ?? ""}
            placeholder={LEGAL_SYSTEMS.find(([k]) => k === loc.legalSystem)?.[2] ?? "Section, township, range, or LSD-Sec-Twp-Rge-Mer"}
            onChange={(e) => edit({ legal: e.target.value })}
          />
        </label>
      </div>
      <NumberField label="Ground elevation, ft" value={loc.elevationFt} onChange={(v) => edit({ elevationFt: v })} />
      {c.lat != null && (
        <>
          <h3>The same place in another system</h3>
          <SystemSelect value={shown} state={c.state} onChange={setOther} label="Show in" allowCustom={false} />
          {seen && otherSys ? (
            <table className="mini">
              <tbody>
                <tr>
                  <th />
                  <th>{axisLabels(otherSys).x}</th>
                  <th>{axisLabels(otherSys).y}</th>
                </tr>
                <tr>
                  <td>Surface</td>
                  <td className="num">{fix(seen.x, otherSys.geographic ? 7 : 2)}</td>
                  <td className="num">{fix(seen.y, otherSys.geographic ? 7 : 2)}</td>
                </tr>
                {seen.bhX != null && (
                  <tr>
                    <td>Bottom hole</td>
                    <td className="num">{fix(seen.bhX, otherSys.geographic ? 7 : 2)}</td>
                    <td className="num">{fix(seen.bhY, otherSys.geographic ? 7 : 2)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : (
            <p className="muted small">This place is outside that system.</p>
          )}
        </>
      )}
      <p className="muted small">
        {sys ? `${sys.name}, X and Y in ${sys.units}.` : ""} NAD27 is moved to WGS84 with the standard
        three-parameter shift, good to a few metres.
      </p>
    </section>
  );
}
