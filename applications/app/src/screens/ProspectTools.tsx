// PHDWin's Prospect Case Creator and Project Manager (Capital plan), incremental child cases and the Risk Tree
// (a case's Interest tab). The logic is in prospects.ts.
import { useState } from "react";
import { RESOURCE_CATEGORIES, RESOURCE_CATEGORY_LABEL } from "../engine/engine.ts";
import { addDays, createProspects, type LinkKind, LINK_KINDS, moveProject, putNode, type RiskNode, newRiskTree, riskOf, setOffset } from "../prospects.ts";
import { undrilled } from "../schedule.ts";
import { type Book, newId, type WellCase } from "../workbench.ts";

type SetBook = (f: (b: Book) => Book) => void;
const pctTxt = (p: number) => `${+(p * 100).toFixed(1)}%`;

/** Copy an undrilled template case N times at a spacing in days, tied to a development project. */
export function ProspectCreator({ book, setBook, onOpen }: { book: Book; setBook: SetBook; onOpen: (id: string) => void }) {
  const templates = book.cases.filter((c) => undrilled(c) && !c.unit);
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({
    templateId: templates[0]?.id ?? "",
    count: 4,
    projectId: "",
    projectName: "",
    start: today,
    firstOffsetDays: 0,
    spacingDays: 30,
    namePattern: "{template} {n}",
    category: "" as string,
  });
  const [msg, setMsg] = useState<string | null>(null);
  const projects = book.devProjects ?? [];
  const last = (f.firstOffsetDays || 0) + (Math.max(1, f.count) - 1) * f.spacingDays;
  return (
    <section className="panel">
      <h2>Prospect case creator</h2>
      <p className="muted small">
        Copies an undrilled case (a type-curve location) as many times as you ask, each starting some days after the one before. The cases
        belong to a development project: move the project's start below and they all move with it, capital included.
      </p>
      {!templates.length ? (
        <p className="muted">Add an undrilled case (no production yet) to use as the template.</p>
      ) : (
        <>
          <div className="row">
            <label className="field inline">
              <span>Template case</span>
              <select value={f.templateId} onChange={(e) => setF({ ...f, templateId: e.target.value })}>
                {templates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field inline">
              <span>How many</span>
              <input type="number" min={1} max={500} value={f.count} onChange={(e) => setF({ ...f, count: Math.max(1, Math.min(500, Number(e.target.value) || 1)) })} />
            </label>
            <label className="field inline">
              <span>Days between cases</span>
              <input type="number" min={0} value={f.spacingDays} onChange={(e) => setF({ ...f, spacingDays: Math.max(0, Number(e.target.value) || 0) })} />
            </label>
            <label className="field inline">
              <span>Names</span>
              <input value={f.namePattern} onChange={(e) => setF({ ...f, namePattern: e.target.value })} title="{template} is the template's name, {n} the number" />
            </label>
            <label className="field inline">
              <span>Category</span>
              <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
                <option value="">The template's</option>
                {RESOURCE_CATEGORIES.map((k) => (
                  <option key={k} value={k}>
                    {RESOURCE_CATEGORY_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            <label className="field inline">
              <span>Development project</span>
              <select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>
                <option value="">A new project…</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} (starts {p.start})
                  </option>
                ))}
              </select>
            </label>
            {!f.projectId && (
              <>
                <label className="field inline">
                  <span>Project name</span>
                  <input value={f.projectName} placeholder="e.g. Pad A program" onChange={(e) => setF({ ...f, projectName: e.target.value })} />
                </label>
                <label className="field inline">
                  <span>Project start</span>
                  <input type="date" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value || today })} />
                </label>
              </>
            )}
            <label className="field inline">
              <span>First case, days after the start</span>
              <input type="number" min={0} value={f.firstOffsetDays} onChange={(e) => setF({ ...f, firstOffsetDays: Math.max(0, Number(e.target.value) || 0) })} />
            </label>
            <button
              type="button"
              className="primary"
              disabled={!f.templateId}
              onClick={() => {
                setBook((b) => {
                  const r = createProspects(b, {
                    templateId: f.templateId,
                    count: f.count,
                    projectId: f.projectId || null,
                    projectName: f.projectName,
                    start: f.start,
                    firstOffsetDays: f.firstOffsetDays,
                    spacingDays: f.spacingDays,
                    namePattern: f.namePattern,
                    ...(f.category ? { category: f.category as WellCase["category"] } : {}),
                  });
                  return r.book;
                });
                setMsg(`Made ${f.count} case${f.count === 1 ? "" : "s"} from the template. They are in the case list and under the project below.`);
              }}
            >
              Make the cases
            </button>
          </div>
          <p className="muted small">
            The last case starts {last} days after the project start
            {!f.projectId && f.start ? ` (${addDays(f.start, last)})` : ""}.
          </p>
          {msg && <p className="small">{msg}</p>}
        </>
      )}
      {projects.length > 0 && <DevProjects book={book} setBook={setBook} onOpen={onOpen} />}
    </section>
  );
}

