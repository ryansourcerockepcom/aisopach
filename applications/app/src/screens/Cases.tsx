import { useState } from "react";
import { IRR_CEILING, RESOURCE_CATEGORIES, RESOURCE_CATEGORY_LABEL } from "../engine/engine.ts";
import { boe, boeUnit, currencySymbol, getDisplay, pct, priceFromDisplay, priceText, priceUnit, usd } from "../format.ts";
import { Term } from "../help.tsx";
import { BULK_FIELDS, BULK_GROUPS, type BulkField, bulkEditMany, copyWell, newWell, sharedValue } from "../wells.ts";
import { type Book, type CaseRun, isCostFree, type WellCase } from "../workbench.ts";
import { addZone, removeZone, wellOf } from "../zones.ts";
import { WellDetail } from "./WellDetail.tsx";

type Props = {
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  runs: Map<string, CaseRun>;
  open: string | null;
  setOpen: (id: string | null) => void;
  /** Wells already ticked on arrival (from the tree's "Edit together"). */
  startPicked?: string[];
  /** Opened from a field or lease in the tree: previous and next step through its wells, and back returns there. */
  scope?: { ids: string[]; label: string };
  onBack?: () => void;
};

export function Cases({ book, setBook, runs, open, setOpen, startPicked, scope, onBack }: Props) {
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(startPicked ?? []));
  const c = book.cases.find((x) => x.id === open);
  // Wells the engine could not run come first, so nothing that needs attention hides at the bottom.
  const byId = new Map(book.cases.map((x) => [x.id, x]));
  const base = scope ? scope.ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])) : book.cases;
  const shown = base
    .filter((x) => `${x.name} ${x.api} ${x.field ?? ""} ${x.lease} ${x.category}`.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => Number(!!runs.get(b.id)?.error) - Number(!!runs.get(a.id)?.error));
  if (c) {
    // Previous and next follow the list as it was filtered, so a reviewer can step through exactly those wells.
    const order = shown.some((x) => x.id === c.id) ? shown : book.cases;
    const i = order.findIndex((x) => x.id === c.id);
    const step = (d: number) => {
      const n = order[(i + d + order.length) % order.length];
      if (n) setOpen(n.id);
    };
    return (
      <div className="wellsplit">
        <WellPane wells={shown.length ? shown : book.cases} runs={runs} open={c.id} setOpen={setOpen} filter={filter} setFilter={setFilter} />
        <div>
      <WellDetail
        key={c.id}
        book={book}
        c={c}
        run={runs.get(c.id)}
        position={{ at: i + 1, of: order.length, prev: () => step(-1), next: () => step(1), prevName: order[(i - 1 + order.length) % order.length]?.name ?? "", nextName: order[(i + 1) % order.length]?.name ?? "" }}
        back={onBack ?? (() => setOpen(null))}
        backLabel={scope?.label}
        openWell={(id) => setOpen(id)}
        addZoneHere={
          c.interest && c.interest !== "wi"
            ? undefined
            : () => {
                const { zone } = addZone(book, c, runs);
                setBook((b) => ({ ...b, cases: [...b.cases, zone] }));
                setOpen(zone.id);
              }
        }
        copy={() => {
          const n = copyWell(c);
          setBook((b) => ({ ...b, cases: [...b.cases, n] }));
          setOpen(n.id);
        }}
        save={(next) => setBook((b) => ({ ...b, cases: b.cases.map((x) => (x.id === next.id ? next : x)) }))}
        remove={() => {
          // A zone's zones below move up; deleting a producing well deletes its behind-pipe zones too.
          setBook((b) => (c.zone ? removeZone(b, c.id) : { ...b, cases: b.cases.filter((x) => x.id !== c.id && wellOf(b, x).id !== c.id) }));
          setOpen(c.zone ? c.zone.parentId : null);
        }}
      />
        </div>
      </div>
    );
  }
  const failing = book.cases.filter((x) => runs.get(x.id)?.error).length;
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Wells</p>
          <h1>{book.cases.length} wells and projects</h1>
          <p className="muted">
            {failing
              ? `${failing} need${failing === 1 ? "s" : ""} attention: the engine could not forecast ${failing === 1 ? "it" : "them"}. They are listed first.`
              : "Every well has a forecast. Click one to see it, change its forecast, costs or interest."}
          </p>
        </div>
        <input
          className="search"
          placeholder="Filter by name, API, field, lease or category"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Filter cases"
        />
      </section>
      <section className="panel">
        <div className="row">
          <button
            type="button"
            className="primary"
            onClick={() => {
              const n = newWell(book, `New well ${book.cases.length + 1}`);
              setBook((b) => ({ ...b, cases: [...b.cases, n] }));
              setOpen(n.id);
            }}
          >
            Add a well by hand
          </button>
          <button type="button" onClick={() => setPicked(new Set(shown.map((x) => x.id)))}>
            Select all shown ({shown.length})
          </button>
          {picked.size > 0 && (
            <button type="button" className="link" onClick={() => setPicked(new Set())}>
              Clear selection
            </button>
          )}
          <span className="muted small grow">Tick wells to change any of their inputs, one or many, across all of them at once.</span>
        </div>
        {picked.size > 0 && (
          <BulkEdit
            wells={book.cases.filter((x) => picked.has(x.id))}
            apply={(changes) => setBook((b) => bulkEditMany(b, [...picked], changes))}
            remove={() => {
              if (!confirm(`Delete ${picked.size} wells? This cannot be undone.`)) return;
              setBook((b) => ({ ...b, cases: b.cases.filter((x) => !picked.has(x.id)) }));
              setPicked(new Set());
            }}
          />
        )}
      </section>
      <section className="panel">
        <table className="grid">
          <thead>
            <tr>
              <th className="pick" />
              <th>Well</th>
              <th>Category</th>
              <th>Interest (WI / NRI)</th>
              <th>History</th>
              <th>Net {boeUnit(getDisplay())}</th>
              <th>
                <Term k="PV10" />
              </th>
              <th>Return (IRR)</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((x) => {
              const r = runs.get(x.id);
              return (
                <tr key={x.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${x.name}`}
                      checked={picked.has(x.id)}
                      onChange={() =>
                        setPicked((p) => {
                          const n = new Set(p);
                          if (n.has(x.id)) n.delete(x.id);
                          else n.add(x.id);
                          return n;
                        })
                      }
                    />
                  </td>
                  <td>
                    <button type="button" className="link" onClick={() => setOpen(x.id)}>
                      {x.name}
                    </button>
                    <div className="muted small">{x.api}</div>
                  </td>
                  <td>
                    <Term k={x.category}>{x.category}</Term>
                  </td>
                  <td>
                    {isCostFree(x) ? `${x.interest === "orri" ? "ORRI" : "Royalty"} ${pct(x.nri)}` : `${pct(x.wi)} / ${pct(x.nri)}`}
                  </td>
                  <td>{x.history.length ? `${x.history.length} mo` : "none"}</td>
                  {r?.econ ? (
                    <>
                      <td>{boe(r.econ.net.boe)}</td>
                      <td>{usd(r.econ.pv["10"] ?? 0)}</td>
                      <td title={r.econ.irr == null || r.econ.irr >= IRR_CEILING ? "No money to invest, so no return to measure." : undefined}>
                        {r.econ.irr == null || r.econ.irr >= IRR_CEILING ? "no investment" : pct(r.econ.irr)}
                      </td>
                    </>
                  ) : (
                    <td colSpan={3} className="warn">
                      {r?.error ?? "Not run"}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </>
  );
}

/** Every input that can be set across many wells, on one panel. Tick a field (typing in it ticks it), give it a
 * value, and Apply sets every ticked field on every selected well in one step. Money and prices are typed in the
 * evaluator's currency and units; each field shows what the selected wells hold now. */
const NEEDS_VALUE = new Set(["category", "wi", "nri", "dmin", "delay"]);

function BulkEdit({
  wells,
  apply,
  remove,
}: {
  wells: WellCase[];
  apply: (changes: Record<string, string | number | null>) => void;
  remove: () => void;
}) {
  const d = getDisplay();
  const count = wells.length;
  const [vals, setVals] = useState<Record<string, string>>({});
  const [on, setOn] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<string | null>(null);
  const [shut, setShut] = useState(false);
  const rate = (key: string) => (key === "gas_diff" ? "per_mmbtu" : key === "loeVarBoe" ? "per_boe" : "per_bbl");
  const unitOf = (f: BulkField) =>
    f.kind === "pct" ? "%" : f.kind === "money" ? currencySymbol(d.currency) : f.kind === "moneyRate" ? priceUnit(rate(f.key), d) : "";
  const stored = (f: BulkField, val: string): string | number | null => {
    if (f.kind === "text" || f.kind === "category" || f.kind === "month" || f.kind === "form") return val;
    if (val === "") return null;
    const n = Number(val);
    if (f.kind === "pct") return n / 100;
    if (f.kind === "money") return n / (d.perUsd > 0 ? d.perUsd : 1);
    if (f.kind === "moneyRate") return priceFromDisplay(rate(f.key), n, d);
    return n;
  };
  const shown = (f: BulkField, v: string | number | null): string => {
    if (v == null || v === "") return "blank";
    if (typeof v === "string") return v;
    if (f.kind === "pct") return `${+(v * 100).toFixed(4)}%`;
    if (f.kind === "money") return usd(v);
    if (f.kind === "moneyRate") return priceText(rate(f.key), v, d);
    return String(v);
  };
  // Blank clears a field (text, a lease end, a cost or market term back to the project's) except where a well
  // must have a value: those need one before Apply.
  const missing = (f: BulkField) => NEEDS_VALUE.has(f.key) && !(vals[f.key] ?? "");
  const ticked = BULK_FIELDS.filter((f) => on.has(f.key));
  const bad = ticked.filter(missing);
  const set = (key: string, v: string) => {
    setVals((x) => ({ ...x, [key]: v }));
    setOn((x) => new Set(x).add(key));
    setDone(null);
  };
  const toggle = (key: string) => {
    setOn((x) => {
      const n = new Set(x);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
    setDone(null);
  };
  const go = () => {
    const changes: Record<string, string | number | null> = {};
    for (const f of ticked) changes[f.key] = stored(f, vals[f.key] ?? "");
    apply(changes);
    setDone(`${ticked.map((f) => f.label).join(", ")} set on ${count} well${count === 1 ? "" : "s"}.`);
    setOn(new Set());
    setVals({});
  };
  const input = (f: BulkField) => {
    const val = vals[f.key] ?? "";
    const label = `New ${f.label.toLowerCase()}`;
    if (f.kind === "category")
      return (
        <select aria-label={label} value={val} onChange={(e) => set(f.key, e.target.value)}>
          <option value="">Choose…</option>
          {RESOURCE_CATEGORIES.map((k) => (
            <option key={k} value={k}>
              {k}: {RESOURCE_CATEGORY_LABEL[k]}
            </option>
          ))}
        </select>
      );
    if (f.kind === "form")
      return (
        <select aria-label={label} value={val} onChange={(e) => set(f.key, e.target.value)}>
          <option value="">Let the fit choose</option>
          <option value="exponential">Exponential</option>
          <option value="hyperbolic">Hyperbolic</option>
          <option value="harmonic">Harmonic</option>
        </select>
      );
    return (
      <input
        aria-label={label}
        type={f.kind === "text" ? "text" : f.kind === "month" ? "month" : "number"}
        step="any"
        value={val}
        onChange={(e) => set(f.key, e.target.value)}
      />
    );
  };
  return (
    <div className="bulk">
      <div className="bulkhead">
        <b>
          {count} well{count === 1 ? "" : "s"} selected.
        </b>
        <span className="muted small grow">Tick each field to change and give it a value, then apply them all at once.</span>
        <button type="button" className="primary" disabled={!ticked.length || bad.length > 0} onClick={go}>
          {ticked.length ? `Apply ${ticked.length} change${ticked.length === 1 ? "" : "s"} to ${count} well${count === 1 ? "" : "s"}` : "Tick a field to apply"}
        </button>
        {ticked.length > 0 && (
          <button
            type="button"
            className="link"
            onClick={() => {
              setOn(new Set());
              setVals({});
            }}
          >
            Clear changes
          </button>
        )}
        <button type="button" className="link" onClick={() => setShut((x) => !x)} aria-expanded={!shut}>
          {shut ? "Show fields" : "Hide fields"}
        </button>
        <button type="button" className="danger" onClick={remove}>
          Delete selected
        </button>
      </div>
      {done && (
        <p className="muted small" role="status">
          {done}
        </p>
      )}
      {bad.length > 0 && <p className="warn small">Give a value for {bad.map((f) => f.label.toLowerCase()).join(", ")}, or untick it.</p>}
      {!shut && (
        <div className="bulkgroups">
          {BULK_GROUPS.map((g) => (
            <fieldset key={g} className="bulkgroup">
              <legend>{g}</legend>
              {BULK_FIELDS.filter((f) => f.group === g).map((f) => {
                const now = sharedValue(wells, f.key);
                const unit = unitOf(f);
                return (
                  <div key={f.key} className={`bulkrow${on.has(f.key) ? " on" : ""}`}>
                    <input type="checkbox" aria-label={`Change ${f.label.toLowerCase()}`} checked={on.has(f.key)} onChange={() => toggle(f.key)} />
                    <span className="name" title={f.label}>
                      {f.label}
                      {unit ? <span className="muted"> ({unit})</span> : null}
                    </span>
                    {input(f)}
                    <span className="muted small now" title={now === null ? undefined : now === "mixed" ? "The selected wells differ" : shown(f, now.value)}>{now === null ? "" : now === "mixed" ? "now: mixed" : `now: ${shown(f, now.value)}`}</span>
                  </div>
                );
              })}
            </fieldset>
          ))}
        </div>
      )}
    </div>
  );
}

/** The well list kept beside an open well, as desktop evaluation tools do: filter, see each well's category and
 * value, click to switch. Hidden on narrow screens, where Previous and Next do the same job. */
function WellPane({
  wells,
  runs,
  open,
  setOpen,
  filter,
  setFilter,
}: {
  wells: Book["cases"];
  runs: Map<string, CaseRun>;
  open: string;
  setOpen: (id: string) => void;
  filter: string;
  setFilter: (v: string) => void;
}) {
  return (
    <aside className="panel wellpane" aria-label="Wells">
      <input className="search" placeholder="Filter wells" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter wells" />
      <div className="list">
        <table>
          <tbody>
            {wells.map((x) => {
              const r = runs.get(x.id);
              return (
                <tr key={x.id} className={x.id === open ? "on" : ""} onClick={() => setOpen(x.id)} aria-current={x.id === open ? "true" : undefined}>
                  <td className="n" title={x.name}>
                    {x.zone ? "\u2514 " : ""}
                    {x.name}
                  </td>
                  <td>{x.category}</td>
                  <td className="num">{r?.econ ? usd(r.econ.pv["10"] ?? 0) : r?.error ? "!" : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="count">{wells.length} wells, PV10 shown</p>
    </aside>
  );
}
