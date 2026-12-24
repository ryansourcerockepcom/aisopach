// The small parts every Corestake screen is made of: fields, tables, dialogs, and what the screens share.

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ProjectValue } from "../../corestake/modeling.ts";
import type { Action, DocFile, Holder, Ledgerbook } from "../../corestake/model.ts";
import { type Cell, show, type Table, totalRow } from "../../corestake/reports.ts";
import type { Session } from "../../live/auth.ts";

export const PRODUCT = "Corestake";
/** The data rooms inside it. */
export const KEYSTONE = "Keystone";
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export type Tab = "overview" | "resolutions" | "desk" | "interests" | "banks" | "docs" | "rooms" | "cap" | "holders" | "securities" | "transfers" | "ledger" | "distributions" | "votes" | "messages" | "modeling" | "reports" | "setup";
/** What a screen opens on: a holder, or a message to start. */
export interface Aim {
  holder?: string;
  /** A position to transfer. */
  sec?: string;
  template?: string;
  only?: string[];
  meetingId?: string;
  distributionId?: string;
  report?: string;
  /** A holder's request, a transfer, a property, a document or a data room to open. */
  request?: string;
  transfer?: string;
  property?: string;
  room?: string;
  /** A resolution to open. */
  resolution?: string;
}
export interface Ctx {
  book: Ledgerbook;
  on: string;
  by: string;
  session: Session | null;
  /** Emails and holder pages work: signed in, with a server. */
  live: boolean;
  /** The server's name for this company. */
  sid: () => string;
  /** Who this is on the desk. */
  me: string;
  /** This person's own company, not one they work on for someone else. */
  mine: boolean;
  files: {
    /** Stores a file and says how to name it. */
    put: (f: File) => Promise<DocFile>;
    /** Shows it in a new tab, or saves it. */
    open: (id: string, name: string, save?: boolean) => Promise<void>;
    /** The bytes of a stored file, to put in a download with others. */
    get: (id: string) => Promise<Uint8Array>;
    drop: (id: string) => Promise<void>;
  };
  /** Emails people a short note with the sign-in address. Says why when it did not work. */
  note: (emails: { to: string; subject: string; text: string }[]) => Promise<string | null>;
  projects: ProjectValue[];
  /** Changes anything that is not a ledger entry, with a line for the activity record. */
  change: (f: (b: Ledgerbook) => Ledgerbook, about?: string, what?: string) => void;
  /** Writes ledger entries. Says why when they do not work, and then nothing is written. */
  post: (acts: (Action & { date: string; memo?: string })[]) => string | null;
  /** Swaps in a book another function worked out. */
  replace: (b: Ledgerbook) => void;
  /** Saves to the server now; false when it did not work. */
  flush: () => Promise<boolean>;
  go: (t: Tab, aim?: Aim) => void;
  aim: Aim;
  say: (s: string) => void;
}

export const N = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 6 });
export const usd = (x: number, d = 2) => `${x < 0 ? "-" : ""}$${Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
export const price = (x: number) => `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
export const pct = (x: number) => `${x.toFixed(2)}%`;
export const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "company";

export function Field({ label, children, wide, hint }: { label: string; children: ReactNode; wide?: boolean; hint?: string }) {
  return (
    <label className={`lrfield${wide ? " wide" : ""}`}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
export function Text({ label, value, set, wide, hint, type = "text", placeholder, list }: { label: string; value: string; set: (v: string) => void; wide?: boolean; hint?: string; type?: string; placeholder?: string; list?: string }) {
  return (
    <Field label={label} wide={wide} hint={hint}>
      <input type={type} value={value} onChange={(e) => set(e.target.value)} placeholder={placeholder} list={list} />
    </Field>
  );
}
/** A number box that keeps what is being typed until it reads as a number. */
export function Num({ label, value, set, hint, blank, plain }: { label: string; value: number | null; set: (v: number) => void; hint?: string; blank?: string; plain?: boolean }) {
  const text = (v: number | null) => (v == null || (v === 0 && blank != null) ? "" : v.toLocaleString("en-US", { maximumFractionDigits: 8, useGrouping: !plain }));
  const [s, setS] = useState(text(value));
  const mine = useRef(value);
  useEffect(() => {
    if (value !== mine.current) {
      mine.current = value;
      setS(text(value));
    }
  }, [value]);
  return (
    <Field label={label} hint={hint}>
      <input
        inputMode="decimal"
        value={s}
        placeholder={blank}
        onChange={(e) => {
          setS(e.target.value);
          const v = Number(e.target.value.replace(/[$,\s%]/g, ""));
          if (Number.isFinite(v)) {
            mine.current = v;
            set(v);
          }
        }}
        onBlur={() => setS(text(mine.current))}
      />
    </Field>
  );
}
export function Pick<T extends string>({ label, value, set, options, wide, hint }: { label: string; value: T; set: (v: T) => void; options: readonly (readonly [T, string])[]; wide?: boolean; hint?: string }) {
  return (
    <Field label={label} wide={wide} hint={hint}>
      <select value={value} onChange={(e) => set(e.target.value as T)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </Field>
  );
}
export function Tick({ label, on, set }: { label: ReactNode; on: boolean; set: (v: boolean) => void }) {
  return (
    <label className="lrtick">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}
/** A holder picked by typing part of the name. */
export function HolderPick({ label, book, value, set, only }: { label: string; book: Ledgerbook; value: string; set: (id: string) => void; only?: (h: Holder) => boolean }) {
  const list = useMemo(() => book.holders.filter((h) => !only || only(h)).sort((a, b) => a.name.localeCompare(b.name)), [book.holders, only]);
  return <Pick label={label} wide value={value} set={set} options={[["", "Pick a holder"], ...list.map((h) => [h.id, h.name] as const)]} />;
}

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`lrdialog${wide ? " wide" : ""}`}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close">
          Close
        </button>
      </header>
      {children}
    </dialog>
  );
}
export const Why = ({ children }: { children: ReactNode }) =>
  children ? (
    <p className="lrerr" role="alert">
      {children}
    </p>
  ) : null;
export function Tag({ kind, children }: { kind?: "good" | "bad" | "warn" | "soft"; children: ReactNode }) {
  return <span className={`lrtag ${kind ?? ""}`}>{children}</span>;
}
export function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="kpi">
      <span className="label">{label}</span>
      <span className="num">{value}</span>
      {sub && <small className="lrdim">{sub}</small>}
    </div>
  );
}
export const Empty = ({ children }: { children: ReactNode }) => <p className="lrempty">{children}</p>;

