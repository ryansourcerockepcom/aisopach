import { useMemo, useState } from "react";
import { demoCanadaBook } from "../canada-demo.ts";
import {
  abGasRate,
  abNglRate,
  abOilRate,
  type CanadaSettings,
  type CanadaWell,
  canadaSettings,
  crownOf,
  cStar,
  isCanadian,
  ni51Runs,
  type PriceCase,
  PRODUCT_TYPES,
  type ProductType,
  productTypeOf,
  type Province,
  PROVINCE_LABEL,
} from "../canada.ts";
import { GJ_PER_MMBTU, M3_PER_BBL, usd } from "../format.ts";
import { Answer } from "../help.tsx";
import { ni51Tables, royaltySummary } from "../ni51.ts";
import { tableSheet } from "../reports.ts";
import { type Book, type CaseRun, runOne, type WellCase } from "../workbench.ts";
import { xlsx } from "../xlsx.ts";
import { download, printPage } from "../exportgate.ts";
import { ReportView } from "./Reports.tsx";
import { Disclaimer } from "./Disclaimer.tsx";

type Props = { book: Book; setBook: (f: (b: Book) => Book) => void; runs: Map<string, CaseRun>; onOpen: (id: string) => void };

const r2 = (v: number) => Math.round(v * 100) / 100;
const NEW_WELL: CanadaWell = { province: "AB", crownShare: 1, productType: "Light and medium crude oil", tvdM: 2500, tllM: 2500, proppantT: 4000 };

