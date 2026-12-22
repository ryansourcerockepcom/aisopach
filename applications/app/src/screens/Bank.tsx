import { useMemo, useState } from "react";
import {
  BANK_CATEGORIES,
  type BankTerms,
  type Booking,
  borrowingBase,
  DEFAULT_BANK,
  lookback,
  makeBooking,
  rollforward,
} from "../banks.ts";
import type { RollLine } from "../engine/analysis.ts";
import { RESOURCE_CATEGORY_LABEL } from "../engine/engine.ts";
import { boe, boeUnit, getDisplay, pct, priceFromDisplay, priceToDisplay, priceUnit, usd } from "../format.ts";
import { Answer, Term } from "../help.tsx";
import { canChange, lockBooking } from "../audit.ts";
import { backupJson } from "../reports.ts";
import type { Book, CaseRun } from "../workbench.ts";
import { download } from "../exportgate.ts";
import { Disclaimer } from "./Disclaimer.tsx";

type View = "base" | "roll" | "lookback";
const VIEWS: [View, string][] = [
  ["base", "Borrowing base"],
  ["roll", "What changed since a booking"],
  ["lookback", "Lookback"],
];

export function BankScreen({
  book,
  setBook,
  runs,
  onOpen,
  who,
  initialView,
}: {
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  runs: Map<string, CaseRun>;
  onOpen: (id: string) => void;
  who: string;
  initialView?: string;
}) {
  const [view, setView] = useState<View>(VIEWS.some(([k]) => k === initialView) ? (initialView as View) : "base");
  const [lockNew, setLockNew] = useState(false);
  const bookings = book.bookings ?? [];
  const [chosen, setChosen] = useState<string>("");
  const booking = bookings.find((b) => b.id === chosen) ?? bookings.filter((b) => b.asOf < book.settings.asOf).at(-1);
  const [name, setName] = useState("");
  const [saved, setSaved] = useState<string | null>(null);

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Banks and bookings</p>
          <h1>What a lender will see</h1>
        </div>
        <fieldset className="seg" aria-label="View">
          {VIEWS.map(([k, label]) => (
            <label key={k} className={view === k ? "on" : ""}>
              <input type="radio" name="bankview" checked={view === k} onChange={() => setView(k)} />
              {label}
            </label>
          ))}
        </fieldset>
      </section>
      <Disclaimer what="Borrowing base, bookings and lender figures" />

      {view === "base" && <BaseView book={book} setBook={setBook} onOpen={onOpen} />}

      {view !== "base" && (
        <section className="panel">
          <div className="row">
            <label className="field inline">
              <span>Compare with</span>
              <select value={booking?.id ?? ""} onChange={(e) => setChosen(e.target.value)}>
                {!bookings.length && <option value="">No bookings saved yet</option>}
                {bookings.map((b) => (
                  <option key={b.id} value={b.id} disabled={b.asOf >= book.settings.asOf}>
                    {b.name} · effective {b.asOf}
                  </option>
                ))}
              </select>
            </label>
            <label className="field inline grow">
              <span>Save this evaluation as a booking</span>
              <input
                value={name}
                placeholder={`Year-end ${book.settings.asOf.slice(0, 4)} reserves`}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="primary"
              onClick={() => {
                const b = makeBooking(book, name, new Date().toISOString().slice(0, 10), runs);
                setBook((x) => {
                  const next = { ...x, bookings: [...(x.bookings ?? []), b] };
                  return lockNew ? lockBooking(next, b.id, who, new Date().toISOString()) : next;
                });
                setName("");
                setSaved(`Saved "${b.name}"${lockNew ? " and locked it" : ""}. Next year, compare against it here.`);
              }}
            >
              Save booking
            </button>
            <label className="check">
              <input type="checkbox" checked={lockNew} onChange={(e) => setLockNew(e.target.checked)} />
              Lock it
            </label>
          </div>
          {saved && (
            <p className="notes" role="status">
              {saved}
            </p>
          )}
          <p className="muted small">
            A booking freezes each well's category, reserves and forecast as they stand today, so next year you can see
            what changed and how the forecast held up. A locked booking also keeps a full copy of the book as booked, and
            can no longer be renamed or deleted: the record an auditor or lender asks for.
          </p>
          {bookings.length > 0 && <BookingList book={book} setBook={setBook} who={who} />}
        </section>
      )}

      {view === "roll" &&
        (booking ? (
          <RollView book={book} runs={runs} booking={booking} onOpen={onOpen} />
        ) : (
          <p className="panel muted">Save a booking first, or load the demo book, which comes with last year's.</p>
        ))}
      {view === "lookback" &&
        (booking ? (
          <LookbackView book={book} booking={booking} onOpen={onOpen} />
        ) : (
          <p className="panel muted">Save a booking first, or load the demo book, which comes with last year's.</p>
        ))}
    </>
  );
}

