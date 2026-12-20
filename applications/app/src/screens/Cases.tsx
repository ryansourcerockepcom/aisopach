import { childCase } from "../prospects.ts";
import { currentLayout, setLayout } from "../graphs.ts";
import { membersOf } from "../units.ts";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type CaseListState, dupName, flatten, type GroupNode, listOf, listState, nextBookmark, type SearchOpts, toggleBookmark, withListState } from "../caselist.ts";
import { newUnit, UNIT_LABEL, UNIT_SHORT, type UnitType } from "../units.ts";
import { CaseTree, ListTools, RowMenu, type RowMenuAction } from "./CaseList.tsx";
import { IRR_CEILING, RESOURCE_CATEGORIES, RESOURCE_CATEGORY_LABEL } from "../engine/engine.ts";
import { boe, boeUnit, currencySymbol, getDisplay, pct, priceFromDisplay, priceText, priceUnit, usd } from "../format.ts";
import { Term } from "../help.tsx";
import { BULK_FIELDS, BULK_GROUPS, type BulkField, bulkEditMany, copyWell, newWell, sharedValue } from "../wells.ts";
import { type Book, type CaseRun, isCostFree, type WellCase } from "../workbench.ts";
import { addZone, removeZone, wellOf } from "../zones.ts";
import { WellDetail } from "./WellDetail.tsx";
import { download } from "./Reports.tsx";
import { applyProjection, projectionCsv, readProjectionCsv } from "../projcsv.ts";
import { caseListCsv } from "../caselist.ts";
import { hurdleFails, hurdlesFor, keyOf, pressed } from "../prefs.ts";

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
  const [opts, setOpts] = useState<SearchOpts>({});
  const [onlyMarks, setOnlyMarks] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{ c: WellCase; at: { x: number; y: number } } | null>(null);
  const [paneHidden, setPaneHidden] = useState(() => localStorage.getItem("caselist-hidden") === "1");
  const searchRef = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(startPicked ?? []));
  // The bulk-change panel opens on request, so ticking a well never pushes the list down under the pointer.
  const [bulkOpen, setBulkOpen] = useState(false);
  const [groupName, setGroupName] = useState("");
  const c = book.cases.find((x) => x.id === open);
  const st = listState(book);
  const setSt = (p: Partial<CaseListState>) => setBook((b) => withListState(b, p));
  const marks = new Set(st.bookmarks ?? []);
  // A well opened from a field or lease keeps to it; otherwise the whole project, through the sort and filter.
  const byId = new Map(book.cases.map((x) => [x.id, x]));
  const base = scope ? scope.ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])) : book.cases;
  const { tree, kept } = listOf(base, runs, st, filter, opts, onlyMarks);
  // Wells the engine could not run come first when the list is unsorted, so nothing that needs attention hides.
  const plain = (st.sortId ?? "s:none") === "s:none";
  const ordered = plain ? [...kept].sort((a, b) => Number(!!runs.get(b.id)?.error) - Number(!!runs.get(a.id)?.error)) : flatten(tree);
  const shown = ordered;
  const treeShown = plain ? { ...tree, cases: ordered } : tree;
  const dup = (x: WellCase) => {
    const n = { ...copyWell(x), name: dupName(x.name) };
    setBook((b) => ({ ...b, cases: [...b.cases, n] }));
    return n;
  };
  const del = (x: WellCase) => {
    if (!confirm(`Delete ${x.name}? This cannot be undone.`)) return;
    setBook((b) => (x.zone ? removeZone(b, x.id) : { ...b, cases: b.cases.filter((y) => y.id !== x.id && wellOf(b, y).id !== x.id) }));
    if (open === x.id) setOpen(x.zone ? x.zone.parentId : null);
  };
  const order = c && shown.some((x) => x.id === c.id) ? shown : book.cases;
  const i = c ? order.findIndex((x) => x.id === c.id) : -1;
  const step = (d: number) => {
    const n = order[(i + d + order.length) % order.length];
    if (n) setOpen(n.id);
  };
  const keyRef = useRef({ c, step, st, order, setSt });
  keyRef.current = { c, step, st, order, setSt };
  // PHDWin's keys: Page Up/Down step through the list, F9 bookmarks, Ctrl+F searches, Ctrl+Shift+L hides the list.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keyRef.current;
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (!k.c) return;
      if ((pressed(e, "list.next") || pressed(e, "list.prev")) && !typing) {
        e.preventDefault();
        k.step(pressed(e, "list.next") ? 1 : -1);
      } else if (e.key === "F9" && e.shiftKey && !e.ctrlKey) {
        // Shift+F9 clears every bookmark.
        e.preventDefault();
        k.setSt({ bookmarks: [] });
      } else if (pressed(e, "list.nextBookmark") || (keyOf("list.nextBookmark") === "Ctrl+F9" && e.key === "F9" && e.ctrlKey && e.shiftKey)) {
        e.preventDefault();
        const ids = k.order.map((x) => x.id);
        const n = nextBookmark(ids, k.st.bookmarks ?? [], k.c.id, e.shiftKey ? -1 : 1);
        if (n) setOpen(n);
      } else if (pressed(e, "list.bookmark") && !(typing && e.key.length === 1)) {
        e.preventDefault();
        k.setSt({ bookmarks: toggleBookmark(k.st, k.c.id) });
      } else if (pressed(e, "list.search")) {
        e.preventDefault();
        setPaneHidden(false);
        setTimeout(() => searchRef.current?.focus(), 0);
      } else if (pressed(e, "list.toggle")) {
        e.preventDefault();
        setPaneHidden((h) => {
          localStorage.setItem("caselist-hidden", h ? "0" : "1");
          return !h;
        });
      } else if (pressed(e, "list.onlyBookmarks")) {
        e.preventDefault();
        setOnlyMarks((x) => !x);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);
  const menuItems = (x: WellCase): RowMenuAction[] => [
    { label: "Open", run: () => setOpen(x.id) },
    { label: marks.has(x.id) ? "Remove bookmark" : "Add bookmark", key: "F9", run: () => setSt({ bookmarks: toggleBookmark(st, x.id) }) },
    { label: "Duplicate", run: () => setOpen(dup(x).id) },
    ...(x.interest && x.interest !== "wi"
      ? []
      : [
          {
            label: "Create recompletion (behind-pipe zone)",
            run: () => {
              const { zone } = addZone(book, x, runs);
              setBook((b) => ({ ...b, cases: [...b.cases, zone] }));
              setOpen(zone.id);
            },
          },
        ]),
    ...(x.unit
      ? [
          {
            label: "Select all children (the group's members)",
            run: () => setPicked(new Set([x.id, ...membersOf(book, x.unit!).map((m) => m.id)])),
          },
        ]
      : []),
    {
      label: "Select its zones too",
      run: () => setPicked(new Set([x.id, ...book.cases.filter((y) => y.zone && wellOf(book, y).id === x.id).map((y) => y.id)])),
    },
    { label: "Delete", danger: true, run: () => del(x) },
  ];
  const tools = (compact: boolean) => (
    <ListTools
      st={st}
      setSt={setSt}
      q={filter}
      setQ={setFilter}
      opts={opts}
      setOpts={setOpts}
      onlyMarks={onlyMarks}
      setOnlyMarks={setOnlyMarks}
      shown={kept.length}
      total={base.length}
      searchRef={searchRef}
      compact={compact}
      layout={{ graphs: currentLayout(), list: !paneHidden }}
      applyLayout={(l) => {
        setLayout(l.graphs);
        localStorage.setItem("caselist-hidden", l.list ? "0" : "1");
        setPaneHidden(!l.list);
      }}
      nameOf={(id) => book.cases.find((x) => x.id === id)?.name ?? null}
      openCase={setOpen}
      selectIds={(ids) => setPicked(new Set(ids))}
      goActive={
        c
          ? () => {
              setOnlyMarks(false);
              setTimeout(() => document.querySelector(`[data-case="${CSS.escape(c.id)}"]`)?.scrollIntoView({ block: "center" }), 0);
            }
          : undefined
      }
    />
  );
  const toggle = (id: string) =>
    setClosed((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  if (c) {
    return (
      <div className={`wellsplit${paneHidden ? " nopane" : ""}`}>
        {!paneHidden && (
          <aside className="panel wellpane" aria-label="Cases">
            {tools(true)}
            <div className="list">
              <CaseTree
                tree={treeShown}
                runs={runs}
                open={c.id}
                marks={marks}
                closed={closed}
                toggle={toggle}
                onOpen={setOpen}
                onMenu={(x, at) => setMenu({ c: x, at })}
              />
            </div>
            <p className="count">
              {kept.length} cases · PV10 · <kbd>PgUp</kbd>/<kbd>PgDn</kbd> step · <kbd>F9</kbd> bookmark
            </p>
          </aside>
        )}
        {menu && <RowMenu at={menu.at} items={menuItems(menu.c)} close={() => setMenu(null)} />}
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
        addChild={
          c.unit
            ? undefined
            : (linked) => {
                const kid = childCase(c, linked);
                setBook((b) => ({ ...b, cases: [...b.cases, kid] }));
                setOpen(kid.id);
              }
        }
        copy={() => setOpen(dup(c).id)}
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
  const rowsOf = (n: GroupNode, out: ReactNode[] = []): ReactNode[] => {
    if (n.depth > 0) {
      const shut = closed.has(n.id);
      out.push(
        <tr key={`g${n.id}`} className={`grp d${n.depth}`} onClick={() => toggle(n.id)}>
          <td />
          <td colSpan={4} style={{ paddingLeft: 6 + (n.depth - 1) * 16 }}>
            <span className="caret">{shut ? "▸" : "▾"}</span> <b>{n.label}</b> <span className="muted">({n.count})</span>
          </td>
          <td>{n.sums.netBoe != null ? boe(n.sums.netBoe) : ""}</td>
          <td>{n.sums.pv10 != null ? usd(n.sums.pv10) : ""}</td>
          <td />
        </tr>,
      );
      if (shut) return out;
    }
    for (const x of n.cases) {
      const r = runs.get(x.id);
      out.push(
        <tr
          key={x.id}
          className={marks.has(x.id) ? "marked" : ""}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ c: x, at: { x: e.clientX, y: e.clientY } });
          }}
        >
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
          <td style={{ paddingLeft: 6 + Math.max(0, n.depth) * 16 }}>
            {marks.has(x.id) ? <span className="star">★ </span> : null}
            <button type="button" className="link" onClick={() => setOpen(x.id)}>
              {x.name}
            </button>
            {(() => {
              const f = hurdleFails(runs.get(x.id), hurdlesFor(x, book.settings));
              return f.length ? (
                <span className="badge warn" title={`Misses the project's hurdles: ${f.join(", ")}`}>
                  below hurdle
                </span>
              ) : null;
            })()}
            <div className="muted small">{x.api}</div>
          </td>
          <td>
            <Term k={x.category}>{x.category}</Term>
          </td>
          <td>{isCostFree(x) ? `${x.interest === "orri" ? "ORRI" : "Royalty"} ${pct(x.nri)}` : `${pct(x.wi)} / ${pct(x.nri)}`}</td>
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
        </tr>,
      );
    }
    for (const ch of n.children) rowsOf(ch, out);
    return out;
  };
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Wells</p>
          <h1>{book.cases.length} wells and projects</h1>
          <p className="muted">
            {failing
              ? `${failing} need${failing === 1 ? "s" : ""} attention: the engine could not forecast ${failing === 1 ? "it" : "them"}. They are listed first.`
              : "Every well has a forecast. Click one to see it, change its forecast, costs or interest. Right-click a well for more."}
          </p>
        </div>
      </section>
      <section className="panel">
        {tools(false)}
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
          <button type="button" onClick={() => setPicked((p) => new Set(shown.filter((x) => !p.has(x.id)).map((x) => x.id)))}>
            Invert selection
          </button>
          <span className="sep" />
          <button type="button" onClick={() => download(`case-list-${book.settings.asOf}.csv`, caseListCsv(shown, runs), "text/csv")} title="The list as shown, every column, for Excel">
            List to CSV
          </button>
          <button
            type="button"
            onClick={() => download(`projections-${book.settings.asOf}.csv`, projectionCsv(picked.size ? shown.filter((x) => picked.has(x.id)) : shown, runs, (x) => x.startMonth ?? ""), "text/csv")}
            title="Each well's qi, Di, b and Dmin by stream (ticked wells, or all shown), to change in Excel and read back"
          >
            Projections to CSV
          </button>
          <label className="button" title="Read a projections CSV back: changed rows are saved as set by hand">
            Read projections
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try {
                  const r = readProjectionCsv(await f.text(), book.cases, runs);
                  const msg = `${r.changes.length} stream${r.changes.length === 1 ? "" : "s"} changed${r.skipped.length ? `, ${r.skipped.length} lines skipped:\n${r.skipped.slice(0, 8).join("\n")}` : ""}.`;
                  if (!r.changes.length) return void alert(`Nothing to change. ${msg}`);
                  if (!confirm(`${msg}\n\nSave these as set by hand?`)) return;
                  setBook((b) => ({
                    ...b,
                    cases: b.cases.map((x) => r.changes.filter((ch) => ch.id === x.id).reduce((w, ch) => applyProjection(w, ch), x)),
                  }));
                } catch (err) {
                  alert(err instanceof Error ? err.message : String(err));
                }
              }}
            />
          </label>
          {/* Always in place (disabled until a well is ticked), so ticking never moves the list under the pointer. */}
          <button type="button" className="link" disabled={!picked.size} onClick={() => setPicked(new Set())}>
            Clear selection
          </button>
          <button type="button" className={bulkOpen ? "on" : ""} disabled={!picked.size} aria-expanded={bulkOpen} onClick={() => setBulkOpen(!bulkOpen)}>
            Change {picked.size || ""} ticked…
          </button>
          <input
            disabled={!picked.size}
            type="text"
            className="mini"
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
            placeholder="Group name (optional)"
            aria-label="Name for the new group case"
          />
          <select
            value=""
            disabled={!picked.size}
            aria-label="Make a group case from the selected wells"
            onChange={(e) => {
              const t = e.target.value as UnitType;
              if (!t) return;
              const name = groupName.trim() || `${UNIT_SHORT[t]} ${book.cases.filter((x) => x.unit).length + 1}`;
              const u = newUnit(book, t, [...picked], name);
              setBook((b) => ({ ...b, cases: [...b.cases, u] }));
              setPicked(new Set());
              setGroupName("");
              setOpen(u.id);
            }}
          >
            <option value="">Make a group case from {picked.size || "ticked wells"}…</option>
            {(Object.keys(UNIT_LABEL) as UnitType[]).map((t) => (
              <option key={t} value={t}>
                {UNIT_LABEL[t]}
              </option>
            ))}
          </select>
          <span className="muted small grow">Tick wells, then "Change … ticked" to set any of their inputs across all of them at once.</span>
        </div>
        {picked.size > 0 && bulkOpen && (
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
      {menu && <RowMenu at={menu.at} items={menuItems(menu.c)} close={() => setMenu(null)} />}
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
          <tbody>{rowsOf(treeShown)}</tbody>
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
