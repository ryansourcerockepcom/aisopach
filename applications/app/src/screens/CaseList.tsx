// The case list's tools, as in PHDWin's Home ribbon: Sorts (grouped, with counts and totals), Filters (nested all/any
// rules, built-in ones), Search with options, bookmarks (F9), saved views, and a right-click menu on each well.
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  allFilters,
  allSorts,
  type CaseListState,
  type GroupNode,
  isGroup,
  LIST_FIELDS,
  OP_LABEL,
  type Op,
  type Rule,
  type RuleGroup,
  type SavedFilter,
  type SavedSort,
  type SavedView,
  type SearchOpts,
  type SortLevel,
  BUILTIN_VIEWS,
  readViews,
  type ViewLayout,
  viewsFile,
} from "../caselist.ts";
import { usd } from "../format.ts";
import type { CaseRun, WellCase } from "../workbench.ts";

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const uid = () => Math.random().toString(36).slice(2, 9);
const SUMMABLE = LIST_FIELDS.filter((f) => f.kind === "money" || f.kind === "num");

export interface ListToolsProps {
  st: CaseListState;
  setSt: (p: Partial<CaseListState>) => void;
  q: string;
  setQ: (v: string) => void;
  opts: SearchOpts;
  setOpts: (o: SearchOpts) => void;
  onlyMarks: boolean;
  setOnlyMarks: (v: boolean) => void;
  shown: number;
  total: number;
  searchRef?: React.RefObject<HTMLInputElement | null>;
  compact?: boolean;
  /** The screen layout now, and how to change it (views keep it). */
  layout?: ViewLayout;
  applyLayout?: (l: ViewLayout) => void;
  /** Bookmarks: names to list them by, open one, tick them in the list. */
  nameOf?: (id: string) => string | null;
  openCase?: (id: string) => void;
  selectIds?: (ids: string[]) => void;
  /** Scroll the list to the open case (Go To Active). */
  goActive?: () => void;
}