/** PHDWin's Project Manager: each project's start, and each case's days from it. */
function DevProjects({ book, setBook, onOpen }: { book: Book; setBook: SetBook; onOpen: (id: string) => void }) {
  const projects = book.devProjects ?? [];
  return (
    <details open>
      <summary>Development projects ({projects.length})</summary>
      {projects.map((p) => {
        const cases = book.cases.filter((c) => c.prospect?.projectId === p.id).sort((a, b) => a.prospect!.offsetDays - b.prospect!.offsetDays);
        return (
          <div key={p.id} className="notes">
            <div className="row">
              <input
                aria-label="Project name"
                value={p.name}
                onChange={(e) => setBook((b) => ({ ...b, devProjects: (b.devProjects ?? []).map((x) => (x.id === p.id ? { ...x, name: e.target.value } : x)) }))}
              />
              <label className="field inline">
                <span>Starts</span>
                <input type="date" value={p.start} onChange={(e) => e.target.value && setBook((b) => moveProject(b, p.id, e.target.value))} />
              </label>
              <span className="muted small">{cases.length} cases</span>
              <button
                type="button"
                className="mini"
                onClick={() =>
                  setBook((b) => ({
                    ...b,
                    devProjects: (b.devProjects ?? []).filter((x) => x.id !== p.id),
                    cases: b.cases.map((c) => (c.prospect?.projectId === p.id ? { ...c, prospect: null } : c)),
                  }))
                }
                title="The cases stay; they are no longer tied to the project"
              >
                Remove project
              </button>
            </div>
            <table className="tests">
              <thead>
                <tr>
                  <th>Case</th>
                  <th>Days after start</th>
                  <th>Starts</th>
                </tr>
              </thead>
              <tbody>
                {cases.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <button type="button" className="link" onClick={() => onOpen(c.id)}>
                        {c.name}
                      </button>
                    </td>
                    <td>
                      <input
                        type="number"
                        style={{ width: "6rem" }}
                        value={c.prospect!.offsetDays}
                        onChange={(e) => setBook((b) => setOffset(b, c.id, Math.max(0, Number(e.target.value) || 0)))}
                      />
                    </td>
                    <td>{c.startMonth ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </details>
  );
}

/** A case's parent link (incremental child cases) and the button to make one. */
export function ChildPanel({
  book,
  c,
  set,
  addChild,
  openWell,
}: {
  book: Book;
  c: WellCase;
  set: (p: Partial<WellCase>) => void;
  addChild?: (linked: LinkKind[]) => void;
  openWell?: (id: string) => void;
}) {
  const [pick, setPick] = useState<LinkKind[]>(["ownership", "prices", "info"]);
  const parent = c.parent ? book.cases.find((x) => x.id === c.parent!.id) : null;
  const kids = book.cases.filter((x) => x.parent?.id === c.id);
  return (
    <section className="panel">
      <h2>Incremental cases</h2>
      {c.parent && (
        <>
          <p>
            Incremental case of{" "}
            {parent ? (
              <button type="button" className="link" onClick={() => openWell?.(parent.id)}>
                {parent.name}
              </button>
            ) : (
              <i>a case no longer in the project</i>
            )}
            . Ticked data is kept the same as the parent's; change it there.
          </p>
          <ul className="checks">
            {LINK_KINDS.map(([k, label]) => (
              <li key={k}>
                <label>
                  <input
                    type="checkbox"
                    checked={c.parent!.linked.includes(k)}
                    onChange={(e) => set({ parent: { ...c.parent!, linked: e.target.checked ? [...c.parent!.linked, k] : c.parent!.linked.filter((x) => x !== k) } })}
                  />
                  {label}
                </label>
              </li>
            ))}
          </ul>
          <button type="button" className="mini" onClick={() => set({ parent: null })}>
            Unlink from the parent
          </button>
        </>
      )}
      {kids.length > 0 && (
        <p className="small">
          Incremental cases of this one:{" "}
          {kids.map((k, i) => (
            <span key={k.id}>
              {i > 0 && ", "}
              <button type="button" className="link" onClick={() => openWell?.(k.id)}>
                {k.name}
              </button>
            </span>
          ))}
        </p>
      )}
      {addChild && !c.parent && (
        <details>
          <summary>Make an incremental case of this one</summary>
          <p className="muted small">The new case is Probable, has no production of its own, and keeps the data ticked linked to this case.</p>
          <ul className="checks">
            {LINK_KINDS.map(([k, label]) => (
              <li key={k}>
                <label>
                  <input type="checkbox" checked={pick.includes(k)} onChange={(e) => setPick(e.target.checked ? [...pick, k] : pick.filter((x) => x !== k))} />
                  {label}
                </label>
              </li>
            ))}
          </ul>
          <button type="button" className="primary" onClick={() => addChild(pick)}>
            Make the incremental case
          </button>
        </details>
      )}
    </section>
  );
}

/** PHDWin's Risk Tree: nested chance factors; the result can set the case's chance of discovery or development. */
export function RiskTreePanel({ c, set }: { c: WellCase; set: (p: Partial<WellCase>) => void }) {
  const tree = c.riskTree ?? null;
  const put = (id: string, next: RiskNode | null) => tree && set({ riskTree: putNode(tree, id, next) });
  return (
    <section className="panel">
      <h2>Risk tree</h2>
      {!tree ? (
        <button type="button" onClick={() => set({ riskTree: newRiskTree() })}>
          Start a risk tree (source, reservoir, trap, seal)
        </button>
      ) : (
        <>
          <RiskRow n={tree} put={put} root />
          <div className="row">
            <b>Chance: {pctTxt(riskOf(tree))}</b>
            <button type="button" className="mini" onClick={() => set({ meta: { ...c.meta, chanceOfDiscovery: riskOf(tree) } })}>
              Use as the chance of discovery
            </button>
            <button type="button" className="mini" onClick={() => set({ meta: { ...c.meta, chanceOfDevelopment: riskOf(tree) } })}>
              Use as the chance of development
            </button>
            <button type="button" className="mini" onClick={() => set({ riskTree: null })}>
              Remove the tree
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function RiskRow({ n, put, root }: { n: RiskNode; put: (id: string, next: RiskNode | null) => void; root?: boolean }) {
  const kids = n.children ?? [];
  return (
    <div className="risknode" style={{ marginLeft: root ? 0 : "1.25rem" }}>
      <div className="row">
        <input aria-label="Factor" value={n.name} onChange={(e) => put(n.id, { ...n, name: e.target.value })} />
        {kids.length ? (
          <select aria-label="Combine" value={n.combine ?? "all"} onChange={(e) => put(n.id, { ...n, combine: e.target.value as "all" | "any" })}>
            <option value="all">All of these</option>
            <option value="any">Any one of these</option>
          </select>
        ) : (
          <label className="field inline">
            <span>Chance, %</span>
            <input
              type="number"
              min={0}
              max={100}
              style={{ width: "5rem" }}
              value={n.p == null ? "" : +(n.p * 100).toFixed(4)}
              onChange={(e) => put(n.id, { ...n, p: e.target.value === "" ? null : Math.min(1, Math.max(0, Number(e.target.value) / 100)) })}
            />
          </label>
        )}
        <span className="muted small">{pctTxt(riskOf(n))}</span>
        <button type="button" className="mini" onClick={() => put(n.id, { ...n, p: null, children: [...kids, { id: newId(), name: "Factor", p: 0.8 }] })}>
          Add under
        </button>
        {!root && (
          <button type="button" className="mini" onClick={() => put(n.id, null)} aria-label={`Remove ${n.name}`}>
            ×
          </button>
        )}
      </div>
      {kids.map((k) => (
        <RiskRow key={k.id} n={k} put={put} />
      ))}
    </div>
  );
}
