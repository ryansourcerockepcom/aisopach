import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { resourceClass } from "../engine/engine.ts";
import { boe, usd } from "../format.ts";
import { Term } from "../help.tsx";
import {
  addField,
  addLease,
  assignWells,
  deleteField,
  deleteLease,
  editField,
  editLease,
  fieldFromLease,
  type OrgNode,
  orgTree,
} from "../org.ts";
import { createProject, deleteProject, openProject, type ProjectIndex, readBook, renameProject, settingsSummary, withSettingsOf } from "../projects.ts";
import type { Book, CaseRun, WellCase } from "../workbench.ts";

type Props = {
  book: Book;
  setBook: (f: Book | ((b: Book) => Book)) => void;
  runs: Map<string, CaseRun>;
  projects: ProjectIndex;
  setProjects: (ix: ProjectIndex) => void;
  onOpen: (id: string) => void;
  /** "new" opens the new-project box; "field:<id>" or "lease:<id>" opens that field or lease. */
  focus?: string;
};

/** Projects, and within the open one its fields, leases and wells, as in PHDWin. */
export function ProjectsScreen({ book, setBook, runs, projects, setProjects, onOpen, focus }: Props) {
  const [error, setError] = useState<string | null>(null);
  // Every edit that can be refused (a name already used) goes through here.
  const tryEdit = (f: (b: Book) => Book) => {
    try {
      const next = f(book);
      setBook(next);
      setError(null);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };
  const current = projects.list.find((p) => p.id === projects.active);

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Projects, fields and leases</p>
          <h1>{current?.name ?? "Project"}</h1>
          <p className="lede">
            A project is a book of its own: its fields, leases, wells, prices and reports. Within it, a lease can sit in a
            field, and a well can be on a lease, in a field, or both.
          </p>
        </div>
      </section>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      <ProjectList book={book} projects={projects} setProjects={setProjects} startNew={focus === "new"} />
      <OrgTree book={book} runs={runs} tryEdit={tryEdit} onOpen={onOpen} focus={focus} />
      <AssignWells book={book} setBook={setBook} />
    </>
  );
}

// ---------- the projects ----------

