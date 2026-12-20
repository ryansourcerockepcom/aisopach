import { LIVE } from "../live/api.ts";
import { EconLimitFields } from "./EconLimitFields.tsx";
import { useState } from "react";
import type { ProjectLook } from "../projecticons.ts";
import { IconPicker, ProjectBadge } from "./ProjectIcon.tsx";
import { type Market, PHDWIN_CONVENTIONS } from "../engine/engine.ts";
import {
  CURRENCIES,
  type Display,
  type PriceKind,
  priceFromDisplay,
  priceToDisplay,
  priceUnit,
  type Units,
} from "../format.ts";
import { type Book, firstCashMonthText, type Settings } from "../workbench.ts";
import { JOBS } from "../workflow.ts";
import { SECTIONS, sectionState, sigOf } from "../settings.ts";
import { idCodesOf } from "../casedata.ts";
import { PersonalPrefs, ProjectLists } from "./PrefsPanels.tsx";
import { StreamsPanel, TaxModelsPanel } from "./TaxModels.tsx";

/** Preferences that belong to the person in this browser, not to a project. */
export interface Personal {
  who: string;
  setWho: (v: string) => void;
  large: boolean;
  setLarge: (v: boolean) => void;
  look?: "workstation" | "classic" | "ocean" | "dark";
  setLook?: (v: "workstation" | "classic" | "ocean" | "dark") => void;
}

/** Market inputs; a price is entered in the evaluator's currency and units and stored per barrel/mcf in USD. */
export type MarketGroup = "Oil" | "Gas" | "NGL" | "Water" | "Taxes";
export const MARKET_FIELDS: [keyof Market, string, PriceKind | "pct" | null, MarketGroup][] = [
  ["oil_diff", "Oil differential (your price less WTI)", "per_bbl", "Oil"],
  ["transport_per_bbl", "Oil transport", "per_bbl", "Oil"],
  ["gas_diff", "Gas basis differential (your hub less Henry Hub)", "per_mmbtu", "Gas"],
  ["btu_factor", "Gas heat content factor (MMBtu per mcf)", null, "Gas"],
  ["shrink_pct", "Gas shrink: fuel, flare and processing, %", "pct", "Gas"],
  ["gathering_per_mcf", "Gathering and compression", "per_mcf", "Gas"],
  ["processing_per_mcf", "Processing fee, per wellhead mcf", "per_mcf", "Gas"],
  ["pop_pct", "Percent of proceeds you keep (100 for a fee contract), %", "pct", "Gas"],
  ["ngl_yield_bbl_per_mmcf", "NGL yield, bbl per MMcf of wellhead gas", null, "NGL"],
  ["ngl_pct_wti", "NGL price, % of WTI", "pct", "NGL"],
  ["ngl_tf_per_bbl", "NGL transport and fractionation", "per_bbl", "NGL"],
  ["water_disposal_per_bbl", "Water disposal and hauling", "per_bbl", "Water"],
  ["sev_tax_oil_pct", "Oil severance or production tax, %", "pct", "Taxes"],
  ["sev_tax_gas_pct", "Gas severance or production tax, %", "pct", "Taxes"],
  ["ad_val_pct", "Ad valorem or property tax, %", "pct", "Taxes"],
];
export const MARKET_GROUPS: MarketGroup[] = ["Oil", "Gas", "NGL", "Water", "Taxes"];
/** A blank field means this, not zero. */
export const MARKET_BLANK: Partial<Record<keyof Market, number>> = { pop_pct: 1, btu_factor: 1 };

const round = (v: number) => Math.round(v * 100) / 100;

