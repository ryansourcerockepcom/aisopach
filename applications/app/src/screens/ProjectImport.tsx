// Release 7: an ARIES project (economic lines, properties, production) or a PHDWin-style case table, read in whole.
import { useMemo, useState } from "react";
import { applyImport, type ImportedWell, planImport, readAries, readCaseTable, type Source } from "../ariesimport.ts";
import type { Book } from "../workbench.ts";

const KIND_LABEL: Record<Source["kind"], string> = {
  aries_economic: "ARIES economic lines",
  aries_property: "ARIES properties",
  aries_product: "ARIES production",
  case_table: "Case table (PHDWin or similar)",
};

export function ProjectImport({ book, setBook, sources, clear }: { book: Book; setBook: (b: Book) => void; sources: Source[]; clear: () => void }) {
  const [qual, setQual] = useState<string | null>(null);
  const [update, setUpdate] = useState(true);
  const [done, setDone] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const aries = sources.filter((s) => s.kind !== "case_table");
  const read = useMemo(() => {
    const out: { wells: ImportedWell[]; qualifiers: string[] } = { wells: [], qualifiers: [] };
    if (aries.length) {
      const r = readAries(aries, book.settings.asOf, qual);
      out.wells.push(...r.wells);
      out.qualifiers = r.qualifiers;
    }
    for (const s of sources.filter((x) => x.kind === "case_table")) out.wells.push(...readCaseTable(s));
    return out;
  }, [sources, aries, book.settings.asOf, qual]);
  const plan = useMemo(() => planImport(book, read.wells), [book, read.wells]);
  const matched = plan.filter((p) => p.match).length;
  const skipped = read.wells.reduce((a, w) => a + w.skipped.length, 0);
  const file = sources.map((s) => s.file).join(", ");
  if (!sources.length) return null;
  return (
    <section className="panel">
      <h2>Read in a project from other software</h2>
      <p className="muted small">
        {sources.map((s) => `${s.file}: ${KIND_LABEL[s.kind]}`).join(" · ")}. Forecast lines become forecast segments; interest, price,
        tax, cost, capital and plugging lines become each well's inputs. Lines that cannot be used are listed, never guessed.
      </p>
      {sources.every((s) => s.kind === "aries_property" || s.kind === "aries_product") && (
        <p className="warn small">Add the economic lines file (AC_ECONOMIC) to bring forecasts and economics; properties and production alone make wells with history only.</p>
      )}
      <div className="row">
        {read.qualifiers.length > 1 && (
          <label className="field inline">
            <span>Qualifier</span>
            <select value={qual ?? read.qualifiers[0] ?? ""} onChange={(e) => setQual(e.target.value)}>
              {read.qualifiers.map((q) => (
                <option key={q} value={q}>
                  {q || "(none)"}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={update} onChange={(e) => setUpdate(e.target.checked)} />
          Update the {matched} well{matched === 1 ? "" : "s"} already in this project (matched by API, then name)
        </label>
      </div>
      <div className="scroll">
        <table className="grid">
          <thead>
            <tr>
              <th>Well</th>
              <th>In this project</th>
              <th className="num">Lines read</th>
              <th className="num">Not read</th>
              <th>Forecast</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {plan.map(({ well: w, match }) => (
              <tr key={w.key}>
                <td>{w.name}</td>
                <td>{match ? `Updates ${match.name}` : "New well"}</td>
                <td className="num">{w.used}</td>
                <td className="num">
                  {w.skipped.length ? (
                    <button type="button" className="link" onClick={() => setOpen(open === w.key ? null : w.key)}>
                      {w.skipped.length}
                    </button>
                  ) : (
                    0
                  )}
                </td>
                <td className="small">
                  {(["oil", "gas", "water"] as const)
                    .filter((k) => w.streams[k].length || (k !== "water" && w.curves[k]))
                    .map((k) => `${k} ${w.streams[k].length ? `${w.streams[k].length} segment${w.streams[k].length === 1 ? "" : "s"}` : "decline"}`)
                    .join(", ") || <span className="muted">none</span>}
                  {w.history.length ? ` · ${w.history.length} months of production` : ""}
                </td>
                <td className="small muted">
                  {w.notes.filter((n) => n !== "royalty" && n !== "orri").join(" ")}
                  {open === w.key && (
                    <ul>
                      {w.skipped.map((x, i) => (
                        <li key={i}>
                          {x.keyword} {x.expression}: {x.why}
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={!plan.length}
          onClick={() => {
            const r = applyImport(book, plan, file, update);
            setBook(r.book);
            setDone(`Added ${r.added} well${r.added === 1 ? "" : "s"}, updated ${r.updated}.`);
            clear();
          }}
        >
          Read in {plan.length} well{plan.length === 1 ? "" : "s"}
        </button>
        <button type="button" onClick={clear}>
          Clear
        </button>
        {skipped > 0 && <span className="muted small">{skipped} line{skipped === 1 ? "" : "s"} not read; open the counts to see them.</span>}
        {done && <span className="small">{done}</span>}
      </div>
    </section>
  );
}
