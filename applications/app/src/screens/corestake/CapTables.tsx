// Cap tables: the whole company, any set of its classes, each oil and gas property, and the capital stack, on any date.

import { useMemo, useState } from "react";
import { addDays, addMonths } from "../../corestake/dates.ts";
import { type Ledgerbook, newId, type TableDef } from "../../corestake/model.ts";
import { classTable, type Table } from "../../corestake/reports.ts";
import { Files, rep } from "./Tools.tsx";
import { type Ctx, Dialog, Field, TableView, Text, Tick } from "./ui.tsx";

const only = (t: Table, book: Ledgerbook, id: string): Table => {
  const name = book.properties?.find((p) => p.id === id)?.name ?? "";
  return { ...t, title: `Division of interest: ${name}`, cols: t.cols.slice(1), rows: t.rows.filter((r) => r[0] === name).map((r) => r.slice(1)), notes: t.notes.filter((n, i) => !i || n.startsWith(name)) };
};

export function CapTables({ c }: { c: Ctx }) {
  const { book } = c;
  const [asOf, setAsOf] = useState(c.on);
  const [which, setWhich] = useState("all");
  const [view, setView] = useState<"cap" | "holders" | "votes" | "change">("holders");
  const [from, setFrom] = useState(addDays(addMonths(c.on, -12), 1));
  const [edit, setEdit] = useState<TableDef | null>(null);
  const d = book.tables?.find((x) => x.id === which);
  const prop = book.properties?.find((p) => p.id === which);
  const all = !d && !prop && which !== "stack";
  const t = useMemo(
    () => (d ? classTable(book, d, asOf) : prop ? only(rep(c, "doi", { asOf }), book, prop.id) : which === "stack" ? rep(c, "stack", { asOf }) : rep(c, view, { asOf, from })),
    [book, c.projects, view, asOf, from, d, prop, which],
  );
  return (
    <section>
      <div className="lrhead">
        <h1>{all ? "Cap table" : t.title}</h1>
        <div className="lracts">
          <button type="button" className="primary" disabled={!book.classes.length} onClick={() => setEdit({ id: newId("n"), name: "", classIds: [] })}>
            New cap table
          </button>
          {d && (
            <button type="button" onClick={() => setEdit({ ...d })}>
              Change this one
            </button>
          )}
          <Files c={c} t={t} />
        </div>
      </div>
      <div className="lrtools">
        <Field label="Table">
          <select value={all ? "all" : which} onChange={(e) => setWhich(e.target.value)}>
            <option value="all">Whole company</option>
            <option value="stack">Capital stack, banks first</option>
            {!!book.tables?.length && (
              <optgroup label="Your tables">
                {book.tables.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </optgroup>
            )}
            {!!book.properties?.length && (
              <optgroup label="Oil and gas properties">
                {book.properties.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </Field>
        <Text label="As of the close of" type="date" value={asOf} set={(x) => x && setAsOf(x)} />
        {all && view === "change" && <Text label="Since" type="date" value={from} set={(x) => x && setFrom(x)} />}
        {all && (
          <div className="lrchips" role="group" aria-label="View">
            {([["holders", "By holder"], ["cap", "By class"], ["votes", "Votes"], ["change", "What changed"]] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={view === k} className={view === k ? "on" : ""} onClick={() => setView(k)}>
                {l}
              </button>
            ))}
          </div>
        )}
      </div>
      <TableView
        t={t}
        open={
          (all && view === "cap") || which === "stack"
            ? undefined
            : (r) => {
                const h = book.holders.find((x) => x.name === r[0]);
                if (h) c.go("holders", { holder: h.id });
              }
        }
      />
      {edit && (
        <Dialog title={edit.name || "New cap table"} onClose={() => setEdit(null)}>
          <p className="lrdim">A table over some of the classes: one series, one fund, one line of business. It reads the same ledger, so it is always up to date. To keep a separate entity's ownership, add it as its own company.</p>
          <Text label="Name" wide value={edit.name} set={(name) => setEdit({ ...edit, name })} placeholder="Preferred holders" />
          <fieldset className="lrset">
            <legend>Classes in it</legend>
            {book.classes.map((k) => (
              <Tick key={k.id} label={k.name} on={edit.classIds.includes(k.id)} set={(x) => setEdit({ ...edit, classIds: x ? [...edit.classIds, k.id] : edit.classIds.filter((i) => i !== k.id) })} />
            ))}
          </fieldset>
          <footer>
            <button
              type="button"
              className="primary"
              disabled={!edit.name.trim() || !edit.classIds.length}
              onClick={() => {
                const x = { ...edit, name: edit.name.trim() };
                c.change((b) => ({ ...b, tables: b.tables?.some((q) => q.id === x.id) ? b.tables.map((q) => (q.id === x.id ? x : q)) : [...(b.tables ?? []), x] }), x.name, "Saved the cap table");
                setWhich(x.id);
                setEdit(null);
              }}
            >
              Save
            </button>
            {book.tables?.some((q) => q.id === edit.id) && (
              <button type="button" className="danger" onClick={() => (c.change((b) => ({ ...b, tables: b.tables!.filter((q) => q.id !== edit.id) }), edit.name, "Deleted the cap table"), setWhich("all"), setEdit(null))}>
                Delete
              </button>
            )}
          </footer>
        </Dialog>
      )}
    </section>
  );
}
