// Versions of well inputs (PHDWin qualifiers): which versions exist, how many wells have each section in them,
// and which version each section of the project runs on, with a fallback order.
import { useState } from "react";
import {
  coverage,
  deleteVersion,
  type QualifierUse,
  renameVersion,
  SECTION_LABEL,
  type Section,
  SECTIONS,
  snapshotVersion,
  useLabel,
} from "../qualifiers.ts";
import type { Book } from "../workbench.ts";

export function VersionsScreen({ book, setBook }: { book: Book; setBook: (f: (b: Book) => Book) => void }) {
  const q = book.settings.qualifiers ?? null;
  const names = [...new Set([...(q?.names ?? []), ...book.cases.flatMap((c) => Object.keys(c.versions ?? {}))])];
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);
  const setUse = (next: QualifierUse | null) => setBook((b) => ({ ...b, settings: { ...b.settings, qualifiers: next } }));
  const useOf = (s: Section) => (q?.use[s] ?? []).filter((n) => names.includes(n));
  const setOrder = (s: Section, order: string[]) =>
    setUse({ names, use: { ...(q?.use ?? {}), [s]: order.filter(Boolean) } });
  const everythingOn = (n: string | null) =>
    setUse({ names, use: n ? Object.fromEntries(SECTIONS.map((s) => [s, [n]])) : {} });
  const name = newName.trim();
  const taken = names.includes(name);
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Versions</p>
          <h1>Versions of your inputs</h1>
          <p className="muted">
            Keep more than one set of inputs on a well, such as last year's forecast, an upside, or the bank's costs, and choose which one the
            project runs. A version holds only the sections you changed in it; everything else falls back. PHDWin calls these qualifiers.
          </p>
        </div>
      </section>

      <section className="panel">
        <h2>The project runs on</h2>
        <p className="muted small">{useLabel(q)}</p>
        {names.length === 0 ? (
          <p className="muted">No versions yet. Make one below, or open a well and add one from its Editing bar.</p>
        ) : (
          <>
            <div className="row">
              <button type="button" onClick={() => everythingOn(null)}>
                Everything on the base inputs
              </button>
              {names.map((n) => (
                <button key={n} type="button" onClick={() => everythingOn(n)}>
                  Everything on {n}
                </button>
              ))}
            </div>
            <table className="grid">
              <thead>
                <tr>
                  <th>Section</th>
                  <th>First choice</th>
                  <th>Else</th>
                  <th>Else</th>
                </tr>
              </thead>
              <tbody>
                {SECTIONS.map((s) => {
                  const order = useOf(s);
                  return (
                    <tr key={s}>
                      <td>{SECTION_LABEL[s]}</td>
                      {[0, 1].map((k) => (
                        <td key={k}>
                          <select
                            aria-label={`${SECTION_LABEL[s]} choice ${k + 1}`}
                            value={order[k] ?? ""}
                            disabled={k > 0 && !order[0]}
                            onChange={(e) => {
                              const next = [...order];
                              next[k] = e.target.value;
                              setOrder(s, k === 0 && !e.target.value ? [] : next);
                            }}
                          >
                            <option value="">Base inputs</option>
                            {names
                              .filter((n) => !order.slice(0, k).includes(n))
                              .map((n) => (
                                <option key={n} value={n}>
                                  {n}
                                </option>
                              ))}
                          </select>
                        </td>
                      ))}
                      <td className="muted">Base inputs</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section className="panel">
        <h2>Versions</h2>
        {names.length > 0 && (
          <table className="grid">
            <thead>
              <tr>
                <th>Version</th>
                {SECTIONS.map((s) => (
                  <th key={s} className="num">
                    Wells with own {SECTION_LABEL[s].toLowerCase()}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {names.map((n) => {
                const cov = coverage(book.cases, n);
                return (
                  <tr key={n}>
                    <td>
                      {renaming?.from === n ? (
                        <form
                          className="inline-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            const to = renaming.to.trim();
                            if (!to || names.includes(to)) return;
                            setBook((b) => ({
                              ...b,
                              cases: b.cases.map((c) => ({ ...c, ...(renameVersion(c, n, to) ?? {}) })),
                              settings: {
                                ...b.settings,
                                qualifiers: {
                                  names: names.map((x) => (x === n ? to : x)),
                                  use: Object.fromEntries(
                                    Object.entries(b.settings.qualifiers?.use ?? {}).map(([s, list]) => [s, (list ?? []).map((x) => (x === n ? to : x))]),
                                  ),
                                },
                              },
                            }));
                            setRenaming(null);
                          }}
                        >
                          <input aria-label="New name" value={renaming.to} onChange={(e) => setRenaming({ from: n, to: e.target.value })} />
                          <button type="submit">Rename</button>
                          <button type="button" className="link" onClick={() => setRenaming(null)}>
                            Cancel
                          </button>
                        </form>
                      ) : (
                        n
                      )}
                    </td>
                    {SECTIONS.map((s) => (
                      <td key={s} className="num">
                        {cov[s]}
                      </td>
                    ))}
                    <td>
                      <button type="button" className="link" onClick={() => setRenaming({ from: n, to: n })}>
                        Rename
                      </button>{" "}
                      <button
                        type="button"
                        className="link danger"
                        onClick={() => {
                          if (!confirm(`Delete the version "${n}" from every well? The base inputs are kept.`)) return;
                          setBook((b) => ({
                            ...b,
                            cases: b.cases.map((c) => ({ ...c, ...(deleteVersion(c, n) ?? {}) })),
                            settings: {
                              ...b.settings,
                              qualifiers: {
                                names: names.filter((x) => x !== n),
                                use: Object.fromEntries(Object.entries(b.settings.qualifiers?.use ?? {}).map(([s, list]) => [s, (list ?? []).filter((x) => x !== n)])),
                              },
                            },
                          }));
                        }}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <h3>Make a version</h3>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name || taken) return;
            setBook((b) => ({ ...b, settings: { ...b.settings, qualifiers: { names: [...names, name], use: b.settings.qualifiers?.use ?? {} } } }));
            setNewName("");
          }}
        >
          <label className="field inline grow">
            <span>Name</span>
            <input value={newName} placeholder="e.g. YE 2026, Upside, Bank case" onChange={(e) => setNewName(e.target.value)} />
          </label>
          <button type="submit" disabled={!name || taken}>
            Add an empty version
          </button>
          <button
            type="button"
            disabled={!name || taken}
            title="Copy what every well runs on now into the new version, to keep it as it is today"
            onClick={() => {
              setBook((b) => ({
                ...b,
                cases: b.cases.map((c) => ({ ...c, ...snapshotVersion(c, name, b.settings.qualifiers) })),
                settings: { ...b.settings, qualifiers: { names: [...names, name], use: b.settings.qualifiers?.use ?? {} } },
              }));
              setNewName("");
            }}
          >
            Copy every well's inputs into it
          </button>
        </form>
        {taken && <p className="warn small">There is already a version called {name}.</p>}
        <p className="muted small">
          An empty version fills in as you change wells while editing it. A copy freezes today's inputs, for example before you update the
          forecasts for year end, so you can run last year's case again.
        </p>
      </section>
    </>
  );
}
