// Merge from another project: pick the project (or a transferred-out file), the kinds of data, how wells match.
import { useMemo, useState } from "react";
import { idCodesOf } from "../casedata.ts";
import { type MergeKind, MERGE_KIND_LABEL, type MergeLog, mergeProject } from "../projectmerge.ts";
import { loadIndex, readBook } from "../projects.ts";
import { NeedsPassword, unpackProject } from "../transfer.ts";
import { type Book, withDefaults } from "../workbench.ts";

export function MergePanel({ book, setBook }: { book: Book; setBook: (b: Book) => void }) {
  const ix = useMemo(() => loadIndex(localStorage), []);
  const others = ix.list.filter((p) => p.id !== ix.active);
  const [from, setFrom] = useState<string>(others[0]?.id ?? "");
  const [file, setFile] = useState<{ name: string; book: Book } | null>(null);
  const [kinds, setKinds] = useState<MergeKind[]>(["history"]);
  const [idCode, setIdCode] = useState<string>("");
  const [addUnmatched, setAddUnmatched] = useState(false);
  const [log, setLog] = useState<MergeLog | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const source = file?.book ?? (from ? withDefaults(readBook(localStorage, from) ?? { cases: [], settings: undefined as never }) : null);
  const run = () => {
    if (!source) return;
    const r = mergeProject(book, source, { kinds, idCode: idCode || null, addUnmatched });
    setBook(r.book);
    setLog(r.log);
  };
  return (
    <details className="panel more">
      <summary>
        <h2>Merge from another project</h2>
        <span className="muted small">Bring production, forecasts, ownership or costs for matching wells from another project.</span>
      </summary>
      <div className="row">
        <label className="field inline">
          <span>From</span>
          <select
            value={file ? "" : from}
            onChange={(e) => {
              setFile(null);
              setFrom(e.target.value);
            }}
          >
            {file && <option value="">{file.name} (file)</option>}
            {!file && !others.length && <option value="">(no other projects; pick a file)</option>}
            {others.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="button">
          Or a transferred-out file
          <input
            type="file"
            accept=".aisproj,.zip"
            className="sr"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              setErr(null);
              const bytes = new Uint8Array(await f.arrayBuffer());
              try {
                let r;
                try {
                  r = await unpackProject(bytes);
                } catch (x) {
                  if (!(x instanceof NeedsPassword)) throw x;
                  r = await unpackProject(bytes, prompt("The file is locked. Its password:") ?? "");
                }
                setFile({ name: r.name, book: withDefaults(r.book) });
              } catch (x) {
                setErr(x instanceof Error ? x.message : String(x));
              }
            }}
          />
        </label>
        {source && <span className="muted small">{source.cases.length} wells in the source.</span>}
      </div>
      <fieldset>
        <legend>Bring in</legend>
        <ul className="checks">
          {(Object.keys(MERGE_KIND_LABEL) as MergeKind[]).map((k) => (
            <li key={k}>
              <label>
                <input type="checkbox" checked={kinds.includes(k)} onChange={(e) => setKinds(e.target.checked ? [...kinds, k] : kinds.filter((x) => x !== k))} />
                {MERGE_KIND_LABEL[k]}
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      <div className="row">
        <label className="field inline">
          <span>Match wells on the unique id, then</span>
          <select value={idCode} onChange={(e) => setIdCode(e.target.value)}>
            <option value="">API / UWI, then name</option>
            {idCodesOf(book.settings).map((k) => (
              <option key={k} value={k}>
                ID code {k}, then API, then name
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={addUnmatched} onChange={(e) => setAddUnmatched(e.target.checked)} />
          Add wells that match nothing here
        </label>
        <button type="button" className="primary" disabled={!source || (!kinds.length && !addUnmatched)} onClick={run}>
          Merge
        </button>
      </div>
      {err && <p className="warn">{err}</p>}
      {log && (
        <div className="notes" role="status">
          <p>
            {log.matched} matched, {log.added} added, {log.skipped} skipped.
          </p>
          <details>
            <summary>Merge log ({log.lines.length} lines)</summary>
            <ul>
              {log.lines.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </details>
  );
}
