// The first page: every project at once. What the whole portfolio is worth, each project's settings side by side,
// the biggest fields across all of them, and the settings that differ, which can be copied from one project to
// others in one go. Click a project (or a field) to go into it.
import { LIVE } from "../live/api.ts";
import { useEffect, useMemo, useState } from "react";
import { checkBook } from "../checks.ts";
import { boe, usd } from "../format.ts";
import { biggestFields, copySettings, saveSummary, settingsAcross, SHARED, summarize, totals } from "../portfolio.ts";
import { projectLook } from "../projecticons.ts";
import { createProject, deleteProject, type ProjectIndex, readBook, renameProject, setProjectLook } from "../projects.ts";
import { evaluate, withDefaults } from "../workbench.ts";
import { BadgeButton, ProjectBadge } from "./ProjectIcon.tsx";
import { NeedsPassword, packProject, readTransferMeta, uniqueName, unpackProject } from "../transfer.ts";
import { download, mayExport } from "../exportgate.ts";
import { notCarried, projectCsvZip, projectXlsx, templateXlsx } from "../exchange.ts";
import { groupedProblems, readProjectWorkbook, readWorkbookFiles } from "../exchangeread.ts";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const fileSafe = (name: string) => name.replace(/[^\w-]+/g, "-");

export function PortfolioScreen({
  projects,
  setProjects,
  onOpen,
  onNew,
  who,
}: {
  projects: ProjectIndex;
  setProjects: (ix: ProjectIndex) => void;
  /** Go into a project; `focus` ("field:<id>") opens that field in it. */
  onOpen: (id: string, focus?: string) => void;
  onNew: () => void;
  who: string;
}) {
  const kv = localStorage;
  // A project not opened since summaries began is run once here, one at a time, so the totals are whole.
  useEffect(() => {
    const todo = projects.list.find((p) => !p.summary);
    if (!todo) return;
    const t = setTimeout(() => {
      const raw = readBook(kv, todo.id);
      const b = withDefaults(raw ?? { cases: [], settings: undefined as never });
      const ev = evaluate(b);
      const issues = checkBook(b, ev.runs).filter((i) => i.severity !== "info").length;
      setProjects(saveSummary(kv, todo.id, summarize(b, ev.runs, ev.dashboard, issues)));
    }, 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects]);

  const t = totals(projects);
  const fields = biggestFields(projects);
  const books = useMemo(
    () => projects.list.map((p) => ({ id: p.id, name: p.name, book: withDefaults(readBook(kv, p.id) ?? { cases: [], settings: undefined as never }) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projects],
  );
  const across = useMemo(() => settingsAcross(books), [books]);
  const rows = [...projects.list].sort((a, b) => (b.summary?.pv1p ?? -1) - (a.summary?.pv1p ?? -1) || b.updated.localeCompare(a.updated));
  const [q, setQ] = useState("");
  const shown = rows.filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  /** What a project workbook import found: the problems that stopped it, or the notes on what it brought in. */
  const [report, setReport] = useState<{ title: string; lines: string[]; more: number } | null>(null);
  const showLines = (title: string, lines: string[]) => setReport({ title, lines: lines.slice(0, 40), more: Math.max(0, lines.length - 40) });
  const maxField = Math.max(1, ...fields.map((f) => f.pv1p));

  return (
    <>
      <section className="head">
        <div>
          <h1>Portfolio</h1>
          <p className="lede">Every project you have, what it is worth, and what still needs doing. Click a project or a field to go into it.</p>
        </div>
        <div className="row">
          {projects.list.length > 6 && (
            <input className="search" placeholder="Find a project" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a project" />
          )}
          <label className="button" title="Read in a project transferred out of AIsopach (a .aisproj file). It never overwrites a project here.">
            Transfer in
            <input
              type="file"
              accept=".aisproj,.zip,application/zip"
              className="sr"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try {
                  const bytes = new Uint8Array(await f.arrayBuffer());
                  const meta = await readTransferMeta(bytes);
                  const pw = meta.locked ? (prompt(`"${meta.name}" is locked. Its password:`) ?? "") : "";
                  if (meta.locked && !pw) return;
                  const { name, book: b } = await unpackProject(bytes, pw);
                  const fresh = uniqueName(
                    projects.list.map((x) => x.name),
                    name,
                  );
                  const ix = createProject(kv, fresh, withDefaults(b));
                  setProjects(ix);
                  setDone(`Transferred in "${fresh}" with ${b.cases.length} wells${fresh !== name ? ` (a project named "${name}" was already here, so this one is "${fresh}")` : ""}.`);
                } catch (err) {
                  setDone(err instanceof NeedsPassword ? err.message : `Could not read the file: ${err instanceof Error ? err.message : String(err)}`);
                }
              }}
            />
          </label>
          <label
            className="button"
            title="Bring in a whole project from an AIsopach project workbook: an Excel file, CSV files picked together, or a .zip of CSV files. Fill it from another program's reports and exports. It becomes a new project; nothing is brought in if the file has errors."
          >
            From a project workbook
            <input
              type="file"
              multiple
              accept=".xlsx,.csv,.tsv,.txt,.zip,application/zip"
              className="sr"
              onChange={async (e) => {
                const list = [...(e.target.files ?? [])];
                e.target.value = "";
                if (!list.length) return;
                setDone(null);
                try {
                  const files = await Promise.all(list.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
                  const r = readProjectWorkbook(await readWorkbookFiles(files), list.length === 1 ? list[0]!.name : "project workbook");
                  if (!r.book) {
                    showLines(`Nothing was brought in: ${r.errors.length} problem${r.errors.length === 1 ? "" : "s"} to fix in the workbook first.`, [...groupedProblems(r.errors), ...groupedProblems(r.warnings).map((w) => `Warning: ${w}`)]);
                    return;
                  }
                  const fresh = uniqueName(
                    projects.list.map((x) => x.name),
                    r.name,
                  );
                  const ix = createProject(kv, fresh, r.book);
                  setProjects(ix);
                  const ev = evaluate(r.book);
                  const failed = [...ev.runs.values()].filter((x) => x.error).length;
                  const c = r.counts;
                  const n = (k: number | undefined, one: string, many: string) => (k ? `${k} ${k === 1 ? one : many}` : "");
                  const parts = [n(c.wells ?? 0, "well", "wells") || "no wells", n(c.productionMonths, "month of production", "months of production"), n(c.segments, "forecast segment", "forecast segments"), n(c.investments, "investment", "investments"), n(c.versions, "version", "versions"), n(c.wellProjects, "well project", "well projects")].filter(Boolean);
                  showLines(
                    `Brought in "${fresh}": ${parts.join(", ")}.${failed ? ` ${failed} case${failed === 1 ? "" : "s"} did not run; open the project to see why.` : ""}`,
                    [...r.notes, ...groupedProblems(r.warnings).map((w) => `Warning: ${w}`)],
                  );
                } catch (err) {
                  showLines("Nothing was brought in.", [err instanceof Error ? err.message : String(err)]);
                }
              }}
            />
          </label>
          <button
            type="button"
            title="The project workbook with every sheet, an example row on each and a list of every column, to fill in"
            onClick={() => download("AIsopach project workbook.xlsx", templateXlsx(), XLSX_MIME)}
          >
            Blank workbook
          </button>
          <button type="button" className="primary" onClick={onNew}>
            + New project
          </button>
        </div>
      </section>
      {report && (
        <section className="notes panel" role="status">
          <p>
            <strong>{report.title}</strong>{" "}
            <button type="button" className="link" onClick={() => setReport(null)}>
              Dismiss
            </button>
          </p>
          {report.lines.length > 0 && (
            <ul>
              {report.lines.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
              {report.more > 0 && <li>…and {report.more} more.</li>}
            </ul>
          )}
        </section>
      )}
      {done && (
        <p className="notes panel" role="status">
          {done}{" "}
          <button type="button" className="link" onClick={() => setDone(null)}>
            Dismiss
          </button>
        </p>
      )}

      <section className="kpis">
        <div className="kpi">
          <span className="label">Projects</span>
          <span className="num">{t.projects}</span>
        </div>
        <div className="kpi">
          <span className="label">Fields · leases · wells</span>
          <span className="num">
            {t.fields} · {t.leases} · {t.wells}
          </span>
        </div>
        <div className="kpi">
          <span className="label">Proved (1P) PV10, all projects</span>
          <span className="num">{usd(t.pv1p)}</span>
        </div>
        <div className="kpi">
          <span className="label">2P PV10, all projects</span>
          <span className="num">{usd(t.pv2p)}</span>
        </div>
        <div className="kpi">
          <span className="label">Proved net reserves</span>
          <span className="num">{boe(t.boe1p)}</span>
        </div>
        <div className="kpi">
          <span className="label">Projects with checks to fix</span>
          <span className={`num${t.attention ? " warnnum" : ""}`}>{t.attention}</span>
        </div>
      </section>
      <p className="muted small">
        Totals are in US dollars and BOE, as the engine runs; each project shows its own currency and units inside it.
        {t.standards.length > 1 ? ` These projects report under ${t.standards.join(", ")}: their proved totals are added here as a guide, not as one disclosure.` : ""}
        {t.unknown ? ` Working out ${t.unknown} project${t.unknown === 1 ? "" : "s"} not opened yet…` : ""}
      </p>

      <section className="panel">
        <h2>Projects</h2>
        <div className="tablewrap">
          <table className="grid portfolio">
            <thead>
              <tr>
                <th>Project</th>
                <th>Standard</th>
                <th>Currency and units</th>
                <th>Effective</th>
                <th>Prices</th>
                <th className="num">Fields</th>
                <th className="num">Wells</th>
                <th className="num">1P PV10</th>
                <th className="num">2P PV10</th>
                <th>Share of 1P</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const s = p.summary;
                const b = books.find((x) => x.id === p.id)?.book;
                const share = s && t.pv1p > 0 ? s.pv1p / t.pv1p : 0;
                return (
                  <tr key={p.id} className={p.id === projects.active ? "on" : ""}>
                    <td className="projcell">
                      <BadgeButton look={projectLook(p)} name={p.name} onChange={(l) => setProjects(setProjectLook(kv, p.id, l))} />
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
                      ) : (
                        <button type="button" className="link strong" onClick={() => onOpen(p.id)}>
                          {p.name}
                        </button>
                      )}
                    </td>
                    <td>
                      <span className="chip blue">{p.standard ?? "SPE-PRMS"}</span>
                    </td>
                    <td>
                      {p.currency ?? "USD"} · {p.units === "Metric" ? "metric" : "bbl, mcf"}
                    </td>
                    <td>{b?.settings.asOf ?? ""}</td>
                    <td>{s?.deck ?? ""}</td>
                    <td className="num">{s?.fields ?? "…"}</td>
                    <td className="num">{s?.wells ?? p.wells}</td>
                    <td className="num">{s ? usd(s.pv1p) : "…"}</td>
                    <td className="num">{s ? usd(s.pv2p) : "…"}</td>
                    <td>
                      <span className="sharebar" style={{ width: `${Math.round(share * 120)}px` }} /> {s && t.pv1p > 0 ? `${Math.round(share * 100)}%` : ""}
                    </td>
                    <td>
                      {!s ? (
                        <span className="chip">Working it out</span>
                      ) : !s.wells ? (
                        <span className="chip">No wells yet</span>
                      ) : s.toFix ? (
                        <span className="chip amber">{s.toFix} to check</span>
                      ) : (
                        <span className="chip green">No checks to fix</span>
                      )}
                    </td>
                    <td className="rowacts">
                      {deleting === p.id ? (
                        <span className="row">
                          Delete {p.name} and its {s?.wells ?? p.wells} wells?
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
                        </span>
                      ) : (
                        <>
                          <button type="button" className="link" onClick={() => setRenaming({ id: p.id, name: p.name })}>
                            Rename
                          </button>
                          <button
                            type="button"
                            className="link"
                            title="A copy of the whole project: fields, leases, wells, prices, settings and reports"
                            onClick={() => {
                              const bk = readBook(kv, p.id);
                              const ix = createProject(kv, `${p.name} copy`, bk ?? undefined, projectLook(p));
                              onOpen(ix.active);
                            }}
                          >
                            Copy
                          </button>
                          <button
                            type="button"
                            className="link"
                            title="The whole project as one file to move to another computer or send to someone; you can lock it with a password"
                            onClick={async () => {
                              const bk = readBook(kv, p.id);
                              if (!bk) return;
                              if (!mayExport()) return;
                              const pw = prompt(`Transfer out "${p.name}". A password to lock the file (leave blank for none):`);
                              if (pw === null) return;
                              const bytes = await packProject(p.name, bk, pw);
                              download(`${p.name.replace(/[^\w-]+/g, "-")}.aisproj`, bytes, "application/zip");
                              setDone(`"${p.name}" transferred out${pw ? ", locked with your password" : ""}.`);
                            }}
                          >
                            Transfer out
                          </button>
                          {(["xlsx", "csv"] as const).map((kind) => (
                            <button
                              key={kind}
                              type="button"
                              className="link"
                              title={
                                kind === "xlsx"
                                  ? "The project as an AIsopach project workbook (Excel): every well, its production, forecast, interests, costs, prices and taxes, in the documented layout"
                                  : "The same project workbook as CSV files, one per sheet, in a .zip"
                              }
                              onClick={() => {
                                const bk = readBook(kv, p.id);
                                if (!bk) return;
                                if (!mayExport()) return;
                                const b = withDefaults(bk);
                                if (kind === "csv") download(`${fileSafe(p.name)} workbook.zip`, projectCsvZip(b, p.name), "application/zip");
                                else download(`${fileSafe(p.name)} workbook.xlsx`, projectXlsx(b, p.name), XLSX_MIME);
                                const left = notCarried(b);
                                setDone(`"${p.name}" written to a project workbook.${left.length ? ` Not in the workbook: ${left.join("; ")}.` : ""}`);
                              }}
                            >
                              {kind === "xlsx" ? "Workbook out" : "as CSV"}
                            </button>
                          ))}
                          {projects.list.length > 1 && (
                            <button type="button" className="link" onClick={() => setDeleting(p.id)}>
                              Delete
                            </button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="two">
        <section className="panel">
          <h2>Biggest fields across all projects (proved PV10)</h2>
          {fields.length ? (
            <table className="grid">
              <tbody>
                {fields.map((f) => (
                  <tr key={`${f.projectId}/${f.id}`}>
                    <td>
                      <button type="button" className="link" onClick={() => onOpen(f.projectId, `field:${f.id}`)}>
                        {f.name}
                      </button>{" "}
                      <span className="chip withbadge">
                        <ProjectBadge look={projectLook(projects.list.find((x) => x.id === f.projectId) ?? { id: f.projectId })} size={16} />
                        {f.project}
                      </span>
                    </td>
                    <td style={{ width: "40%" }}>
                      <span className="sharebar" style={{ width: `${Math.max(2, (f.pv1p / maxField) * 100)}%` }} />
                    </td>
                    <td className="num">{f.wells} wells</td>
                    <td className="num">{usd(f.pv1p)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted pad">No fields yet. Fields come from the names in your files, or add them when you build a project.</p>
          )}
        </section>

        {projects.list.length > 1 && (
          <section className="panel">
            <h2>Settings across projects</h2>
            {done && (
              <p className="ok pad" role="status">
                {done}
              </p>
            )}
            <table className="grid">
              <thead>
                <tr>
                  <th>Setting</th>
                  <th>Projects</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {across.map((r) => (
                  <tr key={r.key}>
                    <td>{r.label}</td>
                    <td>{r.kinds === 1 ? "The same in all" : `${r.kinds} different`}</td>
                    <td>
                      <button type="button" className="link" onClick={() => setCopying(copying === r.key ? null : r.key)}>
                        {copying === r.key ? "Close" : "Copy one to others…"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {copying && (
              <CopyPanel
                key={copying}
                group={copying}
                books={books}
                values={across.find((r) => r.key === copying)!.values}
                onCopy={(from, to) => {
                  const n = copySettings(kv, from, to, copying, who);
                  const label = SHARED.find((g) => g.key === copying)?.label.toLowerCase();
                  const src = books.find((b) => b.id === from)?.name;
                  setDone(`Copied ${label} from ${src} to ${n} project${n === 1 ? "" : "s"}. Each change is in that project's History.`);
                  setCopying(null);
                  // Values changed, so each project's summary is worked out again.
                  let ix = projects;
                  for (const id of to) {
                    const b = readBook(kv, id);
                    if (!b) continue;
                    const wb = withDefaults(b);
                    const ev = evaluate(wb);
                    ix = saveSummary(kv, id, summarize(wb, ev.runs, ev.dashboard, checkBook(wb, ev.runs).filter((i) => i.severity !== "info").length));
                  }
                  setProjects(ix);
                }}
              />
            )}
          </section>
        )}
      </div>
      <p className="muted small">
        {LIVE
          ? "Every project is saved to your account on the server as you work, so it opens on any computer you sign in on."
          : "Projects are kept in this browser. Download a backup from a project's Reports to move it to another computer."}
      </p>
    </>
  );
}

function CopyPanel({
  group,
  books,
  values,
  onCopy,
}: {
  group: string;
  books: { id: string; name: string }[];
  values: Map<string, string>;
  onCopy: (from: string, to: string[]) => void;
}) {
  const [from, setFrom] = useState(books[0]!.id);
  const [to, setTo] = useState<Set<string>>(() => new Set(books.filter((b) => b.id !== books[0]!.id).map((b) => b.id)));
  const label = SHARED.find((g) => g.key === group)?.label ?? group;
  return (
    <div className="pad copypanel">
      <label className="field">
        <span>Copy {label.toLowerCase()} from</span>
        <select
          value={from}
          onChange={(e) => {
            setFrom(e.target.value);
            setTo(new Set(books.filter((b) => b.id !== e.target.value).map((b) => b.id)));
          }}
        >
          {books.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}: {values.get(b.id)}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="ticks">
        <legend>To</legend>
        {books
          .filter((b) => b.id !== from)
          .map((b) => (
            <label key={b.id}>
              <input
                type="checkbox"
                checked={to.has(b.id)}
                onChange={() =>
                  setTo((s) => {
                    const n = new Set(s);
                    if (n.has(b.id)) n.delete(b.id);
                    else n.add(b.id);
                    return n;
                  })
                }
              />{" "}
              {b.name} <span className="muted">(now {values.get(b.id)})</span>
            </label>
          ))}
      </fieldset>
      <button type="button" className="primary" disabled={!to.size} onClick={() => onCopy(from, [...to])}>
        Copy to {to.size} project{to.size === 1 ? "" : "s"}
      </button>
    </div>
  );
}
