// Modeling, reports, setup and the overview.

import { useMemo, useState } from "react";
import { download } from "../../exportgate.ts";
import { addDays, addMonths } from "../../corestake/dates.ts";
import { findings } from "../../corestake/compliance.ts";
import { ocfFiles } from "../../corestake/files.ts";
import { capTable, exercisable, replay } from "../../corestake/ledger.ts";
import { type ClassKind, type Company, newClass, newId, type ShareClass } from "../../corestake/model.ts";
import { nav, round, type Round, waterfall } from "../../corestake/modeling.ts";
import { boardPack, fingerprint, recordPackage, tableCsv, tablesPdf, tablesXlsx } from "../../corestake/output.ts";
import { type Ask, className, nameOf, type ReportGroup, REPORTS, runReport, say, type Table } from "../../corestake/reports.ts";
import { zip } from "../../xlsx.ts";
import { firstDay } from "./Messages.tsx";
import { LEDGER, type Ctx, Empty, Kpi, N, Num, pct, Pick, price, slug, TableView, Tag, Text, Tick, usd, Why, XLSX_MIME } from "./ui.tsx";

const askOf = (c: Ctx, over: Partial<Ask> = {}): Ask => ({ asOf: c.on, from: addDays(addMonths(c.on, -12), 1), year: Number(c.on.slice(0, 4)), projects: c.projects, ...over });
const rep = (c: Ctx, id: string, over: Partial<Ask> = {}) => runReport(REPORTS.find((r) => r.id === id)!, c.book, askOf(c, over));

// ---------- overview ----------