export function CanadaScreen({ book, setBook, runs, onOpen }: Props) {
  const cfg = canadaSettings(book.settings);
  const [priceCase, setPriceCase] = useState<PriceCase>("forecast");
  const setCfg = (patch: Partial<CanadaSettings>) =>
    setBook((b) => ({ ...b, settings: { ...b.settings, canada: { ...(b.settings.canada ?? {}), ...patch } } }));
  const caseRuns = useMemo(
    () => ni51Runs(book, runs, priceCase, (c, deck, costEscPct) => runOne(c, book.settings, { deck, costEscPct })),
    [book, runs, priceCase],
  );
  const tables = useMemo(() => ni51Tables(book, caseRuns, priceCase), [book, caseRuns, priceCase]);
  const roy = useMemo(() => royaltySummary(book, runs), [book, runs]);
  const canadian = book.cases.filter(isCanadian);
  const totalCrown = book.cases.reduce((a, c) => a + (runs.get(c.id)?.econ ? crownOf(runs.get(c.id)?.econ as never) : 0), 0);
  const npv = tables[1]?.rows.find((r) => r.label === "Total proved");
  const sym = book.settings.display.currency === "CAD" ? "CA$" : book.settings.display.currency;
  const pOilCad = ((book.settings.wti + book.settings.market.oil_diff) * cfg.cadPerUsd) / M3_PER_BBL;
  const pGasCad = ((book.settings.hh + book.settings.market.gas_diff) * cfg.cadPerUsd) / GJ_PER_MMBTU;
  const pNglCad = book.settings.wti * book.settings.market.ngl_pct_wti * cfg.cadPerUsd / M3_PER_BBL;

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Canada</p>
          <h1>NI 51-101 reporting and Crown royalties</h1>
          <p className="muted">
            Alberta, British Columbia and Saskatchewan Crown royalties on every Canadian well, Canadian corporate tax, and the Form
            51-101F1 tables under forecast and constant prices.
          </p>
        </div>
        <div className="row">
          {!book.settings.ni51 && (
            <button type="button" className="primary" onClick={() => setBook((b) => ({ ...b, settings: { ...b.settings, mode: "prms", ni51: true } }))}>
              Report this book under NI 51-101
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (!book.cases.length || confirm("Replace this book with the Canadian demo book? Back it up first on Reports if you need it.")) {
                const d = demoCanadaBook(book.settings.asOf);
                setBook(() => d);
              }
            }}
          >
            Load the Canadian demo book
          </button>
        </div>
      </section>
      <Disclaimer what="These NI 51-101 tables" />

      {npv && canadian.length > 0 && (
        <Answer>
          Total proved reserves are worth <b>{usd((npv["bt0.1"] as number) ?? 0)}</b> before tax and <b>{usd((npv["at0.1"] as number) ?? 0)}</b>{" "}
          after tax at 10% ({priceCase} prices). Crown royalties over the life of the wells come to <b>{usd(totalCrown)}</b>.
        </Answer>
      )}

      <div className="two">
        <section className="panel">
          <h2>Prices, escalation and tax</h2>
          <div className="row">
            <label className="field inline">
              <span>C$ per US$</span>
              <input type="number" step="any" value={cfg.cadPerUsd} onChange={(e) => setCfg({ cadPerUsd: Number(e.target.value) || 1 })} />
            </label>
            <label className="field inline">
              <span>Forecast case: prices rise, % a year</span>
              <input type="number" step="any" value={r2(cfg.priceEscPct * 100)} onChange={(e) => setCfg({ priceEscPct: Number(e.target.value) / 100 })} />
            </label>
            <label className="field inline">
              <span>Costs rise, % a year</span>
              <input type="number" step="any" value={r2(cfg.costEscPct * 100)} onChange={(e) => setCfg({ costEscPct: Number(e.target.value) / 100 })} />
            </label>
          </div>
          <div className="row">
            <label className="field inline">
              <span>Federal tax, %</span>
              <input type="number" step="any" value={r2(cfg.federalTaxPct * 100)} onChange={(e) => setCfg({ federalTaxPct: Number(e.target.value) / 100 })} />
            </label>
            {(["AB", "BC", "SK"] as Province[]).map((p) => (
              <label key={p} className="field inline">
                <span>{p} tax, %</span>
                <input
                  type="number"
                  step="any"
                  value={r2((cfg.provincialTaxPct[p] ?? 0) * 100)}
                  onChange={(e) => setCfg({ provincialTaxPct: { ...cfg.provincialTaxPct, [p]: Number(e.target.value) / 100 } })}
                />
              </label>
            ))}
            <label className="field inline">
              <span>Capital that is CDE, %</span>
              <input type="number" step="any" value={r2(cfg.cdeShare * 100)} onChange={(e) => setCfg({ cdeShare: Number(e.target.value) / 100 })} />
            </label>
          </div>
          <details>
            <summary className="muted">Opening tax pools (C$)</summary>
            <div className="row">
              {(["cee", "cde", "cogpe", "ucc41"] as const).map((k) => (
                <label key={k} className="field inline">
                  <span>{{ cee: "CEE", cde: "CDE", cogpe: "COGPE", ucc41: "Class 41 UCC" }[k]}</span>
                  <input type="number" value={cfg.openingPools[k]} onChange={(e) => setCfg({ openingPools: { ...cfg.openingPools, [k]: Number(e.target.value) || 0 } })} />
                </label>
              ))}
            </div>
          </details>
          {book.settings.display.currency !== "CAD" && (
            <button
              type="button"
              onClick={() => setBook((b) => ({ ...b, settings: { ...b.settings, display: { units: "metric", currency: "CAD", perUsd: cfg.cadPerUsd } } }))}
            >
              Show everything in C$ and metric units
            </button>
          )}
        </section>
        <section className="panel">
          <h2>Royalty rates at today's prices</h2>
          <p className="muted small">
            Oil C${r2(pOilCad)}/m³, gas C${r2(pGasCad)}/GJ, NGL C${r2(pNglCad)}/m³ (book prices less differentials, at {cfg.cadPerUsd} C$/US$).
          </p>
          <table className="grid">
            <thead>
              <tr>
                <th>Province</th>
                <th className="num">Before payout</th>
                <th className="num">Oil after</th>
                <th className="num">Gas after</th>
                <th className="num">NGL after</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Alberta (MRF)</td>
                <td className="num">5%</td>
                <td className="num">{r2(abOilRate(pOilCad) * 100)}%</td>
                <td className="num">{r2(abGasRate(pGasCad) * 100)}%</td>
                <td className="num">{r2(abNglRate(pNglCad) * 100)}%</td>
              </tr>
              <tr>
                <td>British Columbia (from 2027)</td>
                <td className="num">5%</td>
                <td className="num">{r2(abOilRate(pOilCad) * 100)}%*</td>
                <td className="num">{r2(abGasRate(pGasCad) * 100)}%*</td>
                <td className="num">{r2(abNglRate(pNglCad) * 100)}%*</td>
              </tr>
              <tr>
                <td>Saskatchewan (model)</td>
                <td className="num">{r2(cfg.sk.incentiveRate * 100)}% on first {cfg.sk.incentiveM3.toLocaleString()} m³</td>
                <td className="num" colSpan={3}>
                  {r2(cfg.sk.minRate * 100)}% to {r2(cfg.sk.maxRate * 100)}% between C${cfg.sk.lowPriceCadM3} and C${cfg.sk.highPriceCadM3}/m³
                </td>
              </tr>
            </tbody>
          </table>
          <p className="muted small">
            Alberta: 5% until the well's revenue reaches its C* drilling and completion allowance (from depth, lateral length and
            proppant), then price-sensitive rates with the maturity adjustment for low-rate wells, never below 5%.
            *B.C.'s 2027 framework is 5% until costs are recovered, then 5-40% by price; its curves are not yet published, so
            Alberta's are used. The Saskatchewan figures are placeholders to check against the province's royalty manuals.
          </p>
        </section>
      </div>

      <WellsTable book={book} setBook={setBook} runs={runs} onOpen={onOpen} />

      <section className="panel noprint">
        <div className="row">
          <fieldset className="seg" aria-label="Price case">
            {(["forecast", "constant"] as const).map((k) => (
              <label key={k} className={priceCase === k ? "on" : ""}>
                <input type="radio" name="pricecase" checked={priceCase === k} onChange={() => setPriceCase(k)} />
                {k === "forecast" ? "Forecast prices and costs" : "Constant prices and costs"}
              </label>
            ))}
          </fieldset>
          <button
            type="button"
            className="primary"
            onClick={() =>
              download(
                `ni-51-101-f1-${book.settings.asOf}-${priceCase}.xlsx`,
                xlsx([...tables, roy].map((t) => tableSheet(t, book.settings.display, book.brand?.company ? [`Prepared by ${book.brand.company}`] : []))),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              )
            }
          >
            Download the F1 tables (Excel)
          </button>
          <button type="button" onClick={printPage}>
            Print or save as PDF
          </button>
        </div>
        <p className="muted small">
          Values in {sym}. Forecast prices escalate from the book's prices at the rate set above; constant prices hold them flat.
          The tables need sign-off by a qualified reserves evaluator before filing.
        </p>
      </section>
      {tables.map((t) => (
        <ReportView key={t.title} book={book} table={t} />
      ))}
      {roy.rows.length > 0 && <ReportView book={book} table={roy} onOpen={onOpen} />}
    </>
  );
}

