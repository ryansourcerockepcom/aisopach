import { useMemo, useState } from "react";
import {
  BASIS_CATS,
  BID_BASIS_LABEL,
  type BidBasis,
  bidAt,
  bidMetrics,
  byYear,
  dataRoomProfile,
  impliedReturn,
  packageValue,
} from "../buyers.ts";
import { DeclineChart } from "../charts.tsx";
import { boe, gas, getDisplay, M3_PER_BBL, oil, pct, priceText, usd } from "../format.ts";
import { Answer, Term } from "../help.tsx";
import { type Book, type CaseRun, INTEREST_LABEL, isCostFree } from "../workbench.ts";
import { Disclaimer } from "./Disclaimer.tsx";

const RETURNS = [0.1, 0.15, 0.2, 0.25];

type Pick = "all" | "royalty" | "wi";

export function DealScreen({
  book,
  runs,
  onOpen,
}: {
  book: Book;
  runs: Map<string, CaseRun>;
  onOpen: (id: string) => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(book.cases.map((c) => c.id)));
  const [basis, setBasis] = useState<BidBasis>("1p");
  const [risk, setRisk] = useState(true);
  const [target, setTarget] = useState(15);
  const [offer, setOffer] = useState<number | null>(null);
  const [filter, setFilter] = useState("");
  const [monthly, setMonthly] = useState(false);
  const disp = getDisplay();

  const ids = useMemo(() => [...picked], [picked]);
  const p = useMemo(() => packageValue(book, runs, ids, basis, risk), [book, runs, ids, basis, risk]);
  const t = Math.max(0, target) / 100;
  const bid = bidAt(p, t);
  const m = bidMetrics(p, bid);
  const offerUsd = offer == null ? null : offer / (disp.perUsd || 1);
  const offerReturn = offerUsd == null ? null : impliedReturn(p, offerUsd);
  const profile = useMemo(() => dataRoomProfile(book, runs, p.cases.map((c) => c.id)), [book, runs, p]);
  const years = useMemo(() => byYear(p.months), [p]);
  const allCostFree = p.cases.length > 0 && p.cases.every((c) => c.costFree);

  const select = (k: Pick) =>
    setPicked(
      new Set(
        book.cases
          .filter((c) => (k === "all" ? true : k === "royalty" ? isCostFree(c) : !isCostFree(c)))
          .map((c) => c.id),
      ),
    );
  const shown = book.cases.filter((c) =>
    `${c.name} ${c.lease} ${c.operator} ${c.county ?? ""}`.toLowerCase().includes(filter.toLowerCase()),
  );
  const payback =
    m.paybackMonths == null
      ? "never, on this forecast"
      : `${Math.floor(m.paybackMonths / 12)} yr ${m.paybackMonths % 12} mo`;

  if (!book.cases.length) return <p className="panel muted">Import a data room or load the demo book first.</p>;

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Value a deal</p>
          <h1>What to pay for these wells</h1>
        </div>
        <p className="muted">
          For buying or selling working interests, minerals and royalties. Every number is the engine's cash flow for the
          wells you pick.
        </p>
      </section>
      <Disclaimer what="Deal values, bid prices and target-IRR results" />

      <div className="two">
        <section className="panel">
          <h2>1. The package</h2>
          <div className="row">
            <label className="field inline">
              <span>Count</span>
              <select value={basis} onChange={(e) => setBasis(e.target.value as BidBasis)}>
                {(Object.keys(BID_BASIS_LABEL) as BidBasis[]).map((k) => (
                  <option key={k} value={k}>
                    {BID_BASIS_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={risk} onChange={(e) => setRisk(e.target.checked)} />
              Risk wells not yet producing (PUD 75%, probable 50%)
            </label>
          </div>
          <div className="row">
            <button type="button" className="link" onClick={() => select("all")}>
              All
            </button>
            <button type="button" className="link" onClick={() => select("royalty")}>
              Minerals and royalties
            </button>
            <button type="button" className="link" onClick={() => select("wi")}>
              Working interests
            </button>
            <button type="button" className="link" onClick={() => setPicked(new Set())}>
              None
            </button>
            <input
              className="search"
              value={filter}
              placeholder="Filter by well, lease, operator or county"
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          <ul className="picks">
            {shown.map((c) => {
              const counts = BASIS_CATS[basis].includes(c.category);
              return (
              <li key={c.id} className={counts ? "" : "off"}>
                <label className="check" title={counts ? undefined : `${c.category} does not count under "${BID_BASIS_LABEL[basis]}".`}>
                  <input
                    type="checkbox"
                    disabled={!counts}
                    checked={counts && picked.has(c.id)}
                    onChange={() =>
                      setPicked((s) => {
                        const n = new Set(s);
                        if (n.has(c.id)) n.delete(c.id);
                        else n.add(c.id);
                        return n;
                      })
                    }
                  />
                  {c.name}
                  <span className="muted small">
                    {" "}
                    · {c.category} · {INTEREST_LABEL[c.interest ?? "wi"]}
                    {isCostFree(c) ? ` ${pct(c.nri)}` : ` ${pct(c.wi)} WI`}
                    {counts ? "" : " · not counted"}
                  </span>
                </label>
              </li>
              );
            })}
          </ul>
        </section>

        <section className="panel">
          <h2>2. The price</h2>
          {!p.cases.length ? (
            <p className="muted">No wells in the package count under "{BID_BASIS_LABEL[basis]}".</p>
          ) : (
            <>
              <label className="field inline">
                <span>Return you want, % a year</span>
                <input type="number" min="0" step="1" value={target} onChange={(e) => setTarget(Number(e.target.value))} />
              </label>
              <Answer>
                To earn {target}% a year, pay up to <b>{usd(bid)}</b> for these {p.cases.length} well
                {p.cases.length === 1 ? "" : "s"}.
              </Answer>
              <section className="kpis compact">
                <div className="kpi">
                  <span className="label">Per flowing {disp.units === "metric" ? "m³OE" : "BOE"} a day</span>
                  <span className="num">
                    {m.perFlowingBoed == null
                      ? "—"
                      : usd(disp.units === "metric" ? m.perFlowingBoed / M3_PER_BBL : m.perFlowingBoed)}
                  </span>
                </div>
                <div className="kpi">
                  <span className="label">
                    Per producing <Term k={disp.units === "metric" ? "m³OE" : "BOE"} />
                  </span>
                  <span className="num">{m.perPdpBoe == null ? "—" : priceText("per_boe", m.perPdpBoe, disp)}</span>
                </div>
                <div className="kpi">
                  <span className="label">Per net acre</span>
                  <span className="num">{m.perNetAcre == null ? "—" : usd(m.perNetAcre)}</span>
                </div>
                <div className="kpi">
                  <span className="label">Times next year's cash flow</span>
                  <span className="num">{m.cashFlowMultiple == null ? "—" : `${m.cashFlowMultiple.toFixed(1)}×`}</span>
                </div>
                <div className="kpi">
                  <span className="label">Paid back in</span>
                  <span className="num">{payback}</span>
                </div>
              </section>
              <table className="grid">
                <thead>
                  <tr>
                    <th>Return wanted</th>
                    {RETURNS.map((r) => (
                      <th key={r}>{pct(r)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Most to pay</td>
                    {RETURNS.map((r) => (
                      <td key={r} className="num">
                        {usd(bidAt(p, r))}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
              <label className="field inline">
                <span>Or check an offer ({disp.currency})</span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={offer ?? ""}
                  placeholder="e.g. 2500000"
                  onChange={(e) => setOffer(e.target.value === "" ? null : Number(e.target.value))}
                />
              </label>
              {offerUsd != null && (
                <p className="answer small-answer">
                  {offerReturn == null ? (
                    <>At {usd(offerUsd)} these wells never pay the price back on this forecast.</>
                  ) : (
                    <>
                      Paying <b>{usd(offerUsd)}</b> earns <b>{pct(offerReturn)}</b> a year.
                    </>
                  )}
                </p>
              )}
              <p className="muted small">
                Value at the effective date {book.settings.asOf}, cash flows mid-month, {risk ? "undeveloped risked" : "unrisked"}.
                {allCostFree ? " Minerals and royalties: no operating costs or capital." : ""}
              </p>
            </>
          )}
        </section>
      </div>

      {p.cases.length > 0 && (
        <>
          <section className="panel">
            <h2>3. Data room summary</h2>
            <div className="kpis compact">
              <div className="kpi">
                <span className="label">Net reserves in the package</span>
                <span className="num">{boe(p.netBoe)}</span>
              </div>
              <div className="kpi">
                <span className="label">
                  <Term k="PV10" />
                </span>
                <span className="num">{usd(bidAt(p, 0.1))}</span>
              </div>
              <div className="kpi">
                <span className="label">Undiscounted net cash flow</span>
                <span className="num">{usd(p.cf.reduce((a, x) => a + x, 0))}</span>
              </div>
              <div className="kpi">
                <span className="label">Net acres</span>
                <span className="num">{p.netAcres ? p.netAcres.toLocaleString("en-US") : "—"}</span>
              </div>
            </div>
            <p className="muted small">The wells' gross (8/8) production: history as dots, the engine's forecast as lines.</p>
            <DeclineChart history={profile.history} forecast={profile.forecast} />
            <h3 className="sub">Top wells by value</h3>
            <table className="grid">
              <thead>
                <tr>
                  <th>Well</th>
                  <th>Category</th>
                  <th>Interest</th>
                  <th>
                    <Term k="PV10" />
                    {risk ? ", risked" : ""}
                  </th>
                  <th>Share</th>
                </tr>
              </thead>
              <tbody>
                {[...p.cases]
                  .sort((a, b) => b.pv10 - a.pv10)
                  .slice(0, 10)
                  .map((c) => {
                    const w = book.cases.find((x) => x.id === c.id);
                    return (
                      <tr key={c.id}>
                        <td>
                          <button type="button" className="link" onClick={() => onOpen(c.id)}>
                            {c.name}
                          </button>
                        </td>
                        <td>{c.category}</td>
                        <td>{w ? INTEREST_LABEL[w.interest ?? "wi"] : ""}</td>
                        <td className="num">{usd(c.pv10)}</td>
                        <td className="num">{pct(c.pv10 / (bidAt(p, 0.1) || 1))}</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </section>

          <section className="panel">
            <div className="chart-head">
              <h2>4. {allCostFree ? "Owner statement forecast" : "Cash flow forecast"}</h2>
              <button type="button" className="link" onClick={() => setMonthly((x) => !x)}>
                {monthly ? "Show by year" : "Show the first 24 months"}
              </button>
            </div>
            <p className="muted small">
              {allCostFree
                ? "What the owner's checks should look like: their share of production, the value after deductions, taxes withheld and the net paid."
                : "The package's share of production, revenue after deductions, taxes, costs and capital."}
              {risk ? " Undeveloped wells risked." : ""}
            </p>
            <table className="grid">
              <thead>
                <tr>
                  <th>{monthly ? "Month" : "Year"}</th>
                  <th>Net oil</th>
                  <th>Net gas</th>
                  <th>Value</th>
                  <th>Taxes</th>
                  {!allCostFree && <th>Costs</th>}
                  {!allCostFree && <th>Capital</th>}
                  <th>{allCostFree ? "Net paid" : "Net cash flow"}</th>
                </tr>
              </thead>
              <tbody>
                {(monthly ? p.months.slice(0, 24).map((x) => ({ ...x, year: x.month })) : years.slice(0, 30)).map((y) => (
                  <tr key={y.year}>
                    <td>{y.year}</td>
                    <td className="num">{oil(y.netOil)}</td>
                    <td className="num">{gas(y.netGas)}</td>
                    <td className="num">{usd(y.revenue)}</td>
                    <td className="num">{usd(y.taxes)}</td>
                    {!allCostFree && <td className="num">{usd(y.costs)}</td>}
                    {!allCostFree && <td className="num">{usd(y.capex)}</td>}
                    <td className="num">{usd(y.netCf)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </>
  );
}