export function Overview({ c }: { c: Ctx }) {
  const { book, on } = c;
  const st = replay(book, on);
  const cap = capTable(book, st);
  const list = useMemo(() => findings(book, on), [book, on]);
  const raised = st.applied.reduce((a, e) => a + (e.type === "issue" ? e.qty * e.price : e.type === "note" ? e.amount : e.type === "exercise" ? e.paid : 0), 0);
  const v = useMemo(() => (book.worth.projectIds.length || book.worth.otherAssets ? nav(book, st, c.projects, on) : null), [book, st, c.projects, on]);
  const all = replay(book);
  const act = { act: "Do now", soon: "Coming up", note: "Good to know" } as const;
  return (
    <section>
      <div className="lrhead">
        <h1>{book.company.name}</h1>
        <div className="lracts">
          <button type="button" className="primary" onClick={() => c.go("messages", { template: "blank" })}>
            Write to holders
          </button>
          <button type="button" onClick={() => c.go("securities")}>
            Issue or grant
          </button>
          <button type="button" onClick={() => c.go("transfers")}>
            Transfer desk
          </button>
          <button type="button" onClick={() => c.go("reports")}>
            Reports
          </button>
        </div>
      </div>
      <div className="lrkpis">
        <Kpi label="Holders" value={N(cap.rows.length)} sub={`${N(cap.rows.filter((r) => r.common > 0).length)} with shares or units`} />
        <Kpi label="Outstanding" value={N(cap.common)} sub="counting preferred as converted" />
        <Kpi label="Fully diluted" value={N(cap.full)} sub={`${N(cap.options)} options and warrants, ${N(cap.pool)} in plans`} />
        <Kpi label="Money raised" value={usd(raised, 0)} />
        {v && <Kpi label="Value of one common share" value={price(Number(v.perCommon.toFixed(4)))} sub={`${usd(v.net, 0)} net asset value`} />}
      </div>
      <div className="lrtwo">
        <div className="lrcard">
          <h2>What needs you</h2>
          {!list.length && <Empty>Nothing. The record is complete and no limit is close.</Empty>}
          <ul className="lrfind-list">
            {list.map((f) => (
              <li key={f.id} className={f.level}>
                <Tag kind={f.level === "act" ? "bad" : f.level === "soon" ? "warn" : "soft"}>{act[f.level]}</Tag>
                <div>
                  <b>{f.title}</b>
                  <p>{f.why}</p>
                </div>
                <button type="button" onClick={() => c.go(f.go as Parameters<Ctx["go"]>[0], f.id === "tax" ? { template: "taxform", only: f.holders } : f.id === "quiet" || f.id === "dormant" ? { template: "contact", only: f.holders } : f.go === "holders" && f.holders ? { only: f.holders } : f.id.startsWith("701") ? { report: "r701" } : {})}>
                  Open
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="lrcard">
          <h2>Who owns it</h2>
          <ul className="lrown">
            {cap.rows.slice(0, 10).map((r) => {
              const p = cap.full ? (100 * r.full) / cap.full : 0;
              return (
                <li key={r.holderId}>
                  <button type="button" className="lrlink" onClick={() => c.go("holders", { holder: r.holderId })}>
                    {nameOf(book, r.holderId)}
                  </button>
                  <span className="lrbar" aria-hidden="true">
                    <i style={{ width: `${p}%` }} />
                  </span>
                  <b>{pct(p)}</b>
                </li>
              );
            })}
          </ul>
          <button type="button" onClick={() => c.go("cap")}>
            Whole cap table
          </button>
          <h2>Latest entries</h2>
          <ol className="lrtimeline">
            {[...book.entries].reverse().slice(0, 6).map((e) => (
              <li key={e.id} className={all.voided.has(e.id) ? "void" : ""}>
                <time>{e.date}</time>
                {say(book, e, all)}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}

export function CapTab({ c }: { c: Ctx }) {
  const [asOf, setAsOf] = useState(c.on);
  const [view, setView] = useState<"cap" | "holders" | "votes" | "change">("holders");
  const [from, setFrom] = useState(addDays(addMonths(c.on, -12), 1));
  const t = useMemo(() => rep(c, view, { asOf, from }), [c.book, c.projects, view, asOf, from]);
  return (
    <section>
      <div className="lrhead">
        <h1>Cap table</h1>
        <Files c={c} t={t} />
      </div>
      <div className="lrtools">
        <Text label="As of the close of" type="date" value={asOf} set={(x) => x && setAsOf(x)} />
        {view === "change" && <Text label="Since" type="date" value={from} set={(x) => x && setFrom(x)} />}
        <div className="lrchips" role="group" aria-label="View">
          {([["holders", "By holder"], ["cap", "By class"], ["votes", "Votes"], ["change", "What changed"]] as const).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={view === k} className={view === k ? "on" : ""} onClick={() => setView(k)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <TableView
        t={t}
        open={
          view === "cap"
            ? undefined
            : (r) => {
                const h = c.book.holders.find((x) => x.name === r[0]);
                if (h) c.go("holders", { holder: h.id });
              }
        }
      />
    </section>
  );
}
function Files({ c, t }: { c: Ctx; t: Table }) {
  const name = `${slug(c.book.company.name)}-${slug(t.title)}-${c.on}`;
  return (
    <div className="lracts">
      <button type="button" onClick={() => download(`${name}.pdf`, tablesPdf(c.book, [t], c.on), "application/pdf")}>
        PDF
      </button>
      <button type="button" onClick={() => download(`${name}.xlsx`, tablesXlsx([t]), XLSX_MIME)}>
        Excel
      </button>
      <button type="button" onClick={() => download(`${name}.csv`, tableCsv(t), "text/csv")}>
        CSV
      </button>
    </div>
  );
}

// ---------- reports ----------

export function Reports({ c }: { c: Ctx }) {
  const { book } = c;
  const [id, setId] = useState(c.aim.report ?? "");
  const [asOf, setAsOf] = useState(c.on);
  const [from, setFrom] = useState(addDays(addMonths(c.on, -12), 1));
  const [year, setYear] = useState(Number(c.on.slice(0, 4)));
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const ask = askOf(c, { asOf, from, year });
  const r = REPORTS.find((x) => x.id === id);
  const t = useMemo(() => (r ? runReport(r, book, ask) : null), [r, book, asOf, from, year, c.projects]);
  const stem = `${slug(book.company.name)}`;
  const w = q.trim().toLowerCase();
  const groups = [...new Set(REPORTS.map((x) => x.group))] as ReportGroup[];
  const dates = (
    <div className="lrtools">
      <Text label="As of the close of" type="date" value={asOf} set={(x) => x && setAsOf(x)} />
      <Text label="Periods start" type="date" value={from} set={(x) => x && setFrom(x)} />
      <button type="button" onClick={() => setFrom(firstDay(book, asOf))}>
        From the start
      </button>
      <Num label="Tax year" plain value={year} set={(y) => y > 1900 && y < 2200 && setYear(y)} />
    </div>
  );
  if (r && t)
    return (
      <section>
        <button type="button" className="lrback" onClick={() => setId("")}>
          Back to every report
        </button>
        <div className="lrhead">
          <h1>{r.title}</h1>
          <Files c={c} t={t} />
        </div>
        <p className="lrdim">
          {r.what}. {t.sub.split(" · ")[1]}.
        </p>
        {dates}
        <TableView t={t} />
      </section>
    );
  const chosen = REPORTS.filter((x) => picked.has(x.id));
  return (
    <section>
      <div className="lrhead">
        <h1>Reports</h1>
        <div className="lracts">
          <button type="button" className="primary" onClick={() => download(`${stem}-board-pack-${asOf}.pdf`, boardPack(book, ask), "application/pdf")}>
            Board pack, PDF
          </button>
          <button type="button" onClick={() => download(`${stem}-record-package-${asOf}.xlsx`, recordPackage(book, ask), XLSX_MIME)} title="Every report in one workbook, to keep outside this software or hand to a new agent">
            Whole record, Excel
          </button>
          <button
            type="button"
            title="The format other cap table software reads"
            onClick={() => {
              const e = new TextEncoder();
              download(`${stem}-open-cap-format-${asOf}.zip`, zip(ocfFiles(book, asOf).map(([n, s]) => [n, e.encode(s)])), "application/zip");
            }}
          >
            Open Cap Format
          </button>
        </div>
      </div>
      <p className="lrdim">
        {REPORTS.length} reports, each for any date in the past, exactly as the record stood. {LEDGER} ledger seal: {fingerprint(book).entries} entries, <span className="lrmono">{fingerprint(book).head.slice(0, 16) || "none"}</span>.
      </p>
      {dates}
      <div className="lrtools">
        <input type="search" className="lrfind" placeholder="Find a report" aria-label="Find a report" value={q} onChange={(e) => setQ(e.target.value)} />
        {chosen.length > 0 && (
          <>
            <b>{chosen.length} picked</b>
            <button type="button" onClick={() => download(`${stem}-reports-${asOf}.pdf`, tablesPdf(book, chosen.map((x) => runReport(x, book, ask)), asOf, { title: "Ownership reports", cover: true }), "application/pdf")}>
              One PDF
            </button>
            <button type="button" onClick={() => download(`${stem}-reports-${asOf}.xlsx`, tablesXlsx(chosen.map((x) => runReport(x, book, ask))), XLSX_MIME)}>
              One workbook
            </button>
            <button type="button" onClick={() => setPicked(new Set())}>
              Clear
            </button>
          </>
        )}
      </div>
      {groups.map((g) => {
        const rs = REPORTS.filter((x) => x.group === g && (!w || `${x.title} ${x.what}`.toLowerCase().includes(w)));
        if (!rs.length) return null;
        return (
          <div key={g}>
            <h2>{g}</h2>
            <div className="lrcards">
              {rs.map((x) => (
                <div key={x.id} className="lrrep">
                  <input
                    type="checkbox"
                    aria-label={`Pick ${x.title}`}
                    checked={picked.has(x.id)}
                    onChange={(e) => {
                      const n = new Set(picked);
                      if (e.target.checked) n.add(x.id);
                      else n.delete(x.id);
                      setPicked(n);
                    }}
                  />
                  <button type="button" className="lritem" onClick={() => setId(x.id)}>
                    <b>{x.title}</b>
                    <span>{x.what}</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </section>
  );
}

// ---------- modeling ----------

export function Modeling({ c }: { c: Ctx }) {
  const { book, on } = c;
  const [view, setView] = useState<"worth" | "round" | "exit">("worth");
  return (
    <section>
      <div className="lrhead">
        <h1>Modeling</h1>
      </div>
      <div className="lrchips" role="group" aria-label="Model">
        {([["worth", "What a share is worth"], ["round", "A new round"], ["exit", "A sale"]] as const).map(([k, l]) => (
          <button key={k} type="button" aria-pressed={view === k} className={view === k ? "on" : ""} onClick={() => setView(k)}>
            {l}
          </button>
        ))}
      </div>
      {!book.entries.length ? <Empty>Issue some shares first.</Empty> : view === "worth" ? <WorthView c={c} /> : view === "round" ? <RoundView c={c} /> : <ExitView c={c} on={on} />}
    </section>
  );
}
function WorthView({ c }: { c: Ctx }) {
  const w = c.book.worth;
  const set = (x: Partial<typeof w>) => c.change((b) => ({ ...b, worth: { ...b.worth, ...x } }));
  const v = nav(c.book, replay(c.book, c.on), c.projects, c.on);
  const t = rep(c, "worth");
  return (
    <>
      <p className="lrdim">Takes the reserves you valued in AIsopach Forecast, adds what else the company owns, takes off its debt, and shares the rest out in the order the classes are paid.</p>
      <div className="lrtwo">
        <div className="lrcard">
          <h2>Reserves</h2>
          {!c.projects.length && <Empty>No project in Forecast has been valued on this computer yet. Run one, and it shows up here.</Empty>}
          {c.projects.map((p) => (
            <Tick key={p.id} label={`${p.name}: ${usd(p.pv1p, 0)} proved PV10, ${usd(p.pv2p, 0)} with probable`} on={w.projectIds.includes(p.id)} set={(x) => set({ projectIds: x ? [...w.projectIds, p.id] : w.projectIds.filter((i) => i !== p.id) })} />
          ))}
          {v.missing.length > 0 && <Why>{v.missing.length} project{v.missing.length === 1 ? "" : "s"} counted before cannot be found on this computer and counts as zero.</Why>}
          <div className="lrgrid">
            <Pick label="Count" value={w.set} set={(s) => set({ set: s })} options={[["1P", "Proved"], ["2P", "Proved and probable"]]} />
            <Num label="Share of the PV10, %" value={w.weight} set={(weight) => set({ weight })} hint="Your risk or ownership weighting" />
            <Num label="Other assets, $" value={w.otherAssets} set={(otherAssets) => set({ otherAssets })} blank="0" />
            <Num label="Debt, $" value={w.debt} set={(debt) => set({ debt })} blank="0" hint="Leave out the SAFEs and notes in this ledger" />
          </div>
        </div>
        <div className="lrcard">
          <dl className="lrdl sums">
            {(
              [
                ["Reserves", usd(v.reserves, 0)],
                ["Other assets", usd(v.other, 0)],
                ["Debt", usd(-v.debt, 0)],
                ["Net asset value", usd(v.net, 0)],
                ["Paid ahead of common", usd(Math.min(v.split.ahead, Math.max(0, v.net)), 0)],
                ["One share of common", price(Number(v.perCommon.toFixed(4)))],
              ] as const
            ).map(([k, x]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{x}</dd>
              </div>
            ))}
          </dl>
          <p className="lrdim">An indication from your own figures. It is not an appraisal, and it is not a 409A valuation for setting option prices.</p>
        </div>
      </div>
      <TableView t={t} />
    </>
  );
}
function RoundView({ c }: { c: Ctx }) {
  const { book, on } = c;
  const [r, setR] = useState<Round>({ pre: 50_000_000, money: 10_000_000, pool: 10, convert: true });
  const x = useMemo(() => round(book, replay(book, on), r, on), [book, r, on]);
  const t: Table | null =
    "why" in x
      ? null
      : {
          title: "New round",
          sub: `${book.company.name} · ${usd(r.pre, 0)} before the money, ${usd(r.money, 0)} new`,
          cols: [{ head: "Holder", kind: "text" }, { head: "Before", kind: "int", sum: true }, { head: "Before %", kind: "pct", sum: true }, { head: "After", kind: "int", sum: true }, { head: "After %", kind: "pct", sum: true }, { head: "Change, points", kind: "pct" }, { head: "Worth at the round price", kind: "money", sum: true }],
          rows: [
            ...x.rows.map((h) => [nameOf(book, h.holderId), h.before, h.beforePct, h.after, h.afterPct, h.afterPct - h.beforePct, Math.round(h.after * x.price * 100) / 100]),
            ["New investors", 0, 0, x.newShares, (100 * x.newShares) / x.after, (100 * x.newShares) / x.after, Math.round(x.newShares * x.price * 100) / 100],
            ["Plan reserve", capTable(book, replay(book, on)).pool, (100 * capTable(book, replay(book, on)).pool) / x.before, capTable(book, replay(book, on)).pool + x.poolAdded, (100 * (capTable(book, replay(book, on)).pool + x.poolAdded)) / x.after, null, null],
          ],
          notes: ["SAFE caps are read as post-money caps, the standard form since 2018. Notes convert with interest to today. Preferred counts as converted. Anti-dilution terms are not applied."],
        };
  return (
    <>
      <div className="lrcard">
        <div className="lrgrid">
          <Num label="Value before the money, $" value={r.pre} set={(pre) => setR({ ...r, pre })} />
          <Num label="New money, $" value={r.money} set={(money) => setR({ ...r, money })} />
          <Num label="Unused plan after the round, %" value={r.pool} set={(pool) => setR({ ...r, pool })} blank="0" />
        </div>
        <Tick label="SAFEs and notes convert in this round" on={r.convert} set={(convert) => setR({ ...r, convert })} />
      </div>
      {"why" in x ? (
        <Why>{x.why}</Why>
      ) : (
        <>
          <div className="lrkpis">
            <Kpi label="Price a share" value={price(Number(x.price.toFixed(4)))} />
            <Kpi label="Value after the money" value={usd(x.post, 0)} />
            <Kpi label="New shares" value={N(x.newShares)} />
            <Kpi label="Added to the plan" value={N(x.poolAdded)} />
          </div>
          {x.converted.length > 0 && (
            <ul className="lrnotes">
              {x.converted.map((k) => (
                <li key={k.secId}>
                  {k.no}, {nameOf(book, k.holderId)}: {usd(k.amount, 0)} becomes {N(k.shares)} shares at {price(Number(k.price.toFixed(4)))}
                </li>
              ))}
            </ul>
          )}
          {t && (
            <>
              <Files c={c} t={t} />
              <TableView t={t} />
            </>
          )}
        </>
      )}
    </>
  );
}
function ExitView({ c, on }: { c: Ctx; on: string }) {
  const { book } = c;
  const st = replay(book, on);
  const [value, setValue] = useState(60_000_000);
  const [vestedOnly, setVested] = useState(true);
  const how = vestedOnly ? (s: Parameters<typeof exercisable>[0]) => (s.kind === "stock" ? s.qty : exercisable(s, on)) : undefined;
  const cases = [0.25, 0.5, 1, 1.5, 2, 3].map((m) => value * m);
  const runs = useMemo(() => cases.map((x) => waterfall(book, st, x, on, how)), [book, st, value, vestedOnly, on]);
  const now = runs[2]!;
  const ids = [...now.byHolder.keys()];
  const t: Table = {
    title: "Who gets what in a sale",
    sub: `${book.company.name} · after debts and costs`,
    cols: [{ head: "Holder", kind: "text" }, ...cases.map((x) => ({ head: usd(x, 0), kind: "money" as const, sum: true }))],
    rows: ids.map((id) => [nameOf(book, id), ...runs.map((r) => r.byHolder.get(id) ?? 0)]),
    notes: [
      `One share of common gets, left to right: ${runs.map((r) => price(Number(r.perCommon.toFixed(4)))).join(", ")}.`,
      "Each class takes its preference or converts, whichever pays it more, and options are exercised when they are worth it. Amounts are after the strike price. SAFEs and notes take the better of repayment and their share at the cap.",
    ],
  };
  return (
    <>
      <div className="lrcard">
        <div className="lrgrid">
          <Num label="To share out, $ (after debts and costs)" value={value} set={(x) => x > 0 && setValue(x)} />
        </div>
        <Tick label="Count only options that have vested" on={vestedOnly} set={setVested} />
      </div>
      <div className="lrkpis">
        <Kpi label="One share of common" value={price(Number(now.perCommon.toFixed(4)))} />
        <Kpi label="Preferences and debt-like claims" value={usd(now.ahead, 0)} />
      </div>
      <Files c={c} t={t} />
      <TableView t={t} />
    </>
  );
}

// ---------- setup ----------

const CLASS_KIND: [ClassKind, string][] = [["common", "Common stock"], ["preferred", "Preferred stock"], ["units", "Membership or partnership units"], ["profits", "Profits interests"]];
export function Setup({ c, onDelete }: { c: Ctx; onDelete: () => void }) {
  const { book } = c;
  const co = book.company;
  const [draft, setDraft] = useState<Company | null>(null);
  const [cls, setCls] = useState<ShareClass | null>(null);
  const [plan, setPlan] = useState<{ name: string; classId: string; reserved: number } | null>(null);
  const [leg, setLeg] = useState<{ name: string; text: string } | null>(null);
  const [why, setWhy] = useState("");
  const [sure, setSure] = useState(false);
  const d = draft ?? co;
  const set = (x: Partial<Company>) => setDraft({ ...d, ...x });
  const used = (id: string) => book.entries.some((e) => "classId" in e && e.classId === id);
  const st = replay(book);
  const saveClass = () => {
    if (!cls) return;
    const k = { ...cls, name: cls.name.trim(), prefix: cls.prefix.trim().toUpperCase() };
    if (!k.name || !/^[A-Z0-9]{1,8}$/.test(k.prefix)) return setWhy("Give the class a name, and a short prefix of letters and numbers.");
    if (book.classes.some((x) => x.id !== k.id && (x.prefix === k.prefix || x.name.toLowerCase() === k.name.toLowerCase()))) return setWhy("Another class already has that name or prefix.");
    const old = book.classes.find((x) => x.id === k.id);
    c.change((b) => ({ ...b, classes: old ? b.classes.map((x) => (x.id === k.id ? k : x)) : [...b.classes, k] }), k.name, old ? "Changed the class's terms" : "Set up the class");
    setCls(null);
    setWhy("");
  };
  return (
    <section>
      <div className="lrhead">
        <h1>Setup</h1>
      </div>
      <div className="lrcard">
        <h2>Company details</h2>
        <div className="lrgrid">
          <Text label="Legal name" wide value={d.name} set={(name) => set({ name })} />
          <Pick label="Taxed as" value={d.tax} set={(tax) => set({ tax })} options={[["corporation", "Corporation"], ["partnership", "Partnership (most LLCs and LPs)"]]} />
          <Text label="Kind of entity" value={d.type} set={(type) => set({ type })} />
          <Text label="Organized in" value={d.state} set={(state) => set({ state })} />
          <Text label="Formed" type="date" value={d.formed} set={(formed) => set({ formed })} />
          <Text label="Street" wide value={d.address.street} set={(street) => set({ address: { ...d.address, street } })} />
          <Text label="City" value={d.address.city} set={(city) => set({ address: { ...d.address, city } })} />
          <Text label="State" value={d.address.state} set={(state) => set({ address: { ...d.address, state } })} />
          <Text label="Zip" value={d.address.zip} set={(zip) => set({ address: { ...d.address, zip } })} />
          <Text label="Signs messages" value={d.contact} set={(contact) => set({ contact })} placeholder="Name, title" />
          <Text label="Reply address" type="email" value={d.contactEmail} set={(contactEmail) => set({ contactEmail })} hint="Holders' replies go here" />
          <Text label="Phone" value={d.contactPhone} set={(contactPhone) => set({ contactPhone })} />
          <Num label="Total assets at last year end, $" value={d.totalAssets} set={(totalAssets) => set({ totalAssets })} blank="0" hint="For the 12(g) and Rule 701 limits" />
          <Text label="People who may direct legend changes" wide value={d.authorized.join(", ")} set={(v) => set({ authorized: v.split(",").map((x) => x.trimStart()).filter((x, i, l) => x || i === l.length - 1) })} hint="With commas between" />
        </div>
        <Tick label="Files reports with the SEC" on={d.reporting} set={(reporting) => set({ reporting })} />
        {d.reporting && <p className="lrnote">Only a transfer agent registered with the SEC (Form TA-1) may act as transfer agent for securities registered under Section 12. A company may keep its own records, but it has to register to do this work for a registered class.</p>}
        {draft && (
          <div className="lracts">
            <button
              type="button"
              className="primary"
              disabled={!d.name.trim()}
              onClick={() => {
                const next = { ...d, name: d.name.trim(), authorized: d.authorized.map((x) => x.trim()).filter(Boolean) };
                c.change((b) => ({ ...b, company: next }), "Company", `Changed ${(Object.keys(next) as (keyof Company)[]).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(co[k])).join(", ")}`);
                setDraft(null);
              }}
            >
              Save
            </button>
            <button type="button" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        )}
      </div>
      <div className="lrcard">
        <h2>Classes</h2>
        {book.classes.map((k) => (
          <div key={k.id} className="lrrow">
            <b>{k.name}</b>
            <span>
              {k.prefix}-, {N(k.votes)} vote{k.votes === 1 ? "" : "s"} each, authorized {st.control.get(k.id)?.authorized == null ? "without limit" : N(st.control.get(k.id)!.authorized!)}
              {k.kind === "preferred" && `, ${k.liqMultiple}x at ${price(k.issuePrice)}${k.participating ? ", participating" : ""}, converts ${k.ratio} to 1`}
            </span>
            <button type="button" onClick={() => setCls({ ...k })}>
              Change
            </button>
          </div>
        ))}
        {!cls && (
          <div className="lracts">
            {CLASS_KIND.filter(([k]) => (co.tax === "corporation" ? k === "common" || k === "preferred" : true)).map(([k, l]) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  const name = { common: "Common", preferred: "Series A Preferred", units: "Class A Units", profits: "Profits Interests" }[k];
                  setCls(newClass(name, { common: "CS", preferred: "PA", units: "UA", profits: "PI" }[k], k, k === "preferred" ? { convertsTo: book.classes.find((x) => x.kind === "common" || x.kind === "units")?.id ?? "" } : {}));
                }}
              >
                Add {l.toLowerCase()}
              </button>
            ))}
          </div>
        )}
        {cls && (
          <>
            <div className="lrgrid">
              <Text label="Name" value={cls.name} set={(name) => setCls({ ...cls, name })} />
              <Text label="Number prefix" value={cls.prefix} set={(prefix) => setCls({ ...cls, prefix })} hint="CS makes CS-1, CS-2" />
              {!used(cls.id) && <Num label="Authorized" value={cls.authorized} set={(x) => setCls({ ...cls, authorized: x || null })} blank="No limit" />}
              <Num label="Votes each" value={cls.votes} set={(votes) => setCls({ ...cls, votes })} />
              <Num label="Par value, $" value={cls.par} set={(par) => setCls({ ...cls, par })} blank="None" />
              {cls.kind === "preferred" && (
                <>
                  <Num label="Original price, $" value={cls.issuePrice} set={(issuePrice) => setCls({ ...cls, issuePrice })} />
                  <Num label="Preference, times" value={cls.liqMultiple} set={(liqMultiple) => setCls({ ...cls, liqMultiple })} />
                  <Num label="Paid in order" value={cls.seniority} set={(seniority) => setCls({ ...cls, seniority })} hint="Higher is paid first" />
                  <Pick label="Converts into" value={cls.convertsTo} set={(convertsTo) => setCls({ ...cls, convertsTo })} options={[["", "Does not convert"], ...book.classes.filter((x) => x.id !== cls.id && x.kind !== "preferred").map((x) => [x.id, x.name] as const)]} />
                  <Num label="Each becomes" value={cls.ratio} set={(ratio) => ratio > 0 && setCls({ ...cls, ratio })} />
                  {cls.participating && <Num label="Participation cap, times" value={cls.capMultiple} set={(capMultiple) => setCls({ ...cls, capMultiple })} blank="None" />}
                </>
              )}
              {cls.kind === "profits" && <Num label="Shares in value above, $ a unit" value={cls.threshold} set={(threshold) => setCls({ ...cls, threshold })} blank="0" />}
            </div>
            {cls.kind === "preferred" && <Tick label="Participating: takes its preference and then shares in the rest" on={cls.participating} set={(participating) => setCls({ ...cls, participating })} />}
            {used(cls.id) && <p className="lrdim">Shares are out, so the authorized number changes through the ledger, with its approval date.</p>}
            <Why>{why}</Why>
            <div className="lracts">
              <button type="button" className="primary" onClick={saveClass}>
                Save the class
              </button>
              <button type="button" onClick={() => setCls(null)}>
                Cancel
              </button>
            </div>
          </>
        )}
      </div>
      <div className="lrcard">
        <h2>Equity plans</h2>
        {book.plans.map((p) => (
          <div key={p.id} className="lrrow">
            <b>{p.name}</b>
            <span>
              {N(st.pools.get(p.id)?.reserved ?? p.reserved)} {className(book, p.classId)} reserved
            </span>
          </div>
        ))}
        {plan ? (
          <>
            <div className="lrgrid">
              <Text label="Name" value={plan.name} set={(name) => setPlan({ ...plan, name })} />
              <Pick label="Class" value={plan.classId} set={(classId) => setPlan({ ...plan, classId })} options={book.classes.map((k) => [k.id, k.name] as const)} />
              <Num label="Reserved" value={plan.reserved} set={(reserved) => setPlan({ ...plan, reserved })} blank="0" />
            </div>
            <div className="lracts">
              <button
                type="button"
                className="primary"
                disabled={!plan.name.trim() || !plan.classId || !(plan.reserved > 0)}
                onClick={() => {
                  c.change((b) => ({ ...b, plans: [...b.plans, { ...plan, name: plan.name.trim(), id: newId("p") }] }), plan.name, `Set up with ${N(plan.reserved)} reserved`);
                  setPlan(null);
                }}
              >
                Save the plan
              </button>
              <button type="button" onClick={() => setPlan(null)}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <button type="button" disabled={!book.classes.length} onClick={() => setPlan({ name: `${c.on.slice(0, 4)} Equity Plan`, classId: book.classes[0]?.id ?? "", reserved: 0 })}>
            Add a plan
          </button>
        )}
      </div>
      <div className="lrcard">
        <h2>Legends</h2>
        {book.legends.map((l) => (
          <details key={l.id}>
            <summary>{l.name}</summary>
            <p className="lrbody">{l.text}</p>
          </details>
        ))}
        {leg ? (
          <>
            <Text label="Name" wide value={leg.name} set={(name) => setLeg({ ...leg, name })} />
            <label className="lrfield wide">
              <span>Wording, as printed on the certificate</span>
              <textarea rows={4} value={leg.text} onChange={(e) => setLeg({ ...leg, text: e.target.value })} />
            </label>
            <div className="lracts">
              <button
                type="button"
                className="primary"
                disabled={!leg.name.trim() || !leg.text.trim()}
                onClick={() => {
                  c.change((b) => ({ ...b, legends: [...b.legends, { id: newId("l"), name: leg.name.trim(), text: leg.text.trim() }] }), "Legends", `Added the legend ${leg.name.trim()}`);
                  setLeg(null);
                }}
              >
                Save the legend
              </button>
              <button type="button" onClick={() => setLeg(null)}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <button type="button" onClick={() => setLeg({ name: "", text: "" })}>
            Add a legend
          </button>
        )}
      </div>
      <div className="lrcard">
        <h2>Delete this company</h2>
        <p className="lrdim">Takes the company off every computer you use and closes its holders' pages. Download the whole record from Reports first.</p>
        <Tick label={`Delete ${co.name}`} on={sure} set={setSure} />
        <button type="button" className="danger" disabled={!sure} onClick={onDelete}>
          Delete the company
        </button>
      </div>
    </section>
  );
}
