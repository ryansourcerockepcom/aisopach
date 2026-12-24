// PayZone: the premium, pay-per-evaluation area. Drop a data room; Claude reads it; the valuation (payzone.ts) does
// every number; the dashboard follows the K2 and Reed evaluations (PV ladder, tornado, the price and volume grids,
// flat decks, scenario × price, cash by year, the year-1 mix, production, checks, the scenario summary, upside).
// Its own look and its own place, so nobody mistakes it for the everyday tool.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { parseDeck } from "../decks.ts";
import { ApiError, dollars, LIVE, me, payzoneQuote, payzoneStart, payzoneWait, uploadOnly, type Me, type PayzoneQuote, deleteEval, getEval, listEvals, saveEval } from "../live/api.ts";
import type { Session } from "../live/auth.ts";
import {
  evaluate,
  FLAT_HH,
  FLAT_WTI,
  K2_EXAMPLE,
  MULTS,
  problems,
  SCENARIOS,
  type Decline,
  type EvalInputs,
  type Evaluation,
  type Netback,
  type ScenarioName,
} from "../payzone.ts";
import {
  evalFile,
  fileStem,
  lede,
  loadEvals,
  memoHtml,
  mult,
  newId,
  num0,
  pct,
  readEvalFile,
  saveEvals,
  stripFromDeck,
  usd,
  usdK,
  workbookSheets,
  type SavedEval,
} from "../payzoneoutputs.ts";
import { fromDrop, fromInput, merge, type RoomFile } from "../payzonefiles.ts";
import { xlsx } from "../xlsx.ts";
import { Disclaimer } from "./Disclaimer.tsx";
import { download, printPage } from "../exportgate.ts";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const COLORS: Record<ScenarioName, string> = { Low: "#6aa8ff", Base: "#f2b233", High: "#3ccf91" };