export function SettingsScreen({
  book,
  setBook,
  projectName,
  onRename,
  look,
  onLook,
  personal,
}: {
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  projectName: string;
  onRename: (name: string) => void;
  /** The project's icon and colour, and setting them (saved at once). */
  look: ProjectLook;
  onLook: (look: ProjectLook) => void;
  personal: Personal;
}) {
  const s = book.settings;
  const d = s.display;
  const set = (patch: Partial<Settings>) => setBook((b) => ({ ...b, settings: { ...b.settings, ...patch } }));
  const setDisplay = (patch: Partial<Display>) => set({ display: { ...d, ...patch } });
  const num = (v: string) => (v === "" ? 0 : Number(v));
  const shown = (kind: PriceKind | "pct" | null, v: number) =>
    kind === "pct" ? round(v * 100) : kind ? round(priceToDisplay(kind, v, d)) : v;
  const stored = (kind: PriceKind | "pct" | null, v: number) =>
    kind === "pct" ? v / 100 : kind ? priceFromDisplay(kind, v, d) : v;
  const usd = d.currency === "USD";
  const standard = s.ni51 ? "ni51" : s.mode;
  const setStandard = (m: "sec" | "prms" | "ni51") => set({ mode: m === "sec" ? "sec" : "prms", ni51: m === "ni51" });
  const [name, setName] = useState(projectName);
  const done = SECTIONS.filter(([k]) => sectionState(book, k) === "checked").length;
  // A tick on each section: checked for this project, by whom and when; it shows when something changed since.
  const check = (k: string) => {
    const st = sectionState(book, k);
    return (
      <label className="check" title="Tick once you have checked this section for this project">
        <input
          type="checkbox"
          checked={st === "checked"}
          onChange={(e) =>
            setBook((b) => {
              const next = { ...(b.settings.checked ?? {}) };
              if (e.target.checked) next[k] = { at: new Date().toISOString(), by: personal.who, sig: sigOf(k, b) };
              else delete next[k];
              return { ...b, settings: { ...b.settings, checked: next } };
            })
          }
        />
        {st === "checked"
          ? `Checked by ${s.checked?.[k]?.by} on ${s.checked?.[k]?.at.slice(0, 10)}`
          : st === "changed"
            ? "Changed since it was checked: check again"
            : "Checked for this project"}
      </label>
    );
  };
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Project settings</p>
          <h1 className="withbadge">
            <ProjectBadge look={look} size={36} />
            {projectName}
          </h1>
          <p className="lede">
            Everything on this page belongs to this project only: each project has its own standard, jurisdiction,
            effective date, prices, units, currency and market terms. {done} of {SECTIONS.length} sections checked.
          </p>
        </div>
      </section>
      <div className="two">
        <section className="panel">
          <h2>Project</h2>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim() && name.trim() !== projectName) onRename(name.trim());
            }}
          >
            <label className="field inline">
              <span>Project name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            {name.trim() !== projectName && (
              <button type="submit" className="primary">
                Rename
              </button>
            )}
          </form>
          <div className="field">
            <span>Icon and colour</span>
            <IconPicker value={look} onChange={onLook} />
          </div>
          <p className="field">
            <span>Reporting standard</span>
          </p>
          <fieldset className="seg" aria-label="Reporting standard">
            {(
              [
                ["sec", "SEC"],
                ["prms", "SPE-PRMS"],
                ["ni51", "NI 51-101"],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className={standard === k ? "on" : ""}>
                <input type="radio" name="standard" checked={standard === k} onChange={() => setStandard(k)} />
                {label}
              </label>
            ))}
          </fieldset>
          {standard === "ni51" && d.currency !== "CAD" && (
            <p className="muted small">
              Canadian reports are usually in Canadian dollars.{" "}
              <button type="button" className="link" onClick={() => setDisplay({ currency: "CAD", perUsd: s.canada?.cadPerUsd ?? 1.37 })}>
                Switch this project to CAD
              </button>
            </p>
          )}
          <div className="row">
            <label className="field inline">
              <span>Country</span>
              <input
                value={s.jurisdiction?.country ?? ""}
                placeholder="e.g. USA, Canada"
                onChange={(e) => set({ jurisdiction: { ...s.jurisdiction, country: e.target.value } })}
              />
            </label>
            <label className="field inline">
              <span>State or province</span>
              <input
                value={s.jurisdiction?.state ?? ""}
                placeholder="e.g. TX, AB"
                maxLength={3}
                onChange={(e) => set({ jurisdiction: { ...s.jurisdiction, state: e.target.value.toUpperCase() } })}
              />
            </label>
          </div>
          <label className="field">
            <span>What this project is for</span>
            <select value={book.job ?? ""} onChange={(e) => setBook((b) => ({ ...b, job: e.target.value || undefined }))}>
              <option value="">(not set)</option>
              {JOBS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <p className="muted small">New wells start in this country and state or province. The job sets Home's step-by-step guide.</p>
          {check("project")}
        </section>
        <section className="panel">
          <h2>Evaluation</h2>
          <label className="field">
            <span>Effective date</span>
            <input type="month" value={s.asOf} onChange={(e) => e.target.value && set({ asOf: e.target.value })} />
          </label>
          {s.asOf && <p className="muted small">{firstCashMonthText(s.asOf)}</p>}
          <label className="field">
            <span>Oil price (WTI), {priceUnit("per_bbl", d)}, flat</span>
            <input
              type="number"
              step="any"
              value={shown("per_bbl", s.wti)}
              onChange={(e) => set({ wti: stored("per_bbl", num(e.target.value)) })}
            />
          </label>
          <label className="field">
            <span>Gas price (Henry Hub), {priceUnit("per_mmbtu", d)}, flat</span>
            <input
              type="number"
              step="any"
              value={shown("per_mmbtu", s.hh)}
              onChange={(e) => set({ hh: stored("per_mmbtu", num(e.target.value)) })}
            />
          </label>
          <label className="check">
            <input type="checkbox" checked={s.secPrices} onChange={(e) => set({ secPrices: e.target.checked })} />
            These are the SEC twelve-month first-day-of-month average prices
          </label>
          <label className="field">
            <span>Cost increase, % a year (SEC holds costs flat, so leave 0 for SEC)</span>
            <input
              type="number"
              step="any"
              value={round(s.costEscPct * 100)}
              onChange={(e) => set({ costEscPct: num(e.target.value) / 100 })}
            />
          </label>
          <div className="row">
            <label className="field">
              <span>Capital increase, % a year (blank: same as costs)</span>
              <input
                type="number"
                step="any"
                value={s.capexEscPct == null ? "" : round(s.capexEscPct * 100)}
                onChange={(e) => set({ capexEscPct: e.target.value === "" ? null : num(e.target.value) / 100 })}
              />
            </label>
            <label className="field">
              <span>Increases start (blank: first forecast month)</span>
              <input type="month" value={s.escStart ?? ""} onChange={(e) => set({ escStart: e.target.value || null })} />
            </label>
          </div>
          <label className="field">
            <span>Price deck this project runs on</span>
            <select value={s.deckId ?? ""} onChange={(e) => set({ deckId: e.target.value || null })}>
              <option value="">Flat prices above</option>
              {(s.priceDecks ?? []).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </label>
          <p className="muted small">Build or paste price decks on Prices and differentials.</p>
          <h3>Volumes and discounting</h3>
          <label className="field">
            <span>Calculation conventions</span>
            <select
              value={s.conventions?.volumes === "calendar" && s.conventions?.discount === "continuous" ? "phdwin" : s.conventions ? "custom" : "engine"}
              onChange={(e) =>
                set({
                  conventions:
                    e.target.value === "phdwin"
                      ? { ...PHDWIN_CONVENTIONS, discountDate: s.conventions?.discountDate ?? null }
                      : e.target.value === "engine"
                        ? null
                        : { volumes: "midpoint", discount: "endMonth", discountDate: s.conventions?.discountDate ?? null },
                })
              }
            >
              <option value="engine">Mid-month (rate at mid-month, monthly compounding)</option>
              <option value="phdwin">PHDWin (calendar days, continuous, end of month)</option>
              <option value="custom">Choose each</option>
            </select>
          </label>
          {s.conventions && (
            <div className="row">
              <label className="field">
                <span>Monthly volumes</span>
                <select
                  value={s.conventions.volumes ?? "midpoint"}
                  onChange={(e) => set({ conventions: { ...s.conventions, volumes: e.target.value as "midpoint" | "calendar" } })}
                >
                  <option value="midpoint">Rate at mid-month times the days</option>
                  <option value="calendar">Exact over the calendar days</option>
                </select>
              </label>
              <label className="field">
                <span>Discounting</span>
                <select
                  value={s.conventions.discount ?? "midMonth"}
                  onChange={(e) => set({ conventions: { ...s.conventions, discount: e.target.value as "midMonth" | "endMonth" | "continuous" } })}
                >
                  <option value="midMonth">Mid-month, monthly compounding</option>
                  <option value="endMonth">End of month, annual compounding</option>
                  <option value="continuous">Continuous, end of month (capital at the start)</option>
                </select>
              </label>
              <label className="field">
                <span>Discount date (blank: first forecast month)</span>
                <input
                  type="date"
                  value={s.conventions.discountDate ?? ""}
                  onChange={(e) => set({ conventions: { ...s.conventions, discountDate: e.target.value || null } })}
                />
              </label>
            </div>
          )}
          <label className="field">
            <span>Present worth profile, % (the discount rates shown on reports, up to ten)</span>
            <input
              defaultValue={(s.pwRates ?? []).map((r) => Math.round(r * 100)).join(", ")}
              placeholder="e.g. 5, 8, 10, 12, 15, 20, 25, 30, 40, 50"
              onBlur={(e) =>
                set({
                  pwRates: e.target.value
                    .split(/[,\s]+/)
                    .map(Number)
                    .filter((x) => Number.isFinite(x) && x >= 0 && x <= 100 && e.target.value.trim() !== "")
                    .slice(0, 10)
                    .map((x) => Math.round(x) / 100),
                })
              }
            />
          </label>
          <p className="muted small">
            PHDWin conventions reproduce PHDWin's own figures to the cent: each month's volume is the exact integral of the curve over its
            calendar days, and cash is discounted continuously to the end of each month, with capital at the start of its month.
          </p>
          <h3>ID codes</h3>
          <label className="field">
            <span>The identifiers each well carries, one per line (Case ID is automatic)</span>
            <textarea
              rows={4}
              defaultValue={idCodesOf(s).join("\n")}
              onBlur={(e) => {
                const xs = [...new Set(e.target.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean))];
                set({ idCodes: xs.length ? xs : null });
              }}
            />
          </label>
          <h3>Economic limit</h3>
          <p className="muted small">Every well stops here unless it has its own limit on its Costs tab.</p>
          <EconLimitFields value={s.econLimit} onChange={(v) => set({ econLimit: v })} />
          {check("evaluation")}
        </section>
        <section className="panel">
          <h2>Units and currency</h2>
          <fieldset className="seg" aria-label="Units">
            {(
              [
                ["field", "Field (bbl, mcf)"],
                ["metric", "Metric (m³, e³m³)"],
              ] as [Units, string][]
            ).map(([k, label]) => (
              <label key={k} className={d.units === k ? "on" : ""}>
                <input type="radio" name="units" checked={d.units === k} onChange={() => setDisplay({ units: k })} />
                {label}
              </label>
            ))}
          </fieldset>
          <label className="field">
            <span>Currency</span>
            <select
              value={d.currency}
              onChange={(e) =>
                setDisplay({ currency: e.target.value, perUsd: e.target.value === "USD" ? 1 : d.perUsd })
              }
            >
              {CURRENCIES.map(([code, name]) => (
                <option key={code} value={code}>
                  {code}, {name}
                </option>
              ))}
            </select>
          </label>
          {!usd && (
            <label className="field">
              <span>Exchange rate: {d.currency} per US dollar</span>
              <input
                type="number"
                step="any"
                min="0"
                value={d.perUsd}
                onChange={(e) => {
                  const v = num(e.target.value);
                  if (v > 0) setDisplay({ perUsd: v });
                }}
              />
            </label>
          )}
          <p className="muted small">
            Changes how numbers are shown and entered. The engine works in barrels, mcf and US dollars underneath, so
            switching back and forth never changes a result.
          </p>
          {check("units")}
        </section>
        <details className="panel more">
          <summary>
            <h2>Market and taxes</h2>
            <span className="muted small">Differentials, gas shrink and fees, NGL, water, taxes. The defaults suit a Permian well.</span>
          </summary>
          <p className="muted small">
            The book's defaults. Differentials that vary by basin, county or formation go in areas on the Prices and
            differentials screen; a single well's own terms go on the well.
          </p>
          <div className="mgroups">
            {MARKET_GROUPS.map((g) => (
              <fieldset key={g} className="mgroup">
                <legend>{g}</legend>
                {MARKET_FIELDS.filter((f) => f[3] === g).map(([k, label, kind]) => (
                  <label className="field" key={k}>
                    <span>
                      {label}
                      {kind && kind !== "pct" ? `, ${priceUnit(kind, d)}` : ""}
                    </span>
                    <input
                      type="number"
                      step="any"
                      value={shown(kind, (s.market[k] as number | null | undefined) ?? MARKET_BLANK[k] ?? 0)}
                      onChange={(e) => set({ market: { ...s.market, [k]: stored(kind, num(e.target.value)) } })}
                    />
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
          {check("market")}
        </details>
        <section className="panel">
          <h2>Just for you, in every project</h2>
          <p className="muted small">These belong to you in this browser, not to the project.</p>
          <label className="field">
            <span>Your name, for the change history</span>
            <input value={personal.who} onChange={(e) => personal.setWho(e.target.value)} />
          </label>
          <label className="check">
            <input type="checkbox" checked={personal.large} onChange={(e) => personal.setLarge(e.target.checked)} />
            Larger text
          </label>
          {personal.look && personal.setLook && (
            <label className="field">
              <span>Look</span>
              <select value={personal.look} onChange={(e) => personal.setLook?.(e.target.value as "workstation" | "classic" | "ocean" | "dark")}>
                <option value="workstation">Workstation: charcoal ribbon, four graphs to a well</option>
                <option value="classic">Classic: light grey desktop</option>
                <option value="ocean">Ocean: cool blues, pale blue ribbon</option>
                <option value="dark">Dark</option>
              </select>
            </label>
          )}
          <PersonalPrefs />
        </section>
        <ProjectLists s={s} set={set} />
        <TaxModelsPanel s={s} set={set} />
        <StreamsPanel s={s} set={set} />
        <section className="panel">
          <h2>This project's wells</h2>
          <p className="muted small">
            {LIVE ? "Projects are saved to your account on the server." : "Projects are kept in this browser."} Clearing the wells cannot
            be undone (download a backup from Reports first).
          </p>
          <button
            type="button"
            className="danger"
            onClick={() => {
              if (window.confirm(`Clear every well in ${projectName}?`)) setBook((b) => ({ ...b, cases: [] }));
            }}
          >
            Clear all wells
          </button>
        </section>
      </div>
    </>
  );
}
