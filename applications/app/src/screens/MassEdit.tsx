// Release 6: every well's inputs in one table (type, paste from Excel, change a column), and lookup tables.
import { type ClipboardEvent, useMemo, useState } from "react";
import { RESOURCE_CATEGORIES } from "../engine/engine.ts";
import { currencySymbol, getDisplay, priceText, priceUnit, usd } from "../format.ts";
import {
  applyEdits,
  changesToEdits,
  type ColumnOp,
  columnEdits,
  copyFromCase,
  copyFromVersion,
  findReplaceEdits,
  formulaEdits,
  type TextCase,
  textCaseEdits,
  DEFAULT_COLUMNS,
  type Edits,
  editCount,
  fieldOf,
  fromText,
  GRID_FIELDS,
  isNumeric,
  LOOKUP_KEYS,
  type Lookup,
  type LookupKey,
  lookupChanges,
  lookupFromPaste,
  mergeEdits,
  OP_LABEL,
  parsePaste,
  pasteEdits,
  realEdits,
  toDisplay,
  type Value,
} from "../massedit.ts";
import { BULK_GROUPS, type BulkField } from "../wells.ts";
import { type Book, newId, type WellCase } from "../workbench.ts";

type SetBook = (f: (b: Book) => Book) => void;
const COLS_KEY = "ais.grid.columns";

function unitOf(f: BulkField): string {
  const d = getDisplay();
  if (f.kind === "pct") return "%";
  if (f.kind === "money") return currencySymbol(d.currency);
  if (f.kind === "moneyRate") return priceUnit(f.key === "gas_diff" ? "per_mmbtu" : f.key === "loeVarBoe" ? "per_boe" : "per_bbl", d);
  return "";
}

/** A stored value as words for the preview: money with its symbol, prices with their unit, percentages with %. */
function said(f: BulkField, v: Value): string {
  if (v == null || v === "") return "blank";
  if (typeof v === "string") return v;
  const d = getDisplay();
  if (f.kind === "money") return usd(v);
  if (f.kind === "moneyRate") return priceText(f.key === "gas_diff" ? "per_mmbtu" : f.key === "loeVarBoe" ? "per_boe" : "per_bbl", v, d);
  if (f.kind === "pct") return `${toDisplay(f, v, d)}%`;
  return String(v);
}

/** A number shown to at most 4 decimals (the full value stays stored until the cell is typed in). */
const shownText = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? String(Math.round(v * 1e4) / 1e4) : String(v));

export function MassEditScreen({ book, setBook, onOpen }: { book: Book; setBook: SetBook; onOpen: (id: string) => void }) {
  const [view, setView] = useState<"table" | "lookups">("table");
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Edit as a table</p>
          <h1>Every well's inputs in one table</h1>
          <p className="muted">
            Type in any cell, paste a block straight from Excel, or change a whole column at once. Lookup tables set inputs by what a well
            is (its county, formation, operator), the way ARIES lookups do. Nothing changes until you save.
          </p>
        </div>
      </section>
      <fieldset className="seg" aria-label="View">
        {(
          [
            ["table", "Table"],
            ["lookups", `Lookup tables${book.lookups?.length ? ` (${book.lookups.length})` : ""}`],
          ] as const
        ).map(([k, l]) => (
          <label key={k} className={view === k ? "on" : ""}>
            <input type="radio" name="meview" checked={view === k} onChange={() => setView(k)} />
            {l}
          </label>
        ))}
      </fieldset>
      {view === "table" ? <Grid book={book} setBook={setBook} onOpen={onOpen} /> : <Lookups book={book} setBook={setBook} />}
    </>
  );
}