function ProjectList({
  book,
  projects,
  setProjects,
  startNew,
}: {
  book: Book;
  projects: ProjectIndex;
  setProjects: (ix: ProjectIndex) => void;
  startNew: boolean;
}) {
  const [name, setName] = useState("");
  // A new project starts with the open project's settings unless asked for the defaults.
  const [sameSettings, setSameSettings] = useState(true);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const nameBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (startNew) nameBox.current?.focus();
  }, [startNew]);
  const kv = localStorage;
  const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

  return (
    <section className="panel">
      <h2>Projects</h2>
      <table className="grid">
        <thead>
          <tr>
            <th>Project</th>
            <th>Wells</th>
            <th>Standard</th>
            <th>Currency and units</th>
            <th>Last saved</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {projects.list.map((p) => {
            const open = p.id === projects.active;
            return (
              <tr key={p.id}>
                <td>
                  {renaming?.id === p.id ? (
                    <form
                      className="row"
                      onSubmit={(e) => {
                        e.preventDefault();
                        setProjects(renameProject(kv, p.id, renaming.name));
                        setRenaming(null);
                      }}
                    >
                      <input aria-label="Project name" value={renaming.name} autoFocus onChange={(e) => setRenaming({ id: p.id, name: e.target.value })} />
                      <button type="submit" className="primary">
                        Save
                      </button>
                      <button type="button" className="link" onClick={() => setRenaming(null)}>
                        Cancel
                      </button>
                    </form>
                  ) : open ? (
                    <b>{p.name}</b>
                  ) : (
                    <button type="button" className="link" onClick={() => setProjects(openProject(kv, p.id))}>
                      {p.name}
                    </button>
                  )}{" "}
                  {open && <span className="tag added">Open now</span>}
                </td>
                <td className="num">{open ? book.cases.length : p.wells}</td>
                {(() => {
                  const sum = open ? settingsSummary(book) : p.standard ? p : ((b) => (b ? settingsSummary(b) : p))(readBook(kv, p.id));
                  return (
                    <>
                      <td>{sum.standard ?? "—"}</td>
                      <td>{sum.currency ? `${sum.currency}, ${sum.units}` : "—"}</td>
                    </>
                  );
                })()}
                <td>{when(p.updated)}</td>
                <td>
                  <div className="row">
                    {!open && (
                      <button type="button" onClick={() => setProjects(openProject(kv, p.id))}>
                        Open
                      </button>
                    )}
                    <button type="button" className="link" onClick={() => setRenaming({ id: p.id, name: p.name })}>
                      Rename
                    </button>
                    {projects.list.length > 1 &&
                      (deleting === p.id ? (
                        <>
                          <span>Delete {p.name} and its {open ? book.cases.length : p.wells} wells?</span>
                          <button
                            type="button"
                            onClick={() => {
                              setProjects(deleteProject(kv, p.id));
                              setDeleting(null);
                            }}
                          >
                            Yes, delete
                          </button>
                          <button type="button" className="link" onClick={() => setDeleting(null)}>
                            Keep it
                          </button>
                        </>
                      ) : (
                        <button type="button" className="link" onClick={() => setDeleting(p.id)}>
                          Delete
                        </button>
                      ))}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          setProjects(createProject(kv, name, sameSettings ? withSettingsOf(book) : undefined));
        }}
      >
        <label className="field inline">
          <span>New project</span>
          <input ref={nameBox} value={name} placeholder="e.g. Permian acquisition, YE 2026 reserves" onChange={(e) => setName(e.target.value)} />
        </label>
        <button type="submit" className="primary">
          Start an empty project
        </button>
        <label className="check" title="Reporting standard, effective date, prices and decks, differentials, currency and units, Canadian and bank terms">
          <input type="checkbox" checked={sameSettings} onChange={(e) => setSameSettings(e.target.checked)} />
          with this project's settings
        </label>
        <button
          type="button"
          title="A copy of the open project: its fields, leases, wells, prices and reports"
          onClick={() => setProjects(createProject(kv, name || `${projects.list.find((p) => p.id === projects.active)?.name ?? "Project"} copy`, JSON.parse(JSON.stringify(book)) as Book))}
        >
          Copy the open project
        </button>
      </form>
      <p className="muted small">Projects are kept in this browser. Download a backup from Reports to move one to another computer.</p>
    </section>
  );
}

// ---------- the tree: field › lease › well ----------

interface Figures {
  wells: number;
  pv10: number;
  boe: number;
}

function OrgTree({
  book,
  runs,
  tryEdit,
  onOpen,
  focus,
}: {
  book: Book;
  runs: Map<string, CaseRun>;
  tryEdit: (f: (b: Book) => Book) => boolean;
  onOpen: (id: string) => void;
  focus?: string;
}) {
  const tree = useMemo(() => orgTree(book), [book]);
  const fields = book.fields ?? [];
  // A field or lease picked in Find anything opens on arrival.
  const [open, setOpen] = useState<Set<string>>(() => {
    const s = new Set<string>();
    const [kind, id] = (focus ?? "").split(":");
    if (kind === "field" && id) s.add(`f/${id}`);
    if (kind === "lease" && id) {
      const fid = book.leases?.find((l) => l.id === id)?.fieldId ?? null;
      s.add(`f/${fid}`);
      s.add(`f/${fid}/l/${id}`);
    }
    return s;
  });
  const target = useRef<HTMLTableRowElement>(null);
  useEffect(() => target.current?.scrollIntoView({ block: "center" }), []);
  const toggle = (k: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const [newField, setNewField] = useState("");
  const [newLease, setNewLease] = useState("");
  const [newLeaseField, setNewLeaseField] = useState("");
  const [renaming, setRenaming] = useState<{ kind: "field" | "lease"; id: string; name: string } | null>(null);

  // Reserves only: reserves and resources are never added together.
  const figs = (wells: WellCase[]): Figures => {
    let pv10 = 0;
    let net = 0;
    for (const c of wells) {
      if (resourceClass(c.category) !== "reserves") continue;
      const e = runs.get(c.id)?.econ;
      pv10 += e?.pv["10"] ?? 0;
      net += e?.net.boe ?? 0;
    }
    return { wells: wells.length, pv10, boe: net };
  };
  const cells = (f: Figures) => (
    <>
      <td className="num">{f.wells}</td>
      <td className="num">{boe(f.boe)}</td>
      <td className="num">{usd(f.pv10)}</td>
    </>
  );
  const focusKey = focus?.replace(":", "/");

  const nameCell = (kind: "field" | "lease", id: string | null, name: string, key: string, depth: number, count: number) => (
    <td style={{ paddingLeft: `${8 + depth * 20}px` }}>
      {renaming && renaming.id === id && renaming.kind === kind ? (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            const ok = tryEdit((b) => (kind === "field" ? editField(b, renaming.id, { name: renaming.name }) : editLease(b, renaming.id, { name: renaming.name })));
            if (ok) setRenaming(null);
          }}
        >
          <input aria-label={`${kind} name`} value={renaming.name} autoFocus onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} />
          <button type="submit" className="primary">
            Save
          </button>
          <button type="button" className="link" onClick={() => setRenaming(null)}>
            Cancel
          </button>
        </form>
      ) : (
        <button type="button" className="link" aria-expanded={open.has(key)} onClick={() => toggle(key)} disabled={!count}>
          <span className="caret" aria-hidden="true">
            {count ? (open.has(key) ? "▾" : "▸") : "·"}
          </span>{" "}
          {kind === "field" ? <b>{name}</b> : name}
        </button>
      )}{" "}
      {id && <span className="muted small">{kind === "field" ? "Field" : "Lease"}</span>}
    </td>
  );

  const leaseRow = (fieldNode: OrgNode, l: OrgNode) => {
    const key = `f/${fieldNode.id}/l/${l.id}`;
    const lease = l.id ? book.leases?.find((x) => x.id === l.id) : null;
    return (
      <Fragment key={key}>
        <tr className="g d1" ref={focusKey === `lease/${l.id}` ? target : undefined}>
          {nameCell("lease", l.id, l.name, key, 1, l.wells.length)}
          {cells(figs(l.wells))}
          <td>
            {lease && (
              <div className="row">
                <label className="field inline">
                  <span className="sr">Field of {lease.name}</span>
                  <select
                    value={lease.fieldId ?? ""}
                    title="The field this lease is in; its wells follow"
                    onChange={(e) => tryEdit((b) => editLease(b, lease.id, { fieldId: e.target.value || null }))}
                  >
                    <option value="">(no field)</option>
                    {fields.map((f) => (
                      <option key={f.id} value={f.id}>
                        In {f.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className="link" onClick={() => setRenaming({ kind: "lease", id: lease.id, name: lease.name })}>
                  Rename
                </button>
                <button
                  type="button"
                  className="link"
                  title="The lease goes; its wells stay, in the same field"
                  onClick={() => tryEdit((b) => deleteLease(b, lease.id))}
                >
                  Delete
                </button>
              </div>
            )}
          </td>
        </tr>
        {open.has(key) &&
          l.wells.map((c) => (
            <tr key={`${key}#${c.id}`} className="well">
              <td style={{ paddingLeft: "56px" }}>
                <button type="button" className="link" onClick={() => onOpen(c.id)}>
                  {c.name}
                </button>{" "}
                <span className="muted small">{c.category}</span>
              </td>
              {cells(figs([c]))}
              <td />
            </tr>
          ))}
      </Fragment>
    );
  };

  return (
    <section className="panel">
      <h2>Fields, leases and wells</h2>
      <div className="row">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (tryEdit((b) => addField(b, newField))) setNewField("");
          }}
        >
          <label className="field inline">
            <span>New field</span>
            <input value={newField} placeholder="e.g. Spraberry Trend" onChange={(e) => setNewField(e.target.value)} />
          </label>
          <button type="submit">Add field</button>
        </form>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (tryEdit((b) => addLease(b, newLease, newLeaseField || null))) setNewLease("");
          }}
        >
          <label className="field inline">
            <span>New lease</span>
            <input value={newLease} placeholder="e.g. Tatum Unit" onChange={(e) => setNewLease(e.target.value)} />
          </label>
          <label className="field inline">
            <span>in</span>
            <select value={newLeaseField} onChange={(e) => setNewLeaseField(e.target.value)}>
              <option value="">(no field)</option>
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <button type="submit">Add lease</button>
        </form>
      </div>
      {!book.cases.length && !fields.length && !(book.leases ?? []).length ? (
        <p className="muted">No fields, leases or wells in this project yet. Add a field above, or bring in wells from Add data.</p>
      ) : (
        <>
          <div className="row">
            <button type="button" className="link" onClick={() => setOpen(new Set(tree.flatMap((f) => [`f/${f.id}`, ...f.leases.map((l) => `f/${f.id}/l/${l.id}`)])))}>
              Open all
            </button>
            <button type="button" className="link" onClick={() => setOpen(new Set())}>
              Close all
            </button>
          </div>
          <table className="grid groups">
            <thead>
              <tr>
                <th>Field › Lease › Well</th>
                <th>Wells</th>
                <th>
                  Net reserves, <Term k="BOE" />
                </th>
                <th>
                  Reserves <Term k="PV10" />
                </th>
                <th />
              </tr>
            </thead>
            <tbody>
              {tree.map((f) => {
                const key = `f/${f.id}`;
                const field = f.id ? fields.find((x) => x.id === f.id) : null;
                return (
                  <Fragment key={key}>
                    <tr className="g d0" ref={focusKey === `field/${f.id}` ? target : undefined}>
                      {nameCell("field", f.id, f.name, key, 0, f.leases.length)}
                      {cells(figs(f.wells))}
                      <td>
                        {field && (
                          <div className="row">
                            <button type="button" className="link" onClick={() => setRenaming({ kind: "field", id: field.id, name: field.name })}>
                              Rename
                            </button>
                            <button
                              type="button"
                              className="link"
                              title="The field goes; its leases and wells stay, outside any field"
                              onClick={() => tryEdit((b) => deleteField(b, field.id))}
                            >
                              Delete
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                    {open.has(key) && f.leases.map((l) => leaseRow(f, l))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          <p className="muted small">
            Totals are reserves only (resources are never added to reserves). A well's field is its lease's field when the
            lease has one. Group and report by field or lease from Where the value is and Reports.
          </p>
        </>
      )}
    </section>
  );
}

// ---------- putting wells in fields and on leases ----------

function AssignWells({ book, setBook }: { book: Book; setBook: (f: Book | ((b: Book) => Book)) => void }) {
  const [filter, setFilter] = useState("");
  const [only, setOnly] = useState<"all" | "nofield" | "nolease">("all");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [toField, setToField] = useState("");
  const [toLease, setToLease] = useState("");
  const fields = book.fields ?? [];
  const leases = book.leases ?? [];
  const q = filter.trim().toLowerCase();
  const shown = book.cases.filter(
    (c) =>
      (only === "all" || (only === "nofield" ? !c.fieldId : !c.leaseId)) &&
      (!q || `${c.name} ${c.api} ${c.field ?? ""} ${c.lease} ${c.operator} ${c.county ?? ""} ${c.formation ?? ""}`.toLowerCase().includes(q)),
  );
  const allOn = shown.length > 0 && shown.every((c) => picked.has(c.id));
  const flip = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const apply = (to: { fieldId?: string | null; leaseId?: string | null }) => setBook((b) => assignWells(b, [...picked], to));
  const n = picked.size;

  if (!book.cases.length) return null;
  return (
    <section className="panel">
      <h2>Put wells in a field or on a lease</h2>
      <div className="row">
        <input className="search" placeholder="Filter by name, API, field, lease, operator, county or formation" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter wells" />
        <fieldset className="seg" aria-label="Show">
          {(
            [
              ["all", "All wells"],
              ["nofield", `Not in a field (${book.cases.filter((c) => !c.fieldId).length})`],
              ["nolease", `Not on a lease (${book.cases.filter((c) => !c.leaseId).length})`],
            ] as const
          ).map(([k, l]) => (
            <label key={k} className={only === k ? "on" : ""}>
              <input type="radio" name="only" checked={only === k} onChange={() => setOnly(k)} />
              {l}
            </label>
          ))}
        </fieldset>
      </div>
      <div className="row">
        <b>{n ? `${n} well${n === 1 ? "" : "s"} picked` : "Pick wells below, then"}</b>
        <label className="field inline">
          <span>put in field</span>
          <select value={toField} onChange={(e) => setToField(e.target.value)}>
            <option value="">(no field)</option>
            {fields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={!n} onClick={() => apply({ fieldId: toField || null })}>
          Apply field
        </button>
        <label className="field inline">
          <span>put on lease</span>
          <select value={toLease} onChange={(e) => setToLease(e.target.value)}>
            <option value="">(no lease)</option>
            {leases.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
                {l.fieldId ? ` (${fields.find((f) => f.id === l.fieldId)?.name ?? ""})` : ""}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={!n} onClick={() => apply({ leaseId: toLease || null })}>
          Apply lease
        </button>
      </div>
      <table className="grid">
        <thead>
          <tr>
            <th>
              <input
                type="checkbox"
                aria-label="Pick every well shown"
                checked={allOn}
                onChange={() => setPicked(allOn ? new Set([...picked].filter((id) => !shown.some((c) => c.id === id))) : new Set([...picked, ...shown.map((c) => c.id)]))}
              />
            </th>
            <th>Well</th>
            <th>Category</th>
            <th>Field</th>
            <th>Lease</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((c) => (
            <tr key={c.id}>
              <td>
                <input type="checkbox" aria-label={`Pick ${c.name}`} checked={picked.has(c.id)} onChange={() => flip(c.id)} />
              </td>
              <td>{c.name}</td>
              <td>{c.category}</td>
              <td>
                {c.field || <span className="muted">(none)</span>}
                {fieldFromLease(book, c) && <span className="muted small"> from its lease</span>}
              </td>
              <td>{c.lease || <span className="muted">(none)</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
