import { type DragEvent, useState } from "react";
import {
  type Book,
  type ImportResult,
  type ServerSheet,
  importServerReport,
  importText,
  routeFile,
} from "../workbench.ts";

const SERVER_NOTE =
  "Read on the server once you are signed in with a licence: Excel, Word and ZIP files by the intake service, PDFs and scans by AI extraction you confirm, ARIES and PHDWin databases by the native reader.";

/** Sends one file to the server and answers its reading (live/api.ts intake), or says why it can't. */
export type Upload = (file: File) => Promise<{ sheets: ServerSheet[] }>;

export function Import({
  book,
  setBook,
  onDemo,
  upload,
}: {
  book: Book;
  setBook: (b: Book) => void;
  onDemo: () => void;
  upload?: Upload;
}) {
  const [results, setResults] = useState<ImportResult[]>([]);
  const [over, setOver] = useState(false);

  async function take(files: FileList | File[]) {
    let next = book;
    const out: ImportResult[] = [];
    for (const f of Array.from(files)) {
      const head = new Uint8Array(await f.slice(0, 1024).arrayBuffer());
      const route = routeFile(f.name, head);
      const base = { file: f.name, added: 0, merged: 0, wells: 0, months: 0, vendor: null };
      if (route === "text") {
        const r = importText(f.name, await f.text(), next);
        next = r.book;
        out.push(r.result);
      } else if (route === "server" && upload) {
        try {
          const r = importServerReport(f.name, (await upload(f)).sheets, next);
          next = r.book;
          out.push(...r.results);
        } catch (e) {
          out.push({ ...base, status: "failed", message: (e as Error).message });
        }
      } else if (route === "server") out.push({ ...base, status: "server", message: SERVER_NOTE });
      else out.push({ ...base, status: "failed", message: "The file type is not recognised." });
    }
    setBook(next);
    setResults((r) => [...out, ...r]);
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void take(e.dataTransfer.files);
  };

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Import</p>
          <h1>Drop everything at once</h1>
        </div>
        <p className="muted">Files are identified by their contents, not their names. Nothing in them is run.</p>
      </section>
      <label
        className={`drop ${over ? "over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <input type="file" multiple onChange={(e) => e.target.files && void take(e.target.files)} />
        <span className="big">Drop files here or click to choose</span>
        <span className="muted">
          CSV and TSV production, ARIES and PHDWin flat exports, Excel, Word, PDF, PHZ, MDB and ACCDB, ZIP bundles
        </span>
      </label>
      {!book.cases.length && (
        <p className="row">
          <button type="button" onClick={onDemo}>
            Or load the demo book
          </button>
        </p>
      )}
      {results.length > 0 && (
        <section className="panel">
          <h2>This session</h2>
          <table className="grid">
            <thead>
              <tr>
                <th>File</th>
                <th>Result</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r, i) => (
                <tr key={`${r.file}-${i}`}>
                  <td>{r.file}</td>
                  <td>
                    <span className={`tag ${r.status}`}>
                      {r.status === "added"
                        ? "Imported"
                        : r.status === "server"
                          ? "Queued for server"
                          : r.status === "needs_mapping"
                            ? "Needs mapping"
                            : "Refused"}
                    </span>
                    {r.vendor && <span className="tag">{r.vendor}</span>}
                  </td>
                  <td className="muted">{r.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