function Grid({ book, setBook, onOpen }: { book: Book; setBook: SetBook; onOpen: (id: string) => void }) {
  const d = getDisplay();
  const [columns, setColumns] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLS_KEY) ?? "null") as string[] | null;
      if (Array.isArray(saved) && saved.every((k) => fieldOf(k))) return saved;
    } catch {
      // fall through to the default columns
    }
    return DEFAULT_COLUMNS;
  });
  const saveCols = (c: string[]) => {
    setColumns(c);
    localStorage.setItem(COLS_KEY, JSON.stringify(c));
  };
  const [filter, setFilter] = useState("");
  const [pending, setPending] = useState<Edits>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [note, setNote] = useState<string | null>(null);
  const [undo, setUndo] = useState<WellCase[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [op, setOp] = useState<{ key: string; op: ColumnOp; text: string }>({ key: columns[0] ?? "wi", op: "set", text: "" });
  const q = filter.trim().toLowerCase();
  const wells = useMemo(
    () =>
      book.cases.filter(
        (c) => !q || [c.name, c.api, c.lease, c.field, c.county, c.operator, c.formation, c.category].some((x) => (x ?? "").toLowerCase().includes(q)),
      ),
    [book.cases, q],
  );
  const ids = wells.map((c) => c.id);
  const fields = columns.map(fieldOf).filter((f): f is BulkField => !!f);
  const real = realEdits(book, pending);
  const n = editCount(real);
  const cellKey = (id: string, k: string) => `${id}|${k}`;
  const valueOf = (c: WellCase, f: BulkField): Value => (Object.hasOwn(pending[c.id] ?? {}, f.key) ? pending[c.id]![f.key]! : (f.get?.(c) ?? null));
  const changed = (c: WellCase, f: BulkField) => Object.hasOwn(real[c.id] ?? {}, f.key);
  const setCell = (c: WellCase, f: BulkField, text: string) => {
    setTexts((t) => ({ ...t, [cellKey(c.id, f.key)]: text }));
    const v = fromText(f, text, d);
    if (v !== undefined) setPending((p) => mergeEdits(p, { [c.id]: { [f.key]: v } }));
  };
  const onPaste = (e: ClipboardEvent, row: number, col: number) => {
    const text = e.clipboardData.getData("text/plain");
    if (!text.includes("\t") && !text.includes("\n")) return;
    e.preventDefault();
    const { edits, skipped } = pasteEdits(parsePaste(text), ids, columns, { row, col }, d);
    setPending((p) => mergeEdits(p, edits));
    setTexts({});
    setNote(`Pasted ${editCount(edits)} cell${editCount(edits) === 1 ? "" : "s"}${skipped ? `; ${skipped} could not be read and were skipped` : ""}.`);
  };
  const runOp = () => {
    const f = fieldOf(op.key);
    if (!f) return;
    let val: Value | undefined;
    if (op.op === "set") val = fromText(f, op.text, d);
    else {
      const x = Number(op.text);
      if (!Number.isFinite(x) || op.text.trim() === "") return setNote("Type a number first.");
      // Adding is in the units shown; multiplying and percentages have none.
      val = op.op === "add" ? (f.kind === "month" ? x : (fromText(f, op.text, d) ?? null)) : x;
    }
    if (val === undefined) return setNote(`"${op.text}" is not a value for ${f.label}.`);
    const e = columnEdits(wells, op.key, op.op, val, pending);
    setPending((p) => mergeEdits(p, e));
    setTexts({});
    setNote(`${f.label}: ${OP_LABEL[op.op].toLowerCase()} ${op.text || "blank"} on ${Object.keys(e).length} well${Object.keys(e).length === 1 ? "" : "s"}.`);
  };
  const save = () => {
    setUndo(book.cases);
    setBook((b) => applyEdits(b, realEdits(b, pending)));
    setPending({});
    setTexts({});
    setNote(`Saved ${n} change${n === 1 ? "" : "s"}.`);
  };
  const cell = (c: WellCase, f: BulkField, row: number, col: number) => {
    const k = cellKey(c.id, f.key);
    const v = valueOf(c, f);
    const shown = texts[k] ?? (v == null ? "" : shownText(toDisplay(f, v, d)));
    const label = `${c.name} ${f.label}`;
    if (f.kind === "category")
      return (
        <select aria-label={label} value={String(v ?? "")} onChange={(e) => setCell(c, f, e.target.value)}>
          {RESOURCE_CATEGORIES.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      );
    if (f.kind === "form")
      return (
        <select aria-label={label} value={String(v ?? "")} onChange={(e) => setCell(c, f, e.target.value)}>
          <option value="">Fit chooses</option>
          <option value="exponential">Exponential</option>
          <option value="hyperbolic">Hyperbolic</option>
          <option value="harmonic">Harmonic</option>
        </select>
      );
    const bad = texts[k] != null && fromText(f, texts[k]!, d) === undefined;
    return (
      <input
        aria-label={label}
        className={bad ? "bad" : ""}
        value={shown}
        inputMode={isNumeric(f) ? "decimal" : undefined}
        placeholder={f.kind === "month" ? "YYYY-MM" : ""}
        onChange={(e) => setCell(c, f, e.target.value)}
        onPaste={(e) => onPaste(e, row, col)}
      />
    );
  };
  const opField = fieldOf(op.key);
  return (
    <>
      <section className="panel">
        <div className="row">
          <label className="field inline grow">
            <span>Show wells</span>
            <input placeholder="Filter by name, API, lease, field, county, operator…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </label>
          <button type="button" onClick={() => setPicking(!picking)}>
            Columns ({columns.length})
          </button>
        </div>
        {picking && (
          <div className="bulkgroups">
            {BULK_GROUPS.map((g) => (
              <fieldset key={g} className="bulkgroup">
                <legend>{g}</legend>
                {GRID_FIELDS.filter((f) => f.group === g).map((f) => (
                  <label key={f.key} className="check">
                    <input
                      type="checkbox"
                      checked={columns.includes(f.key)}
                      onChange={(e) => saveCols(e.target.checked ? [...columns, f.key] : columns.filter((x) => x !== f.key))}
                    />
                    {f.label}
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
        )}
        <div className="row">
          <span className="muted small">Change a column on the {wells.length} wells shown:</span>
          <select aria-label="Column" value={op.key} onChange={(e) => setOp({ ...op, key: e.target.value })}>
            {fields.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
          <select aria-label="How" value={op.op} onChange={(e) => setOp({ ...op, op: e.target.value as ColumnOp })}>
            {(Object.keys(OP_LABEL) as ColumnOp[])
              .filter((k) => k === "set" || (opField && isNumeric(opField)) || (k === "add" && opField?.kind === "month"))
              .map((k) => (
                <option key={k} value={k}>
                  {k === "add" && opField?.kind === "month" ? "Move by months" : OP_LABEL[k]}
                </option>
              ))}
          </select>
          <input
            aria-label="Value"
            style={{ width: "8rem" }}
            value={op.text}
            placeholder={op.op === "set" && opField ? unitOf(opField) : op.op === "pct" ? "%" : ""}
            onChange={(e) => setOp({ ...op, text: e.target.value })}
          />
          <button type="button" onClick={runOp}>
            Apply to column
          </button>
        </div>
        <GridTools
          book={book}
          wells={wells}
          fields={fields}
          pending={pending}
          apply={(e, msg) => {
            setPending((p) => mergeEdits(p, e));
            setTexts({});
            setNote(msg);
          }}
        />
      </section>

      <section className="panel">
        <div className="row">
          <b>
            {n} change{n === 1 ? "" : "s"} not saved
          </b>
          <button type="button" className="primary" disabled={!n} onClick={save}>
            Save changes
          </button>
          <button
            type="button"
            disabled={!Object.keys(pending).length}
            onClick={() => {
              setPending({});
              setTexts({});
              setNote(null);
            }}
          >
            Discard
          </button>
          {undo && (
            <button
              type="button"
              onClick={() => {
                const prev = undo;
                setBook((b) => ({ ...b, cases: prev }));
                setUndo(null);
                setNote("Last save undone.");
              }}
            >
              Undo last save
            </button>
          )}
          {note && <span className="small">{note}</span>}
        </div>
        <p className="muted small">Paste a block from Excel into any cell: it fills right and down from there. Changed cells are marked.</p>
        <div className="scroll masstable">
          <table className="grid">
            <thead>
              <tr>
                <th>Well</th>
                {fields.map((f) => (
                  <th key={f.key}>
                    {f.label}
                    {unitOf(f) && <span className="muted small"> {unitOf(f)}</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {wells.map((c, row) => (
                <tr key={c.id}>
                  <th scope="row">
                    <button type="button" className="link" onClick={() => onOpen(c.id)}>
                      {c.name}
                    </button>
                  </th>
                  {fields.map((f, col) => (
                    <td key={f.key} className={changed(c, f) ? "edited" : ""}>
                      {f.get && (f.key !== "startMonth" || !c.history.length) ? cell(c, f, row, col) : <span className="muted small">n/a</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function Lookups({ book, setBook }: { book: Book; setBook: SetBook }) {
  const d = getDisplay();
  const ls = book.lookups ?? [];
  const [openId, setOpenId] = useState<string | null>(ls[0]?.id ?? null);
  const [paste, setPaste] = useState("");
  const [pname, setPname] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const l = ls.find((x) => x.id === openId) ?? null;
  const setL = (patch: Partial<Lookup>) => setBook((b) => ({ ...b, lookups: (b.lookups ?? []).map((x) => (x.id === openId ? { ...x, ...patch } : x)) }));
  const addBlank = () => {
    const nl: Lookup = { id: newId(), name: `Lookup ${ls.length + 1}`, keys: ["county"], targets: ["loeFixed"], rows: [{ match: {}, values: {} }] };
    setBook((b) => ({ ...b, lookups: [...(b.lookups ?? []), nl] }));
    setOpenId(nl.id);
  };
  const fromPaste = () => {
    const r = lookupFromPaste(pname.trim() || `Lookup ${ls.length + 1}`, paste, d, newId());
    if (!r) return setMsg("Paste a header row (key columns like County or Formation, then input columns like Fixed LOE per month) and at least one row.");
    setBook((b) => ({ ...b, lookups: [...(b.lookups ?? []), r.lookup] }));
    setOpenId(r.lookup.id);
    setPaste("");
    setMsg(`Made ${r.lookup.name}: ${r.lookup.rows.length} rows on ${r.lookup.keys.length} keys.${r.unknown.length ? ` Columns not recognised: ${r.unknown.join(", ")}.` : ""}`);
  };
  const preview = useMemo(() => (l ? lookupChanges(book, l) : null), [book, l]);
  return (
    <>
      <section className="panel">
        <h2>Lookup tables</h2>
        <p className="muted small">
          Each row matches wells on its key columns and sets its input columns. A blank or * matches any well; "Midland, Martin" matches
          either; "Wolf*" matches anything starting Wolf. The first row a well matches wins, so put general rows last. Blank input cells leave
          the well's value alone.
        </p>
        <div className="row">
          {ls.map((x) => (
            <button key={x.id} type="button" className={x.id === openId ? "primary" : ""} onClick={() => setOpenId(x.id)}>
              {x.name}
            </button>
          ))}
          <button type="button" onClick={addBlank}>
            New lookup table
          </button>
        </div>
        <details>
          <summary>Paste one from Excel</summary>
          <div className="row">
            <label className="field inline">
              <span>Name</span>
              <input value={pname} onChange={(e) => setPname(e.target.value)} placeholder="LOE by county" />
            </label>
          </div>
          <textarea
            aria-label="Pasted lookup table"
            rows={5}
            style={{ width: "100%" }}
            placeholder={"County\tFormation\tFixed LOE per month\tOil differential\nMidland\tWolfcamp*\t12000\t-2.5\n*\t*\t9000\t-3"}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <button type="button" onClick={fromPaste} disabled={!paste.trim()}>
            Make lookup table
          </button>
        </details>
        {msg && <p className="small">{msg}</p>}
      </section>

      {l && (
        <section className="panel">
          <div className="row">
            <label className="field inline">
              <span>Name</span>
              <input value={l.name} onChange={(e) => setL({ name: e.target.value })} />
            </label>
            <span className="grow" />
            <button
              type="button"
              className="danger"
              onClick={() => {
                if (confirm(`Delete the lookup table ${l.name}? Wells keep the values it already set.`)) {
                  setBook((b) => ({ ...b, lookups: (b.lookups ?? []).filter((x) => x.id !== l.id) }));
                  setOpenId(null);
                }
              }}
            >
              Delete table
            </button>
          </div>
          <div className="bulkgroups">
            <fieldset className="bulkgroup">
              <legend>Match wells on</legend>
              {LOOKUP_KEYS.map(([k, label]) => (
                <label key={k} className="check">
                  <input
                    type="checkbox"
                    checked={l.keys.includes(k)}
                    onChange={(e) => setL({ keys: e.target.checked ? [...l.keys, k] : l.keys.filter((x) => x !== k) })}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            <fieldset className="bulkgroup">
              <legend>Inputs it sets</legend>
              <select
                aria-label="Add an input"
                value=""
                onChange={(e) => e.target.value && setL({ targets: [...l.targets, e.target.value] })}
              >
                <option value="">Add an input…</option>
                {GRID_FIELDS.filter((f) => !l.targets.includes(f.key) && f.key !== "name" && f.key !== "api").map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.group}: {f.label}
                  </option>
                ))}
              </select>
              {l.targets.map((k) => (
                <label key={k} className="check">
                  <input type="checkbox" checked onChange={() => setL({ targets: l.targets.filter((x) => x !== k) })} />
                  {fieldOf(k)?.label}
                </label>
              ))}
            </fieldset>
          </div>
          <LookupRows l={l} setL={setL} />
          {preview && (
            <>
              <h3>What applying it changes</h3>
              {preview.changes.length === 0 ? (
                <p className="muted">Nothing: every matched well already has these values.</p>
              ) : (
                <div className="scroll">
                  <table className="grid">
                    <thead>
                      <tr>
                        <th>Well</th>
                        <th>Row</th>
                        <th>Input</th>
                        <th>Now</th>
                        <th>Becomes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.changes.slice(0, 200).map((x) => {
                        const f = fieldOf(x.key)!;
                        return (
                          <tr key={`${x.wellId}|${x.key}`}>
                            <td>{x.wellName}</td>
                            <td>{x.row + 1}</td>
                            <td>{f.label}</td>
                            <td className="muted">{said(f, x.from)}</td>
                            <td>{said(f, x.to)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {preview.unmatched.length > 0 && (
                <p className="muted small">
                  {preview.unmatched.length} well{preview.unmatched.length === 1 ? "" : "s"} match no row and keep their values:{" "}
                  {preview.unmatched.slice(0, 12).join(", ")}
                  {preview.unmatched.length > 12 ? "…" : ""}
                </p>
              )}
              <div className="row">
                <button
                  type="button"
                  className="primary"
                  disabled={!preview.changes.length}
                  onClick={() => {
                    const e = changesToEdits(preview.changes);
                    setBook((b) => applyEdits(b, e));
                    setMsg(`${l.name} applied: ${preview.changes.length} change${preview.changes.length === 1 ? "" : "s"}.`);
                  }}
                >
                  Apply to {new Set(preview.changes.map((x) => x.wellId)).size} wells
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}

function LookupRows({ l, setL }: { l: Lookup; setL: (p: Partial<Lookup>) => void }) {
  const d = getDisplay();
  const [texts, setTexts] = useState<Record<string, string>>({});
  const setMatch = (i: number, k: LookupKey, v: string) => setL({ rows: l.rows.map((r, j) => (j === i ? { ...r, match: { ...r.match, [k]: v } } : r)) });
  const setVal = (i: number, f: BulkField, text: string) => {
    setTexts((t) => ({ ...t, [`${i}|${f.key}`]: text }));
    const v = fromText(f, text, d);
    if (v === undefined) return;
    setL({ rows: l.rows.map((r, j) => (j === i ? { ...r, values: { ...r.values, [f.key]: v } } : r)) });
  };
  const move = (i: number, by: number) => {
    const rows = [...l.rows];
    const j = i + by;
    if (j < 0 || j >= rows.length) return;
    [rows[i], rows[j]] = [rows[j]!, rows[i]!];
    setTexts({});
    setL({ rows });
  };
  const targets = l.targets.map(fieldOf).filter((f): f is BulkField => !!f);
  return (
    <div className="scroll">
      <table className="grid masstable">
        <thead>
          <tr>
            <th>#</th>
            {l.keys.map((k) => (
              <th key={k}>{LOOKUP_KEYS.find((x) => x[0] === k)?.[1]}</th>
            ))}
            {targets.map((f) => (
              <th key={f.key}>
                {f.label} <span className="muted small">{unitOf(f)}</span>
              </th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {l.rows.map((r, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              {l.keys.map((k) => (
                <td key={k}>
                  <input aria-label={`Row ${i + 1} ${k}`} value={r.match[k] ?? ""} placeholder="*" onChange={(e) => setMatch(i, k, e.target.value)} />
                </td>
              ))}
              {targets.map((f) => {
                const v = r.values[f.key];
                return (
                  <td key={f.key}>
                    <input
                      aria-label={`Row ${i + 1} ${f.label}`}
                      value={texts[`${i}|${f.key}`] ?? (v == null ? "" : String(toDisplay(f, v, d)))}
                      onChange={(e) => setVal(i, f, e.target.value)}
                    />
                  </td>
                );
              })}
              <td className="rowacts">
                <button type="button" aria-label="Up" onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button type="button" aria-label="Down" onClick={() => move(i, 1)}>
                  ↓
                </button>
                <button type="button" onClick={() => setL({ rows: l.rows.filter((_, j) => j !== i) })}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" onClick={() => setL({ rows: [...l.rows, { match: {}, values: {} }] })}>
        Add row
      </button>
    </div>
  );
}

/** The Global Editor's extras: a formula column, find and replace, text case, copy from another case or a version. */
function GridTools({
  book,
  wells,
  fields,
  pending,
  apply,
}: {
  book: Book;
  wells: WellCase[];
  fields: BulkField[];
  pending: Edits;
  apply: (e: Edits, note: string) => void;
}) {
  const nums = fields.filter(isNumeric);
  const texts = fields.filter((f) => !isNumeric(f) && f.kind === "text");
  const [fx, setFx] = useState({ key: nums[0]?.key ?? "", expr: "" });
  const [fr, setFr] = useState({ keys: [] as string[], find: "", replace: "", matchCase: false, whole: false });
  const [tc, setTc] = useState<{ key: string; mode: TextCase }>({ key: texts[0]?.key ?? "", mode: "title" });
  const [from, setFrom] = useState("");
  const [ver, setVer] = useState("");
  const versionNames = [...new Set(book.cases.flatMap((c) => Object.keys(c.versions ?? {})))];
  const count = (e: Edits) => `${editCount(e)} cell${editCount(e) === 1 ? "" : "s"}`;
  const colKeys = fields.filter((f) => f.get).map((f) => f.key);
  return (
    <details>
      <summary>More tools: formula, find and replace, text case, copy from a case or a version</summary>
      <div className="row">
        <span className="small">Formula</span>
        <select aria-label="Result column" value={fx.key} onChange={(e) => setFx({ ...fx, key: e.target.value })}>
          {nums.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
        <span>=</span>
        <input
          aria-label="Formula"
          style={{ width: "16rem" }}
          value={fx.expr}
          placeholder="[wi] * 0.8   (keys: wi, nri, loeFixed…; % as fractions)"
          onChange={(e) => setFx({ ...fx, expr: e.target.value })}
        />
        <button
          type="button"
          disabled={!fx.key || !fx.expr.trim()}
          onClick={() => {
            const r = formulaEdits(wells, fx.key, fx.expr, pending);
            if (r.error) apply({}, r.error);
            else apply(r.edits, `Formula set ${count(r.edits)}.`);
          }}
        >
          Fill the column
        </button>
        <span className="muted small" title={fields.map((f) => `${f.key}: ${f.label}`).join("\n")}>
          Column keys: {fields.map((f) => f.key).join(", ")}
        </span>
      </div>
      <div className="row">
        <span className="small">Find</span>
        <input aria-label="Find" value={fr.find} onChange={(e) => setFr({ ...fr, find: e.target.value })} />
        <span className="small">and replace with</span>
        <input aria-label="Replace with" value={fr.replace} onChange={(e) => setFr({ ...fr, replace: e.target.value })} />
        <select
          aria-label="In columns"
          value={fr.keys.length === 1 ? fr.keys[0] : ""}
          onChange={(e) => setFr({ ...fr, keys: e.target.value ? [e.target.value] : [] })}
        >
          <option value="">In every column shown</option>
          {fields.map((f) => (
            <option key={f.key} value={f.key}>
              In {f.label}
            </option>
          ))}
        </select>
        <label className="check">
          <input type="checkbox" checked={fr.matchCase} onChange={(e) => setFr({ ...fr, matchCase: e.target.checked })} />
          Match case
        </label>
        <label className="check">
          <input type="checkbox" checked={fr.whole} onChange={(e) => setFr({ ...fr, whole: e.target.checked })} />
          Whole cell
        </label>
        <button
          type="button"
          disabled={!fr.find}
          onClick={() => {
            const e = findReplaceEdits(wells, fr.keys.length ? fr.keys : colKeys, fr.find, fr.replace, fr, pending);
            apply(e, `Replaced in ${count(e)}.`);
          }}
        >
          Replace all
        </button>
      </div>
      {texts.length > 0 && (
        <div className="row">
          <span className="small">Text case</span>
          <select aria-label="Text column" value={tc.key} onChange={(e) => setTc({ ...tc, key: e.target.value })}>
            {texts.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
          <select aria-label="Case" value={tc.mode} onChange={(e) => setTc({ ...tc, mode: e.target.value as TextCase })}>
            <option value="upper">UPPER CASE</option>
            <option value="lower">lower case</option>
            <option value="title">Title Case</option>
          </select>
          <button
            type="button"
            onClick={() => {
              const e = textCaseEdits(wells, tc.key, tc.mode, pending);
              apply(e, `Text case changed in ${count(e)}.`);
            }}
          >
            Change case
          </button>
        </div>
      )}
      <div className="row">
        <span className="small">Copy the columns shown from</span>
        <select aria-label="Case to copy from" value={from} onChange={(e) => setFrom(e.target.value)}>
          <option value="">another case…</option>
          {book.cases.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={!from}
          onClick={() => {
            const src = book.cases.find((c) => c.id === from);
            if (!src) return;
            const e = copyFromCase(wells, src, colKeys);
            apply(e, `Copied ${count(e)} from ${src.name}.`);
          }}
        >
          Copy to the wells shown
        </button>
        {versionNames.length > 0 && (
          <>
            <select aria-label="Version to copy from" value={ver} onChange={(e) => setVer(e.target.value)}>
              <option value="">or each well's version…</option>
              {versionNames.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!ver}
              onClick={() => {
                const e = copyFromVersion(wells, ver, colKeys);
                apply(e, `Copied ${count(e)} from version ${ver} into the base inputs.`);
              }}
            >
              Copy into the base
            </button>
          </>
        )}
      </div>
    </details>
  );
}
