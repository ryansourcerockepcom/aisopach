// Release 5: a well's incremental projects (workovers, recompletions, refracs, lift changes) and what each adds.
import { useMemo, useState } from "react";
import { PROJECT_KINDS } from "../engine/analysis.ts";
import type { ArpsParams } from "../engine/engine.ts";
import { boe, currencySymbol, getDisplay, pct, usd } from "../format.ts";
import { incrementOf } from "../incremental.ts";
import { type Book, newId, type WellCase } from "../workbench.ts";
import { firstProdOf, kindLabel, newProject, PROJECT_STATUS, type ProjectStatus, type WellProject } from "../wellprojects.ts";

const r2 = (v: number) => Math.round(v * 100) / 100;

export function ProjectsTab({ book, c, set }: { book: Book; c: WellCase; set: (p: Partial<WellCase>) => void }) {
  const disp = getDisplay();
  const sym = currencySymbol(disp.currency);
  const per = disp.perUsd > 0 ? disp.perUsd : 1;
  const ps = c.projects ?? [];
  const [kind, setKind] = useState(PROJECT_KINDS[0]!.id);
  const [open, setOpen] = useState<string | null>(null);
  const setP = (id: string, patch: Partial<WellProject>) => set({ projects: ps.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  const incs = useMemo(() => new Map(ps.map((p) => [p.id, incrementOf(c, book.settings, p)])), [c, book.settings, ps]);
  const add = () => {
    const p = newProject(kind, book.settings.asOf, newId());
    set({ projects: [...ps, p] });
    setOpen(p.id);
  };
  const money = (v: number | null | undefined) => (v == null ? "" : r2(v * per));
  const totalInside = ps.filter((p) => p.include && p.status !== "dropped");
  return (
    <>
      <section className="panel">
        <h2>Projects on this well</h2>
        <p className="muted small">
          Work that adds volume or slows the decline: a workover, recompletion, refrac, a change of lift. Each project's added volumes are
          multiplied by its chance of success; its capital is not. Tick <b>In the well</b> to carry it in the well's numbers and the
          project's totals. Either way you see what it adds below: the well run with it and without it.
        </p>
        <div className="row">
          <label className="field">
            <span>Kind</span>
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              {PROJECT_KINDS.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="primary" onClick={add}>
            Add project
          </button>
          {ps.length > 0 && (
            <span className="muted small">
              {totalInside.length} of {ps.length} in the well's numbers
            </span>
          )}
        </div>
      </section>

      {ps.length > 0 && (
        <section className="panel">
          <h3>What each adds</h3>
          <div className="scroll">
            <table className="grid">
              <thead>
                <tr>
                  <th>In the well</th>
                  <th>Project</th>
                  <th>Status</th>
                  <th>Spend</th>
                  <th>First added volume</th>
                  <th className="num">Net capital</th>
                  <th className="num">Chance</th>
                  <th className="num">Added reserves (risked)</th>
                  <th className="num">Added PV-10 (risked)</th>
                  <th className="num">PV-10 if it works</th>
                  <th className="num">IRR if it works</th>
                  <th className="num">Payout</th>
                  <th className="num">PV per $</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {ps.map((p) => {
                  const inc = incs.get(p.id);
                  return (
                    <tr key={p.id} className={p.status === "dropped" ? "muted" : ""}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Carry ${p.name} in the well`}
                          checked={p.include}
                          disabled={p.status === "dropped"}
                          onChange={(e) => setP(p.id, { include: e.target.checked })}
                        />
                      </td>
                      <td>
                        <button type="button" className="link" onClick={() => setOpen(open === p.id ? null : p.id)}>
                          {p.name}
                        </button>{" "}
                        {kindLabel(p.kind) !== p.name && <span className="muted small">{kindLabel(p.kind)}</span>}
                      </td>
                      <td>{PROJECT_STATUS.find((s) => s[0] === p.status)?.[1]}</td>
                      <td>{p.startMonth}</td>
                      <td>{firstProdOf(p)}</td>
                      {inc?.error ? (
                        <td colSpan={8} className="warn">
                          {inc.error}
                        </td>
                      ) : (
                        <>
                          <td className="num">{usd(inc?.netCapex ?? 0)}</td>
                          <td className="num">{pct(p.risk)}</td>
                          <td className="num">{boe(inc?.netBoe ?? 0)}</td>
                          <td className={`num ${(inc?.pv10 ?? 0) < 0 ? "neg" : ""}`}>{usd(inc?.pv10 ?? 0)}</td>
                          <td className="num">{usd(inc?.pv10IfWorks ?? 0)}</td>
                          <td className="num">{inc?.irr == null ? "n/a" : pct(inc.irr)}</td>
                          <td className="num">{inc?.payoutMonths == null ? "never" : `${inc.payoutMonths} mo`}</td>
                          <td className="num">{inc?.pir == null ? "n/a" : r2(inc.pir).toFixed(2)}</td>
                        </>
                      )}
                      <td>
                        <button type="button" onClick={() => setOpen(open === p.id ? null : p.id)}>
                          {open === p.id ? "Close" : "Edit"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            Added reserves and PV-10 are the well with the project less the well without it, so they include any life it adds past the
            economic limit. IRR and payout are of that difference, if the project works.
          </p>
        </section>
      )}

      {ps
        .filter((p) => p.id === open)
        .map((p) => (
          <section className="panel" key={p.id}>
            <h3>{p.name}</h3>
            <div className="fieldgrid">
              <label className="field">
                <span>Name</span>
                <input value={p.name} onChange={(e) => setP(p.id, { name: e.target.value })} />
              </label>
              <label className="field">
                <span>Kind</span>
                <select value={p.kind} onChange={(e) => setP(p.id, { kind: e.target.value })}>
                  {PROJECT_KINDS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Status</span>
                <select value={p.status} onChange={(e) => setP(p.id, { status: e.target.value as ProjectStatus })}>
                  {PROJECT_STATUS.map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Spend month</span>
                <input type="month" value={p.startMonth} onChange={(e) => e.target.value && setP(p.id, { startMonth: e.target.value })} />
              </label>
              <Num label="Months to first added volume" value={p.monthsToFirstProd} onChange={(v) => setP(p.id, { monthsToFirstProd: Math.max(0, v) })} />
              <Num label={`Capital, gross (${sym})`} value={money(p.capexUsd)} onChange={(v) => setP(p.id, { capexUsd: v / per })} />
              <Num label="Chance of success (%)" value={r2(p.risk * 100)} onChange={(v) => setP(p.id, { risk: Math.min(1, Math.max(0, v / 100)) })} />
              <Num
                label={`Operating cost change (${sym}/month)`}
                value={money(p.loeDeltaMonth)}
                onChange={(v) => setP(p.id, { loeDeltaMonth: v / per })}
              />
              <Num label={`Plugging cost change (${sym})`} value={money(p.aroDeltaUsd)} onChange={(v) => setP(p.id, { aroDeltaUsd: v / per })} />
              <Num
                label="Decline held back (%)"
                value={r2(p.arrestPct * 100)}
                onChange={(v) => setP(p.id, { arrestPct: Math.min(1, Math.max(0, v / 100)) })}
              />
            </div>
            <h4>Added rates (gross, from the first added month)</h4>
            <DeclineRow label="Oil, bbl/d" v={p.oil} onChange={(oil) => setP(p.id, { oil })} />
            <DeclineRow label="Gas, mcf/d" v={p.gas} onChange={(gas) => setP(p.id, { gas })} />
            <label className="field">
              <span>Note</span>
              <input value={p.note ?? ""} onChange={(e) => setP(p.id, { note: e.target.value })} />
            </label>
            <div className="row">
              <button
                type="button"
                className="danger"
                onClick={() => {
                  if (confirm(`Delete the project ${p.name}?`)) {
                    set({ projects: ps.filter((x) => x.id !== p.id) });
                    setOpen(null);
                  }
                }}
              >
                Delete project
              </button>
            </div>
          </section>
        ))}
    </>
  );
}

function Num({ label, value, onChange }: { label: string; value: number | ""; onChange: (v: number) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input type="number" step="any" value={value} onChange={(e) => e.target.value !== "" && onChange(Number(e.target.value))} />
    </label>
  );
}

function DeclineRow({ label, v, onChange }: { label: string; v: ArpsParams; onChange: (v: ArpsParams) => void }) {
  return (
    <div className="fieldgrid">
      <Num label={`${label}: initial rate`} value={r2(v.qi)} onChange={(qi) => onChange({ ...v, qi: Math.max(0, qi) })} />
      <Num label="Initial decline (%/yr)" value={r2(v.di * 100)} onChange={(d) => onChange({ ...v, di: Math.max(0, d / 100) })} />
      <Num label="b" value={r2(v.b)} onChange={(b) => onChange({ ...v, b: Math.max(0, b) })} />
      <Num label="Final decline (%/yr)" value={r2(v.dmin * 100)} onChange={(d) => onChange({ ...v, dmin: Math.max(0, d / 100) })} />
    </div>
  );
}