function BaseView({
  book,
  setBook,
  onOpen,
}: {
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  onOpen: (id: string) => void;
}) {
  const terms = book.bank ?? DEFAULT_BANK;
  const d = getDisplay();
  const set = (patch: Partial<BankTerms>) => setBook((b) => ({ ...b, bank: { ...(b.bank ?? DEFAULT_BANK), ...patch } }));
  const bb = useMemo(() => borrowingBase(book, terms), [book, terms]);
  const num = (v: string) => (v === "" ? 0 : Number(v));
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const pdpLow = bb.pdpShare < 0.6;

  return (
    <>
      {bb.lines.length ? (
        <Answer>
          On the bank's deck these reserves support a borrowing base of about <b>{usd(bb.loanValue)}</b>:{" "}
          {pct(terms.advance)} of <b>{usd(bb.riskedPv)}</b> risked value. Producing wells are <b>{pct(bb.pdpShare)}</b> of
          it.
        </Answer>
      ) : (
        <p className="panel muted">There are no reserves in this book for a lender to count.</p>
      )}
      <div className="two">
        <section className="panel">
          <h2>How the bank values it</h2>
          <table className="grid">
            <thead>
              <tr>
                <th>Category</th>
                <th>Cases</th>
                <th>Net {boeUnit(d)}</th>
                <th>
                  Value at {pct(terms.rate)} (PV{Math.round(terms.rate * 100)})
                </th>
                <th>Counted</th>
                <th>Risked value</th>
              </tr>
            </thead>
            <tbody>
              {bb.lines.map((l) => (
                <tr key={l.category}>
                  <td>
                    <span title={RESOURCE_CATEGORY_LABEL[l.category]}>{l.category}</span>
                  </td>
                  <td className="num">{l.cases}</td>
                  <td className="num">{boe(l.netBoe)}</td>
                  <td className="num">{usd(l.pv)}</td>
                  <td className="num">{pct(l.risk)}</td>
                  <td className="num">{usd(l.riskedPv)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td />
                <td />
                <td className="num">{usd(bb.pv)}</td>
                <td />
                <td className="num">{usd(bb.riskedPv)}</td>
              </tr>
              <tr>
                <td colSpan={5}>Borrowing base at {pct(terms.advance)} advance</td>
                <td className="num">{usd(bb.loanValue)}</td>
              </tr>
            </tfoot>
          </table>
          <h3 className="sub">Checks a lender makes</h3>
          <ul className="findings">
            <li className={pdpLow ? "warning" : ""}>
              <span className="sev">{pdpLow ? "Check" : "Note"}</span>
              Producing wells are {pct(bb.pdpShare)} of risked value
              {pdpLow ? "; lenders usually want at least 60%." : ", which most lenders accept."}
            </li>
            <li>
              <span className="sev">Note</span>
              Next 12 months' net cash flow on the bank deck: {usd(bb.ntmCf)}
              {bb.loanValue > 0 ? `, ${(bb.ntmCf / bb.loanValue).toFixed(2)}× the borrowing base.` : "."}
            </li>
            {bb.reserveLifeYears != null && (
              <li>
                <span className="sev">Note</span>
                Proved reserves last about {bb.reserveLifeYears.toFixed(1)} years at the next year's rate (reserve life).
              </li>
            )}
            {bb.failed.length > 0 && (
              <li className="warning">
                <span className="sev">Left out</span>
                The engine could not forecast: {bb.failed.join(", ")}.
              </li>
            )}
          </ul>
          <h3 className="sub">Wells carrying the most loan value</h3>
          <table className="grid">
            <tbody>
              {bb.byCase.slice(0, 8).map((c) => (
                <tr key={c.id}>
                  <td>
                    <button type="button" className="link" onClick={() => onOpen(c.id)}>
                      {c.name}
                    </button>
                  </td>
                  <td>{c.category}</td>
                  <td className="num">{usd(c.riskedPv)}</td>
                  <td className="num">{pct(bb.riskedPv ? c.riskedPv / bb.riskedPv : 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="panel">
          <h2>The bank's terms</h2>
          <p className="muted small">
            Use the price deck and risk factors from your lender's engineering letter. Costs are held flat, as banks do.
          </p>
          <label className="field">
            <span>Oil price, {priceUnit("per_bbl", d)}, flat</span>
            <input
              type="number"
              step="any"
              value={r2(priceToDisplay("per_bbl", terms.wti, d))}
              onChange={(e) => set({ wti: priceFromDisplay("per_bbl", num(e.target.value), d) })}
            />
          </label>
          <label className="field">
            <span>Gas price, {priceUnit("per_mmbtu", d)}, flat</span>
            <input
              type="number"
              step="any"
              value={r2(priceToDisplay("per_mmbtu", terms.hh, d))}
              onChange={(e) => set({ hh: priceFromDisplay("per_mmbtu", num(e.target.value), d) })}
            />
          </label>
          <label className="field">
            <span>Discount rate, %</span>
            <input
              type="number"
              step="any"
              value={r2(terms.rate * 100)}
              onChange={(e) => set({ rate: num(e.target.value) / 100 })}
            />
          </label>
          <label className="field">
            <span>Advance rate, % of risked value</span>
            <input
              type="number"
              step="any"
              value={r2(terms.advance * 100)}
              onChange={(e) => set({ advance: num(e.target.value) / 100 })}
            />
          </label>
          <h3 className="sub">How much of each category counts, %</h3>
          <div className="riskgrid">
            {BANK_CATEGORIES.map((k) => (
              <label className="field" key={k}>
                <span title={RESOURCE_CATEGORY_LABEL[k]}>{k}</span>
                <input
                  type="number"
                  step="any"
                  value={r2((terms.risk[k] ?? 0) * 100)}
                  onChange={(e) => set({ risk: { ...terms.risk, [k]: num(e.target.value) / 100 } })}
                />
              </label>
            ))}
          </div>
          <button type="button" className="link" onClick={() => setBook((b) => ({ ...b, bank: { ...DEFAULT_BANK } }))}>
            Back to the usual terms
          </button>
        </section>
      </div>
    </>
  );
}

/** The categories each cumulative class holds, so the well list matches the chart above it. */
const IN_CLASS: Record<"1P" | "2P" | "3P", string[]> = {
  "1P": ["PDP", "PDNP", "PUD"],
  "2P": ["PDP", "PDNP", "PUD", "PROB"],
  "3P": ["PDP", "PDNP", "PUD", "PROB", "POSS"],
};

const ROLL_PLAIN: Record<string, string> = {
  beginning: "Booked then",
  revisions: "Better or worse than forecast",
  improved_recovery: "Improved recovery",
  purchases: "Bought",
  extensions: "New wells and locations",
  production: "Produced since",
  sales: "Sold or dropped",
  ending: "Booked now",
};

function RollView({
  book,
  runs,
  booking,
  onOpen,
}: {
  book: Book;
  runs: Map<string, CaseRun>;
  booking: Booking;
  onOpen: (id: string) => void;
}) {
  const [cls, setCls] = useState<"1P" | "2P" | "3P">("1P");
  const roll = useMemo(() => rollforward(book, booking, runs), [book, booking, runs]);
  const lines = roll.byClass[cls] ?? [];
  const get = (k: string) => lines.find((l) => l.key === k);
  const begin = get("beginning")?.boe ?? 0;
  const end = get("ending")?.boe ?? 0;
  const moves = lines.filter((l) => !["beginning", "ending"].includes(l.key) && Math.abs(l.boe) > 0.5);
  const max = Math.max(1, ...lines.map((l) => Math.abs(l.boe)));
  return (
    <section className="panel">
      <div className="chart-head">
        <h2>
          {cls} reserves, {booking.asOf} to {book.settings.asOf}
        </h2>
        <fieldset className="seg" aria-label="Class">
          {(["1P", "2P", "3P"] as const).map((k) => (
            <label key={k} className={cls === k ? "on" : ""}>
              <input type="radio" name="rollcls" checked={cls === k} onChange={() => setCls(k)} />
              <Term k={k} />
            </label>
          ))}
        </fieldset>
      </div>
      <Answer>
        {cls} reserves went from <b>{boe(begin)}</b> to <b>{boe(end)}</b> ({end >= begin ? "+" : "−"}
        {pct(Math.abs(begin ? end / begin - 1 : 0))}).{" "}
        {moves.length > 0 && (
          <>
            The biggest change: <b>{ROLL_PLAIN[[...moves].sort((a, b) => Math.abs(b.boe) - Math.abs(a.boe))[0]?.key ?? ""]?.toLowerCase()}</b>.
          </>
        )}
      </Answer>
      <div className="waterfall" role="table" aria-label="Reserves rollforward">
        {lines.map((l: RollLine) => {
          const edge = l.key === "beginning" || l.key === "ending";
          if (!edge && Math.abs(l.boe) < 0.5) return null;
          return (
            <div key={l.key} className="trow" role="row">
              <span role="rowheader" className="tlabel">
                {ROLL_PLAIN[l.key]}
                <span className="muted small"> · {l.label}</span>
              </span>
              <span role="cell" className="ttrack">
                <span
                  className={`hbar ${edge ? "edge" : l.boe < 0 ? "neg" : ""}`}
                  style={{ width: `${(Math.abs(l.boe) / max) * 100}%` }}
                />
                <span className="wval">
                  {edge ? "" : l.boe >= 0 ? "+" : "−"}
                  {boe(Math.abs(l.boe))}
                </span>
              </span>
            </div>
          );
        })}
      </div>
      <p className={roll.ties ? "muted small" : "warn"}>
        {roll.ties ? "Adds up: booked then plus every change equals booked now." : "The changes do not add up; check the cases."}{" "}
        Production is each well's net share of the history between the two dates.
      </p>
      <h3 className="sub">Well by well</h3>
      <table className="grid">
        <thead>
          <tr>
            <th>Well</th>
            <th>What happened</th>
            <th>Booked then</th>
            <th>Produced</th>
            <th>Change</th>
            <th>Booked now</th>
          </tr>
        </thead>
        <tbody>
          {roll.detail
            .filter((d) => IN_CLASS[cls].includes(d.category))
            .slice(0, 30)
            .map((d) => {
            const g = 6;
            const chg = d.status === "continuing" ? d.revOil + d.revGas / g : d.endOil + d.endGas / g;
            return (
              <tr key={d.id}>
                <td>
                  <button type="button" className="link" onClick={() => onOpen(d.id)}>
                    {d.name}
                  </button>{" "}
                  <span className="muted small">{d.category}</span>
                </td>
                <td>
                  {ROLL_PLAIN[d.bucket]}
                  {d.note && <span className="muted small"> · {d.note}</span>}
                </td>
                <td className="num">{boe(d.beginOil + d.beginGas / g)}</td>
                <td className="num">{boe(d.prodOil + d.prodGas / g)}</td>
                <td className="num">
                  {chg >= 0 ? "+" : "−"}
                  {boe(Math.abs(chg))}
                </td>
                <td className="num">{boe(d.endOil + d.endGas / g)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function LookbackView({ book, booking, onOpen }: { book: Book; booking: Booking; onOpen: (id: string) => void }) {
  const lb = useMemo(() => lookback(book, booking), [book, booking]);
  const max = Math.max(1, ...lb.monthly.flatMap((m) => [m.forecast, m.actual ?? 0]));
  const verdict = (r: number | null) =>
    r == null ? "—" : r >= 1.05 ? "beat the forecast" : r <= 0.95 ? "fell short" : "on forecast";
  if (!lb.wells.length)
    return (
      <p className="panel muted">
        No production has come in since {booking.asOf} for the wells in that booking. Import the latest production to
        see the lookback.
      </p>
    );
  return (
    <section className="panel">
      <h2>
        Forecast from {booking.asOf} against what the wells made, to {lb.to}
      </h2>
      <Answer>
        The wells made <b>{pct(lb.ratio ?? 0)}</b> of what was forecast ({boe(lb.actualBoe)} gross against{" "}
        {boe(lb.forecastBoe)}): <b>{verdict(lb.ratio)}</b>.
      </Answer>
      <figure className="chart">
        <div className="chart-head">
          <ul className="legend">
            <li>
              <i style={{ background: "var(--fog)" }} />
              Forecast
            </li>
            <li>
              <i style={{ background: "var(--s1)" }} />
              Actual
            </li>
          </ul>
        </div>
        <div className="pairs" role="table" aria-label="Monthly forecast against actual, gross BOE">
          {lb.monthly.map((m) => (
            <div key={m.month} className="pair" role="row" title={`${m.month}: forecast ${boe(m.forecast)}, actual ${m.actual == null ? "not in yet" : boe(m.actual)}`}>
              <span className="bars">
                <span className="bar fc" style={{ height: `${(m.forecast / max) * 100}%` }} />
                <span className="bar ac" style={{ height: `${((m.actual ?? 0) / max) * 100}%` }} />
              </span>
              <span className="tick">{m.month.slice(2).replace("-", "/")}</span>
            </div>
          ))}
        </div>
      </figure>
      {lb.missing > 0 && (
        <p className="muted small">{lb.missing} well-months had a forecast but no production reported yet; they are left out.</p>
      )}
      <table className="grid">
        <thead>
          <tr>
            <th>Well</th>
            <th>Months</th>
            <th>Oil forecast</th>
            <th>Oil actual</th>
            <th>Gas forecast</th>
            <th>Gas actual</th>
            <th>Actual / forecast</th>
          </tr>
        </thead>
        <tbody>
          {lb.wells.map((w) => (
            <tr key={w.id}>
              <td>
                <button type="button" className="link" onClick={() => onOpen(w.id)}>
                  {w.name}
                </button>
              </td>
              <td className="num">{w.months}</td>
              <td className="num">{Math.round(w.forecastOil).toLocaleString("en-US")}</td>
              <td className="num">{Math.round(w.actualOil).toLocaleString("en-US")}</td>
              <td className="num">{Math.round(w.forecastGas).toLocaleString("en-US")}</td>
              <td className="num">{Math.round(w.actualGas).toLocaleString("en-US")}</td>
              <td className="num">
                {w.ratio == null ? "—" : pct(w.ratio)} <span className="muted small">{verdict(w.ratio)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">Gross (8/8) volumes in bbl and mcf, as reported, so the comparison is like for like.</p>
    </section>
  );
}

function BookingList({ book, setBook, who }: { book: Book; setBook: (f: (b: Book) => Book) => void; who: string }) {
  const list = book.bookings ?? [];
  const set = (f: (bs: Booking[]) => Booking[]) => setBook((b) => ({ ...b, bookings: f(b.bookings ?? []) }));
  return (
    <table className="grid">
      <thead>
        <tr>
          <th>Booking</th>
          <th>Effective</th>
          <th>Saved</th>
          <th>Status</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {list.map((b) => (
          <tr key={b.id}>
            <td>
              {canChange(b) ? (
                <input
                  className="cell"
                  style={{ minWidth: 260 }}
                  value={b.name}
                  aria-label="Booking name"
                  onChange={(e) => set((bs) => bs.map((x) => (x.id === b.id ? { ...x, name: e.target.value } : x)))}
                />
              ) : (
                b.name
              )}
            </td>
            <td>{b.asOf}</td>
            <td>{b.created}</td>
            <td>{b.locked ? `Locked ${b.locked.at.slice(0, 10)} by ${b.locked.by}` : "Open"}</td>
            <td>
              <div className="row">
                {b.snapshot && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => download(`${b.name.replace(/[^\w.-]+/g, "-")}-as-booked.json`, backupJson(b.snapshot as Book), "application/json")}
                  >
                    Download the book as booked
                  </button>
                )}
                {canChange(b) && (
                  <>
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        if (confirm(`Lock "${b.name}"? It keeps a copy of the book as it is now, and can no longer be renamed or deleted.`))
                          setBook((x) => lockBooking(x, b.id, who, new Date().toISOString()));
                      }}
                    >
                      Lock
                    </button>
                    <button
                      type="button"
                      className="link danger"
                      onClick={() => {
                        if (confirm(`Delete the booking "${b.name}"?`)) set((bs) => bs.filter((x) => x.id !== b.id));
                      }}
                    >
                      Delete
                    </button>
                  </>
                )}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
