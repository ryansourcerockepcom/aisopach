// One place for a project's assets: the tree (project › field › lease › well) on the left, and on the right the
// dashboard of whatever is picked, the whole project, a field or a lease, with its wells. Drag wells onto a field or
// a lease to move them, and a lease onto a field; or tick wells and use "Move to".
import { type DragEvent, Fragment, useMemo, useState } from "react";
import { StackedYears } from "../charts.tsx";
import type { Issue } from "../checks.ts";
import { PROVED, resourceClass } from "../engine/engine.ts";
import { boe, DEFAULT_DISPLAY, moneyIn, usd } from "../format.ts";
import {
  addField,
  addLease,
  deleteField,
  deleteLease,
  editField,
  editLease,
  moveWells,
  type OrgNode,
  orgTree,
} from "../org.ts";
import { type ProjectIndex, readBook } from "../projects.ts";
import { type Book, type CaseRun, dashboardOf, type WellCase } from "../workbench.ts";
import { zonesBelow } from "../zones.ts";
import { jobIconKind, TREE_ICON_KEY, TREE_ICON_LABEL, TreeIcon, wellIconKind } from "../treeicons.tsx";
import { kindLabel, PROJECT_STATUS, type WellProject } from "../wellprojects.ts";
import { type ProjectLook, projectLook } from "../projecticons.ts";
import { ProjectBadge } from "./ProjectIcon.tsx";

type Sel = { k: "project" } | { k: "field"; id: string | null } | { k: "lease"; id: string | null; fid: string | null };
/** Where wells go: a lease, a field, or out of any field. */
export type Target = { leaseId: string } | { fieldId: string | null };

type Props = {
  book: Book;
  setBook: (f: Book | ((b: Book) => Book)) => void;
  runs: Map<string, CaseRun>;
  issues: Issue[];
  projects: ProjectIndex;
  projectName: string;
  /** Opens a well; `scope` is the list it was opened from (prev and next step through it, back returns here). */
  onOpenWell: (id: string, scope?: { ids: string[]; label: string; sub: string }) => void;
  onOpenProject: (id: string) => void;
  /** Go into another project: a well ("cases", open) or a field or lease in its tree ("assets", sub). */
  onJump: (projectId: string, to: { tab: string; sub?: string; open?: string }) => void;
  /** Open the well list with these wells ticked, to edit every field across them. */
  onEditTogether: (ids: string[]) => void;
  /** Open Add data, putting the new wells here. */
  onImportInto: (to: Target | null) => void;
  /** "field:<id>" or "lease:<id>" picks that field or lease on arrival. */
  focus?: string;
};

const fKey = (id: string | null) => `f/${id ?? "none"}`;
const lKey = (fid: string | null, id: string | null) => `l/${fid ?? "none"}/${id ?? "none"}`;

