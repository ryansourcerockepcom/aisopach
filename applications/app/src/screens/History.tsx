// The change history: who changed what in the book, from what to what, and when.
import { useState } from "react";
import { auditCsv } from "../audit.ts";
import type { Book } from "../workbench.ts";
import { download } from "../exportgate.ts";

const PAGE = 200;

export function HistoryScreen({
  book,
  who,
  setWho,
  onOpen,
}: {
  book: Book;
  who: string;
  setWho: (w: string) => void;
  onOpen: (id: string) => void;
}) {
  const log = book.audit ?? [];
  const [q, setQ] = useState("");
  const [well, setWell] = useState("");
  const [shown, setShown] = useState(PAGE);
  const needle = q.trim().toLowerCase();
  const rows = log
    .filter((e) => (!well || e.caseId === well) && (!needle || `${e.what} ${e.from} ${e.to} ${e.who}`.toLowerCase().includes(needle)))
    .reverse();
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">History</p>
          <h1>Every change to the book</h1>
          <p className="muted">
            Who changed what, from what to what, and when, kept with the book and in its backup. Repeated edits to the same
            field within a few minutes are one entry.
          </p>
        </div>
      </section>
      <section className="panel">
        <div className="report-head">
          <div className="row">
            <label className="field inline">
              <span>Your name or initials, on your changes</span>
              <input value={who} onChange={(e) => setWho(e.target.value || "You")} />
            </label>
            <label className="field inline grow">
              <span>Search</span>
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="NRI, a well, a person…" />
            </label>
            <label className="field inline">
              <span>Well</span>
              <select value={well} onChange={(e) => setWell(e.target.value)}>
                <option value="">All wells and settings</option>
                {book.cases.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button type="button" disabled={!log.length} onClick={() => download("change-history.csv", auditCsv(log), "text/csv")}>
            Download (CSV)
          </button>
        </div>
        {rows.length ? (
          <div className="scroll">
            <table className="grid">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>What</th>
                  <th>From</th>
                  <th>To</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((e, i) => (
                  <tr key={`${e.at}-${e.key}-${i}`}>
                    <td>{when(e.at)}</td>
                    <td>{e.who}</td>
                    <td>
                      {e.caseId && book.cases.some((c) => c.id === e.caseId) ? (
                        <button type="button" className="link" onClick={() => onOpen(e.caseId as string)}>
                          {e.what}
                        </button>
                      ) : (
                        e.what
                      )}
                    </td>
                    <td className="muted">{e.from}</td>
                    <td>{e.to}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">{log.length ? "No changes match." : "No changes yet. Edits to the book are recorded here from now on."}</p>
        )}
        {rows.length > shown && (
          <button type="button" onClick={() => setShown(shown + PAGE)}>
            Show {Math.min(PAGE, rows.length - shown)} more of {rows.length - shown}
          </button>
        )}
      </section>
    </>
  );
}
