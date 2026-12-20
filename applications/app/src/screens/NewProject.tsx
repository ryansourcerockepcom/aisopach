// Building a project on one page: its name and settings, its fields and leases as a typed or pasted list, and
// where its wells go. Everything here can be changed later in the project.
import { useMemo, useState } from "react";
import { moveWells } from "../org.ts";
import { applyFieldPlan, parseFieldList } from "../portfolio.ts";
import { createProject, type ProjectIndex, readBook, settingsSummary, withSettingsOf } from "../projects.ts";
import { type Book, emptyBook, firstCashMonthText, withDefaults } from "../workbench.ts";
import { newWell } from "../wells.ts";
import { projectLook, type ProjectLook } from "../projecticons.ts";
import type { Target } from "./Assets.tsx";
import { IconPicker, ProjectBadge } from "./ProjectIcon.tsx";

const thisMonth = () => new Date().toISOString().slice(0, 7);

export function NewProjectScreen({
  projects,
  onCreated,
  onCancel,
}: {
  projects: ProjectIndex;
  /** The project is made and open; `importInto` set means go on to Add data, putting the wells there. */
  onCreated: (ix: ProjectIndex, importInto?: Target | null) => void;
  onCancel: () => void;
}) {
  const kv = localStorage;
  const [name, setName] = useState("");
  // A fresh colour for each new project, from a made-up id, so a row of new projects does not all look alike.
  const [look, setLook] = useState<ProjectLook>(() => projectLook({ id: `n${projects.list.length}${Date.now()}`, icon: "pumpjack" }));
  const [from, setFrom] = useState(projects.active);
  const base = useMemo((): Book => {
    const src = from ? readBook(kv, from) : null;
    return src ? withSettingsOf(withDefaults(src)) : withDefaults(emptyBook(thisMonth()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from]);
  const summary = settingsSummary(base);
  const [standard, setStandard] = useState<"sec" | "prms" | "ni51" | null>(null);
  const [money, setMoney] = useState<"usd" | "cad" | null>(null);
  const [asOf, setAsOf] = useState<string | null>(null);
  const std = standard ?? (base.settings.ni51 ? "ni51" : base.settings.mode);
  const cur = money ?? (base.settings.display.currency === "CAD" ? "cad" : "usd");
  const date = asOf ?? base.settings.asOf;
  const [list, setList] = useState("");
  const plan = useMemo(() => parseFieldList(list), [list]);
  const nLeases = plan.reduce((a, p) => a + p.leases.length, 0);
  const [then, setThen] = useState<"files" | "hand" | "none">("files");
  const [into, setInto] = useState("");
  const [hand, setHand] = useState("");
  const options: [string, string][] = plan.flatMap((p): [string, string][] => [
    [`f:${p.field}`, p.field],
    ...p.leases.map((l): [string, string] => [`l:${l}`, `${p.field} › ${l}`]),
  ]);

  const create = () => {
    let b: Book = {
      ...base,
      settings: {
        ...base.settings,
        asOf: date,
        mode: std === "sec" ? "sec" : "prms",
        ni51: std === "ni51",
        display:
          cur === "cad"
            ? { ...base.settings.display, currency: "CAD", units: "metric", perUsd: base.settings.canada?.cadPerUsd ?? 1.37 }
            : { ...base.settings.display, currency: "USD", units: "field", perUsd: 1 },
      },
    };
    b = applyFieldPlan(b, plan);
    const target = ((): Target | null => {
      if (!into) return null;
      const n = into.slice(2).toLowerCase();
      if (into.startsWith("l:")) {
        const l = b.leases?.find((x) => x.name.toLowerCase() === n);
        return l ? { leaseId: l.id } : null;
      }
      const f = b.fields?.find((x) => x.name.toLowerCase() === n);
      return f ? { fieldId: f.id } : null;
    })();
    if (then === "hand") {
      const names = hand
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const made = names.map((n) => newWell(b, n));
      b = { ...b, cases: [...b.cases, ...made] };
      if (target) b = moveWells(b, made.map((w) => w.id), target);
    }
    const ix = createProject(kv, name || "New project", b, look);
    onCreated(ix, then === "files" ? target : undefined);
  };

  const seg = <T extends string>(value: T, set: (v: T) => void, opts: [T, string][], label: string) => (
    <fieldset className="seg" aria-label={label}>
      {opts.map(([v, l]) => (
        <label key={v} className={value === v ? "on" : ""}>
          <input type="radio" checked={value === v} onChange={() => set(v)} />
          {l}
        </label>
      ))}
    </fieldset>
  );

  return (
    <>
      <section className="head">
        <div>
          <h1>Build a project</h1>
          <p className="lede">Three short steps on one page. Everything can be changed later inside the project.</p>
        </div>
        <button type="button" className="link" onClick={onCancel}>
          Back to the portfolio
        </button>
      </section>
      <form
        className="three builder"
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        <section className="panel">
          <h2>1 · Name and settings</h2>
          <div className="pad">
            <div className="namewithbadge">
              <ProjectBadge look={look} size={44} label="This project's icon" />
              <label className="field">
                <span>Project name</span>
                <input value={name} autoFocus placeholder="e.g. West Texas acquisition" onChange={(e) => setName(e.target.value)} />
              </label>
            </div>
            <div className="field">
              <span>Icon and colour</span>
              <IconPicker value={look} onChange={setLook} />
            </div>
            <label className="field">
              <span>Start from the settings of</span>
              <select
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  setStandard(null);
                  setMoney(null);
                  setAsOf(null);
                }}
              >
                {projects.list.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({[p.standard, p.currency].filter(Boolean).join(", ") || "defaults"})
                  </option>
                ))}
                <option value="">Defaults</option>
              </select>
              <small className="muted">Prices and decks, differentials, taxes, bank terms and report branding come with it. {summary.standard}.</small>
            </label>
            <div className="field">
              <span>Reporting standard</span>
              {seg(std, setStandard, [
                ["sec", "SEC"],
                ["prms", "SPE-PRMS"],
                ["ni51", "NI 51-101"],
              ], "Reporting standard")}
            </div>
            <div className="field">
              <span>Currency and units</span>
              {seg(cur, setMoney, [
                ["usd", "USD · bbl, mcf"],
                ["cad", "CAD · m³, e³m³"],
              ], "Currency and units")}
            </div>
            <label className="field">
              <span>Effective date</span>
              <input type="month" value={date} onChange={(e) => setAsOf(e.target.value || null)} />
            </label>
            {date && <p className="muted small">{firstCashMonthText(date)}</p>}
          </div>
        </section>

        <section className="panel">
          <h2>2 · Fields and leases</h2>
          <div className="pad">
            <label className="field">
              <span>One field per line. Indent a line, or start it with ›, to make it a lease in the field above. "Field › Lease" on one line works too.</span>
              <textarea
                rows={10}
                value={list}
                placeholder={"Spraberry Trend\n  › Tatum Unit\n  › Blake Lease\nWolfcamp D\n  › Cross Unit\nDean Sand"}
                onChange={(e) => setList(e.target.value)}
              />
            </label>
            <p className="muted">
              {plan.length
                ? `Makes ${plan.length} field${plan.length === 1 ? "" : "s"} and ${nLeases} lease${nLeases === 1 ? "" : "s"}.`
                : "Or leave it empty: fields and leases are also made from the names in your files."}
            </p>
          </div>
        </section>

        <section className="panel">
          <h2>3 · Wells</h2>
          <div className="pad">
            <div className="field">
              <span>Then</span>
              {seg(then, setThen, [
                ["files", "Add data files"],
                ["hand", "Type well names"],
                ["none", "Nothing yet"],
              ], "Then")}
            </div>
            {then !== "none" && (
              <label className="field">
                <span>Put the wells in</span>
                <select value={into} onChange={(e) => setInto(e.target.value)}>
                  <option value="">{then === "files" ? "The field and lease named in the files" : "No field yet"}</option>
                  {options.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {then === "hand" && (
              <label className="field">
                <span>Well names, separated by commas or lines</span>
                <textarea rows={4} value={hand} placeholder="TATUM 7H, TATUM 8H" onChange={(e) => setHand(e.target.value)} />
              </label>
            )}
            <p className="muted">
              {then === "files"
                ? "Next you drop in production, ARIES exports, case tables, Excel or PDF reports."
                : then === "hand"
                  ? "Each well starts as a PUD location you can open and edit."
                  : "The project opens on its fields and wells."}
            </p>
            <button type="submit" className="primary">
              Create the project
            </button>
          </div>
        </section>
      </form>
    </>
  );
}
