// The first page: every project, as cards. Click one to go into it (its fields, then its wells); start a new one
// from here too. Each project is its own book, with its own settings.
import { useMemo, useRef, useState } from "react";
import {
  createProject,
  deleteProject,
  openProject,
  type ProjectIndex,
  readBook,
  renameProject,
  settingsSummary,
  withSettingsOf,
} from "../projects.ts";
import { withDefaults } from "../workbench.ts";

interface Card {
  id: string;
  name: string;
  wells: number;
  fields: number;
  leases: number;
  standard: string;
  money: string;
  asOf: string;
  updated: string;
  notes?: string;
}

export function ProjectsHome({
  projects,
  setProjects,
  onOpen,
}: {
  projects: ProjectIndex;
  setProjects: (ix: ProjectIndex) => void;
  /** Go into a project (already made the open one). */
  onOpen: () => void;
}) {
  const kv = localStorage;
  const cards = useMemo(
    (): Card[] =>
      projects.list
        .map((p) => {
          const b = readBook(kv, p.id);
          const sum = b?.settings ? settingsSummary(b) : { standard: "SPE-PRMS", currency: "USD", units: "Field (bbl, mcf)" };
          return {
            id: p.id,
            name: p.name,
            wells: b?.cases?.length ?? 0,
            fields: b?.fields?.length ?? 0,
            leases: b?.leases?.length ?? 0,
            standard: sum.standard ?? "SPE-PRMS",
            money: `${sum.currency}, ${sum.units === "Metric" ? "metric" : "field units"}`,
            asOf: b?.settings?.asOf ?? "",
            updated: p.updated,
            notes: p.notes,
          };
        })
        .sort((a, b) => b.updated.localeCompare(a.updated)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projects],
  );
  const [q, setQ] = useState("");
  const shown = cards.filter((c) => !q.trim() || c.name.toLowerCase().includes(q.trim().toLowerCase()));
  const [name, setName] = useState("");
  const [from, setFrom] = useState<string>(projects.active);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const nameBox = useRef<HTMLInputElement>(null);
  const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  const open = (id: string) => {
    setProjects(openProject(kv, id));
    onOpen();
  };
  const create = () => {
    const src = from ? readBook(kv, from) : null;
    setProjects(createProject(kv, name, src ? withSettingsOf(withDefaults(src)) : undefined));
    onOpen();
  };

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">AIsopach Forecast</p>
          <h1>Your projects</h1>
          <p className="lede">
            Pick a project to go into it: its fields, its leases and its wells. Each project keeps its own wells, prices,
            settings and reports.
          </p>
        </div>
        {cards.length > 6 && (
          <input className="search" placeholder="Find a project" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a project" />
        )}
      </section>

      <div className="cards projectcards">
        {shown.map((c) => (
          <div key={c.id} className={`card panel${c.id === projects.active ? " on" : ""}`}>
            {renaming?.id === c.id ? (
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  setProjects(renameProject(kv, c.id, renaming.name));
                  setRenaming(null);
                }}
              >
                <input aria-label="Project name" value={renaming.name} autoFocus onChange={(e) => setRenaming({ id: c.id, name: e.target.value })} />
                <button type="submit" className="primary">
                  Save
                </button>
                <button type="button" className="link" onClick={() => setRenaming(null)}>
                  Cancel
                </button>
              </form>
            ) : (
              <button type="button" className="link" style={{ fontSize: "1.15em", textAlign: "left" }} onClick={() => open(c.id)}>
                <b>{c.name}</b>
              </button>
            )}
            <span>
              {c.wells} well{c.wells === 1 ? "" : "s"} · {c.fields} field{c.fields === 1 ? "" : "s"} · {c.leases} lease{c.leases === 1 ? "" : "s"}
            </span>
            <small>
              {c.standard} · {c.money}
              {c.asOf ? ` · effective ${c.asOf}` : ""}
            </small>
            <small>Last saved {when(c.updated)}</small>
            {deleting === c.id ? (
              <div className="row">
                <span>Delete {c.name} and its {c.wells} wells?</span>
                <button
                  type="button"
                  onClick={() => {
                    setProjects(deleteProject(kv, c.id));
                    setDeleting(null);
                  }}
                >
                  Yes, delete
                </button>
                <button type="button" className="link" onClick={() => setDeleting(null)}>
                  Keep it
                </button>
              </div>
            ) : (
              <div className="row">
                <button type="button" className="primary" onClick={() => open(c.id)}>
                  Open
                </button>
                <button type="button" className="link" onClick={() => setRenaming({ id: c.id, name: c.name })}>
                  Rename
                </button>
                <button
                  type="button"
                  className="link"
                  title="A copy of the whole project: fields, leases, wells, prices, settings and reports"
                  onClick={() => {
                    const b = readBook(kv, c.id);
                    setProjects(createProject(kv, `${c.name} copy`, b ?? undefined));
                    onOpen();
                  }}
                >
                  Copy
                </button>
                {cards.length > 1 && (
                  <button type="button" className="link" onClick={() => setDeleting(c.id)}>
                    Delete
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
        <form
          className="card panel"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <b>New project</b>
          <label className="field">
            <span>Name</span>
            <input ref={nameBox} value={name} placeholder="e.g. Permian acquisition" onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>Start with the settings of</span>
            <select value={from} onChange={(e) => setFrom(e.target.value)}>
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              <option value="">Defaults</option>
            </select>
          </label>
          <button type="submit" className="primary">
            Create and open
          </button>
        </form>
      </div>
      <p className="muted small">Projects are kept in this browser. Download a backup from a project's Reports to move it to another computer.</p>
    </>
  );
}
