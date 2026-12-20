import { Fragment, useMemo, useState } from "react";
import { boe, boeUnit, getDisplay, usd } from "../format.ts";
import { Answer, Term } from "../help.tsx";
import { type CaseFigures, GROUP_FIELDS, type GroupField, type GroupRow, groupRows } from "../operators.ts";
import { type Book, type CaseRun, outOfTotals } from "../workbench.ts";
import { resourceClass, type ResourceClass } from "../engine/engine.ts";

const TOTAL_CLASS: Record<ResourceClass, string> = { reserves: "3P", contingent: "3C", prospective: "3U" };
const CLASS_LABEL: Record<ResourceClass, string> = {
  reserves: "Reserves",
  contingent: "Contingent resources",
  prospective: "Prospective resources",
};

export function GroupsScreen({
  book,
  runs,
  onOpen,
}: {
  book: Book;
  runs: Map<string, CaseRun>;
  onOpen: (id: string) => void;
}) {
  const sec = book.settings.mode === "sec";
  const [cls, setCls] = useState<ResourceClass>("reserves");
  const [by, setBy] = useState<(GroupField | "")[]>(["county", "category", ""]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const shownClass = sec ? "reserves" : cls;
  const fields = useMemo(() => by.filter((f): f is GroupField => !!f), [by]);
  const figures = useMemo(() => {
    const m = new Map<string, CaseFigures>();
    for (const [id, r] of runs)
      m.set(id, { netBoe: r.econ?.net.boe ?? 0, pv10: r.econ?.pv["10"] ?? 0, netCf: r.econ?.netCf ?? 0 });
    return m;
  }, [runs]);
  const cases = useMemo(
    () => {
      const out = outOfTotals(book, runs);
      return book.cases.filter((c) => resourceClass(c.category) === shownClass && !out.has(c.id));
    },
    [book, runs, shownClass],
  );
  const rows = useMemo(() => groupRows(cases, figures, fields), [cases, figures, fields]);
  const byId = new Map(book.cases.map((c) => [c.id, c]));
  const total = rows.reduce((a, r) => a + r.pv10, 0);
  const top = rows[0];

  const toggle = (k: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const label = (f: GroupField) => GROUP_FIELDS.find(([k]) => k === f)?.[1] ?? f;

  const line = (r: GroupRow) => {
    const isOpen = open.has(r.key);
    const last = !r.children.length;
    return (
      <Fragment key={r.key}>
        <tr className={`g d${r.depth}`}>
          <td style={{ paddingLeft: `${8 + r.depth * 20}px` }}>
            <button type="button" className="link" aria-expanded={isOpen} onClick={() => toggle(r.key)}>
              <span className="caret" aria-hidden="true">
                {isOpen ? "▾" : "▸"}
              </span>{" "}
              {r.label}
            </button>
          </td>
          <td className="num">{r.cases}</td>
          <td className="num">{boe(r.netBoe)}</td>
          <td className="num">{usd(r.pv10)}</td>
          <td className="num">{total ? `${Math.round((r.pv10 / total) * 100)}%` : "—"}</td>
          <td className="num">{usd(r.netCf)}</td>
        </tr>
        {isOpen && !last && r.children.map(line)}
        {isOpen &&
          last &&
          r.ids.map((id) => {
            const c = byId.get(id);
            const f = figures.get(id);
            if (!c) return null;
            return (
              <tr key={`${r.key}#${id}`} className="well">
                <td style={{ paddingLeft: `${28 + r.depth * 20}px` }}>
                  <button type="button" className="link" onClick={() => onOpen(id)}>
                    {c.name}
                  </button>{" "}
                  <span className="muted small">{c.category}</span>
                </td>
                <td />
                <td className="num">{boe(f?.netBoe ?? 0)}</td>
                <td className="num">{usd(f?.pv10 ?? 0)}</td>
                <td className="num">{total ? `${Math.round(((f?.pv10 ?? 0) / total) * 100)}%` : "—"}</td>
                <td className="num">{usd(f?.netCf ?? 0)}</td>
              </tr>
            );
          })}
      </Fragment>
    );
  };

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Where the value is</p>
          <h1>Totals by any field, down to the well</h1>
        </div>
        {!sec && (
          <fieldset className="seg" aria-label="Resource class">
            {(Object.keys(CLASS_LABEL) as ResourceClass[]).map((k) => (
              <label key={k} className={cls === k ? "on" : ""}>
                <input type="radio" name="cls" checked={cls === k} onChange={() => setCls(k)} />
                {CLASS_LABEL[k]}
              </label>
            ))}
          </fieldset>
        )}
      </section>

      <section className="panel">
        <div className="row">
          {[0, 1, 2].map((i) => (
            <label key={i} className="field inline">
              <span>{i === 0 ? "Group by" : "then by"}</span>
              <select
                value={by[i] ?? ""}
                onChange={(e) => {
                  const next = [...by];
                  next[i] = e.target.value as GroupField | "";
                  setBy(next);
                  setOpen(new Set());
                }}
              >
                {i > 0 && <option value="">(nothing)</option>}
                {GROUP_FIELDS.map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <button type="button" className="link" onClick={() => setOpen(new Set(allKeys(rows)))}>
            Open all
          </button>
          <button type="button" className="link" onClick={() => setOpen(new Set())}>
            Close all
          </button>
        </div>

        {!cases.length ? (
          <p className="muted">No {CLASS_LABEL[shownClass].toLowerCase()} in this book.</p>
        ) : (
          <>
            {top && fields[0] && (
              <Answer>
                {top.label} holds the most value: <b>{usd(top.pv10)}</b> of <Term k="PV10" />, {Math.round((top.pv10 / (total || 1)) * 100)}%
                of the {CLASS_LABEL[shownClass].toLowerCase()}, across {top.cases} case{top.cases === 1 ? "" : "s"}.
              </Answer>
            )}
            <table className="grid groups">
              <thead>
                <tr>
                  <th>{fields.map(label).join(" › ")}</th>
                  <th>Cases</th>
                  <th>
                    Net <Term k={boeUnit(getDisplay())} />
                  </th>
                  <th>
                    <Term k="PV10" />
                  </th>
                  <th>Share</th>
                  <th>
                    <Term k="Net cash flow" />
                  </th>
                </tr>
              </thead>
              <tbody>{rows.map(line)}</tbody>
              <tfoot>
                <tr>
                  <td>Total ({TOTAL_CLASS[shownClass]})</td>
                  <td className="num">{cases.length}</td>
                  <td className="num">{boe(rows.reduce((a, r) => a + r.netBoe, 0))}</td>
                  <td className="num">{usd(total)}</td>
                  <td className="num">100%</td>
                  <td className="num">{usd(rows.reduce((a, r) => a + r.netCf, 0))}</td>
                </tr>
              </tfoot>
            </table>
            <p className="muted small">
              Unrisked, each case at its own category. Reserves, contingent and prospective resources are never added
              together.
            </p>
          </>
        )}
      </section>
    </>
  );
}

const allKeys = (rows: GroupRow[]): string[] => rows.flatMap((r) => [r.key, ...allKeys(r.children)]);
