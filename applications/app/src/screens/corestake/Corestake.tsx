// Corestake: a private company's ownership record and everything done with it. Its own place and its own violet look, like
// PayZone. This file is the frame: which company is open, keeping it saved, and taking in what holders send back.

import { useCallback, useEffect, useRef, useState } from "react";
import { download, mayExport } from "../../exportgate.ts";
import { today } from "../../corestake/dates.ts";
import { demoBook, isDemo } from "../../corestake/demo.ts";
import { type ImportPlan, planImport, readCsv, templateCsv } from "../../corestake/files.ts";
import { failed, post } from "../../corestake/ledger.ts";
import { type Company, type Ledgerbook, newBook, newId } from "../../corestake/model.ts";
import type { ProjectValue } from "../../corestake/modeling.ts";
import { packetFor, pageHolders, takeIn } from "../../corestake/portal.ts";
import { clearInbox, deleteBook, fetchBook, inbox, onServer, pushPages, saveBook } from "../../corestake/server.ts";
import { forget, keep, type Kept, kept, readBook } from "../../corestake/store.ts";
import { ApiError, LIVE, me } from "../../live/api.ts";
import type { Session } from "../../live/auth.ts";
import { loadIndex } from "../../projects.ts";
import { isZip, readXlsx } from "../../xlsxread.ts";
import { Disclaimer } from "../Disclaimer.tsx";
import { CorestakeMark } from "./Mark.tsx";
import { Messages } from "./Messages.tsx";
import { Distributions, Votes } from "./Money.tsx";
import { People } from "./People.tsx";
import { LedgerTab, Securities, Transfers } from "./Securities.tsx";
import { CapTab, Modeling, Overview, Reports, Setup } from "./Tools.tsx";
import { LEDGER, type Aim, type Ctx, Dialog, Empty, N, Pick, PRODUCT, type Tab, Text, Why } from "./ui.tsx";

const TABS: [Tab, string][] = [
  ["overview", "Overview"], ["cap", "Cap table"], ["holders", "Holders"], ["securities", "Securities"], ["transfers", "Transfers"], ["distributions", "Distributions"], ["votes", "Votes"],
  ["messages", "Messages"], ["reports", "Reports"], ["modeling", "Modeling"], ["ledger", LEDGER], ["setup", "Setup"],
];
type Sync = "" | "saving" | "saved" | "offline" | "conflict" | "full";
const SAVE_AFTER = 1500;
const INBOX_EVERY = 60_000;

/** Projects in Forecast that have been valued on this computer. */
function valued(): ProjectValue[] {
  return loadIndex(localStorage).list.flatMap((p) => {
    const s = p.summary;
    return s && Number.isFinite(s.pv1p) ? [{ id: p.id, name: p.name, pv1p: s.pv1p, pv2p: s.pv2p ?? s.pv1p, at: String(s.at ?? "") }] : [];
  });
}

