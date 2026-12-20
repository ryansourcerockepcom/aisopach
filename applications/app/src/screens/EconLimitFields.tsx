// The economic limit inputs, for the project's default (Project settings) and a well's own (its Costs tab).
import { DEFAULT_ECON_LIMIT, type EconLimit } from "../engine/engine.ts";
import { currencySymbol, getDisplay } from "../format.ts";
import { NumberField } from "./WellDetail.tsx";

export function EconLimitFields({
  value,
  base = DEFAULT_ECON_LIMIT,
  onChange,
}: {
  /** What is set here; anything missing comes from `base`. */
  value: Partial<EconLimit> | null | undefined;
  base?: EconLimit;
  onChange: (v: Partial<EconLimit>) => void;
}) {
  const disp = getDisplay();
  const sym = currencySymbol(disp.currency);
  const v = value ?? {};
  const lim: EconLimit = { ...base, ...v };
  const set = (p: Partial<EconLimit>) => onChange({ ...v, ...p });
  const money = (x: number) => Math.round(x * disp.perUsd * 100) / 100;
  const unmoney = (x: number | null) => (x == null ? 0 : x / (disp.perUsd > 0 ? disp.perUsd : 1));
  const cash = lim.mode === "cashflow" || lim.mode === "both";
  const rate = lim.mode === "rate" || lim.mode === "both";
  return (
    <>
      <label className="field">
        <span>Economic limit</span>
        <select value={lim.mode} onChange={(ev) => set({ mode: ev.target.value as EconLimit["mode"] })}>
          <option value="cashflow">When cash flow turns negative</option>
          <option value="rate">Below a minimum rate</option>
          <option value="both">Either</option>
          <option value="none">Never (run to the end of the forecast)</option>
        </select>
      </label>
      {cash && (
        <>
          <div className="row">
            <NumberField label={`Loss allowed, ${sym} per month`} value={money(lim.lossUsd)} onChange={(x) => set({ lossUsd: unmoney(x) })} />
            <NumberField
              label="For how many months in a row"
              value={lim.consecutiveMonths}
              onChange={(x) => set({ consecutiveMonths: Math.max(1, Math.round(x ?? 3)) })}
            />
          </div>
          <label className="field">
            <span>Where it cuts off</span>
            <select value={lim.cut ?? "first"} onChange={(ev) => set({ cut: ev.target.value as "first" | "last" | "max" })}>
              <option value="first">At the first run of losing months</option>
              <option value="last">At the last month that makes money (ride through a bad patch)</option>
              <option value="max">Where cumulative cash flow peaks (PHDWin's Max Cum Cash Flow)</option>
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={!!lim.excludeOverhead} onChange={(ev) => set({ excludeOverhead: ev.target.checked })} />
            Leave overhead out of the limit test (it is still charged)
          </label>
        </>
      )}
      {rate && (
        <div className="row">
          <NumberField label="Minimum rate, BOE per day" value={lim.minRateBoePerDay || null} onChange={(x) => set({ minRateBoePerDay: x ?? 0 })} />
          <NumberField label="Minimum oil, bbl per day" value={lim.minOilPerDay || null} onChange={(x) => set({ minOilPerDay: x ?? 0 })} />
          <NumberField label="Minimum gas, mcf per day" value={lim.minGasPerDay || null} onChange={(x) => set({ minGasPerDay: x ?? 0 })} />
        </div>
      )}
      {rate && <p className="muted small">The well stops when it is below every minimum you set (gross rates).</p>}
      <div className="row">
        <NumberField
          label="Longest life, months"
          value={lim.maxLifeMonths}
          onChange={(x) => set({ maxLifeMonths: x ?? DEFAULT_ECON_LIMIT.maxLifeMonths })}
        />
        <NumberField
          label="Keep producing at least, months"
          value={lim.minLifeMonths ?? null}
          onChange={(x) => set({ minLifeMonths: x ?? undefined })}
        />
        <label className="field">
          <span>Stop on a date (plugged that month)</span>
          <input type="month" value={lim.stopMonth ?? ""} onChange={(ev) => set({ stopMonth: ev.target.value || null })} />
        </label>
      </div>
    </>
  );
}
