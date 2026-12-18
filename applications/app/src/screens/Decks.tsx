// Price decks: keep several price cases with the book, pick the one the book runs on, paste a futures strip
// or a consultant's annual deck, edit any deck, and see the book's value on every deck side by side.
import { useMemo, useState } from "react";
import { addMonths } from "../engine/engine.ts";
import { compareDecks, decksApply, deckPoints, escalatedDeck, flatDeckOf, parseDeck, type PriceDeck } from "../decks.ts";
import { boe, getDisplay, priceFromDisplay, priceToDisplay, priceUnit, usd } from "../format.ts";
import { CASE_SET_CATEGORIES, CASE_SET_LABEL, type CaseSet } from "../operators.ts";
import { type Book, newId, type Settings } from "../workbench.ts";
import { zoneReady } from "../zones.ts";
import { pullEiaStrip } from "../strip.ts";
import { AreasPanel } from "./Areas.tsx";

type SetBook = (f: (b: Book) => Book) => void;
const r2 = (v: number) => Math.round(v * 100) / 100;

export function DecksScreen({ book, setBook }: { book: Book; setBook: SetBook }) {
  const s = book.settings;
  const d = getDisplay();
  const decks = s.priceDecks ?? [];
  const today = new Date().toISOString().slice(0, 10);
  const setS = (patch: Partial<Settings>) => setBook((b) => ({ ...b, settings: { ...b.settings, ...patch } }));
  const setDecks = (f: (ds: PriceDeck[]) => PriceDeck[]) =>
    setBook((b) => ({ ...b, settings: { ...b.settings, priceDecks: f(b.settings.priceDecks ?? []) } }));
  const add = (deck: PriceDeck) => {
    setDecks((ds) => [...ds, deck]);
    setOpen(deck.id);
  };
  const [open, setOpen] = useState<string | null>(null);
  const [scope, setScope] = useState<CaseSet>("1P");
  const [esc, setEsc] = useState(2);
  const [paste, setPaste] = useState("");
  const [pasteName, setPasteName] = useState("");
  const parsed = useMemo(() => (paste.trim() ? parseDeck(paste) : null), [paste]);
  const year = Number(s.asOf.slice(0, 4)) + (s.asOf.endsWith("-12") ? 1 : 0);
  const wellsUsing = (id: string) => book.cases.filter((c) => c.econ?.deckId === id).length;

  const compare = useMemo(
    () => compareDecks(zoneReady(book).book.cases.filter((c) => CASE_SET_CATEGORIES[scope].includes(c.category)), s),
    [book, s, scope],
  );
  const best = Math.max(...compare.map((r) => r.pv10));

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Prices and differentials</p>
          <h1>The prices your book runs on</h1>
          <p className="muted">
            Keep a flat case, an escalated case, a futures strip, a consultant's deck and the lender's deck together, pick
            the one the book uses, and see what each one does to the value.
          </p>
        </div>
      </section>
      {!decksApply(s) && (
        <p className="warn">
          You are reporting under the SEC, which requires the flat twelve-month average prices in Settings, so the book
          uses those. Decks apply under SPE-PRMS and NI 51-101, and the comparison below works under any standard.
        </p>
      )}

      <section className="panel">
        <h2>The book runs on</h2>
        <fieldset className="checks" aria-label="Active price deck">
          <label className="check">
            <input type="radio" name="deck" checked={!s.deckId} onChange={() => setS({ deckId: null })} />
            Flat prices in Settings: {priceText(s.wti, "per_bbl")} oil, {priceText(s.hh, "per_mmbtu")} gas
          </label>
          {decks.map((x) => (
            <label key={x.id} className="check">
              <input type="radio" name="deck" checked={s.deckId === x.id} onChange={() => setS({ deckId: x.id })} />
              {x.name}
              {wellsUsing(x.id) ? <span className="muted"> (and {wellsUsing(x.id)} wells set to it)</span> : null}
            </label>
          ))}
        </fieldset>
        <p className="muted">A well can use a different deck: open it in Wells, then Costs, prices and taxes.</p>
      </section>

      <NymexPanel
        onDeck={(deck, use) =>
          setBook((b) => {
            const list = b.settings.priceDecks ?? [];
            const has = list.some((x) => x.id === deck.id);
            return {
              ...b,
              settings: {
                ...b.settings,
                priceDecks: has ? list.map((x) => (x.id === deck.id ? deck : x)) : [...list, deck],
                deckId: use ? deck.id : b.settings.deckId,
              },
            };
          })
        }
      />

      <div className="two">
        <section className="panel">
          <h2>Add a deck</h2>
          <div className="row">
            <button type="button" onClick={() => add(flatDeckOf(`Flat ${r2(s.wti)} / ${r2(s.hh)}`, s.wti, s.hh, today))}>
              Flat, from today's prices
            </button>
            {book.bank && (
              <button type="button" onClick={() => add(flatDeckOf("Lender's deck", book.bank?.wti ?? s.wti, book.bank?.hh ?? s.hh, today))}>
                The lender's deck
              </button>
            )}
          </div>
          <div className="row">
            <label className="field inline">
              <span>Escalate, % a year</span>
              <input type="number" step="any" value={esc} onChange={(e) => setEsc(Number(e.target.value))} />
            </label>
            <button
              type="button"
              onClick={() =>
                add(escalatedDeck(`Escalated ${esc}% a year`, s.wti, s.hh, esc / 100, year, 10, today))
              }
            >
              Escalated from today's prices
            </button>
          </div>
        </section>
        <section className="panel">
          <h2>Paste prices or a futures strip</h2>
          <p className="muted">
            One row per year or month: period, oil, gas ({priceUnit("per_bbl", d)}, {priceUnit("per_mmbtu", d)}). Copy
            straight from a spreadsheet, a consultant's deck or an exchange's settlement page. "2027", "2027-01", "Jan 2027"
            and "Jan-27" all work.
          </p>
          <label className="field">
            <span>Name</span>
            <input value={pasteName} onChange={(e) => setPasteName(e.target.value)} placeholder="NYMEX strip, consultant's January deck…" />
          </label>
          <textarea
            rows={6}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            placeholder={"2027-01, 68.40, 3.95\n2027-02, 68.10, 3.80\n…"}
            aria-label="Prices to paste"
          />
          {parsed && (
            <p className={parsed.problems.length ? "warn small" : "muted small"}>
              {parsed.points.length} prices read.
              {parsed.problems.slice(0, 3).map((p) => (
                <span key={p}>
                  <br />
                  {p}
                </span>
              ))}
            </p>
          )}
          <button
            type="button"
            className="primary"
            disabled={!parsed?.points.length}
            onClick={() => {
              if (!parsed) return;
              add({
                id: newId(),
                name: pasteName.trim() || `Deck pasted ${today}`,
                created: today,
                points: parsed.points.map((p) => ({
                  period: p.period,
                  wti: priceFromDisplay("per_bbl", p.wti, d),
                  hh: priceFromDisplay("per_mmbtu", p.hh, d),
                })),
                oilEscPct: 0,
                gasEscPct: 0,
                capWti: null,
                capHh: null,
              });
              setPaste("");
              setPasteName("");
            }}
          >
            Save as a deck
          </button>
        </section>
      </div>

      <section className="panel">
        <div className="report-head">
          <h2>The book on every deck</h2>
          <label className="field inline">
            <span>Wells</span>
            <select value={scope} onChange={(e) => setScope(e.target.value as CaseSet)}>
              {(Object.keys(CASE_SET_LABEL) as CaseSet[]).map((k) => (
                <option key={k} value={k}>
                  {CASE_SET_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>Deck</th>
                <th className="num">Oil, 5-year average</th>
                <th className="num">Gas, 5-year average</th>
                <th className="num">Net reserves</th>
                <th className="num">Net cash flow</th>
                <th className="num">PV10</th>
                <th className="num">vs flat</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {compare.map((r) => {
                const flat = compare[0]?.pv10 ?? 0;
                const active = (r.id ?? null) === (s.deckId ?? null);
                return (
                  <tr key={r.id ?? "flat"} className={r.pv10 === best ? "sub-total" : undefined}>
                    <td>
                      {r.name}
                      {active && <span className="muted"> (in use)</span>}
                    </td>
                    <td className="num">{priceText(r.wti5, "per_bbl")}</td>
                    <td className="num">{priceText(r.hh5, "per_mmbtu")}</td>
                    <td className="num">{boe(r.netBoe)}</td>
                    <td className="num">{usd(r.netCf)}</td>
                    <td className="num">{usd(r.pv10)}</td>
                    <td className="num">{r.id ? `${r.pv10 >= flat ? "+" : ""}${usd(r.pv10 - flat)}` : ""}</td>
                    <td>
                      {!active && (
                        <button type="button" className="link" onClick={() => setS({ deckId: r.id })}>
                          Use this
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="muted">Every well in the set is valued on each deck, whatever deck it normally uses; costs and everything else stay the same.</p>
      </section>

      <AreasPanel book={book} setBook={setBook} />

      {decks.map((x) => (
        <DeckEditor
          key={x.id}
          deck={x}
          asOf={s.asOf}
          open={open === x.id}
          onToggle={() => setOpen(open === x.id ? null : x.id)}
          inUse={s.deckId === x.id}
          wells={wellsUsing(x.id)}
          onChange={(nd) => setDecks((ds) => ds.map((y) => (y.id === x.id ? nd : y)))}
          onCopy={() => add({ ...x, id: newId(), name: `${x.name} (copy)`, created: today })}
          onDelete={() =>
            setBook((b) => ({
              ...b,
              settings: {
                ...b.settings,
                priceDecks: (b.settings.priceDecks ?? []).filter((y) => y.id !== x.id),
                deckId: b.settings.deckId === x.id ? null : b.settings.deckId,
              },
              cases: b.cases.map((c) => (c.econ?.deckId === x.id ? { ...c, econ: { ...c.econ, deckId: null } } : c)),
            }))
          }
        />
      ))}
    </>
  );
}

function priceText(vUsd: number, kind: "per_bbl" | "per_mmbtu") {
  const d = getDisplay();
  return `${r2(priceToDisplay(kind, vUsd, d)).toFixed(2)} ${priceUnit(kind, d)}`;
}

function DeckEditor(p: {
  deck: PriceDeck;
  asOf: string;
  open: boolean;
  inUse: boolean;
  wells: number;
  onToggle: () => void;
  onChange: (d: PriceDeck) => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const { deck } = p;
  const d = getDisplay();
  const set = (patch: Partial<PriceDeck>) => p.onChange({ ...deck, ...patch });
  const setPoint = (i: number, patch: Partial<PriceDeck["points"][number]>) =>
    set({ points: deck.points.map((pt, k) => (k === i ? { ...pt, ...patch } : pt)) });
  const monthly = useMemo(() => {
    try {
      return deckPoints(deck, addMonths(p.asOf, 1), 120);
    } catch {
      return [];
    }
  }, [deck, p.asOf]);
  const nextPeriod = () => {
    const last = deck.points[deck.points.length - 1]?.period;
    if (!last) return p.asOf.slice(0, 4);
    return last.length === 4 ? String(Number(last) + 1) : addMonths(last, 1);
  };
  return (
    <section className="panel">
      <div className="report-head">
        <h2>
          {deck.name}
          {p.inUse && <span className="muted"> (the book runs on this)</span>}
        </h2>
        <div className="row">
          <button type="button" onClick={p.onToggle}>
            {p.open ? "Close" : "Edit"}
          </button>
          <button type="button" onClick={p.onCopy}>
            Copy
          </button>
          <button
            type="button"
            className="danger"
            onClick={() => {
              if (confirm(`Delete "${deck.name}"?${p.wells ? ` ${p.wells} wells set to it go back to the book's deck.` : ""}`)) p.onDelete();
            }}
          >
            Delete
          </button>
        </div>
      </div>
      <PriceChart points={monthly} />
      {!monthly.length && <p className="warn">This deck has no prices yet.</p>}
      {p.open && (
        <div className="editor">
          <div className="fieldgrid">
            <label className="field">
              <span>Name</span>
              <input value={deck.name} onChange={(e) => set({ name: e.target.value })} />
            </label>
            <label className="field">
              <span>Oil after the last price, % a year</span>
              <input type="number" step="any" value={r2(deck.oilEscPct * 100)} onChange={(e) => set({ oilEscPct: Number(e.target.value) / 100 })} />
            </label>
            <label className="field">
              <span>Gas after the last price, % a year</span>
              <input type="number" step="any" value={r2(deck.gasEscPct * 100)} onChange={(e) => set({ gasEscPct: Number(e.target.value) / 100 })} />
            </label>
            <label className="field">
              <span>Oil cap, {priceUnit("per_bbl", d)} (blank: none)</span>
              <input
                type="number"
                step="any"
                value={deck.capWti == null ? "" : r2(priceToDisplay("per_bbl", deck.capWti, d))}
                onChange={(e) => set({ capWti: e.target.value === "" ? null : priceFromDisplay("per_bbl", Number(e.target.value), d) })}
              />
            </label>
            <label className="field">
              <span>Gas cap, {priceUnit("per_mmbtu", d)} (blank: none)</span>
              <input
                type="number"
                step="any"
                value={deck.capHh == null ? "" : r2(priceToDisplay("per_mmbtu", deck.capHh, d))}
                onChange={(e) => set({ capHh: e.target.value === "" ? null : priceFromDisplay("per_mmbtu", Number(e.target.value), d) })}
              />
            </label>
            <label className="field">
              <span>Notes (source, date)</span>
              <input value={deck.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} />
            </label>
          </div>
          <table className="grid">
            <thead>
              <tr>
                <th>Year or month</th>
                <th className="num">Oil, {priceUnit("per_bbl", d)}</th>
                <th className="num">Gas, {priceUnit("per_mmbtu", d)}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {deck.points.map((pt, i) => (
                <tr key={`${pt.period}-${i}`}>
                  <td>
                    <input className="cell" value={pt.period} onChange={(e) => setPoint(i, { period: e.target.value.trim() })} aria-label="Period" />
                  </td>
                  <td className="num">
                    <input
                      className="cell"
                      type="number"
                      step="any"
                      value={r2(priceToDisplay("per_bbl", pt.wti, d))}
                      onChange={(e) => setPoint(i, { wti: priceFromDisplay("per_bbl", Number(e.target.value), d) })}
                      aria-label={`Oil ${pt.period}`}
                    />
                  </td>
                  <td className="num">
                    <input
                      className="cell"
                      type="number"
                      step="any"
                      value={r2(priceToDisplay("per_mmbtu", pt.hh, d))}
                      onChange={(e) => setPoint(i, { hh: priceFromDisplay("per_mmbtu", Number(e.target.value), d) })}
                      aria-label={`Gas ${pt.period}`}
                    />
                  </td>
                  <td>
                    <button type="button" className="link" onClick={() => set({ points: deck.points.filter((_, k) => k !== i) })}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            type="button"
            onClick={() => {
              const last = deck.points[deck.points.length - 1];
              set({ points: [...deck.points, { period: nextPeriod(), wti: last?.wti ?? 70, hh: last?.hh ?? 3.5 }] });
            }}
          >
            Add a row
          </button>
        </div>
      )}
    </section>
  );
}

/** Oil (left axis) and gas (right axis) for the first ten years. */
function PriceChart({ points }: { points: { month: string; wti: number; hh: number }[] }) {
  if (!points.length) return null;
  const d = getDisplay();
  const W = 760;
  const H = 180;
  const pad = { l: 48, r: 48, t: 10, b: 24 };
  const o = points.map((p) => priceToDisplay("per_bbl", p.wti, d));
  const g = points.map((p) => priceToDisplay("per_mmbtu", p.hh, d));
  const oMax = Math.max(...o) * 1.15 || 1;
  const gMax = Math.max(...g) * 1.15 || 1;
  const x = (i: number) => pad.l + (i / Math.max(1, points.length - 1)) * (W - pad.l - pad.r);
  const y = (v: number, max: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const path = (vs: number[], max: number) => vs.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v, max).toFixed(1)}`).join("");
  return (
    <figure className="chart">
      <div className="chart-head">
        <ul className="legend">
          <li>
            <i style={{ background: "var(--s1)" }} />
            Oil, {priceUnit("per_bbl", d)} (left)
          </li>
          <li>
            <i style={{ background: "var(--s2)" }} />
            Gas, {priceUnit("per_mmbtu", d)} (right, dashed)
          </li>
        </ul>
      </div>
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Price deck, ten years">
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={pad.l} x2={W - pad.r} y1={y(f * oMax, oMax)} y2={y(f * oMax, oMax)} className="gridline" />
              <text x={pad.l - 6} y={y(f * oMax, oMax) + 4} textAnchor="end" className="tick">
                {Math.round(f * oMax)}
              </text>
              <text x={W - pad.r + 6} y={y(f * gMax, gMax) + 4} className="tick">
                {(f * gMax).toFixed(1)}
              </text>
            </g>
          ))}
          {points.map((p, i) =>
            p.month.endsWith("-01") ? (
              <text key={p.month} x={x(i)} y={H - 6} textAnchor="middle" className="tick">
                {p.month.slice(0, 4)}
              </text>
            ) : null,
          )}
          <path d={path(o, oMax)} className="fline" stroke="var(--s1)" />
          {/* Dashed, so gas stays visible where its line meets oil's. */}
          <path d={path(g, gMax)} className="fline" stroke="var(--s2)" strokeDasharray="6 4" />
        </svg>
      </div>
    </figure>
  );
}

const EIA_KEY = "aisopach-forecast/eia-key";

/** Pull the NYMEX strip (first four contracts, from EIA) into a deck, and optionally run the book on it. */
function NymexPanel({ onDeck }: { onDeck: (d: PriceDeck, use: boolean) => void }) {
  const [key, setKey] = useState(() => localStorage.getItem(EIA_KEY) ?? "");
  const [esc, setEsc] = useState(0);
  const [use, setUse] = useState(true);
  const [state, setState] = useState<{ busy: boolean; msg: string | null; bad: boolean }>({ busy: false, msg: null, bad: false });
  const pull = async () => {
    localStorage.setItem(EIA_KEY, key.trim());
    setState({ busy: true, msg: "Pulling the latest settlements…", bad: false });
    try {
      const deck = await pullEiaStrip(key.trim(), new Date().toISOString().slice(0, 10), esc / 100);
      onDeck(deck, use);
      const first = deck.points[0];
      setState({
        busy: false,
        bad: false,
        msg: `Saved "${deck.name}"${use ? " and the book now runs on it" : ""}. Front month ${first?.period}: ${first?.wti.toFixed(2)} $/bbl, ${first?.hh.toFixed(3)} $/MMBtu.`,
      });
    } catch (e) {
      setState({ busy: false, bad: true, msg: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <section className="panel">
      <div className="report-head">
        <div>
          <h2>Pull the NYMEX strip</h2>
          <p className="muted small">
            Official NYMEX settlements for WTI and Henry Hub from the U.S. Energy Information Administration, free with a
            key from eia.gov/opendata. EIA carries the first four contracts; after them the deck goes on at the escalation
            you set. Each well's differentials come from its area.
          </p>
        </div>
      </div>
      <div className="row">
        <label className="field inline grow">
          <span>EIA API key (kept in this browser)</span>
          <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="Free from eia.gov/opendata/register.php" />
        </label>
        <label className="field inline">
          <span>After month 4, % a year</span>
          <input type="number" step="any" value={esc} onChange={(e) => setEsc(Number(e.target.value))} />
        </label>
        <label className="check">
          <input type="checkbox" checked={use} onChange={(e) => setUse(e.target.checked)} />
          Run the book on it
        </label>
        <button type="button" className="primary" disabled={!key.trim() || state.busy} onClick={() => void pull()}>
          {state.busy ? "Pulling…" : "Pull today's strip"}
        </button>
      </div>
      {state.msg && (
        <p className={state.bad ? "warn small" : "notes"} role="status">
          {state.msg}
        </p>
      )}
    </section>
  );
}