/** Sort, Filter, Search and Views for the case list. */
export function ListTools(p: ListToolsProps) {
  const { st, setSt } = p;
  const [editSort, setEditSort] = useState<SavedSort | null>(null);
  const [editFilter, setEditFilter] = useState<SavedFilter | null>(null);
  const [searchMenu, setSearchMenu] = useState(false);
  const sorts = allSorts(st);
  const filters = allFilters(st);
  const views = st.views ?? [];
  const fav = views.find((v) => v.favorite);
  const [marksOpen, setMarksOpen] = useState(false);
  const applyView = (v: SavedView) => {
    if (!v.builtIn) setSt({ sortId: v.sortId, filterId: v.filterId });
    if (v.layout) p.applyLayout?.(v.layout);
  };
  const saveView = () => {
    const name = prompt("Name this view (it keeps the sort, the filter and the screen layout in use)");
    if (!name?.trim()) return;
    if (BUILTIN_VIEWS.some((b) => b.name.toLowerCase() === name.trim().toLowerCase())) {
      alert("The built-in views can't be overwritten; give the new view another name.");
      return;
    }
    setSt({ views: [...views, { id: uid(), name: name.trim(), sortId: st.sortId ?? null, filterId: st.filterId ?? null, layout: p.layout ?? null }] });
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const marks = st.bookmarks ?? [];
  return (
    <div className={`listtools${p.compact ? " compact" : ""}`}>
      <div className="lt-row">
        <label className="lt-pick" title="Sort (Shift+S)">
          <span>Sort</span>
          <select data-key="sort" value={st.sortId ?? "s:none"} onChange={(e) => setSt({ sortId: e.target.value })}>
            {sorts.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="mini"
          title="Make or change a sort"
          onClick={() => {
            const cur = sorts.find((x) => x.id === st.sortId);
            setEditSort(cur && !cur.id.startsWith("s:") ? cur : { id: "", name: cur?.id.startsWith("s:") && cur.levels.length ? `${cur.name} (mine)` : "", levels: cur?.levels ?? [{ key: "name", dir: "asc" }], sums: cur?.sums ?? ["pv10"] });
          }}
        >
          Sorts…
        </button>
        <label className="lt-pick" title="Filter (Shift+F)">
          <span>Filter</span>
          <select data-key="filter" value={st.filterId ?? ""} onChange={(e) => setSt({ filterId: e.target.value || null })}>
            <option value="">All cases</option>
            {filters.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="mini"
          title="Make or change a filter"
          onClick={() => {
            const cur = filters.find((x) => x.id === st.filterId);
            setEditFilter(cur && !cur.builtIn ? cur : { id: "", name: "", where: cur ? structuredClone(cur.where) : { join: "all", rules: [{ key: "category", op: "is", value: "PDP" }] } });
          }}
        >
          Filters…
        </button>
      </div>
      <div className="lt-row">
        <input
          ref={p.searchRef}
          className="search"
          placeholder="Search (Ctrl+F)"
          value={p.q}
          onChange={(e) => p.setQ(e.target.value)}
          aria-label="Search cases"
        />
        <button type="button" className={`mini${searchMenu ? " on" : ""}`} title="Search options" onClick={() => setSearchMenu((x) => !x)}>
          Aa
        </button>
        <button
          type="button"
          className={`mini${p.onlyMarks ? " on" : ""}`}
          title="Show only bookmarked cases (F9 marks the open one)"
          onClick={() => p.setOnlyMarks(!p.onlyMarks)}
        >
          ★ {(st.bookmarks ?? []).length || ""}
        </button>
        <button type="button" className="mini" title="Manage bookmarks (Ctrl+Shift+B shows only bookmarked)" onClick={() => setMarksOpen(true)} disabled={!marks.length}>
          ★…
        </button>
        {p.goActive && (
          <button type="button" className="mini" title="Go to the open case in the list" onClick={p.goActive}>
            ⌖
          </button>
        )}
        <select
          className="mini"
          aria-label="Views"
          value=""
          onChange={(e) => {
            const v = e.target.value;
            if (v === "save") saveView();
            else if (v === "export") download("views.json", viewsFile(views));
            else if (v === "import") fileRef.current?.click();
            else if (v.startsWith("v:")) {
              const b = BUILTIN_VIEWS.find((x) => x.id === v);
              if (b) applyView(b);
            } else if (v === "fav" && fav) applyView(fav);
            else if (v.startsWith("del:")) setSt({ views: views.filter((x) => x.id !== v.slice(4)) });
            else if (v.startsWith("star:")) setSt({ views: views.map((x) => ({ ...x, favorite: x.id === v.slice(5) })) });
            else {
              const one = views.find((x) => x.id === v);
              if (one) applyView(one);
            }
          }}
        >
          <option value="">Views</option>
          {fav && <option value="fav">★ {fav.name}</option>}
          {views.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
          <optgroup label="Built-in">
            {BUILTIN_VIEWS.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </optgroup>
          <option value="save">Save view as…</option>
          {views.length > 0 && <option value="export">Export views…</option>}
          <option value="import">Import views…</option>
          {views.map((v) => (
            <option key={`s${v.id}`} value={`star:${v.id}`}>
              Make “{v.name}” the favorite
            </option>
          ))}
          {views.map((v) => (
            <option key={`d${v.id}`} value={`del:${v.id}`}>
              Delete view “{v.name}”
            </option>
          ))}
        </select>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept=".json"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          try {
            setSt({ views: [...views, ...readViews(await f.text(), views)] });
          } catch {
            alert("That file isn't a views file.");
          }
          e.target.value = "";
        }}
      />
      {marksOpen && (
        <Dialog title="Bookmarks" close={() => setMarksOpen(false)}>
          <ul className="plain">
            {marks.map((id) => (
              <li key={id} className="row">
                <button type="button" className="link" onClick={() => p.openCase?.(id)}>
                  {p.nameOf?.(id) ?? id}
                </button>
                <button type="button" className="mini" onClick={() => setSt({ bookmarks: marks.filter((x) => x !== id) })}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <div className="row">
            {p.selectIds && (
              <button type="button" onClick={() => p.selectIds?.(marks)}>
                Select them in the list
              </button>
            )}
            <button type="button" onClick={() => setSt({ bookmarks: [] })}>
              Remove all (Shift+F9)
            </button>
          </div>
        </Dialog>
      )}
      {searchMenu && (
        <div className="lt-row lt-opts">
          <label className="check">
            <input type="checkbox" checked={!!p.opts.caseSensitive} onChange={(e) => p.setOpts({ ...p.opts, caseSensitive: e.target.checked })} />
            Match case
          </label>
          <label className="check">
            <input type="checkbox" checked={!!p.opts.wholeWord} onChange={(e) => p.setOpts({ ...p.opts, wholeWord: e.target.checked })} />
            Whole word
          </label>
          <select
            aria-label="Search in"
            value={p.opts.columns?.[0] ?? ""}
            onChange={(e) => p.setOpts({ ...p.opts, columns: e.target.value ? [e.target.value] : [] })}
          >
            <option value="">Name, API, field, lease, operator</option>
            {LIST_FIELDS.filter((f) => f.kind === "text").map((f) => (
              <option key={f.key} value={f.key}>
                Only {f.label.toLowerCase()}
              </option>
            ))}
          </select>
        </div>
      )}
      {(st.filterId || p.q || p.onlyMarks) && (
        <p className="lt-note">
          {p.shown} of {p.total} cases shown.{" "}
          <button
            type="button"
            className="link"
            onClick={() => {
              setSt({ filterId: null });
              p.setQ("");
              p.setOnlyMarks(false);
            }}
          >
            Show all
          </button>
        </p>
      )}
      {editSort && (
        <SortEditor
          value={editSort}
          close={() => setEditSort(null)}
          save={(s) => {
            const mine = st.sorts ?? [];
            const next = s.id ? mine.map((x) => (x.id === s.id ? s : x)) : [...mine, { ...s, id: uid() }];
            const id = s.id || next[next.length - 1]!.id;
            setSt({ sorts: next, sortId: id });
            setEditSort(null);
          }}
          remove={
            editSort.id
              ? () => {
                  setSt({ sorts: (st.sorts ?? []).filter((x) => x.id !== editSort.id), sortId: null });
                  setEditSort(null);
                }
              : undefined
          }
        />
      )}
      {editFilter && (
        <FilterEditor
          value={editFilter}
          close={() => setEditFilter(null)}
          save={(f) => {
            const mine = st.filters ?? [];
            const next = f.id ? mine.map((x) => (x.id === f.id ? f : x)) : [...mine, { ...f, id: uid() }];
            setSt({ filters: next, filterId: f.id || next[next.length - 1]!.id });
            setEditFilter(null);
          }}
          remove={
            editFilter.id
              ? () => {
                  setSt({ filters: (st.filters ?? []).filter((x) => x.id !== editFilter.id), filterId: null });
                  setEditFilter(null);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

function Dialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [close]);
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal-box">
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

function SortEditor({ value, save, close, remove }: { value: SavedSort; save: (s: SavedSort) => void; close: () => void; remove?: () => void }) {
  const [s, setS] = useState<SavedSort>(structuredClone(value));
  const setLevel = (i: number, p: Partial<SortLevel>) => setS({ ...s, levels: s.levels.map((l, j) => (j === i ? { ...l, ...p } : l)) });
  const move = (i: number, d: number) => {
    const xs = [...s.levels];
    const [x] = xs.splice(i, 1);
    xs.splice(i + d, 0, x!);
    setS({ ...s, levels: xs });
  };
  return (
    <Dialog title="Sort" close={close}>
      <label className="field">
        <span>Name</span>
        <input autoFocus value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} placeholder="e.g. Field, category, value" />
      </label>
      <table className="grid compact">
        <thead>
          <tr>
            <th>By</th>
            <th>Direction</th>
            <th>Group the list</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {s.levels.map((l, i) => (
            <tr key={i}>
              <td>
                <select value={l.key} onChange={(e) => setLevel(i, { key: e.target.value })}>
                  {LIST_FIELDS.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <select value={l.dir} onChange={(e) => setLevel(i, { dir: e.target.value as "asc" | "desc" })}>
                  <option value="asc">A to Z, low to high</option>
                  <option value="desc">Z to A, high to low</option>
                </select>
              </td>
              <td>
                <input type="checkbox" checked={!!l.group} onChange={(e) => setLevel(i, { group: e.target.checked })} aria-label="Group" />
              </td>
              <td className="nowrap">
                <button type="button" className="mini" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Up">
                  ↑
                </button>
                <button type="button" className="mini" disabled={i === s.levels.length - 1} onClick={() => move(i, 1)} aria-label="Down">
                  ↓
                </button>
                <button type="button" className="link" onClick={() => setS({ ...s, levels: s.levels.filter((_, j) => j !== i) })}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" onClick={() => setS({ ...s, levels: [...s.levels, { key: "name", dir: "asc" }] })}>
        Add a level
      </button>
      <h3>Totals on each group</h3>
      <div className="checks">
        {SUMMABLE.map((f) => (
          <label key={f.key} className="check">
            <input
              type="checkbox"
              checked={(s.sums ?? []).includes(f.key)}
              onChange={(e) => setS({ ...s, sums: e.target.checked ? [...(s.sums ?? []), f.key] : (s.sums ?? []).filter((x) => x !== f.key) })}
            />
            {f.label}
          </label>
        ))}
      </div>
      <div className="row end">
        {remove && (
          <button type="button" className="link danger" onClick={remove}>
            Delete this sort
          </button>
        )}
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={!s.name.trim() || !s.levels.length} onClick={() => save(s)}>
          Save and apply
        </button>
      </div>
    </Dialog>
  );
}

function RuleEditor({ g, set, depth }: { g: RuleGroup; set: (g: RuleGroup) => void; depth: number }) {
  const put = (i: number, x: Rule | RuleGroup) => set({ ...g, rules: g.rules.map((r, j) => (j === i ? x : r)) });
  return (
    <div className={`rulegroup d${depth}`}>
      <div className="row">
        <select value={g.join} onChange={(e) => set({ ...g, join: e.target.value as "all" | "any" })} aria-label="Join">
          <option value="all">All of these</option>
          <option value="any">Any of these</option>
        </select>
      </div>
      {g.rules.map((r, i) =>
        isGroup(r) ? (
          <div key={i} className="row">
            <RuleEditor g={r} set={(x) => put(i, x)} depth={depth + 1} />
            <button type="button" className="link" onClick={() => set({ ...g, rules: g.rules.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
        ) : (
          <div key={i} className="row rule">
            <select value={r.key} onChange={(e) => put(i, { ...r, key: e.target.value })} aria-label="Field">
              {LIST_FIELDS.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </select>
            <select value={r.op} onChange={(e) => put(i, { ...r, op: e.target.value as Op })} aria-label="Test">
              {(Object.keys(OP_LABEL) as Op[]).map((o) => (
                <option key={o} value={o}>
                  {OP_LABEL[o]}
                </option>
              ))}
            </select>
            {r.op !== "blank" && r.op !== "notBlank" && <input value={r.value ?? ""} onChange={(e) => put(i, { ...r, value: e.target.value })} aria-label="Value" />}
            <button type="button" className="link" onClick={() => set({ ...g, rules: g.rules.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
        ),
      )}
      <div className="row">
        <button type="button" className="mini" onClick={() => set({ ...g, rules: [...g.rules, { key: "name", op: "contains", value: "" }] })}>
          + Condition
        </button>
        {depth < 3 && (
          <button type="button" className="mini" onClick={() => set({ ...g, rules: [...g.rules, { join: g.join === "all" ? "any" : "all", rules: [] }] })}>
            + Group of conditions
          </button>
        )}
      </div>
    </div>
  );
}

function FilterEditor({ value, save, close, remove }: { value: SavedFilter; save: (f: SavedFilter) => void; close: () => void; remove?: () => void }) {
  const [f, setF] = useState<SavedFilter>(structuredClone(value));
  return (
    <Dialog title="Filter" close={close}>
      <label className="field">
        <span>Name</span>
        <input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Proved Spraberry over $1MM" />
      </label>
      <RuleEditor g={f.where} set={(where) => setF({ ...f, where })} depth={0} />
      <p className="muted small">Numbers can be typed with % or $; percentages like WI take 50% or 0.5.</p>
      <div className="row end">
        {remove && (
          <button type="button" className="link danger" onClick={remove}>
            Delete this filter
          </button>
        )}
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={!f.name.trim()} onClick={() => save(f)}>
          Save and apply
        </button>
      </div>
    </Dialog>
  );
}

export interface RowMenuAction {
  label: string;
  run: () => void;
  danger?: boolean;
  key?: string;
}

/** A right-click menu at the pointer. */
export function RowMenu({ at, items, close }: { at: { x: number; y: number }; items: RowMenuAction[]; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) close();
    };
    window.addEventListener("keydown", k);
    window.addEventListener("mousedown", k);
    return () => {
      window.removeEventListener("keydown", k);
      window.removeEventListener("mousedown", k);
    };
  }, [close]);
  return (
    <div ref={ref} className="rowmenu" role="menu" style={{ left: at.x, top: at.y }}>
      {items.map((a) => (
        <button
          key={a.label}
          type="button"
          role="menuitem"
          className={a.danger ? "danger" : ""}
          onClick={() => {
            close();
            a.run();
          }}
        >
          <span>{a.label}</span>
          {a.key && <kbd>{a.key}</kbd>}
        </button>
      ))}
    </div>
  );
}

/** The grouped list beside an open well: group headers with counts and totals, then wells. */
export function CaseTree({
  tree,
  runs,
  open,
  marks,
  closed,
  toggle,
  onOpen,
  onMenu,
}: {
  tree: GroupNode;
  runs: Map<string, CaseRun>;
  open: string | null;
  marks: Set<string>;
  closed: Set<string>;
  toggle: (id: string) => void;
  onOpen: (id: string) => void;
  onMenu: (c: WellCase, at: { x: number; y: number }) => void;
}) {
  const rows: ReactNode[] = [];
  const walk = (n: GroupNode) => {
    if (n.depth > 0 || n.children.length) {
      if (n.depth > 0) {
        const shut = closed.has(n.id);
        rows.push(
          <tr key={`g${n.id}`} className={`grp d${n.depth}`} onClick={() => toggle(n.id)}>
            <td className="n" colSpan={2} style={{ paddingLeft: 4 + (n.depth - 1) * 12 }}>
              <span className="caret">{shut ? "▸" : "▾"}</span> {n.label} <span className="muted">({n.count})</span>
            </td>
            <td className="num">{n.sums.pv10 != null ? usd(n.sums.pv10) : ""}</td>
          </tr>,
        );
        if (shut) return;
      }
    }
    for (const x of n.cases) {
      const r = runs.get(x.id);
      rows.push(
        <tr
          key={x.id}
          className={`${x.id === open ? "on" : ""}${marks.has(x.id) ? " marked" : ""}`}
          onClick={() => onOpen(x.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            onMenu(x, { x: e.clientX, y: e.clientY });
          }}
          aria-current={x.id === open ? "true" : undefined}
          data-case={x.id}
        >
          <td className="n" title={x.name} style={{ paddingLeft: 6 + Math.max(0, n.depth) * 12 }}>
            {marks.has(x.id) ? <span className="star">★</span> : null}
            {x.zone ? "└ " : ""}
            {x.name}
          </td>
          <td>{x.category}</td>
          <td className="num">{r?.econ ? usd(r.econ.pv["10"] ?? 0) : r?.error ? "!" : ""}</td>
        </tr>,
      );
    }
    for (const c of n.children) walk(c);
  };
  walk(tree);
  return (
    <table>
      <tbody>{rows}</tbody>
    </table>
  );
}