export function AssetsScreen({ book, setBook, runs, issues, projects, projectName, onOpenWell, onOpenProject, onJump, onEditTogether, onImportInto, focus }: Props) {
  const tree = useMemo(() => orgTree(book), [book]);
  const [sel, setSel] = useState<Sel>(() => {
    const [kind, id] = (focus ?? "").split(":");
    if (kind === "field") return { k: "field", id: id || null };
    if (kind === "lease" && id) return { k: "lease", id, fid: book.leases?.find((l) => l.id === id)?.fieldId ?? null };
    return { k: "project" };
  });
  const [open, setOpen] = useState<Set<string>>(() => {
    const s = new Set<string>();
    if (sel.k === "field") s.add(fKey(sel.id));
    if (sel.k === "lease") s.add(fKey(sel.fid));
    // With only a few fields, every field starts open.
    if (tree.length <= 6) for (const f of tree) s.add(fKey(f.id));
    return s;
  });
  const toggle = (k: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const [shut, setShut] = useState(false);
  const expandAll = () => {
    const s = new Set<string>();
    for (const f of tree) {
      s.add(fKey(f.id));
      for (const l of f.leases) {
        s.add(lKey(f.id, l.id));
        for (const c of l.wells) if (isTop(c)) s.add(`w/${c.id}`);
      }
    }
    setShut(false);
    setOpen(s);
  };
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  const match = (c: WellCase) =>
    !q || [c.name, c.api, c.lease, c.field, c.operator, c.county, c.formation].some((v) => (v ?? "").toLowerCase().includes(q));
  const [error, setError] = useState<string | null>(null);
  const tryEdit = (f: (b: Book) => Book) => {
    try {
      setBook(f(book));
      setError(null);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };

  // ---- figures ----
  const pv = (c: WellCase) => runs.get(c.id)?.econ?.pv["10"] ?? 0;
  const proved = new Set<string>(PROVED);
  const provedPv = (ws: WellCase[]) => ws.reduce((a, c) => a + (proved.has(c.category) ? pv(c) : 0), 0);

  // ---- drag and drop ----
  const [over, setOver] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const dragWells = (e: DragEvent, id: string) => {
    const ids = picked.has(id) ? [...picked] : [id];
    e.dataTransfer.setData("text/plain", `wells:${ids.join(",")}`);
    e.dataTransfer.effectAllowed = "move";
  };
  const dragLease = (e: DragEvent, id: string) => {
    e.dataTransfer.setData("text/plain", `lease:${id}`);
    e.dataTransfer.effectAllowed = "move";
  };
  const dropOn = (key: string, to: Target) => ({
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      setOver(key);
    },
    onDragLeave: () => setOver((o) => (o === key ? null : o)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setOver(null);
      const [kind, rest] = e.dataTransfer.getData("text/plain").split(":");
      if (kind === "wells" && rest) {
        tryEdit((b) => moveWells(b, rest.split(","), to));
        setPicked(new Set());
      } else if (kind === "lease" && rest && "fieldId" in to) tryEdit((b) => editLease(b, rest, { fieldId: to.fieldId }));
    },
  });

  // ---- the picked node ----
  const field = sel.k === "field" && sel.id ? book.fields?.find((f) => f.id === sel.id) : null;
  const lease = sel.k === "lease" && sel.id ? book.leases?.find((l) => l.id === sel.id) : null;
  const wells = useMemo(() => {
    if (sel.k === "project") return book.cases;
    if (sel.k === "field") return book.cases.filter((c) => (c.fieldId ?? null) === sel.id);
    if (sel.id) return book.cases.filter((c) => c.leaseId === sel.id);
    return book.cases.filter((c) => !c.leaseId && (c.fieldId ?? null) === sel.fid);
  }, [book.cases, sel]);
  const shownWells = wells.filter(match).sort((a, b) => pv(b) - pv(a));
  const d = useMemo(() => dashboardOf(book, runs, wells.map((c) => c.id)), [book, runs, wells]);
  const k = (key: string) => d.kpis.find((x) => x.key === key)?.value ?? 0;
  const ids = new Set(wells.map((c) => c.id));
  const toCheck = issues.filter((i) => i.severity !== "info" && (sel.k === "project" ? true : i.caseId != null && ids.has(i.caseId))).length;
  const count = (cat: string) => wells.filter((c) => c.category === cat).length;
  const title =
    sel.k === "project"
      ? projectName
      : sel.k === "field"
        ? (field?.name ?? "No field")
        : (lease?.name ?? "Not on a lease");
  const kind = sel.k === "project" ? "Project" : sel.k === "field" ? "Field" : "Lease";
  const fieldName = (id: string | null | undefined) => (id ? (book.fields?.find((f) => f.id === id)?.name ?? "") : "");
  const leasesHere = sel.k === "field" ? tree.find((f) => f.id === sel.id)?.leases.filter((l) => l.id).length ?? 0 : 0;
  const line =
    sel.k === "project"
      ? `${book.fields?.length ?? 0} fields, ${book.leases?.length ?? 0} leases and ${book.cases.length} wells.`
      : sel.k === "field"
        ? `${leasesHere} lease${leasesHere === 1 ? "" : "s"}, ${wells.length} well${wells.length === 1 ? "" : "s"}${field ? "" : ": wells not in any field yet. Drag them onto a field, or tick them and use Move to."}`
        : `${wells.length} well${wells.length === 1 ? "" : "s"}${lease?.fieldId ? ` in ${fieldName(lease.fieldId)}` : lease ? ", in no field yet" : ""}.`;

  // ---- node actions ----
  const [name, setName] = useState("");
  const [leaseField, setLeaseField] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [moveTo, setMoveTo] = useState("");
  const pickNode = (s: Sel) => {
    setSel(s);
    setPicked(new Set());
    setName("");
    setRenaming(null);
    setConfirmDelete(false);
  };
  const targets: [string, string][] = [
    ...[...(book.fields ?? [])].sort((a, b) => a.name.localeCompare(b.name)).flatMap((f): [string, string][] => [
      [`f:${f.id}`, f.name],
      ...(book.leases ?? []).filter((l) => l.fieldId === f.id).sort((a, b) => a.name.localeCompare(b.name)).map((l): [string, string] => [`l:${l.id}`, `${f.name} › ${l.name}`]),
    ]),
    ...(book.leases ?? []).filter((l) => !l.fieldId).map((l): [string, string] => [`l:${l.id}`, `${l.name} (lease, no field)`]),
    ["f:", "Out of any field"],
  ];
  const toTarget = (v: string): Target => (v.startsWith("l:") ? { leaseId: v.slice(2) } : { fieldId: v.slice(2) || null });

  // Where the tree is now, to come back to from a well.
  const here = sel.k === "project" ? "" : `${sel.k}:${sel.id ?? ""}`;
  // A well opened from the tree steps through the wells of its lease (or its field, off a lease).
  const scopeOf = (c: WellCase) => {
    const peers = book.cases.filter((x) => (c.leaseId ? x.leaseId === c.leaseId : !x.leaseId && (x.fieldId ?? null) === (c.fieldId ?? null)));
    return { ids: peers.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((x) => x.id), label: c.lease || c.field || projectName, sub: c.leaseId ? `lease:${c.leaseId}` : `field:${c.fieldId ?? ""}` };
  };
  // ---- tree rows ----
  // A well opens into its intervals: the producing one, then each behind-pipe zone below it, in order.
  const wellRow = (c: WellCase, depth: number) => {
    const key = `w/${c.id}`;
    const isOpen = open.has(key);
    const below = zonesBelow(book, c.id);
    const jobs = c.projects ?? [];
    return (
      <Fragment key={c.id}>
        <div
          className={`tn well d${depth}${picked.has(c.id) ? " ticked" : ""}`}
          draggable
          onDragStart={(e) => dragWells(e, c.id)}
          title="Drag onto a field or lease to move it"
        >
          <button type="button" className="caret" aria-expanded={isOpen} aria-label={isOpen ? "Close intervals" : "Show intervals"} onClick={() => toggle(key)}>
            {isOpen ? "▾" : "▸"}
          </button>
          <button type="button" className="tlabel" onClick={() => onOpenWell(c.id, scopeOf(c))}>
            <TreeIcon kind={wellIconKind(c)} />
            {c.name} <span className="chip">{c.category}</span>
            {below.length || jobs.length ? <span className="muted"> · {childCount(below.length, jobs.length)}</span> : null}
          </button>
          <span className="tv">{usd(pv(c) + below.reduce((a, z) => a + pv(z), 0))}</span>
        </div>
        {isOpen &&
          [c, ...below].map((z, i) => (
            <div key={`i/${z.id}`} className={`tn interval d${depth + 1}`}>
              <span className="caret" />
              <button type="button" className="tlabel" onClick={() => onOpenWell(z.id, scopeOf(c))} title={i ? "Open this behind-pipe zone" : "Open the producing interval"}>
                <IntervalIcon i={i} />
                {intervalName(z, i)} <span className="muted">· {i ? `behind pipe${below.length > 1 ? ` ${i}` : ""}` : "producing"}</span>{" "}
                <span className="chip">{z.category}</span>
              </button>
              <span className="tv">{usd(pv(z))}</span>
            </div>
          ))}
        {isOpen && jobs.map((j) => <JobRow key={`j/${j.id}`} j={j} depth={depth + 1} onOpen={() => onOpenWell(c.id, scopeOf(c))} />)}
      </Fragment>
    );
  };
  const leaseRow = (f: OrgNode, l: OrgNode) => {
    const key = lKey(f.id, l.id);
    const tops = l.wells.filter(isTop);
    const shown = tops.filter(match);
    if (q && !shown.length) return null;
    const isSel = sel.k === "lease" && sel.id === l.id && sel.fid === f.id;
    const isOpen = open.has(key) || !!q;
    return (
      <Fragment key={key}>
        <div
          className={`tn lease d1${isSel ? " sel" : ""}${over === key ? " over" : ""}`}
          draggable={!!l.id}
          onDragStart={l.id ? (e) => dragLease(e, l.id!) : undefined}
          {...(l.id ? dropOn(key, { leaseId: l.id }) : {})}
        >
          <button type="button" className="caret" aria-expanded={isOpen} aria-label={isOpen ? "Close" : "Open"} onClick={() => toggle(key)} disabled={!tops.length}>
            {tops.length ? (isOpen ? "▾" : "▸") : ""}
          </button>
          <button type="button" className="tlabel" onClick={() => pickNode({ k: "lease", id: l.id, fid: f.id })}>
            <TreeIcon kind="lease" />
            {l.name} <span className="muted">· {tops.length}</span>
          </button>
          <span className="tv">{usd(provedPv(l.wells))}</span>
        </div>
        {isOpen && shown.map((c) => wellRow(c, 2))}
      </Fragment>
    );
  };
  const fieldRow = (f: OrgNode) => {
    const key = fKey(f.id);
    if (q && !f.wells.some(match)) return null;
    const isSel = sel.k === "field" && sel.id === f.id;
    const isOpen = open.has(key) || !!q;
    const named = f.leases.filter((l) => l.id).length;
    return (
      <Fragment key={key}>
        <div className={`tn field d0${isSel ? " sel" : ""}${over === key ? " over" : ""}${f.id ? "" : " none"}`} {...dropOn(key, { fieldId: f.id })}>
          <button type="button" className="caret" aria-expanded={isOpen} aria-label={isOpen ? "Close" : "Open"} onClick={() => toggle(key)} disabled={!f.leases.length}>
            {f.leases.length ? (isOpen ? "▾" : "▸") : ""}
          </button>
          <button type="button" className="tlabel" onClick={() => pickNode({ k: "field", id: f.id })}>
            <TreeIcon kind={f.id ? "field" : "nofield"} />
            {f.id ? f.name : "Not in a field yet"}{" "}
            <span className="muted">
              · {named ? `${named} lease${named === 1 ? "" : "s"}, ` : ""}
              {f.wells.filter(isTop).length} well{f.wells.filter(isTop).length === 1 ? "" : "s"}
            </span>
          </button>
          <span className="tv">{usd(provedPv(f.wells))}</span>
        </div>
        {isOpen && f.leases.map((l) => leaseRow(f, l))}
      </Fragment>
    );
  };

  return (
    <div className="assets">
      <aside className="tree" aria-label="Projects, fields, leases, wells and intervals">
        <p className="treehead">
          Projects <span>{projects.list.length} · Totals on top</span>
        </p>
        <div className="treebar">
          <input aria-label="Filter wells" placeholder="Filter wells, leases, fields" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button type="button" className="treebtn" title="Open every field, lease and well down to its intervals" onClick={expandAll}>
            +
          </button>
          <button type="button" className="treebtn" title="Close everything down to the fields" onClick={() => setOpen(new Set())}>
            −
          </button>
        </div>
        <div className={`tn project d0${sel.k === "project" ? " sel" : ""}`}>
          <button type="button" className="caret" aria-expanded={!shut} aria-label={shut ? "Open" : "Close"} onClick={() => setShut((v) => !v)}>
            {shut ? "▸" : "▾"}
          </button>
          <button type="button" className="tlabel" onClick={() => pickNode({ k: "project" })}>
            <ProjectBadge look={projectLook(projects.list.find((p) => p.id === projects.active) ?? { id: projects.active ?? "" })} size={16} />
            <b>{projectName}</b> <span className="muted">· {book.cases.filter(isTop).length} wells</span>
          </button>
          <span className="tv">{usd(provedPv(book.cases))}</span>
        </div>
        {!shut && <div className="treebody">{tree.map(fieldRow)}</div>}
        {!shut && !tree.length && <p className="muted small pad">No fields or wells yet. Add a field on the right, or add data.</p>}
        {projects.list
          .filter((p) => p.id !== projects.active)
          .map((p) => (
            <OtherProject key={p.id} id={p.id} name={p.name} pv={p.summary ? moneyIn(p.summary.pv1p, DEFAULT_DISPLAY) : ""} look={projectLook(p)} filter={q} onOpen={() => onOpenProject(p.id)} onJump={(to) => onJump(p.id, to)} />
          ))}
        <p className="muted small pad">
          Click a well to open it, or its arrow for its formations, behind-pipe zones and jobs. Drag wells onto a field or lease to move them, and a lease onto a field. Values are proved PV10.
        </p>
        <details className="tkey">
          <summary>What the icons mean</summary>
          <ul>
            {TREE_ICON_KEY.map((k) => (
              <li key={k}>
                <TreeIcon kind={k} n={k === "behindpipe" ? 1 : undefined} />
                {TREE_ICON_LABEL[k]}
              </li>
            ))}
          </ul>
        </details>
      </aside>

      <section className="assetpane">
        <div className="head">
          <div>
            <h1>
              {renaming !== null ? (
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const ok = tryEdit((b) =>
                      sel.k === "field" && sel.id ? editField(b, sel.id, { name: renaming }) : sel.k === "lease" && sel.id ? editLease(b, sel.id, { name: renaming }) : b,
                    );
                    if (ok) setRenaming(null);
                  }}
                >
                  <input aria-label={`${kind} name`} value={renaming} autoFocus onChange={(e) => setRenaming(e.target.value)} />
                  <button type="submit" className="primary">
                    Save
                  </button>
                  <button type="button" className="link" onClick={() => setRenaming(null)}>
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  {title} <span className="chip">{kind}</span>
                </>
              )}
            </h1>
            <p className="lede">{line}</p>
          </div>
          <div className="row nodeacts">
            {(field || lease) && renaming === null && (
              <button type="button" onClick={() => setRenaming(title)}>
                Rename
              </button>
            )}
            {lease && (
              <label className="field inline">
                <span>In field</span>
                <select value={lease.fieldId ?? ""} onChange={(e) => tryEdit((b) => editLease(b, lease.id, { fieldId: e.target.value || null }))}>
                  <option value="">(no field)</option>
                  {(book.fields ?? []).map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {lease && (
              <label className="check" title="The lease's wells stop together when their combined cash flow stays negative">
                <input
                  type="checkbox"
                  checked={!!lease.limit?.on}
                  onChange={(e) =>
                    tryEdit((b) =>
                      editLease(b, lease.id, { limit: { consecutiveMonths: 3, sharedFixedPerMonth: 0, aroUsd: 0, ...(lease.limit ?? {}), on: e.target.checked } }),
                    )
                  }
                />
                Lease economic limit
              </label>
            )}
            {lease?.limit?.on && (
              <>
                <label className="field inline">
                  <span>Months in a row</span>
                  <input
                    type="number"
                    min={1}
                    style={{ width: "4rem" }}
                    value={lease.limit.consecutiveMonths}
                    onChange={(e) => tryEdit((b) => editLease(b, lease.id, { limit: { ...lease.limit!, consecutiveMonths: Math.max(1, Number(e.target.value) || 1) } }))}
                  />
                </label>
                <label className="field inline">
                  <span>Lease costs a month ($)</span>
                  <input
                    type="number"
                    style={{ width: "7rem" }}
                    value={lease.limit.sharedFixedPerMonth}
                    onChange={(e) => tryEdit((b) => editLease(b, lease.id, { limit: { ...lease.limit!, sharedFixedPerMonth: Number(e.target.value) || 0 } }))}
                  />
                </label>
                <label className="field inline">
                  <span>Lease plugging ($)</span>
                  <input
                    type="number"
                    style={{ width: "7rem" }}
                    value={lease.limit.aroUsd}
                    onChange={(e) => tryEdit((b) => editLease(b, lease.id, { limit: { ...lease.limit!, aroUsd: Number(e.target.value) || 0 } }))}
                  />
                </label>
              </>
            )}
            <button
              type="button"
              className="primary"
              onClick={() => onImportInto(lease ? { leaseId: lease.id } : field ? { fieldId: field.id } : null)}
              title="Production, reserve reports or exports; the new wells go here"
            >
              Add wells {lease ? "to this lease" : field ? "to this field" : ""}
            </button>
            {(field || lease) &&
              (confirmDelete ? (
                <span className="row">
                  Delete {title}? Its wells stay, {field ? "outside any field" : "in the field"}.
                  <button
                    type="button"
                    onClick={() => {
                      tryEdit((b) => (field ? deleteField(b, field.id) : lease ? deleteLease(b, lease.id) : b));
                      pickNode({ k: "project" });
                    }}
                  >
                    Yes, delete
                  </button>
                  <button type="button" className="link" onClick={() => setConfirmDelete(false)}>
                    Keep it
                  </button>
                </span>
              ) : (
                <button type="button" className="link" onClick={() => setConfirmDelete(true)}>
                  Delete
                </button>
              ))}
          </div>
        </div>
        {error && (
          <p className="warn" role="alert">
            {error}
          </p>
        )}

        {(sel.k === "project" || field) && (
          <form
            className="row addbar"
            onSubmit={(e) => {
              e.preventDefault();
              const ok = tryEdit((b) =>
                field ? addLease(b, name, field.id) : leaseField === "lease" ? addLease(b, name, null) : addField(b, name),
              );
              if (ok) setName("");
            }}
          >
            <span>{field ? `New lease in ${field.name}` : "Add"}</span>
            {!field && (
              <select value={leaseField} onChange={(e) => setLeaseField(e.target.value)} aria-label="Add a field or a lease">
                <option value="">a field</option>
                <option value="lease">a lease</option>
              </select>
            )}
            <input
              aria-label={field || leaseField === "lease" ? "Lease name" : "Field name"}
              value={name}
              placeholder={field || leaseField === "lease" ? "e.g. Tatum Unit" : "e.g. Spraberry Trend"}
              onChange={(e) => setName(e.target.value)}
            />
            <button type="submit" disabled={!name.trim()}>
              Add
            </button>
          </form>
        )}

        <section className="kpis">
          <div className="kpi">
            <span className="label">Proved net reserves</span>
            <span className="num">{boe(k("1p_boe"))}</span>
          </div>
          <div className="kpi">
            <span className="label">Proved (1P) PV10</span>
            <span className="num">{usd(k("1p_pv10"))}</span>
          </div>
          <div className="kpi">
            <span className="label">2P PV10</span>
            <span className="num">{usd(k("2p_pv10"))}</span>
          </div>
          <div className="kpi">
            <span className="label">Wells PDP · PDNP · PUD</span>
            <span className="num">
              {count("PDP")} · {count("PDNP")} · {count("PUD")}
            </span>
          </div>
          <div className="kpi">
            <span className="label">Checks to fix</span>
            <span className={`num${toCheck ? " warnnum" : ""}`}>{toCheck}</span>
          </div>
        </section>

        {wells.length > 0 && (
          <section className="panel">
            <h2>Net production by year{sel.k === "project" ? "" : `, this ${kind.toLowerCase()}`}</h2>
            <StackedYears rows={d.annual} />
          </section>
        )}

        <section className="panel">
          <h2>
            Wells {q ? `matching "${filter.trim()}"` : ""} ({shownWells.length})
          </h2>
          {/* Always shown (its controls wait for a tick), so ticking a well never pushes the table down under the pointer. */}
          {shownWells.length > 0 && (
            <div className="bulkbar row">
              <b className={picked.size ? "" : "muted"}>
                {picked.size ? `${picked.size} well${picked.size === 1 ? "" : "s"} ticked` : "No wells ticked"}
              </b>
              <label className="field inline">
                <span>Move to</span>
                <select value={moveTo} disabled={!picked.size} onChange={(e) => setMoveTo(e.target.value)}>
                  <option value="">Pick a field or lease…</option>
                  {targets.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={!moveTo || !picked.size}
                onClick={() => {
                  tryEdit((b) => moveWells(b, [...picked], toTarget(moveTo)));
                  setPicked(new Set());
                  setMoveTo("");
                }}
              >
                Move
              </button>
              <button type="button" disabled={!picked.size} onClick={() => onEditTogether([...picked])} title="Every field of the ticked wells on one panel">
                Edit them together
              </button>
              <button type="button" className="link" disabled={!picked.size} onClick={() => setPicked(new Set())}>
                Clear
              </button>
            </div>
          )}
          {shownWells.length ? (
            <div className="tablewrap">
              <table className="grid">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        aria-label="Tick every well shown"
                        checked={shownWells.length > 0 && shownWells.every((c) => picked.has(c.id))}
                        onChange={(e) => setPicked(e.target.checked ? new Set(shownWells.map((c) => c.id)) : new Set())}
                      />
                    </th>
                    <th>Well</th>
                    <th>Field</th>
                    <th>Lease</th>
                    <th>Category</th>
                    <th className="num">Net BOE</th>
                    <th className="num">PV10</th>
                  </tr>
                </thead>
                <tbody>
                  {shownWells.slice(0, 500).map((c) => (
                    <tr key={c.id} className={picked.has(c.id) ? "on" : ""} draggable onDragStart={(e) => dragWells(e, c.id)}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Tick ${c.name}`}
                          checked={picked.has(c.id)}
                          onChange={() =>
                            setPicked((s) => {
                              const n = new Set(s);
                              if (n.has(c.id)) n.delete(c.id);
                              else n.add(c.id);
                              return n;
                            })
                          }
                        />
                      </td>
                      <td>
                        <button type="button" className="link" onClick={() => onOpenWell(c.id, { ids: shownWells.map((w) => w.id), label: title, sub: here })}>
                          {c.name}
                        </button>
                      </td>
                      <td>{c.field || <span className="muted">none</span>}</td>
                      <td>{c.lease || <span className="muted">none</span>}</td>
                      <td>{c.category}</td>
                      <td className="num">{resourceClass(c.category) === "reserves" ? boe(runs.get(c.id)?.econ?.net.boe ?? 0) : <span className="muted">resource</span>}</td>
                      <td className="num">{usd(pv(c))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {shownWells.length > 500 && <p className="muted small pad">The first 500 by value; filter to find others.</p>}
            </div>
          ) : (
            <p className="muted pad">
              No wells here yet.{" "}
              <button type="button" className="link" onClick={() => onImportInto(lease ? { leaseId: lease.id } : field ? { fieldId: field.id } : null)}>
                Add wells
              </button>
              {sel.k !== "project" ? ", or drag some here from the tree." : "."}
            </p>
          )}
        </section>
      </section>
    </div>
  );
}

/** A behind-pipe zone is a case of its own, listed under its well rather than beside it. */
const isTop = (c: WellCase) => !c.zone;
/** What an interval is called: its formation, or failing that the producing zone or the case's name. */
const intervalName = (z: WellCase, i: number) => z.formation || (i ? z.name : "Producing interval");

/** The producing formation, or behind-pipe zone 1, 2, 3… with its number on the icon. */
function IntervalIcon({ i }: { i: number }) {
  return i ? <TreeIcon kind="behindpipe" n={i} title={`Behind-pipe zone ${i}: opened by a recompletion when the zone above is done`} /> : <TreeIcon kind="formation" />;
}

/** "3 intervals, 2 jobs" for a well's row. */
const childCount = (zones: number, jobs: number) =>
  [zones ? `${zones + 1} intervals` : "", jobs ? `${jobs} job${jobs === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");

/** A job on a well (workover, recompletion, refrac, lift…), listed under its intervals. Opens the well. */
function JobRow({ j, depth, onOpen }: { j: WellProject; depth: number; onOpen: () => void }) {
  const status = PROJECT_STATUS.find(([k]) => k === j.status)?.[1] ?? j.status;
  return (
    <div className={`tn job d${depth}${j.status === "dropped" ? " dropped" : ""}`}>
      <span className="caret" />
      <button type="button" className="tlabel" onClick={onOpen} title={`${kindLabel(j.kind)}: open the well (its Projects tab has the details)`}>
        <TreeIcon kind={jobIconKind(j.kind)} />
        {j.name || kindLabel(j.kind)} <span className="muted">· {j.name && j.name !== kindLabel(j.kind) ? `${kindLabel(j.kind).toLowerCase()}, ` : ""}{status.toLowerCase()}</span>
      </button>
    </div>
  );
}

/** Another project in the tree, read from this browser when opened. Its wells and intervals open that project. */
function OtherProject({
  id,
  name,
  pv,
  look,
  filter,
  onOpen,
  onJump,
}: {
  id: string;
  name: string;
  pv: string;
  look: ProjectLook;
  filter: string;
  onOpen: () => void;
  onJump: (to: { tab: string; sub?: string; open?: string }) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const book = useMemo(() => (isOpen || filter ? readBook(localStorage, id) : null), [isOpen, filter, id]);
  const tree = useMemo(() => (book ? orgTree(book) : []), [book]);
  const match = (c: WellCase) => !filter || [c.name, c.api, c.lease, c.field, c.formation].some((v) => (v ?? "").toLowerCase().includes(filter));
  const hits = book ? book.cases.filter((c) => isTop(c) && match(c)).length : 0;
  if (filter && !hits) return null;
  const shown = isOpen || !!filter;
  const flip = (k: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const well = (c: WellCase, depth: number) => {
    const k = `w/${c.id}`;
    const below = book ? zonesBelow(book, c.id) : [];
    return (
      <Fragment key={c.id}>
        <div className={`tn well d${depth}`}>
          <button type="button" className="caret" aria-expanded={open.has(k)} aria-label={open.has(k) ? "Close intervals" : "Show intervals"} onClick={() => flip(k)}>
            {open.has(k) ? "▾" : "▸"}
          </button>
          <button type="button" className="tlabel" onClick={() => onJump({ tab: "cases", open: c.id })} title={`Open ${c.name} in ${name}`}>
            <TreeIcon kind={wellIconKind(c)} />
            {c.name} <span className="chip">{c.category}</span>
          </button>
        </div>
        {open.has(k) &&
          [c, ...below].map((z, i) => (
            <div key={`i/${z.id}`} className={`tn interval d${depth + 1}`}>
              <span className="caret" />
              <button type="button" className="tlabel" onClick={() => onJump({ tab: "cases", open: z.id })}>
                <IntervalIcon i={i} />
                {intervalName(z, i)} <span className="muted">· {i ? "behind pipe" : "producing"}</span> <span className="chip">{z.category}</span>
              </button>
            </div>
          ))}
        {open.has(k) && (c.projects ?? []).map((j) => <JobRow key={`j/${j.id}`} j={j} depth={depth + 1} onOpen={() => onJump({ tab: "cases", open: c.id })} />)}
      </Fragment>
    );
  };
  return (
    <>
      <div className="tn project d0 other">
        <button type="button" className="caret" aria-expanded={shown} aria-label={shown ? "Close" : "Open"} onClick={() => setIsOpen((v) => !v)}>
          {shown ? "▾" : "▸"}
        </button>
        <button type="button" className="tlabel" onClick={onOpen} title="Open this project">
          <ProjectBadge look={look} size={16} />
          {name}
        </button>
        <span className="tv">{pv}</span>
      </div>
      {shown && book && !tree.length && <p className="muted small pad">No wells in this project yet.</p>}
      {shown &&
        tree.map((f) => {
          const fk = `f/${f.id ?? "none"}`;
          if (filter && !f.wells.some((c) => isTop(c) && match(c))) return null;
          const fOpen = open.has(fk) || !!filter;
          return (
            <Fragment key={fk}>
              <div className={`tn field d1${f.id ? "" : " none"}`}>
                <button type="button" className="caret" aria-expanded={fOpen} onClick={() => flip(fk)} aria-label={fOpen ? "Close" : "Open"}>
                  {fOpen ? "▾" : "▸"}
                </button>
                <button type="button" className="tlabel" onClick={() => onJump({ tab: "assets", sub: `field:${f.id ?? ""}` })}>
                  <TreeIcon kind={f.id ? "field" : "nofield"} />
                  {f.id ? f.name : "Not in a field yet"} <span className="muted">· {f.wells.filter(isTop).length}</span>
                </button>
              </div>
              {fOpen &&
                f.leases.map((l) => {
                  const lk = `l/${f.id ?? "none"}/${l.id ?? "none"}`;
                  const tops = l.wells.filter((c) => isTop(c) && match(c));
                  if (!tops.length) return null;
                  const lOpen = open.has(lk) || !!filter;
                  return (
                    <Fragment key={lk}>
                      <div className="tn lease d2">
                        <button type="button" className="caret" aria-expanded={lOpen} onClick={() => flip(lk)} aria-label={lOpen ? "Close" : "Open"}>
                          {lOpen ? "▾" : "▸"}
                        </button>
                        <button type="button" className="tlabel" onClick={() => (l.id ? onJump({ tab: "assets", sub: `lease:${l.id}` }) : flip(lk))}>
                          <TreeIcon kind="lease" />
                          {l.name} <span className="muted">· {tops.length}</span>
                        </button>
                      </div>
                      {lOpen && tops.map((c) => well(c, 3))}
                    </Fragment>
                  );
                })}
            </Fragment>
          );
        })}
    </>
  );
}