/** PayZone's mark: strata with one bright band (the pay), a bit driving into it. */
export function PayZoneMark({ size = 22 }: { size?: number }) {
  return (
    <svg className="pzmark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="pzg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffe08a" />
          <stop offset="1" stopColor="#d8920f" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="8" fill="#10151c" stroke="url(#pzg)" strokeWidth="2" />
      <path d="M5 11h22M5 15h22" stroke="#3a4656" strokeWidth="1.6" />
      <rect x="5" y="18" width="22" height="4.5" rx="1.2" fill="url(#pzg)" />
      <path d="M5 26h22" stroke="#3a4656" strokeWidth="1.6" />
      <path d="M16 4v12.5l-2.4-2.6M16 16.5l2.4-2.6" stroke="#fff4d1" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The way in, in every header: gold, and set apart from the everyday tools. */
export function PayZoneButton({ onClick, on }: { onClick: () => void; on?: boolean }) {
  return (
    <button type="button" className={`pzbtn${on ? " on" : ""}`} onClick={onClick} title="PayZone: drop a data room, get an AI bid evaluation (pay per evaluation)">
      <PayZoneMark size={20} />
      <span className="pzbtn-word">PayZone</span>
      <span className="pzbtn-tag">AI evaluation</span>
    </button>
  );
}

type View = { kind: "home" } | { kind: "eval"; id: string };

export function PayZoneScreen({ session, onBack, onAccount }: { session: Session | null; onBack?: () => void; onAccount?: () => void }) {
  const [list, setList] = useState<SavedEval[]>(() => loadEvals(localStorage));
  const [view, setView] = useState<View>({ kind: "home" });
  const [info, setInfo] = useState<Me | null>(null);
  useEffect(() => {
    if (session) void me(session).then(setInfo).catch(() => setInfo(null));
  }, [session]);
  const isAdmin = !!info?.isAdmin;
  // Open to anyone with a Reserves or a PayZone plan (an older server only says `entitled`).
  const open_ = !info || isAdmin || (info.products ? info.products.payzone : info.entitled);
  const pzPlan = info?.plans?.find((p) => p.product === "payzone");
  // Signed in, evaluations are kept on the server too: pulled at sign-in, pushed a moment after each change.
  const [sync, setSync] = useState<"" | "saving" | "saved" | "offline">("");
  const timers = useRef(new Map<string, number>());
  const push = (e: SavedEval) => {
    if (!session) return;
    const t = timers.current;
    window.clearTimeout(t.get(e.id));
    setSync("saving");
    t.set(
      e.id,
      window.setTimeout(() => {
        t.delete(e.id);
        saveEval(session, e).then(
          () => t.size === 0 && setSync("saved"),
          () => setSync("offline"),
        );
      }, 1200),
    );
  };
  useEffect(() => {
    if (!session || !LIVE) return;
    let live = true;
    void (async () => {
      try {
        const there = await listEvals(session);
        const here = loadEvals(localStorage);
        const fetched: SavedEval[] = [];
        for (const sm of there) {
          const mine = here.find((x) => x.id === sm.id);
          if (mine && mine.saved >= sm.saved) continue;
          fetched.push((await getEval(session, sm.id)) as SavedEval);
        }
        // This browser's evaluations the server has not seen go up once.
        for (const e of here) {
          const sm = there.find((x) => x.id === e.id);
          if (!sm || e.saved > sm.saved) await saveEval(session, e).catch(() => {});
        }
        if (!live) return;
        setList((l) => {
          const next = [...l];
          for (const f of fetched) {
            const i = next.findIndex((x) => x.id === f.id);
            if (i >= 0) next[i] = f;
            else next.push(f);
          }
          next.sort((a, b) => b.saved.localeCompare(a.saved));
          saveEvals(localStorage, next);
          return next;
        });
        setSync("saved");
      } catch {
        if (live) setSync("offline");
      }
    })();
    return () => {
      live = false;
    };
  }, [session]);
  const put = (e: SavedEval) => {
    setList((l) => {
      const next = [e, ...l.filter((x) => x.id !== e.id)];
      saveEvals(localStorage, next);
      return next;
    });
    push(e);
  };
  const remove = (id: string) => {
    setList((l) => {
      const next = l.filter((x) => x.id !== id);
      saveEvals(localStorage, next);
      return next;
    });
    if (session) void deleteEval(session, id).catch(() => {});
  };
  const open = (e: SavedEval) => {
    put(e);
    setView({ kind: "eval", id: e.id });
    window.scrollTo(0, 0);
  };
  const current = view.kind === "eval" ? list.find((e) => e.id === view.id) : undefined;
  return (
    <div className="pz">
      <div className="pzbar">
        {(current || onBack) && (
          <button type="button" className="pzlink" onClick={current ? () => setView({ kind: "home" }) : onBack}>
            ‹ {current ? "PayZone" : "Back to AIsopach"}
          </button>
        )}
        <div className="pzbrand">
          <PayZoneMark size={26} />
          <b>PayZone</b>
          <span>AI asset evaluation · pay per evaluation</span>
        </div>
        {sync && (
          <span className="pzsync" title="Your evaluations are kept on the server, so they follow you to any computer.">
            {sync === "saving" ? "Saving…" : sync === "saved" ? "Saved" : "Not saved to the server: kept in this browser"}
          </span>
        )}
        {isAdmin && <span className="pzowner" title="Your runs are not charged in the app. The AI's raw cost is recorded on each run.">Owner mode: no charge</span>}
        {onAccount && (
          <button type="button" className="pzlink pzacct" onClick={onAccount}>
            Account
          </button>
        )}
      </div>
      {!open_ && !current && (
        <section className="pzcard pznew">
          <h2>Subscribe to use PayZone</h2>
          <p className="pzsub">
            PayZone comes with Forecast, or on its own as an add-on to your account
            {pzPlan ? ` for ${dollars(pzPlan.price_cents)} a month per user` : ""}. Each evaluation is then charged as it runs,
            with the price shown before anything starts. You can open the K2 example and evaluation files without a plan.
          </p>
          {onAccount && (
            <button type="button" className="pzprimary" onClick={onAccount}>
              See plans
            </button>
          )}
        </section>
      )}
      {current ? (
        <EvalView saved={current} onChange={(inputs) => put({ ...current, inputs, saved: new Date().toISOString() })} />
      ) : (
        <Home session={session} isAdmin={isAdmin} list={list} onOpen={open} onRemove={remove} />
      )}
    </div>
  );
}

// ---------- home: new evaluation, open a file, your evaluations ----------

function Home({ session, isAdmin, list, onOpen, onRemove }: { session: Session | null; isAdmin: boolean; list: SavedEval[]; onOpen: (e: SavedEval) => void; onRemove: (id: string) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileProblem, setFileProblem] = useState("");
  const openFile = async (f: File | undefined) => {
    if (!f) return;
    const r = readEvalFile(await f.text());
    if ("problem" in r) return setFileProblem(r.problem);
    setFileProblem("");
    onOpen({ id: newId(), saved: new Date().toISOString(), inputs: r.inputs, source: "file" });
  };
  return (
    <>
      <section className="pzhero">
        <div>
          <h1>
            Drop in the data room. <span className="gold">Know what to bid.</span>
          </h1>
          <p>
            Put in everything the seller sent, in whatever form it came: check stubs, production reports, spreadsheets, leases, unit designations,
            deeds, offset exports. AI reads every page, settles the interest, the history and the net-back, and the AIsopach engine values it: Low,
            Base and High cases, the PV ladder, every sensitivity table, an indicated bid range, a written memo and a live workbook.
          </p>
        </div>
        <ul className="pzsteps">
          <li>
            <b>1</b> Drop the files
          </li>
          <li>
            <b>2</b> See what it costs before it runs
          </li>
          <li>
            <b>3</b> Get the dashboard, memo and workbook
          </li>
        </ul>
      </section>
      <Disclaimer what="PayZone evaluations, bid ranges and walk-away prices" />
      <NewEvaluation session={session} isAdmin={isAdmin} onDone={onOpen} />
      <div className="pzcols">
        <section className="pzcard">
          <h2>Open an evaluation file</h2>
          <p className="pzsub">A .payzone.json file saved here, or made with PayZone in your own Claude (below).</p>
          <div className="pzrow">
            <button type="button" className="pzprimary ghost" onClick={() => fileRef.current?.click()}>
              Open a file…
            </button>
            <button type="button" className="pzlink" onClick={() => onOpen({ id: newId(), saved: new Date().toISOString(), inputs: K2_EXAMPLE, source: "example" })}>
              See the K2 example (Lot 169085)
            </button>
          </div>
          <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => void openFile(e.target.files?.[0])} />
          {fileProblem && <p className="pzerr">{fileProblem}</p>}
        </section>
        <OwnClaude />
      </div>
      <section className="pzcard">
        <h2>Your evaluations</h2>
        {list.length === 0 ? (
          <p className="pzsub">None yet. Signed in, they are kept on the server and follow you to any computer; the evaluation file is a copy you can keep anywhere.</p>
        ) : (
          <div className="pzlist">
            {list.map((e) => {
              const ev = safeEvaluate(e.inputs);
              return (
                <div key={e.id} className="pzitem">
                  <button type="button" className="pzitem-main" onClick={() => onOpen(e)}>
                    <b>{e.inputs.title}</b>
                    <span>
                      {new Date(e.saved).toLocaleDateString()} · {e.source === "ai" ? "AI run" : e.source === "file" ? "From a file" : "Example"}
                      {ev ? ` · Base PV10 ${usd(ev.scenarios[1]!.pv[0.1]!)} · indicated ${usd(ev.bid.low)}–${usd(ev.bid.high)}` : ""}
                    </span>
                  </button>
                  <button type="button" className="pzlink" onClick={() => confirm(`Remove "${e.inputs.title}" from this browser?`) && onRemove(e.id)}>
                    Remove
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
      {!isAdmin && (
        <p className="pzfine">
          Pricing: a base fee per evaluation, a fee per well found (quick look or full evaluation) and the AI's cost, shown as a quote before anything
          runs and taken from your AI credit when it finishes.
        </p>
      )}
    </>
  );
}

const safeEvaluate = (i: EvalInputs): Evaluation | null => {
  try {
    return problems(i).length ? null : evaluate(i);
  } catch {
    return null;
  }
};

function OwnClaude() {
  return (
    <section className="pzcard">
      <h2>Use PayZone from your own Claude</h2>
      <p className="pzsub">
        Run evaluations in Claude Desktop or Claude Code under your own Claude plan, at no extra cost. Claude reads the data room on your computer; the
        PayZone server does the math and writes the dashboard, memo, workbook and an evaluation file you open here.
      </p>
      <ol className="pzol">
        <li>
          Install Node.js 24 or later, then download{" "}
          <a href="/downloads/payzone-mcp.mjs" download>
            payzone-mcp.mjs
          </a>{" "}
          to a folder you keep.
        </li>
        <li>
          Claude Code: <code>claude mcp add payzone -- node /path/to/payzone-mcp.mjs</code>. Claude Desktop: add it under Settings › Developer › Edit
          config as <code>{`"payzone": {"command": "node", "args": ["/path/to/payzone-mcp.mjs"]}`}</code>.
        </li>
        <li>Ask Claude: "Use PayZone to evaluate the data room in this folder for a bid." It follows the PayZone method and saves the files.</li>
      </ol>
    </section>
  );
}

// ---------- a new evaluation: files, depth, price deck, quote, run ----------

const size = (b: number) => (b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

type Stage = { kind: "idle" } | { kind: "quoting" } | { kind: "quoted"; q: PayzoneQuote } | { kind: "running"; line: string } | { kind: "error"; message: string };

function NewEvaluation({ session, isAdmin, onDone }: { session: Session | null; isAdmin: boolean; onDone: (e: SavedEval) => void }) {
  const [files, setFiles] = useState<RoomFile[]>([]);
  const [reading, setReading] = useState(false);
  const [drag, setDrag] = useState(false);
  const [depth, setDepth] = useState<"quick" | "full">("full");
  const [valDate, setValDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [deckText, setDeckText] = useState("");
  const [flat, setFlat] = useState({ hh: 3.5, wti: 65 });
  const [note, setNote] = useState("");
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const pick = useRef<HTMLInputElement>(null);
  const pickDir = useRef<HTMLInputElement>(null);
  const deck = useMemo(() => (deckText.trim() ? parseDeck(deckText) : null), [deckText]);
  const strip = useMemo(() => (deck ? stripFromDeck(deck.points) : []), [deck]);
  const add = (more: RoomFile[]) => {
    setFiles((f) => merge(f, more));
    setStage({ kind: "idle" });
  };
  const drop = async (dt: DataTransfer) => {
    setReading(true);
    try {
      add(await fromDrop(dt));
    } finally {
      setReading(false);
    }
  };
  const bytes = files.reduce((s, f) => s + f.file.size, 0);
  const folders = new Set(files.map((f) => f.path.split("/").slice(0, -1).join("/")).filter(Boolean)).size;
  const live = LIVE && !!session;
  const quote = async () => {
    if (!session) return;
    setStage({ kind: "quoting" });
    try {
      const q = await payzoneQuote(session, files.map((f) => ({ name: f.path, bytes: f.file.size })));
      setStage({ kind: "quoted", q });
    } catch (e) {
      setStage({ kind: "error", message: e instanceof ApiError ? e.message : "The quote did not come back. Try again." });
    }
  };
  const run = async () => {
    if (!session) return;
    try {
      const keys: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i]!;
        setStage({ kind: "running", line: `Uploading ${i + 1} of ${files.length}: ${f.path}` });
        keys.push(await uploadOnly(session, f.file, f.path));
      }
      setStage({ kind: "running", line: "Starting" });
      const { jobId } = await payzoneStart(session, { keys, depth, valuationDate: valDate, strip: strip.length ? strip : null, note });
      const { result, chargedMicros } = await payzoneWait(session, jobId, (line) => setStage({ kind: "running", line }));
      const inputs = result.inputs as EvalInputs;
      const withDeck: EvalInputs = strip.length ? { ...inputs, stripSource: "The price deck pasted for this run" } : { ...inputs, strip: [], tail: flat, stripSource: `Flat $${flat.hh.toFixed(2)} Henry Hub, $${flat.wti} WTI` };
      onDone({
        id: newId(),
        saved: new Date().toISOString(),
        inputs: withDeck,
        source: "ai",
        chargedMicros,
        aiCostMicros: result.aiCostMicros,
        owner: result.owner,
        unread: result.unread,
      });
      setFiles([]);
      setStage({ kind: "idle" });
    } catch (e) {
      setStage({ kind: "error", message: e instanceof ApiError ? e.message : "The evaluation did not finish. Nothing was charged for an unfinished run." });
    }
  };
  const running = stage.kind === "running";
  return (
    <section className="pzcard pznew">
      <h2>New evaluation</h2>
      <div
        className={`pzdrop${drag ? " over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void drop(e.dataTransfer);
        }}
        onClick={() => pick.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && pick.current?.click()}
      >
        <PayZoneMark size={40} />
        <b>Drop the data room here</b>
        <span>Whole folders with all their subfolders, or single files: PDFs (scanned is fine), Excel, CSV, Word, pictures, ZIPs. Or click to choose files.</span>
        {reading && <span className="pzprogress"><span className="pzspin" aria-hidden="true" /> Reading the folders…</span>}
      </div>
      <div className="pzrow">
        <button type="button" className="pzprimary ghost" disabled={running} onClick={() => pickDir.current?.click()}>
          Choose a folder…
        </button>
        <button type="button" className="pzlink" disabled={running} onClick={() => pick.current?.click()}>
          Choose files…
        </button>
      </div>
      <input
        ref={pick}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          add(fromInput(e.target.files));
          e.target.value = "";
        }}
      />
      <input
        ref={pickDir}
        type="file"
        multiple
        hidden
        {...{ webkitdirectory: "" }}
        onChange={(e) => {
          add(fromInput(e.target.files));
          e.target.value = "";
        }}
      />
      {files.length > 0 && (
        <div className="pzfiles">
          <div className="pzrow">
            <b>
              {files.length} file{files.length === 1 ? "" : "s"}
              {folders ? ` in ${folders} folder${folders === 1 ? "" : "s"}` : ""}, {(bytes / 1_048_576).toFixed(1)} MB
            </b>
            <button type="button" className="pzlink" disabled={running} onClick={() => setFiles([])}>
              Clear
            </button>
          </div>
          <ul>
            {files.map((f) => (
              <li key={`${f.path}|${f.file.size}`}>
                <span title={f.path}>{f.path}</span>
                <span className="pzdim">{size(f.file.size)}</span>
                <button type="button" className="pzx" disabled={running} aria-label={`Remove ${f.path}`} onClick={() => setFiles((x) => x.filter((y) => y !== f))}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="pzform">
        <fieldset>
          <legend>Depth</legend>
          <label>
            <input type="radio" checked={depth === "quick"} onChange={() => setDepth("quick")} /> Quick look: value, bid range, risks
          </label>
          <label>
            <input type="radio" checked={depth === "full"} onChange={() => setDepth("full")} /> Full evaluation: the complete memo
          </label>
        </fieldset>
        <label>
          Valuation date
          <input type="date" value={valDate} onChange={(e) => setValDate(e.target.value)} />
        </label>
        <label className="wide">
          Price deck: paste the futures strip (month, WTI, Henry Hub per line), or leave empty for flat prices
          <textarea rows={3} value={deckText} onChange={(e) => setDeckText(e.target.value)} placeholder={"Jan 2027  78.34  3.897\nFeb 2027  77.94  3.311\n…"} />
          {deck && <small className={deck.problems.length ? "pzerr" : "pzdim"}>{deck.problems.length ? deck.problems[0] : `${strip.length} months read, ${strip[0]?.month} to ${strip.at(-1)?.month}; flat after.`}</small>}
        </label>
        {!deckText.trim() && (
          <div className="pzflat">
            <label>
              Flat Henry Hub $/MMBtu
              <input type="number" step="0.05" value={flat.hh} onChange={(e) => setFlat({ ...flat, hh: +e.target.value })} />
            </label>
            <label>
              Flat WTI $/bbl
              <input type="number" step="1" value={flat.wti} onChange={(e) => setFlat({ ...flat, wti: +e.target.value })} />
            </label>
          </div>
        )}
        <label className="wide">
          Anything the AI should know (optional)
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. EnergyNet lot, bids due Friday; the 2-1H was worked over in July" />
        </label>
      </div>
      {!live ? (
        <p className="pzsub">Sign in to run AI evaluations. You can still open evaluation files and the K2 example.</p>
      ) : (
        <div className="pzgo">
          {stage.kind === "quoted" && <QuoteBox q={stage.q} depth={depth} />}
          {stage.kind === "running" && (
            <p className="pzprogress">
              <span className="pzspin" aria-hidden="true" /> {stage.line}. Larger data rooms take 10 to 20 minutes; you can stay on this page.
            </p>
          )}
          {stage.kind === "error" && <p className="pzerr">{stage.message}</p>}
          <div className="pzrow">
            {stage.kind === "quoted" ? (
              <button type="button" className="pzprimary" onClick={() => void run()}>
                {stage.q.owner ? "Run the evaluation" : `Run it: up to ${dollars(Math.ceil(stage.q.priceHighMicros / 10_000))}`}
              </button>
            ) : (
              <button type="button" className="pzprimary" disabled={!files.length || running || stage.kind === "quoting" || (deck?.problems.length ?? 0) > 0} onClick={() => void quote()}>
                {stage.kind === "quoting" ? "Pricing…" : "Get the price"}
              </button>
            )}
            {isAdmin && <span className="pzdim">Owner mode: your runs are not charged.</span>}
          </div>
        </div>
      )}
    </section>
  );
}

function QuoteBox({ q, depth }: { q: PayzoneQuote; depth: "quick" | "full" }) {
  const m = (micros: number) => dollars(Math.round(micros / 10_000));
  const ai = `${m(q.aiLowMicros)} to ${m(q.aiHighMicros)}`;
  if (q.owner)
    return (
      <div className="pzquote">
        <b>No charge to you.</b> The AI will cost about {ai} at Anthropic's prices, billed to AIsopach at cost and recorded on the run.
      </div>
    );
  const per = depth === "quick" ? q.perWellQuickMicros : q.perWellFullMicros;
  return (
    <div className="pzquote">
      <b>
        {m(q.baseFeeMicros)} + {m(per)} a well + AI
      </b>{" "}
      ({ai}, times {((10_000 + q.markupBps) / 10_000).toFixed(0)}). For a 10-well lot that is about {m(q.priceLowMicros)} to {m(q.priceHighMicros)}. You
      pay for the wells actually found; the top of the range is held from your credit and the rest released.
    </div>
  );
}

// ---------- the evaluation: dashboard, memo, assumptions ----------

function EvalView({ saved, onChange }: { saved: SavedEval; onChange: (i: EvalInputs) => void }) {
  const inp = saved.inputs;
  const issues = problems(inp);
  const ev = useMemo(() => (issues.length ? null : evaluate(inp)), [inp, issues.length]);
  const [rate, setRate] = useState(0.1);
  const [spRate, setSpRate] = useState(0.1);
  const [editing, setEditing] = useState(false);
  const made = new Date(saved.saved).toLocaleString();
  const stem = fileStem(inp.title);
  if (!ev)
    return (
      <section className="pzcard">
        <h2>{inp.title}</h2>
        <p className="pzerr">This evaluation needs fixing before it can run: {issues.join(" ")}</p>
        <Assumptions inputs={inp} onChange={onChange} />
      </section>
    );
  type Row = Evaluation["scenarios"][number];
  const [lo, b, hi] = ev.scenarios as [Row, Row, Row];
  return (
    <div className="pzeval">
      <header className="pzhead">
        <div>
          <h1>{inp.title}</h1>
          <p className="pzlede">{lede(ev)}</p>
        </div>
        <div className="pzdl">
          <button type="button" className="pzprimary" onClick={() => download(`${stem}_Evaluation.html`, memoHtml(ev, made), "text/html")}>
            Memo
          </button>
          <button type="button" className="pzprimary ghost" onClick={() => download(`${stem}_Valuation.xlsx`, xlsx(workbookSheets(ev)), XLSX_MIME)}>
            Workbook
          </button>
          <button type="button" className="pzprimary ghost" onClick={() => download(`${stem}.payzone.json`, evalFile(inp), "application/json")}>
            Evaluation file
          </button>
          <button type="button" className="pzprimary ghost" onClick={printPage}>
            Print or PDF
          </button>
        </div>
      </header>
      <Disclaimer what="This evaluation, its bid range and walk-away price" />
      {saved.source === "ai" && (
        <p className="pzfine">
          AI run: {saved.owner ? `owner mode, no charge (AI cost ${dollars(Math.round((saved.aiCostMicros ?? 0) / 10_000))} at Anthropic's prices)` : `charged ${dollars(Math.round((saved.chargedMicros ?? 0) / 10_000))}`}.
          {saved.unread?.length ? ` Not read: ${saved.unread.map((u) => `${u.file} (${u.why})`).join("; ")}.` : ""}
        </p>
      )}
      <div className="pzkpis">
        <Kpi label="Base PV10" value={usd(b.pv[0.1]!)} note={`Low ${usd(lo.pv[0.1]!)} · High ${usd(hi.pv[0.1]!)}`} />
        <Kpi label="Base PV15" value={usd(b.pv[0.15]!)} note={`Low ${usd(lo.pv[0.15]!)} · High ${usd(hi.pv[0.15]!)}`} />
        <Kpi label="Base PV20" value={usd(b.pv[0.2]!)} note={`Low ${usd(lo.pv[0.2]!)} · High ${usd(hi.pv[0.2]!)}`} />
        <Kpi label="Base cash, first 12 months" value={usd(b.yr1)} note={ev.trailingAnnual ? `Recent checks annualised: ${usd(ev.trailingAnnual)}` : "No checks in the data room"} />
        <Kpi label="Base undiscounted life cash" value={usd(b.life)} note={`Economic life ${b.lifeMonths} months`} />
        <Kpi
          bid
          label="Indicated bid range"
          value={`${usd(ev.bid.low)}–${usd(ev.bid.high)}`}
          note={`Walk away above ${usd(ev.bid.walkAway)}${ev.bid.computed ? " (Base PV10)" : ""}. Analysis only, not advice to bid.`}
        />
      </div>
      <div className="pzgrid">
        <Card title="Present value by discount rate" sub="Each scenario on the price deck.">
          <Legend items={SCENARIOS.map((k) => [k, COLORS[k]])} />
          <Lines
            xs={[0.08, 0.1, 0.12, 0.15, 0.18, 0.2, 0.25, 0.3]}
            xFmt={pct}
            series={ev.scenarios.map((s) => ({ name: s.scenario, color: COLORS[s.scenario], ys: [0.08, 0.1, 0.12, 0.15, 0.18, 0.2, 0.25, 0.3].map((r) => s.pv[r] ?? 0) }))}
          />
        </Card>
        <Card title="What moves the value: tornado on Base PV10" sub="Each input moved between its low and high case, all else at Base. Ranked by swing.">
          <Tornado ev={ev} />
        </Card>
      </div>
      <div className="pzgrid">
        <Card
          title="Gas price × oil/NGL price"
          sub="Multipliers on the deck; Base volumes."
          ctl={
            <select value={rate} onChange={(e) => setRate(+e.target.value)} aria-label="Discount rate">
              <option value={0.1}>PV10</option>
              <option value={0.15}>PV15</option>
            </select>
          }
        >
          <Heat corner="Oil/NGL ↓ Gas →" rows={MULTS.map(mult)} cols={MULTS.map(mult)} grid={ev.priceGrid[rate] ?? []} center={ev.priceGrid[rate]?.[3]?.[3] ?? 0} />
        </Card>
        <Card title="Starting volumes × all-commodity price (PV10)" sub="Gas and oil volumes scaled together; the price multiplier on gas, oil and NGL.">
          <Heat corner="Volume ↓ Price →" rows={MULTS.map(mult)} cols={MULTS.map(mult)} grid={ev.volGrid} center={ev.volGrid[3]?.[3] ?? 0} />
        </Card>
      </div>
      <div className="pzgrid">
        <Card title="Flat price deck (PV10)" sub="No strip: Henry Hub and WTI held flat for life.">
          <Heat corner="WTI ↓ HH →" rows={FLAT_WTI.map((w) => `$${w}`)} cols={FLAT_HH.map((h) => `$${h.toFixed(2)}`)} grid={ev.flatGrid} center={ev.base10} />
        </Card>
        <Card
          title="Scenario × price multiplier"
          ctl={
            <select value={spRate} onChange={(e) => setSpRate(+e.target.value)} aria-label="Discount rate for the scenario chart">
              <option value={0.1}>PV10</option>
              <option value={0.15}>PV15</option>
              <option value={0.2}>PV20</option>
            </select>
          }
        >
          <Legend items={SCENARIOS.map((k) => [k, COLORS[k]])} />
          <Lines xs={MULTS} xFmt={mult} series={SCENARIOS.map((k) => ({ name: k, color: COLORS[k], ys: ev.scenPrice[k][spRate] ?? [] }))} />
        </Card>
      </div>
      <div className="pzgrid">
        <Card title="Owner cash by year" sub={`Net to the ${inp.decimal.toPrecision(5)} interest, years 1 to 12 from the effective month.`}>
          <Legend items={SCENARIOS.map((k) => [k, COLORS[k]])} />
          <Bars groups={Array.from({ length: 12 }, (_, y) => `Y${y + 1}`)} series={ev.scenarios.map((s) => ({ name: s.scenario, color: COLORS[s.scenario], ys: s.annual.slice(0, 12) }))} />
        </Card>
        <Card title="Where Base year-1 cash comes from">
          <Mix mix={ev.mixYr1} />
        </Card>
      </div>
      <div className="pzgrid">
        <Card title="Production, history and forecast (8/8ths, log scale)" sub="Actuals from the data room; forecasts from the effective month, Base solid, Low and High dashed.">
          <Legend items={[["Gas, mcf/mo", "#ff8a5c"], ["Oil, bbl/mo", "#6aa8ff"]]} />
          <Production ev={ev} />
        </Card>
        <Card title="Owner checks" sub="Gross owner value and net paid to this lot.">
          {inp.checks?.length ? <Checks ev={ev} /> : <p className="pzsub">No check stubs in the data room.</p>}
        </Card>
      </div>
      <Card title="Scenario summary">
        <div className="pztwrap">
          <table className="pztable">
            <thead>
              <tr>
                {["Scenario", "Gas qi (mcf/mo)", "Oil qi (bbl/mo)", "Yr 1 cash", "Yr 2", "Yr 3", "Life cash", "Econ. life (mo)", "Net gas (mcf)", "Net oil (bbl)", "PV8", "PV10", "PV12", "PV15", "PV20", "PV25", "PV30"].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ev.scenarios.map((s) => (
                <tr key={s.scenario}>
                  <td>
                    <i className="pzsw" style={{ background: COLORS[s.scenario] }} /> {s.scenario}
                  </td>
                  <td>{num0(s.gasQi)}</td>
                  <td>{num0(s.oilQi)}</td>
                  <td>{usd(s.yr1)}</td>
                  <td>{usd(s.yr2)}</td>
                  <td>{usd(s.yr3)}</td>
                  <td>{usd(s.life)}</td>
                  <td>{s.lifeMonths}</td>
                  <td>{s.netGas.toFixed(1)}</td>
                  <td>{s.netOil.toFixed(1)}</td>
                  {[0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3].map((r) => (
                    <td key={r}>{usd(s.pv[r] ?? 0)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <div className="pzgrid">
        <Card title="Price cases (Base volumes)">
          <table className="pztable">
            <thead>
              <tr>
                <th>Case</th>
                <th>PV10</th>
                <th>PV15</th>
                <th>PV20</th>
                <th>Life (mo)</th>
              </tr>
            </thead>
            <tbody>
              {ev.priceCases.map((c) => (
                <tr key={c.name}>
                  <td>{c.name}</td>
                  <td>{usd(c.pv10)}</td>
                  <td>{usd(c.pv15)}</td>
                  <td>{usd(c.pv20)}</td>
                  <td>{c.life}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Decline cases (8/8ths, from the effective month)">
          <table className="pztable">
            <thead>
              <tr>
                <th>Scenario</th>
                <th>Gas qi</th>
                <th>Gas decline / b / terminal</th>
                <th>Oil qi</th>
                <th>Oil decline / b / terminal</th>
              </tr>
            </thead>
            <tbody>
              {SCENARIOS.map((k) => {
                const s = inp.scenarios[k];
                return (
                  <tr key={k} title={s.why}>
                    <td>{k}</td>
                    <td>{num0(s.gas.qi)}</td>
                    <td>
                      {pct(s.gas.de)} / {s.gas.b} / {pct(s.gas.dmin)}
                    </td>
                    <td>{num0(s.oil.qi)}</td>
                    <td>
                      {pct(s.oil.de)} / {s.oil.b} / {pct(s.oil.dmin)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {SCENARIOS.some((k) => inp.scenarios[k].why) && (
            <ul className="pzwhy">
              {SCENARIOS.filter((k) => inp.scenarios[k].why).map((k) => (
                <li key={k}>
                  <b>{k}:</b> {inp.scenarios[k].why}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {ev.upside.length > 0 && (
        <Card title="Upside: cost-free interest enforced" sub="The owner's share recomputed with post-production costs recovered; the operator's economic limit unchanged. Not in the bid range.">
          <table className="pztable">
            <thead>
              <tr>
                <th>Scenario</th>
                <th>Case</th>
                <th>Yr 1 cash</th>
                <th>Life cash</th>
                <th>PV10</th>
                <th>PV15</th>
                <th>PV20</th>
                <th>PV10 vs as billed</th>
              </tr>
            </thead>
            <tbody>
              {ev.upside.map((u) => {
                const billed = ev.upside.find((x) => x.scenario === u.scenario && x.name === "As billed")!;
                return (
                  <tr key={`${u.scenario}${u.name}`}>
                    <td>{u.scenario}</td>
                    <td>{u.name}</td>
                    <td>{usd(u.yr1)}</td>
                    <td>{usd(u.life)}</td>
                    <td>{usd(u.pv10)}</td>
                    <td>{usd(u.pv15)}</td>
                    <td>{usd(u.pv20)}</td>
                    <td>{u === billed ? "" : `+${usd(u.pv10 - billed.pv10)}`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      <Narrative ev={ev} />
      <section className="pzcard noprint">
        <div className="pzrow">
          <h2>Assumptions</h2>
          <button type="button" className="pzlink" onClick={() => setEditing((x) => !x)}>
            {editing ? "Hide" : "Change the assumptions"}
          </button>
        </div>
        <p className="pzsub">Every number above recomputes as you change these. The AI's reading is a starting point to be checked, not a conclusion.</p>
        {editing && <Assumptions inputs={inp} onChange={onChange} />}
      </section>
    </div>
  );
}

function Kpi({ label, value, note, bid }: { label: string; value: string; note: string; bid?: boolean }) {
  return (
    <div className={`pzkpi${bid ? " bid" : ""}`}>
      <span className="lab">{label}</span>
      <span className="num">{value}</span>
      <span className="note">{note}</span>
    </div>
  );
}

function Card({ title, sub, ctl, children }: { title: string; sub?: string; ctl?: ReactNode; children: ReactNode }) {
  return (
    <section className="pzcard">
      <div className="pzrow">
        <h2>{title}</h2>
        {ctl}
      </div>
      {sub && <p className="pzsub">{sub}</p>}
      {children}
    </section>
  );
}

function Legend({ items }: { items: [string, string][] }) {
  return (
    <div className="pzlegend">
      {items.map(([n, c]) => (
        <span key={n}>
          <i style={{ background: c }} />
          {n}
        </span>
      ))}
    </div>
  );
}

function Narrative({ ev }: { ev: Evaluation }) {
  const n = ev.inputs.narrative ?? {};
  const part = (t: string, xs?: string[]) =>
    xs?.length ? (
      <div>
        <h3>{t}</h3>
        <ul>
          {xs.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      </div>
    ) : null;
  if (!n.bottomLine && !Object.values(n).some((v) => Array.isArray(v) && v.length)) return null;
  return (
    <section className="pzcard pznarr">
      <h2>The evaluation</h2>
      {n.bottomLine && <p className="pzbottom">{n.bottomLine}</p>}
      <div className="pznarr-cols">
        {part("What is being sold", n.whatIsSold)}
        {part("Production and history", n.history)}
        {part("Pricing and net-back", n.pricing)}
        {part("Risks", n.risks)}
        {part("Ask the seller before bidding", n.diligence)}
        {part("Upside not in the numbers", n.upside)}
        {part("Method", n.method)}
        {part("Sources", n.sources)}
      </div>
    </section>
  );
}

// ---------- assumptions editor ----------

function Assumptions({ inputs, onChange }: { inputs: EvalInputs; onChange: (i: EvalInputs) => void }) {
  const set = (p: Partial<EvalInputs>) => onChange({ ...inputs, ...p });
  const setNb = (k: keyof Netback, v: number) => set({ netback: { ...inputs.netback, [k]: v } });
  const setDec = (k: ScenarioName, st: "gas" | "oil", f: keyof Decline, v: number) =>
    set({ scenarios: { ...inputs.scenarios, [k]: { ...inputs.scenarios[k], [st]: { ...inputs.scenarios[k][st], [f]: v } } } });
  const N = ({ label, value, on, step = "any" }: { label: string; value: number; on: (v: number) => void; step?: string }) => (
    <label>
      {label}
      <input type="number" step={step} value={Number.isFinite(value) ? value : ""} onChange={(e) => on(e.target.value === "" ? NaN : +e.target.value)} />
    </label>
  );
  const nb = inputs.netback;
  return (
    <div className="pzassume">
      <fieldset>
        <legend>Interest and timing</legend>
        <label>
          Title
          <input value={inputs.title} onChange={(e) => set({ title: e.target.value })} />
        </label>
        <N label="Owner decimal" value={inputs.decimal} on={(v) => set({ decimal: v })} />
        <label>
          Valuation date
          <input type="date" value={inputs.valuationDate} onChange={(e) => set({ valuationDate: e.target.value })} />
        </label>
        <label>
          Effective month
          <input type="month" value={inputs.effectiveMonth} onChange={(e) => set({ effectiveMonth: e.target.value })} />
        </label>
        <N label="Payment lag (months)" value={inputs.lagMonths} on={(v) => set({ lagMonths: v })} step="1" />
        <N label="Economic limit ($ 8/8ths net revenue a month)" value={inputs.floor} on={(v) => set({ floor: v })} step="1000" />
        <label className="pzcheck">
          <input type="checkbox" checked={!!inputs.costFree} onChange={(e) => set({ costFree: e.target.checked })} /> Cost-free interest (price the upside)
        </label>
      </fieldset>
      <fieldset>
        <legend>Net-back</legend>
        <N label="BTU factor (MMBtu/mcf)" value={nb.btu} on={(v) => setNb("btu", v)} />
        <N label="Gas differential to HH ($/MMBtu)" value={nb.gasDiff} on={(v) => setNb("gasDiff", v)} />
        <N label="Gas deductions ($/mcf, negative)" value={nb.gasDed} on={(v) => setNb("gasDed", v)} />
        <N label="Gas tax (fraction)" value={nb.gasTax} on={(v) => setNb("gasTax", v)} />
        <N label="NGL yield (gal/mcf)" value={nb.nglYield} on={(v) => setNb("nglYield", v)} />
        <N label="NGL price (fraction of WTI)" value={nb.nglPctWti} on={(v) => setNb("nglPctWti", v)} />
        <N label="NGL processing (fraction)" value={nb.nglProc} on={(v) => setNb("nglProc", v)} />
        <N label="NGL tax (fraction)" value={nb.nglTax} on={(v) => setNb("nglTax", v)} />
        <N label="Oil realised (fraction of WTI)" value={nb.oilPct} on={(v) => setNb("oilPct", v)} />
        <N label="Oil transport (fraction)" value={nb.oilDed} on={(v) => setNb("oilDed", v)} />
        <N label="Oil tax (fraction)" value={nb.oilTax} on={(v) => setNb("oilTax", v)} />
      </fieldset>
      <fieldset className="pzdecl">
        <legend>Decline cases (8/8ths, a month, from the effective month)</legend>
        <table>
          <thead>
            <tr>
              <th />
              <th>Gas qi</th>
              <th>de</th>
              <th>b</th>
              <th>dmin</th>
              <th>Oil qi</th>
              <th>de</th>
              <th>b</th>
              <th>dmin</th>
            </tr>
          </thead>
          <tbody>
            {SCENARIOS.map((k) => (
              <tr key={k}>
                <th>{k}</th>
                {(["gas", "oil"] as const).flatMap((st) =>
                  (["qi", "de", "b", "dmin"] as const).map((f) => (
                    <td key={`${st}${f}`}>
                      <input
                        type="number"
                        step="any"
                        aria-label={`${k} ${st} ${f}`}
                        value={inputs.scenarios[k][st][f]}
                        onChange={(e) => setDec(k, st, f, +e.target.value)}
                      />
                    </td>
                  )),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </fieldset>
      <fieldset>
        <legend>Bid range (leave the computed one, or set your own)</legend>
        <label className="pzcheck">
          <input type="checkbox" checked={!inputs.bid} onChange={(e) => set({ bid: e.target.checked ? undefined : { low: 0, high: 0, walkAway: 0 } })} /> Computed: Base PV25 to PV15,
          walk away at PV10
        </label>
        {inputs.bid && (
          <>
            <N label="Low" value={inputs.bid.low} on={(v) => set({ bid: { ...inputs.bid!, low: v } })} step="100" />
            <N label="High" value={inputs.bid.high} on={(v) => set({ bid: { ...inputs.bid!, high: v } })} step="100" />
            <N label="Walk away above" value={inputs.bid.walkAway} on={(v) => set({ bid: { ...inputs.bid!, walkAway: v } })} step="100" />
          </>
        )}
      </fieldset>
    </div>
  );
}

// ---------- charts (SVG, drawn here; no library) ----------

const W = 560;

function ticks(lo: number, hi: number, n = 5): number[] {
  const span = hi - lo || 1;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= step0) ?? step0;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
  return out;
}

function Lines({ xs, xFmt, series }: { xs: number[]; xFmt: (x: number) => string; series: { name: string; color: string; ys: number[] }[] }) {
  const H = 250;
  const m = { t: 10, r: 50, b: 28, l: 60 };
  const ymax = Math.max(...series.flatMap((s) => s.ys)) * 1.08 || 1;
  const x = (i: number) => m.l + (i / (xs.length - 1)) * (W - m.l - m.r);
  const y = (v: number) => H - m.b - (v / ymax) * (H - m.t - m.b);
  const [hover, setHover] = useState<number | null>(null);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="pzsvg" role="img" onMouseLeave={() => setHover(null)}>
      {ticks(0, ymax).map((t) => (
        <g key={t}>
          <line x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} className="grid" />
          <text x={m.l - 8} y={y(t) + 4} textAnchor="end" className="tick">
            {usdK(t)}
          </text>
        </g>
      ))}
      {xs.map((v, i) => (
        <text key={v} x={x(i)} y={H - 8} textAnchor="middle" className="tick">
          {xFmt(v)}
        </text>
      ))}
      {series.map((s) => (
        <g key={s.name}>
          <polyline fill="none" stroke={s.color} strokeWidth={2.4} points={s.ys.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
          <text x={x(xs.length - 1) + 6} y={y(s.ys.at(-1)!) + 4} className="end" fill={s.color}>
            {s.name}
          </text>
        </g>
      ))}
      {xs.map((_, i) => (
        <rect key={i} x={x(i) - (W - m.l - m.r) / (2 * (xs.length - 1))} y={m.t} width={(W - m.l - m.r) / (xs.length - 1)} height={H - m.t - m.b} fill="transparent" onMouseEnter={() => setHover(i)} />
      ))}
      {hover != null && (
        <g pointerEvents="none">
          <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={H - m.b} className="ref" />
          {series.map((s) => (
            <circle key={s.name} cx={x(hover)} cy={y(s.ys[hover] ?? 0)} r={4} fill={s.color} />
          ))}
          <g transform={`translate(${Math.min(x(hover) + 10, W - 150)},${m.t + 4})`}>
            <rect width={140} height={18 + series.length * 16} rx={6} className="tipbox" />
            <text x={8} y={14} className="tiptext">
              {xFmt(xs[hover] ?? 0)}
            </text>
            {series.map((s, j) => (
              <text key={s.name} x={8} y={30 + j * 16} className="tiptext">
                <tspan fill={s.color}>■</tspan> {s.name} {usd(s.ys[hover] ?? 0)}
              </text>
            ))}
          </g>
        </g>
      )}
    </svg>
  );
}

function Tornado({ ev }: { ev: Evaluation }) {
  const rows = ev.tornado.slice(0, 12);
  const H = 26 * rows.length + 34;
  const m = { l: 230, r: 70 };
  const lo = Math.min(ev.base10, ...rows.map((r) => Math.min(r.lo, r.hi)));
  const hi = Math.max(ev.base10, ...rows.map((r) => Math.max(r.lo, r.hi)));
  const pad = (hi - lo) * 0.05;
  const x = (v: number) => m.l + ((v - (lo - pad)) / (hi - lo + 2 * pad)) * (W - m.l - m.r);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="pzsvg" role="img" aria-label="Tornado on Base PV10">
      {rows.map((r, i) => {
        const yy = 8 + i * 26;
        const a = Math.min(r.lo, r.hi);
        const b = Math.max(r.lo, r.hi);
        return (
          <g key={r.name}>
            <title>{`${r.name}: ${usd(r.lo)} (low case) to ${usd(r.hi)} (high case)`}</title>
            <text x={m.l - 8} y={yy + 13} textAnchor="end" className="tick lab">
              {r.name.length > 38 ? `${r.name.slice(0, 37)}…` : r.name}
            </text>
            <rect x={x(Math.min(a, ev.base10))} y={yy + 2} width={Math.max(1, x(ev.base10) - x(Math.min(a, ev.base10)))} height={16} fill="#e5604d" rx={2} />
            <rect x={x(ev.base10)} y={yy + 2} width={Math.max(1, x(Math.max(b, ev.base10)) - x(ev.base10))} height={16} fill="#3ccf91" rx={2} />
            <text x={x(b) + 6} y={yy + 14} className="tick">
              {usdK(r.swing)}
            </text>
          </g>
        );
      })}
      <line x1={x(ev.base10)} x2={x(ev.base10)} y1={2} y2={H - 24} className="ref" />
      <text x={x(ev.base10)} y={H - 8} textAnchor="middle" className="tick">
        Base {usd(ev.base10)}
      </text>
    </svg>
  );
}

function Heat({ corner, rows, cols, grid, center }: { corner: string; rows: string[]; cols: string[]; grid: number[][]; center: number }) {
  const all = grid.flat();
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const color = (v: number) => {
    // Gold at the centre, toward red below and green above.
    const t = v >= center ? (v - center) / (hi - center || 1) : -(center - v) / (center - lo || 1);
    const a = Math.min(1, Math.abs(t));
    return t >= 0 ? `rgba(60, 207, 145, ${0.12 + a * 0.5})` : `rgba(229, 96, 77, ${0.12 + a * 0.5})`;
  };
  return (
    <div className="pztwrap">
      <table className="pzheat">
        <thead>
          <tr>
            <th className="corner">{corner}</th>
            {cols.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.map((r, i) => (
            <tr key={rows[i]}>
              <th>{rows[i]}</th>
              {r.map((v, j) => (
                <td key={j} style={{ background: color(v) }} className={Math.abs(v - center) < 0.5 ? "mid" : ""}>
                  {usdK(v)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Bars({ groups, series }: { groups: string[]; series: { name: string; color: string; ys: number[] }[] }) {
  const H = 230;
  const m = { t: 10, r: 10, b: 24, l: 56 };
  const ymax = Math.max(...series.flatMap((s) => s.ys)) * 1.08 || 1;
  const gw = (W - m.l - m.r) / groups.length;
  const bw = (gw * 0.8) / series.length;
  const y = (v: number) => H - m.b - (v / ymax) * (H - m.t - m.b);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="pzsvg" role="img">
      {ticks(0, ymax).map((t) => (
        <g key={t}>
          <line x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} className="grid" />
          <text x={m.l - 8} y={y(t) + 4} textAnchor="end" className="tick">
            {usdK(t)}
          </text>
        </g>
      ))}
      {groups.map((g, i) => (
        <g key={g}>
          {series.map((s, j) => (
            <rect key={s.name} x={m.l + i * gw + gw * 0.1 + j * bw} y={y(s.ys[i] ?? 0)} width={bw - 1} height={Math.max(0, H - m.b - y(s.ys[i] ?? 0))} fill={s.color} rx={1.5}>
              <title>{`${g} ${s.name}: ${usd(s.ys[i] ?? 0)}`}</title>
            </rect>
          ))}
          <text x={m.l + i * gw + gw / 2} y={H - 8} textAnchor="middle" className="tick">
            {g}
          </text>
        </g>
      ))}
    </svg>
  );
}

function Mix({ mix }: { mix: { gas: number; ngl: number; oil: number } }) {
  const total = mix.gas + mix.ngl + mix.oil || 1;
  const parts: [string, number, string][] = [
    ["Oil", mix.oil, "#6aa8ff"],
    ["NGL", mix.ngl, "#f2b233"],
    ["Gas", mix.gas, "#ff8a5c"],
  ];
  return (
    <div className="pzmix">
      {parts.map(([n, v, c]) => (
        <div key={n} className="pzmixrow">
          <span className="n">{n}</span>
          <span className="bar">
            <i style={{ width: `${(v / total) * 100}%`, background: c }} />
          </span>
          <span className="v">
            {usd(v)} · {pct(v / total)}
          </span>
        </div>
      ))}
      <p className="pzsub">Total {usd(total)} in the first 12 months of production, Base case on the deck.</p>
    </div>
  );
}

function Production({ ev }: { ev: Evaluation }) {
  const H = 300;
  const m = { t: 10, r: 12, b: 26, l: 56 };
  const hist = ev.inputs.history ?? [];
  const fc = ev.forecast.filter((_, i) => i % 3 === 0 && i < 12 * 15);
  const months = [...hist.map((h) => h.month), ...fc.map((f) => f.month)];
  if (!months.length) return null;
  const mi = (s: string) => {
    const [a = 0, b = 1] = s.split("-").map(Number);
    return a * 12 + b - 1;
  };
  const x0 = mi(months[0]!);
  const x1 = mi(months.at(-1)!);
  const vals = [...hist.flatMap((h) => [h.gas, h.oil]), ...fc.flatMap((f) => [f.gas.High, f.oil.High])].filter((v) => v > 0);
  const lmax = Math.log10(Math.max(...vals) * 1.5);
  const lmin = Math.log10(Math.max(1, Math.min(...vals) / 2));
  const x = (s: string) => m.l + ((mi(s) - x0) / (x1 - x0 || 1)) * (W - m.l - m.r);
  const y = (v: number) => H - m.b - ((Math.log10(Math.max(v, 10 ** lmin)) - lmin) / (lmax - lmin || 1)) * (H - m.t - m.b);
  const line = (pts: [string, number][]) => pts.filter(([, v]) => v > 0).map(([mo, v]) => `${x(mo)},${y(v)}`).join(" ");
  const decades: number[] = [];
  for (let d = Math.ceil(lmin); d <= lmax; d++) decades.push(10 ** d);
  const years: string[] = [];
  for (let yy = Math.floor(x0 / 12) + 1; yy <= Math.floor(x1 / 12); yy += Math.max(1, Math.round((x1 - x0) / 12 / 8))) years.push(`${yy}-01`);
  const eff = ev.inputs.effectiveMonth;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="pzsvg" role="img" aria-label="Production history and forecast">
      {decades.map((d) => (
        <g key={d}>
          <line x1={m.l} x2={W - m.r} y1={y(d)} y2={y(d)} className="grid" />
          <text x={m.l - 8} y={y(d) + 4} textAnchor="end" className="tick">
            {d >= 1000 ? `${d / 1000}k` : d}
          </text>
        </g>
      ))}
      {years.map((yy) => (
        <text key={yy} x={x(yy)} y={H - 8} textAnchor="middle" className="tick">
          {yy.slice(0, 4)}
        </text>
      ))}
      <line x1={x(eff)} x2={x(eff)} y1={m.t} y2={H - m.b} className="ref" />
      <polyline fill="none" stroke="#ff8a5c" strokeWidth={2} points={line(hist.map((h) => [h.month, h.gas]))} />
      <polyline fill="none" stroke="#6aa8ff" strokeWidth={2} points={line(hist.map((h) => [h.month, h.oil]))} />
      {SCENARIOS.map((k) => (
        <g key={k} strokeDasharray={k === "Base" ? undefined : "4 4"} opacity={k === "Base" ? 1 : 0.7}>
          <polyline fill="none" stroke="#ff8a5c" strokeWidth={k === "Base" ? 2 : 1.4} points={line(fc.map((f) => [f.month, f.gas[k]]))} />
          <polyline fill="none" stroke="#6aa8ff" strokeWidth={k === "Base" ? 2 : 1.4} points={line(fc.map((f) => [f.month, f.oil[k]]))} />
        </g>
      ))}
    </svg>
  );
}

function Checks({ ev }: { ev: Evaluation }) {
  const cs = [...(ev.inputs.checks ?? [])].sort((a, b) => a.date.localeCompare(b.date)).slice(-12);
  const H = 230;
  const m = { t: 10, r: 10, b: 26, l: 56 };
  const ymax = Math.max(...cs.map((c) => Math.max(c.gross ?? 0, c.net, c.face ?? 0))) * 1.1 || 1;
  const gw = (W - m.l - m.r) / cs.length;
  const y = (v: number) => H - m.b - (v / ymax) * (H - m.t - m.b);
  return (
    <>
      <Legend items={[["Gross", "#5b6878"], ["Net paid to this lot", "#f2b233"]]} />
      <svg viewBox={`0 0 ${W} ${H}`} className="pzsvg" role="img">
        {ticks(0, ymax).map((t) => (
          <g key={t}>
            <line x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} className="grid" />
            <text x={m.l - 8} y={y(t) + 4} textAnchor="end" className="tick">
              {usdK(t)}
            </text>
          </g>
        ))}
        {cs.map((c, i) => (
          <g key={c.date}>
            <title>{`${c.date}: ${c.gross != null ? `gross ${usd(c.gross)}, ` : ""}net ${usd(c.net)}${c.face != null ? `, check face ${usd(c.face)}` : ""}`}</title>
            {c.gross != null && <rect x={m.l + i * gw + gw * 0.15} y={y(c.gross)} width={gw * 0.35} height={H - m.b - y(c.gross)} fill="#5b6878" rx={1.5} />}
            <rect x={m.l + i * gw + gw * 0.5} y={y(c.net)} width={gw * 0.35} height={H - m.b - y(c.net)} fill="#f2b233" rx={1.5} />
            <text x={m.l + i * gw + gw / 2} y={H - 8} textAnchor="middle" className="tick">
              {c.date.slice(2, 7)}
            </text>
          </g>
        ))}
      </svg>
    </>
  );
}