const PAGE = 100;
/** A report as a table on screen: click a heading to sort, type to find. */
export function TableView({ t, open, find = true }: { t: Table; open?: (row: Cell[]) => void; find?: boolean }) {
  const [sort, setSort] = useState<{ i: number; up: boolean } | null>(null);
  const [q, setQ] = useState("");
  const [max, setMax] = useState(PAGE);
  const rows = useMemo(() => {
    const w = q.trim().toLowerCase();
    const r = w ? t.rows.filter((x) => x.some((c) => typeof c === "string" && c.toLowerCase().includes(w))) : [...t.rows];
    if (sort)
      r.sort((a, b) => {
        const [x, y] = [a[sort.i] ?? null, b[sort.i] ?? null];
        const d = x === null || y === null ? Number(x === null) - Number(y === null) : typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true });
        return sort.up ? d : -d;
      });
    return r;
  }, [t, sort, q]);
  const foot = q ? null : totalRow(t);
  const num = (i: number) => ["int", "money", "price", "pct", "decimal"].includes(t.cols[i]!.kind);
  return (
    <div className="lrtable">
      {find && t.rows.length > 12 && <input className="lrfind" type="search" placeholder="Find in this table" aria-label="Find in this table" value={q} onChange={(e) => setQ(e.target.value)} />}
      <div className="lrscroll">
        <table className="grid">
          <thead>
            <tr>
              {t.cols.map((c, i) => (
                <th key={`${c.head}${i}`} className={num(i) ? "n" : ""} aria-sort={sort?.i === i ? (sort.up ? "ascending" : "descending") : undefined}>
                  <button type="button" className="lrsort" onClick={() => setSort((s) => (s?.i === i ? (s.up ? { i, up: false } : null) : { i, up: !num(i) }))}>
                    {c.head}
                    {sort?.i === i ? (sort.up ? " ▲" : " ▼") : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, max).map((r, k) => (
              <tr key={k}>
                {r.map((c, i) => (
                  <td key={i} className={num(i) ? "n" : t.cols[i]!.kind === "long" ? "long" : ""}>
                    {i === 0 && open && c ? (
                      <button type="button" className="lrlink" onClick={() => open(r)}>
                        {show(c, t.cols[i]!.kind)}
                      </button>
                    ) : (
                      show(c, t.cols[i]!.kind)
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {foot && (
            <tfoot>
              <tr>
                {foot.map((c, i) => (
                  <td key={i} className={num(i) ? "n" : ""}>
                    {show(c, t.cols[i]!.kind)}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {!rows.length && <Empty>Nothing to show.</Empty>}
      {rows.length > max && (
        <button type="button" onClick={() => setMax((m) => m + 500)}>
          Show more ({N(rows.length - max)} left)
        </button>
      )}
      {t.notes.length > 0 && (
        <ul className="lrnotes">
          {t.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Picks files from the computer. */
export function FileButton({ children, onFiles, many, primary, disabled }: { children: ReactNode; onFiles: (f: File[]) => void; many?: boolean; primary?: boolean; disabled?: boolean }) {
  return (
    <label className={`lrfile button${primary ? " primary" : ""}${disabled ? " off" : ""}`}>
      {children}
      <input
        type="file"
        multiple={many}
        disabled={disabled}
        onChange={(e) => {
          const f = [...(e.target.files ?? [])];
          e.target.value = "";
          if (f.length) onFiles(f);
        }}
      />
    </label>
  );
}
