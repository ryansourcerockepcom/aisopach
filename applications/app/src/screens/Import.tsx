import { type DragEvent, useState } from "react";
import { readSource, type Source } from "../ariesimport.ts";
import { ProjectImport } from "./ProjectImport.tsx";
import { FIELD_LABEL, type Field, parseCsv } from "../engine/parse.ts";
import type { ExtractProposal, MapProposal } from "../live/api.ts";
import {
  type Book,
  type ImportResult,
  type ServerSheet,
  importServerReport,
  importText,
  mergeProduction,
  routeFile,
} from "../workbench.ts";

const SERVER_NOTE =
  "Read on the server once you are signed in with a licence: Excel, Word and ZIP files by the intake service, PDFs and scans by AI extraction you confirm, ARIES and PHDWin databases by the native reader.";

/** What the signed-in app can do beyond the browser: the server's intake and the AI proposals (live/api.ts). */
export interface Server {
  upload: (file: File) => Promise<{ key: string; sheets: ServerSheet[] }>;
  proposeMapping: (rows: string[][]) => Promise<{ result: MapProposal; chargedMicros: number }>;
  proposeExtraction: (key: string) => Promise<{ result: ExtractProposal; chargedMicros: number }>;
}

type Ask = { kind: "map"; text: string; rows: string[][] } | { kind: "extract"; key: string };
interface Row extends ImportResult {
  id: number;
  ask?: Ask;
  busy?: boolean;
  map?: MapProposal;
  extract?: ExtractProposal;
  charged?: number;
}