export function CorestakeScreen({ session, onBack, onAccount }: { session: Session | null; onBack?: () => void; onAccount?: () => void }) {
  const server = LIVE && !!session;
  // Records are filed by person, so nothing shows until it is known who this is.
  const [who, setWho] = useState<{ id: string; name: string } | null>(server ? null : { id: "", name: "You" });
  const [why, setWhy] = useState("");
  const [list, setList] = useState<Kept[]>([]);
  const [book, setBook] = useState<Ledgerbook | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [aim, setAim] = useState<Aim>({});
  const [visit, setVisit] = useState(0);
  const [sync, setSync] = useState<Sync>("");
  const [toast, setToast] = useState("");
  const [on] = useState(() => today());
  const [projects] = useState(valued);

  const ref = useRef<Ledgerbook | null>(null);
  const ver = useRef(0);
  const dirty = useRef(false);
  const timer = useRef(0);
  const running = useRef<Promise<boolean> | null>(null);
  const stuck = useRef(false);

  useEffect(() => {
    if (!server || !session) return;
    me(session).then(
      (m) => setWho({ id: m.userId, name: localStorage.getItem("aisopach-forecast/who") || "You" }),
      (e: Error) => setWhy(e.message),
    );
  }, [server, session]);
  const refresh = useCallback(async () => {
    if (!who) return;
    const here = kept(localStorage, who.id);
    setList(here);
    if (!server || !session) return;
    try {
      const there = await onServer(session);
      for (const s of there) if (s.deleted && here.some((k) => k.id === s.id)) forget(localStorage, who.id, s.id);
      const mine = kept(localStorage, who.id);
      setList(
        [...mine, ...there.filter((s) => !s.deleted && !mine.some((k) => k.id === s.id)).map((s) => ({ id: s.id, name: s.name, updated: new Date(s.savedAt * 1000).toISOString(), version: 0, dirty: false }))].sort((a, b) => b.updated.localeCompare(a.updated)),
      );
    } catch {
      // Offline: what is here is still listed.
    }
  }, [who, server, session]);
  useEffect(() => void refresh(), [refresh]);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(""), 7000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const online = (b: Ledgerbook | null): b is Ledgerbook => server && !!session && !!b && !isDemo(b);
  const stash = (b: Ledgerbook) => {
    if (!keep(localStorage, who?.id ?? "", b, { version: ver.current, dirty: dirty.current }) && !online(b)) setSync("full");
  };

  /** One save at a time; when something changed while it ran, another follows. */
  const flush = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(timer.current);
    timer.current = 0;
    if (running.current) await running.current;
    const b = ref.current;
    if (!online(b) || !session) return false;
    if (stuck.current) return false;
    if (!dirty.current && ver.current > 0) return true;
    const go = (async () => {
      setSync("saving");
      try {
        const s = await saveBook(session, b, ver.current);
        if (ref.current?.id !== b.id) return true;
        ver.current = s.version;
        dirty.current = ref.current !== b;
        stash(ref.current);
        setSync(dirty.current ? "saving" : "saved");
        if (dirty.current) timer.current = window.setTimeout(() => void flush(), SAVE_AFTER);
        const have = pageHolders(b);
        // Holders who have a page see the record as it now stands. Missing one is made good by the next save.
        for (let i = 0; i < have.length; i += 50) await pushPages(session, b.id, have.slice(i, i + 50).map((h) => ({ holder: h.id, packet: packetFor(b, h, today()) }))).catch(() => {});
        return true;
      } catch (e) {
        if (e instanceof ApiError && (e.status === 409 || e.status === 410)) {
          stuck.current = true;
          setSync("conflict");
        } else setSync("offline");
        return false;
      }
    })();
    running.current = go;
    const ok = await go;
    running.current = null;
    return ok;
  }, [session, who]);

  const put = (b: Ledgerbook) => {
    if (b === ref.current) return;
    ref.current = b;
    dirty.current = true;
    setBook(b);
    stash(b);
    if (online(b) && !stuck.current) {
      setSync("saving");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), SAVE_AFTER);
    }
  };
  const start = (b: Ledgerbook, version: number, isDirty: boolean) => {
    ref.current = b;
    ver.current = version;
    dirty.current = isDirty;
    stuck.current = false;
    setSync("");
    setBook(b);
    setTab("overview");
    setAim({});
    stash(b);
    window.scrollTo(0, 0);
    if (isDirty && online(b)) void flush();
  };
  const open = async (id: string) => {
    if (!who) return;
    const local = readBook(localStorage, who.id, id);
    const row = kept(localStorage, who.id).find((k) => k.id === id);
    if (!server || !session || (local && isDemo(local))) {
      if (local) start(local, 0, false);
      return;
    }
    try {
      const got = await fetchBook(session, id);
      if (local && row?.dirty && row.version === got.version) start(local, row.version, true);
      else if (local && row?.dirty) {
        // Changed here and on another computer since: the person says which one goes on.
        start(local, row.version, false);
        dirty.current = true;
        stuck.current = true;
        setSync("conflict");
      } else start(got.book, got.version, false);
    } catch (e) {
      if (local) start(local, row?.version ?? 0, !!row?.dirty || !row?.version);
      else setWhy(e instanceof Error ? e.message : "It could not be opened.");
    }
  };
  const close = async () => {
    // The save finishes first, so that the copy here is marked with the version the server gave it.
    if (dirty.current) await flush();
    window.clearTimeout(timer.current);
    ref.current = null;
    setBook(null);
    void refresh();
  };
  // Leaving the screen saves what is waiting.
  useEffect(
    () => () => {
      if (dirty.current) void flush();
      window.clearTimeout(timer.current);
    },
    [flush],
  );

  // What holders did on their pages comes in when the company opens, and every minute after.
  const bookId = book?.id;
  useEffect(() => {
    if (!bookId || !session || !online(ref.current)) return;
    let live = true;
    const pull = async () => {
      if (stuck.current || document.hidden) return;
      // Anything a lost connection left unsaved goes up now.
      if (dirty.current && !timer.current) await flush();
      try {
        const ev = await inbox(session, bookId);
        if (!live || !ev.length || ref.current?.id !== bookId) return;
        const next = takeIn(ref.current, ev);
        const fresh = next !== ref.current;
        put(next);
        // Cleared only once they are safely in the saved record.
        if (await flush()) await clearInbox(session, bookId, ev.map((e) => e.id));
        if (fresh && ev.some((e) => e.do !== "open")) setToast("Holders have been in touch: votes, confirmations and questions are now in the record.");
      } catch {
        // Tried again in a minute.
      }
    };
    void pull();
    const t = window.setInterval(() => void pull(), INBOX_EVERY);
    const back = () => void pull();
    window.addEventListener("online", back);
    return () => {
      live = false;
      window.clearInterval(t);
      window.removeEventListener("online", back);
    };
  }, [bookId, session]);

  const by = who?.name ?? "You";
  const ctx: Ctx | null = book && {
    book,
    on,
    by,
    session,
    live: online(book),
    projects,
    change: (f, about, what) => {
      const b = ref.current;
      if (!b) return;
      const n = f(b);
      const at = new Date().toISOString();
      put({ ...n, updated: at, activity: about && what ? [...n.activity, { at, by, about, what }] : n.activity });
    },
    post: (acts) => {
      const b = ref.current;
      if (!b) return "No company is open.";
      const r = post(b, acts, by);
      if (failed(r)) return r.why;
      put(r);
      return null;
    },
    replace: put,
    flush,
    go: (t, a = {}) => {
      setTab(t);
      setAim(a);
      setVisit((n) => n + 1);
      window.scrollTo(0, 0);
    },
    aim,
    say: setToast,
  };
  const keepMine = () => {
    const b = ref.current;
    if (!b) return;
    forget(localStorage, who?.id ?? "", b.id);
    start({ ...b, id: newId("lr"), company: { ...b.company, name: `${b.company.name} (my copy)` } }, 0, true);
    setToast("Your version is saved as a separate company.");
  };
  const takeTheirs = async () => {
    const b = ref.current;
    if (!b || !session) return;
    try {
      const got = await fetchBook(session, b.id);
      start(got.book, got.version, false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        forget(localStorage, who?.id ?? "", b.id);
        dirty.current = false;
        void close();
        setWhy("That company was deleted on another computer.");
      } else setToast("The newest copy could not be reached. Try again.");
    }
  };
  const SAYS: Record<Sync, string> = { "": "", saving: "Saving…", saved: "Saved", offline: "Not saved to the server yet: kept in this browser", conflict: "Not saved", full: "This browser has no room left: download the record from Reports" };
  return (
    <div className="lr">
      <header className="lrtop">
        {onBack && (
          <button type="button" className="lrback" onClick={onBack}>
            Back to AIsopach
          </button>
        )}
        <div className="lrbrand">
          <CorestakeMark size={30} />
          <span>
            <small>AIsopach</small>
            <b>{PRODUCT}</b>
          </span>
        </div>
        {book && (
          <button type="button" onClick={close} title="Every company you keep here">
            {book.company.name} ▾
          </button>
        )}
        {sync && (
          <span className={`lrsync ${sync}`} role="status">
            {SAYS[sync]}
          </span>
        )}
        {onAccount && (
          <button type="button" className="lracct" onClick={onAccount}>
            Account
          </button>
        )}
      </header>
      {sync === "conflict" && (
        <div className="lralert" role="alert">
          <p>
            <b>This company was changed on another computer.</b> Open the newest copy, or keep what you have here as a separate company. Nothing is overwritten.
          </p>
          <button type="button" className="primary" onClick={() => void takeTheirs()}>
            Open the newest copy
          </button>
          <button type="button" onClick={keepMine}>
            Keep mine as a copy
          </button>
        </div>
      )}
      {toast && (
        <div className="lrtoast" role="status">
          {toast}
        </div>
      )}
      <Why>{why}</Why>
      {!ctx ? (
        who ? (
          <Home list={list} open={(id) => void open(id)} make={(b) => start(b, 0, !isDemo(b))} by={by} on={on} />
        ) : (
          !why && <Empty>Opening…</Empty>
        )
      ) : (
        <>
          <nav className="lrtabs" aria-label={PRODUCT}>
            {TABS.map(([t, l]) => (
              <button key={t} type="button" aria-current={tab === t ? "page" : undefined} className={tab === t ? "on" : ""} onClick={() => ctx.go(t)}>
                {l}
              </button>
            ))}
          </nav>
          {isDemo(ctx.book) && <p className="lrnote">This is a made-up company to look around in. It stays in this browser, and none of its messages are sent.</p>}
          {!ctx.book.classes.length && tab !== "setup" && (
            <div className="lrnote lrfirst">
              <p>
                <b>First, add a class of {ctx.book.company.tax === "partnership" ? "units" : "stock"}.</b> Shares, transfers and votes all need one.
              </p>
              <button type="button" className="primary" onClick={() => ctx.go("setup")}>
                Go to Setup
              </button>
            </div>
          )}
          <div className="lrbodywrap" key={`${tab}${visit}`}>
            {tab === "overview" && <Overview c={ctx} />}
            {tab === "cap" && <CapTab c={ctx} />}
            {tab === "holders" && <People c={ctx} />}
            {tab === "securities" && <Securities c={ctx} />}
            {tab === "transfers" && <Transfers c={ctx} />}
            {tab === "distributions" && <Distributions c={ctx} />}
            {tab === "votes" && <Votes c={ctx} />}
            {tab === "messages" && <Messages c={ctx} get={() => ref.current ?? ctx.book} />}
            {tab === "reports" && <Reports c={ctx} />}
            {tab === "modeling" && <Modeling c={ctx} />}
            {tab === "ledger" && <LedgerTab c={ctx} />}
            {tab === "setup" && (
              <Setup
                c={ctx}
                onDelete={() => {
                  const b = ctx.book;
                  void (async () => {
                    window.clearTimeout(timer.current);
                    if (running.current) await running.current;
                    try {
                      if (online(b) && session && ver.current > 0) await deleteBook(session, b.id);
                    } catch (e) {
                      if (!(e instanceof ApiError && e.status === 404)) return setToast("It could not be deleted. Try again.");
                    }
                    dirty.current = false;
                    forget(localStorage, who?.id ?? "", b.id);
                    close();
                  })();
                }}
              />
            )}
          </div>
        </>
      )}
      <p className="lrdim lrwhat">{PRODUCT} is software for a company keeping its own ownership record. It is not a registered transfer agent, broker or law firm.</p>
      <Disclaimer />
    </div>
  );
}