function WellsTable({ book, setBook, runs, onOpen }: Props) {
  const wells = book.cases.filter((c) => (c.interest ?? "wi") === "wi");
  const upd = (id: string, patch: Partial<CanadaWell> | null) =>
    setBook((b) => ({
      ...b,
      cases: b.cases.map((c) => (c.id === id ? { ...c, canada: patch === null ? null : { ...(c.canada ?? NEW_WELL), ...patch } } : c)),
    }));
  const allAb = () =>
    setBook((b) => ({ ...b, cases: b.cases.map((c) => ((c.interest ?? "wi") === "wi" && !c.canada ? { ...c, canada: { ...NEW_WELL, productType: productTypeOf(c) } } : c)) }));
  const num = (v: string) => (v === "" ? null : Number(v));
  const fmt = (v: number) => `CA$${Math.round(v).toLocaleString()}`;
  return (
    <section className="panel">
      <div className="report-head">
        <div>
          <h2>Crown royalty for each well</h2>
          <p className="muted small">
            Working-interest wells only; royalty interests carry no Crown royalty. A well's NRI here is before the Crown royalty
            (freehold and overriding royalties only).
          </p>
        </div>
        <button type="button" onClick={allAb}>
          Set every other well to Alberta Crown
        </button>
      </div>
      <div className="scroll">
        <table className="grid">
          <thead>
            <tr>
              <th>Well</th>
              <th>Province</th>
              <th>Crown share, %</th>
              <th>Product type</th>
              <th>TVD, m</th>
              <th>Lateral, m</th>
              <th>Proppant, t</th>
              <th className="num">C* allowance</th>
              <th className="num">Crown royalty</th>
            </tr>
          </thead>
          <tbody>
            {wells.map((c: WellCase) => {
              const k = c.canada;
              const e = runs.get(c.id)?.econ;
              return (
                <tr key={c.id}>
                  <td>
                    <button type="button" className="link" onClick={() => onOpen(c.id)}>
                      {c.name}
                    </button>
                  </td>
                  <td>
                    <select value={k?.province ?? ""} onChange={(ev) => upd(c.id, ev.target.value ? { province: ev.target.value as Province } : null)} aria-label={`Province for ${c.name}`}>
                      <option value="">Not Canadian</option>
                      {(Object.keys(PROVINCE_LABEL) as Province[]).map((p) => (
                        <option key={p} value={p}>
                          {{ AB: "Alberta", BC: "British Columbia", SK: "Saskatchewan", other: "Freehold only" }[p]}
                        </option>
                      ))}
                    </select>
                  </td>
                  {k ? (
                    <>
                      <td>
                        <input className="cell short" type="number" value={r2(k.crownShare * 100)} onChange={(ev) => upd(c.id, { crownShare: (num(ev.target.value) ?? 0) / 100 })} />
                      </td>
                      <td>
                        <select value={k.productType} onChange={(ev) => upd(c.id, { productType: ev.target.value as ProductType })}>
                          {PRODUCT_TYPES.map((p) => (
                            <option key={p}>{p}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input className="cell short" type="number" value={k.tvdM ?? ""} onChange={(ev) => upd(c.id, { tvdM: num(ev.target.value) })} />
                      </td>
                      <td>
                        <input
                          className="cell short"
                          type="number"
                          placeholder={c.lateralFt ? String(Math.round(c.lateralFt * 0.3048)) : ""}
                          value={k.tllM ?? ""}
                          onChange={(ev) => upd(c.id, { tllM: num(ev.target.value) })}
                        />
                      </td>
                      <td>
                        <input className="cell short" type="number" value={k.proppantT ?? ""} onChange={(ev) => upd(c.id, { proppantT: num(ev.target.value) })} />
                      </td>
                      <td className="num">{k.province === "SK" ? "n/a" : fmt(cStar(k.tvdM ?? 0, k.tllM ?? (c.lateralFt ?? 0) * 0.3048, k.proppantT ?? 0))}</td>
                      <td className="num">{e ? usd(crownOf(e)) : ""}</td>
                    </>
                  ) : (
                    <td colSpan={7} className="muted">
                      —
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