let rowSeq = 0;
const cents = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`;

export function Import({
  book,
  setBook,
  onDemo,
  server,
}: {
  book: Book;
  setBook: (b: Book) => void;
  onDemo: () => void;
  server?: Server;
}) {
  const [results, setResults] = useState<Row[]>([]);
  // ARIES tables and case tables wait here to be read in together (an ARIES project is several files).
  const [staged, setStaged] = useState<Source[]>([]);
  const [over, setOver] = useState(false);
  const patch = (id: number, p: Partial<Row>) => setResults((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));

  async function take(files: FileList | File[]) {
    let next = book;
    const out: Row[] = [];
    for (const f of Array.from(files)) {
      const head = new Uint8Array(await f.slice(0, 1024).arrayBuffer());
      const route = routeFile(f.name, head);
      const base = { file: f.name, added: 0, merged: 0, wells: 0, months: 0, vendor: null };
      if (route === "text") {
        const text = await f.text();
        const src = readSource(f.name, text);
        if (src) {
          setStaged((xs) => [...xs.filter((x) => x.file !== f.name), src]);
          continue;
        }
        const r = importText(f.name, text, next);
        next = r.book;
        const ask: Ask | undefined =
          server && r.result.status === "needs_mapping"
            ? { kind: "map", text, rows: parseCsv(text).slice(0, 25) }
            : undefined;
        out.push({ ...r.result, id: rowSeq++, ask });
      } else if (route === "server" && server) {
        try {
          const report = await server.upload(f);
          const r = importServerReport(f.name, report.sheets, next);
          next = r.book;
          const read = r.results.some((x) => x.status === "added");
          out.push(
            ...r.results.map((x, i) => ({
              ...x,
              id: rowSeq++,
              ask: !read && i === 0 ? ({ kind: "extract", key: report.key } as Ask) : undefined,
              message: !read && i === 0 ? `${x.message} It can be read by AI for you to check.` : x.message,
            })),
          );
        } catch (e) {
          out.push({ ...base, id: rowSeq++, status: "failed", message: (e as Error).message });
        }
      } else if (route === "server") out.push({ ...base, id: rowSeq++, status: "server", message: SERVER_NOTE });
      else out.push({ ...base, id: rowSeq++, status: "failed", message: "The file type is not recognised." });
    }
    setBook(next);
    setResults((r) => [...out, ...r]);
  }

  async function propose(row: Row) {
    if (!server || !row.ask) return;
    patch(row.id, { busy: true });
    try {
      if (row.ask.kind === "map") {
        const p = await server.proposeMapping(row.ask.rows);
        patch(row.id, { busy: false, map: p.result, charged: p.chargedMicros });
      } else {
        const p = await server.proposeExtraction(row.ask.key);
        patch(row.id, { busy: false, extract: p.result, charged: p.chargedMicros });
      }
    } catch (e) {
      patch(row.id, { busy: false, message: (e as Error).message });
    }
  }

  function apply(row: Row) {
    if (row.ask?.kind === "map" && row.map) {
      const { mapping, layout, headerRow } = row.map;
      const r = importText(row.file, row.ask.text, book, { mapping, layout, headerRow });
      setBook(r.book);
      patch(row.id, { ...r.result, ask: undefined, map: undefined });
    } else if (row.extract) {
      const base = { file: row.file, added: 0, merged: 0, wells: 0, months: 0, vendor: null };
      const r = mergeProduction(row.file, row.extract.production, 0, base, book);
      setBook(r.book);
      const dropped = row.extract.dropped ? ` ${row.extract.dropped} row(s) left out as unreadable.` : "";
      patch(row.id, { ...r.result, message: `Read by AI and confirmed. ${r.result.message}${dropped}`, ask: undefined, extract: undefined });
    }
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
          <p className="eyebrow">Add data</p>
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
          CSV and TSV production; ARIES economic lines with properties and production (AC_ECONOMIC, AC_PROPERTY, AC_PRODUCT); PHDWin
          case tables; Enverus, S&amp;P Global (IHS), Texas RRC and North Dakota downloads; Excel, Word, PDF, PHZ, MDB and ACCDB, ZIP bundles
        </span>
      </label>
      <ProjectImport book={book} setBook={setBook} sources={staged} clear={() => setStaged([])} />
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
              {results.map((r) => (
                <RowView key={r.id} r={r} onPropose={() => void propose(r)} onApply={() => apply(r)}
                  onDismiss={() => patch(r.id, { map: undefined, extract: undefined })} />
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

function label(r: Row): string {
  return r.status === "added"
    ? "Imported"
    : r.status === "server"
      ? "Queued for server"
      : r.status === "needs_mapping"
        ? "Needs mapping"
        : "Refused";
}

function RowView({
  r,
  onPropose,
  onApply,
  onDismiss,
}: {
  r: Row;
  onPropose: () => void;
  onApply: () => void;
  onDismiss: () => void;
}) {
  const headers = r.ask?.kind === "map" && r.map ? (r.ask.rows[r.map.headerRow] ?? []) : [];
  const wells = r.extract ? new Set(r.extract.production.map((p) => p.api || p.well || p.lease)).size : 0;
  return (
    <>
      <tr>
        <td>{r.file}</td>
        <td>
          <span className={`tag ${r.status}`}>{label(r)}</span>
          {r.vendor && <span className="tag">{r.vendor}</span>}
        </td>
        <td className="muted">
          {r.message}
          {r.ask && !r.map && !r.extract && (
            <div className="row">
              <button type="button" disabled={r.busy} onClick={onPropose}>
                {r.busy ? "Reading…" : r.ask.kind === "map" ? "Propose a mapping with AI" : "Read with AI"}
              </button>
            </div>
          )}
        </td>
      </tr>
      {(r.map || r.extract) && (
        <tr className="proposal">
          <td colSpan={3}>
            {r.map && (
              <>
                <p>
                  Proposed mapping, {Math.round(r.map.confidence * 100)}% confident ({r.map.layout.replace("_", " ")} layout, header on row {r.map.headerRow + 1}).
                </p>
                <ul className="notes">
                  {Object.entries(r.map.mapping).map(([field, col]) => (
                    <li key={field}>
                      “{headers[col] ?? `column ${col + 1}`}” → {FIELD_LABEL[field as Field] ?? field}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {r.extract && (
              <>
                <p>
                  {r.extract.production.length} well-month(s) for {wells} well(s)
                  {r.extract.dropped ? `, ${r.extract.dropped} row(s) left out as unreadable` : ""}. Check them against
                  the document before applying.
                </p>
                <table className="grid">
                  <thead>
                    <tr>
                      <th>Well</th>
                      <th>Month</th>
                      <th className="num">Oil, bbl</th>
                      <th className="num">Gas, mcf</th>
                      <th className="num">Water, bbl</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.extract.production.slice(0, 12).map((p, i) => (
                      <tr key={i}>
                        <td>{p.well || p.lease || p.api}</td>
                        <td>{p.month}</td>
                        <td className="num">{p.oil.toLocaleString("en-US")}</td>
                        <td className="num">{p.gas.toLocaleString("en-US")}</td>
                        <td className="num">{p.water.toLocaleString("en-US")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {r.extract.production.length > 12 && (
                  <p className="muted small">and {r.extract.production.length - 12} more.</p>
                )}
              </>
            )}
            {(r.map?.notes || r.extract?.notes) && <p className="muted small">{r.map?.notes || r.extract?.notes}</p>}
            <div className="row">
              <button type="button" className="primary" onClick={onApply}>
                Apply
              </button>
              <button type="button" onClick={onDismiss}>
                Dismiss
              </button>
              {r.charged !== undefined && <span className="muted small">AI credit used: {cents(r.charged)}</span>}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