function Home({ list, open, make, by, on }: { list: Kept[]; open: (id: string) => void; make: (b: Ledgerbook) => void; by: string; on: string }) {
  const [name, setName] = useState("");
  const [tax, setTax] = useState<Company["tax"]>("corporation");
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [why, setWhy] = useState("");
  const named = name.trim();
  const blank = () => newBook(named, tax, new Date().toISOString());
  const read = async (f: File) => {
    setWhy("");
    if (f.size > 20 * 1024 * 1024) return setWhy("That file is over 20 MB. Save just the cap table sheet and try again.");
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const tables = isZip(bytes) ? (await readXlsx(bytes)).map((s) => s.rows.map((r) => [...r])) : [readCsv(new TextDecoder().decode(bytes))];
      const base = named ? blank() : newBook(f.name.replace(/\.[^.]+$/, ""), tax, new Date().toISOString());
      // The first sheet that reads as a list of positions is the one.
      const tries = tables.map((t) => planImport(base, t, by, on));
      setPlan(tries.find((t) => t.book) ?? tries.find((t) => t.rows.length) ?? tries[0] ?? null);
    } catch {
      setWhy("That file could not be read. Send an Excel workbook (.xlsx) or a CSV file.");
    }
  };
  return (
    <div className="lrhome">
      <section className="lrhero">
        <h1>Every share, every holder, on solid ground.</h1>
        <p>Your cap table, a transfer desk, distributions, votes and messages to every holder, kept on the sealed {LEDGER} ledger, which shows who owned what on any day.</p>
      </section>
      {list.length > 0 && (
        <section>
          <h2>Your companies</h2>
          <div className="lrcards">
            {list.map((k) => (
              <button key={k.id} type="button" className="lritem" onClick={() => open(k.id)}>
                <b>{k.name}</b>
                <span>Changed {k.updated.slice(0, 10)}</span>
              </button>
            ))}
          </div>
        </section>
      )}
      <section className="lrcard">
        <h2>Add a company</h2>
        <div className="lrgrid">
          <Text label="Legal name" wide value={name} set={setName} placeholder="Red Mesa Energy, Inc." />
          <Pick label="Taxed as" value={tax} set={setTax} options={[["corporation", "Corporation"], ["partnership", "Partnership (most LLCs and LPs)"]]} />
        </div>
        <div className="lracts">
          <button type="button" className="primary" disabled={!named} onClick={() => make(blank())}>
            Start empty
          </button>
          <label className="lrfile button">
            Bring in a spreadsheet
            <input
              type="file"
              accept=".xlsx,.csv,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f && mayExport()) void read(f);
              }}
            />
          </label>
          <button type="button" onClick={() => download("cap-table-template.csv", templateCsv(), "text/csv")}>
            Template
          </button>
          <button type="button" onClick={() => make(demoBook(on))}>
            Look around a demo
          </button>
        </div>
        <Why>{why}</Why>
        <p className="lrdim">A spreadsheet needs a holder and a quantity on each row. Class, certificate number, price, dates, vesting and contact details are read when they are there, under most of the headings other software exports.</p>
      </section>
      {plan && (
        <Dialog title={plan.book ? `Bring in ${N(plan.rows.length)} positions` : "This file needs a fix first"} onClose={() => setPlan(null)} wide>
          {plan.problems.length > 0 && (
            <>
              <p>Nothing has been brought in. Fix these in the file and pick it again:</p>
              <ul className="lrnotes">
                {plan.problems.slice(0, 30).map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              {plan.problems.length > 30 && <p>And {plan.problems.length - 30} more.</p>}
            </>
          )}
          {plan.book && (
            <>
              <p>
                {N(plan.newHolders.length)} holders and {plan.newClasses.length === 1 ? "one class" : `${plan.newClasses.length} classes`} ({plan.newClasses.join(", ")}). Check the first rows:
              </p>
              <div className="lrscroll">
                <table>
                  <thead>
                    <tr>
                      <th>Holder</th>
                      <th>Security</th>
                      <th>Number</th>
                      <th className="n">Quantity</th>
                      <th className="n">Price</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.rows.slice(0, 15).map((r) => (
                      <tr key={r.line}>
                        <td>{r.holder}</td>
                        <td>{r.security}</td>
                        <td>{r.no || "Next number"}</td>
                        <td className="n">{N(r.qty)}</td>
                        <td className="n">{r.price}</td>
                        <td>{r.date}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="lrdim">Preferred classes start with a one times preference and no conversion. Set their terms in Setup.</p>
              <footer>
                <button type="button" className="primary" onClick={() => make(plan.book!)}>
                  Bring them in
                </button>
              </footer>
            </>
          )}
        </Dialog>
      )}
    </div>
  );
}
