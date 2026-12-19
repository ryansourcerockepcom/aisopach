import { useCallback, useEffect, useMemo, useState } from "react";
import { withAudit } from "./audit.ts";
import type { ReportingMode } from "./engine/classification.ts";
import { LIVE, intake, me, proposeExtraction, proposeMapping } from "./live/api.ts";
import { Session } from "./live/auth.ts";
import { Account } from "./screens/Account.tsx";
import { Cases } from "./screens/Cases.tsx";
import { demoPriorBooking } from "./banks.ts";
import { BankScreen } from "./screens/Bank.tsx";
import { DashboardScreen } from "./screens/Dashboard.tsx";
import { DealScreen } from "./screens/Deal.tsx";
import { Import } from "./screens/Import.tsx";
import { setDisplay } from "./format.ts";
import type { CaseSet } from "./operators.ts";
import { GlossaryScreen } from "./screens/Glossary.tsx";
import { GroupsScreen } from "./screens/Groups.tsx";
import { ReportsScreen } from "./screens/Reports.tsx";
import { CanadaScreen } from "./screens/Canada.tsx";
import { RiskScreen } from "./screens/Risk.tsx";
import { ScenariosScreen } from "./screens/Scenarios.tsx";
import { checkBook } from "./checks.ts";
import { ChecksScreen } from "./screens/Checks.tsx";
import { HistoryScreen } from "./screens/History.tsx";
import { Palette, type PaletteItem } from "./screens/Palette.tsx";
import { backupJson } from "./reports.ts";
import { download } from "./screens/Reports.tsx";
import { newWell } from "./wells.ts";
import { DecksScreen } from "./screens/Decks.tsx";
import { SettingsScreen } from "./screens/Settings.tsx";
import { SignIn } from "./screens/SignIn.tsx";
import { TypeCurvesScreen } from "./screens/TypeCurves.tsx";
import { type Book, demoBook, emptyBook, evaluate, withDefaults } from "./workbench.ts";
import { syncOrg } from "./org.ts";
import { loadIndex, openProject, type ProjectIndex, readBook, renameProject, writeBook } from "./projects.ts";
import { ProjectsScreen } from "./screens/Projects.tsx";
import { ProjectsHome } from "./screens/ProjectsHome.tsx";
import { HelpPanel, type HelpView } from "./screens/HelpPanel.tsx";
import { FeedbackAdmin } from "./screens/FeedbackAdmin.tsx";

const thisMonth = () => new Date().toISOString().slice(0, 7);

/** The open project's book (a project not yet saved starts empty). */
function load(projectId: string): Book {
  try {
    const b = readBook(localStorage, projectId);
    if (b) return withDefaults(b);
  } catch {
    // a damaged store starts a fresh book
  }
  return withDefaults(emptyBook(thisMonth()));
}

type Tab =
  | "dashboard"
  | "import"
  | "cases"
  | "projects"
  | "groups"
  | "scenarios"
  | "risk"
  | "typecurves"
  | "reports"
  | "decks"
  | "checks"
  | "history"
  | "canada"
  | "deal"
  | "bank"
  | "glossary"
  | "settings"
  | "account"
  | "requests";

/** The sections, grouped by the job someone came to do; each with one line on what it is for. */
const NAV: { group: string; items: [Tab, string, string][] }[] = [
  {
    group: "Your book",
    items: [
      ["dashboard", "Home", "What your reserves are worth, and the next step of the job in hand"],
      ["import", "Add data", "Drop in production, reports or exports from other software"],
      ["cases", "Wells", "Every well: its forecast, costs and interest"],
      ["projects", "Fields, leases and wells", "This project's fields, the leases in them and their wells; arrange them here"],
      ["checks", "Checks", "What to fix in the data before the numbers go out"],
    ],
  },
  {
    group: "Prices and new wells",
    items: [
      ["decks", "Prices and differentials", "Price decks, the NYMEX strip, and differentials and gas terms by area"],
      ["typecurves", "New wells", "Build a type curve from your wells and apply it to new locations"],
    ],
  },
  {
    group: "Understand it",
    items: [
      ["groups", "Where the value is", "Totals by county, operator, lease or any field, down to the well"],
      ["scenarios", "What if", "The book under different prices, costs and timing, side by side"],
      ["risk", "Risk", "What moves the value most, and the range of outcomes"],
    ],
  },
  {
    group: "Report and deliver",
    items: [
      ["reports", "Reports", "Print, export to Excel, ARIES or PHDWin, or build your own"],
      ["deal", "Value a deal", "What to pay for wells, minerals or royalties"],
      ["bank", "Banks and bookings", "Borrowing base, bookings, what changed since last year, the lookback"],
      ["canada", "Canada (NI 51-101)", "Crown royalties, Canadian tax and the Form 51-101F1 tables"],
    ],
  },
];
const FOOT_NAV: [Tab, string, string][] = [
  ["history", "History", "Every change to the book: who, what, from and to, and when"],
  ["glossary", "Words explained", "Plain meanings of every industry term used here"],
  ["settings", "Project settings", "This project's standard, jurisdiction, effective date, prices, units and currency"],
  ...(LIVE ? ([["account", "Account", "Your licence and AI credits"]] as [Tab, string, string][]) : []),
];
/** Shown to admins only. */
const ADMIN_NAV: [Tab, string, string][] = [["requests", "Requests (admin)", "Ideas, changes, problems and questions users sent from Help"]];
const LABEL = Object.fromEntries(
  [...NAV.flatMap((g) => g.items), ...FOOT_NAV, ...ADMIN_NAV].map(([k, l]) => [k, l]),
) as Record<Tab, string>;

/** Help, from anywhere: the Help button or F1 opens it on the screen in hand. */
function useHelp() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<HelpView>("help");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F1") {
        e.preventDefault();
        setView("help");
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const show = (v: HelpView = "help") => {
    setView(v);
    setOpen(true);
  };
  return { open, view, setView, show, close: useCallback(() => setOpen(false), []) };
}

function HelpButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="helpbtn" onClick={onClick} title="How to use this screen, and send us a request or idea (F1)">
      <span aria-hidden="true">?</span> Help
    </button>
  );
}

const LARGE = "aisopach-forecast/large-text";
const LOOK = "aisopach-forecast/look";
const WHO = "aisopach-forecast/who";

/** With an API (VITE_API_BASE) the app asks for sign-in first; without one it runs on its own, as the demo does. */
export function App() {
  const [session] = useState(() => (LIVE ? new Session() : null));
  const [state, setState] = useState<"checking" | "out" | "in">(LIVE ? "checking" : "in");
  useEffect(() => {
    if (session) void session.restore().then((ok) => setState(ok ? "in" : "out"));
  }, [session]);
  if (session && state === "checking") return <div className="signin muted">Loading…</div>;
  if (session && state === "out") return <SignIn session={session} onSignedIn={() => setState("in")} />;
  return <Projects session={session} onSignOut={() => void session?.signOut().then(() => setState("out"))} />;
}

/** Each project is its own book; switching project opens the workbench afresh on that book. */
function Projects({ session, onSignOut }: { session: Session | null; onSignOut: () => void }) {
  const [projects, setProjects] = useState<ProjectIndex>(() => loadIndex(localStorage));
  // The app opens on the list of projects (back from a payment, it goes straight to the account page).
  const [home, setHome] = useState(() => !new URLSearchParams(location.search).has("checkout"));
  // Going into a project from the list lands on its fields and wells.
  const [entered, setEntered] = useState(false);
  const help = useHelp();
  if (home)
    return (
      <div className="shell">
        <HelpPanel
          open={help.open}
          view={help.view}
          setView={help.setView}
          onClose={help.close}
          session={session}
          screen="projects-home"
          screenLabel="All projects"
        />
        <header className="top">
          <div className="brand">
            <img src="/mark.svg" alt="" width={28} height={28} />
            <span className="word">
              <b>AI</b>sopach
            </span>
            <span className="product">Forecast</span>
          </div>
          <span className="where">All projects</span>
          <div className="topright">
            <HelpButton onClick={() => help.show()} />
          </div>
        </header>
        <div className="main">
          <main className="page" id="content" tabIndex={-1}>
            <ProjectsHome
              projects={projects}
              setProjects={setProjects}
              onOpen={() => {
                setEntered(true);
                setHome(false);
                window.scrollTo(0, 0);
              }}
            />
          </main>
        </div>
      </div>
    );
  return (
    <Workbench
      key={projects.active}
      startTab={entered ? "projects" : undefined}
      onHome={() => {
        setProjects(loadIndex(localStorage));
        setHome(true);
      }}
      session={session}
      onSignOut={onSignOut}
      projects={projects}
      setProjects={setProjects}
    />
  );
}

function Workbench({
  startTab,
  onHome,
  session,
  onSignOut,
  projects,
  setProjects,
}: {
  startTab?: Tab;
  onHome: () => void;
  session: Session | null;
  onSignOut: () => void;
  projects: ProjectIndex;
  setProjects: (ix: ProjectIndex) => void;
}) {
  const projectId = projects.active;
  const projectName = projects.list.find((p) => p.id === projectId)?.name ?? "Project";
  const [book, setRaw] = useState<Book>(() => load(projectId));
  // Who is making changes, for the change history; set on the History screen, kept in this browser.
  const [who, setWho] = useState(() => localStorage.getItem(WHO) || "You");
  useEffect(() => {
    localStorage.setItem(WHO, who);
  }, [who]);
  // Every change to the book goes through here, so the change history records it.
  const setBook = useCallback(
    // Wells stay linked to their fields and leases by name (org.ts), whatever screen made the change.
    (f: Book | ((b: Book) => Book)) => setRaw((b) => withAudit(b, syncOrg(typeof f === "function" ? f(b) : f), who)),
    [who],
  );
  const [tab, setTab] = useState<Tab>(() =>
    new URLSearchParams(location.search).has("checkout") ? "account" : book.cases.length ? (startTab ?? "dashboard") : "import",
  );
  const [open, setOpen] = useState<string | null>(null);
  const [large, setLarge] = useState(() => localStorage.getItem(LARGE) === "1");
  useEffect(() => {
    localStorage.setItem(LARGE, large ? "1" : "0");
  }, [large]);
  // Classic (light, dense, desktop) is the default; dark is kept for those who prefer it.
  const [look, setLook] = useState<"classic" | "dark">(() => (localStorage.getItem(LOOK) === "dark" ? "dark" : "classic"));
  useEffect(() => {
    localStorage.setItem(LOOK, look);
    document.documentElement.dataset.look = look;
  }, [look]);
  const [chosenSet, setCaseSet] = useState<CaseSet>("1P");
  // Under the SEC only reserves exist, so a resource class picked under PRMS falls back to proved.
  const caseSet: CaseSet =
    book.settings.mode === "sec" && !["1P", "2P", "3P"].includes(chosenSet) ? "1P" : chosenSet;
  // The demo book keeps the evaluator's units and currency.
  const loadDemo = () =>
    setBook((b) => {
      const d = demoBook(thisMonth());
      // The demo comes with last year's booking, so the rollforward and lookback have something to compare.
      return { ...d, settings: { ...d.settings, display: b.settings.display }, bookings: [demoPriorBooking(d)] };
    });
  // Every number on screen is formatted in the book's units and currency; set before the screens draw.
  setDisplay(book.settings.display);
  useEffect(() => {
    writeBook(localStorage, projectId, book);
  }, [book, projectId]);
  const ev = useMemo(() => evaluate(book), [book]);
  const issues = useMemo(() => checkBook(book, ev.runs), [book, ev]);
  const toFix = issues.filter((i) => i.severity !== "info").length;
  // NI 51-101 reports COGEH categories, which follow PRMS; the engine runs in PRMS mode with reserves only reported.
  const setStandard = (m: ReportingMode | "ni51") =>
    setBook((b) => ({ ...b, settings: { ...b.settings, mode: m === "sec" ? "sec" : "prms", ni51: m === "ni51" } }));
  const openCase = (id: string) => {
    setOpen(id);
    setTab("cases");
  };

  // A sub-view (Banks: borrowing base, rollforward or lookback) that a workflow step or search opens.
  const [sub, setSub] = useState<string | undefined>(undefined);
  const go = (k: Tab, view?: string) => {
    setTab(k);
    setSub(view);
    if (k !== "cases") setOpen(null);
    window.scrollTo(0, 0);
  };
  const help = useHelp();
  // Admins see the requests users send; the server checks again on every call.
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    if (session) void me(session).then((m) => setIsAdmin(!!m.isAdmin)).catch(() => setIsAdmin(false));
  }, [session]);
  const footNav = isAdmin ? [...FOOT_NAV, ...ADMIN_NAV] : FOOT_NAV;
  // Find anything: every screen, every well and the common actions, from one box (Ctrl+K, ⌘K or "/").
  const [finding, setFinding] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if ((e.key === "k" || e.key === "K") && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setFinding((f) => !f);
      } else if (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setFinding(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const findItems = useMemo((): PaletteItem[] => {
    const screens = [...NAV.flatMap((g) => g.items.map((i) => [g.group, ...i] as const)), ...FOOT_NAV.map((i) => ["More", ...i] as const)].map(
      ([group, k, label, hint]) => ({ id: `go:${k}`, group: "Go to", label, hint: `${group}: ${hint}`, run: () => go(k) }),
    );
    const views: PaletteItem[] = [
      { id: "go:roll", group: "Go to", label: "What changed since a booking (rollforward)", hint: "Banks and bookings", run: () => go("bank", "roll") },
      { id: "go:lookback", group: "Go to", label: "Lookback: last year's forecast against actuals", hint: "Banks and bookings", run: () => go("bank", "lookback") },
      { id: "go:base", group: "Go to", label: "Borrowing base", hint: "Banks and bookings", run: () => go("bank", "base") },
    ];
    const wells: PaletteItem[] = book.cases.map((c) => ({
      id: `well:${c.id}`,
      group: "Well",
      label: c.name,
      hint: [c.category, c.api, c.field, c.lease, c.operator, c.formation].filter(Boolean).join(" · "),
      run: () => openCase(c.id),
    }));
    // Projects, fields and leases: open a project, or go to a field or lease and its wells.
    const org: PaletteItem[] = [
      ...projects.list
        .filter((p) => p.id !== projectId)
        .map((p) => ({ id: `project:${p.id}`, group: "Project", label: `Open project ${p.name}`, hint: `${p.wells} wells`, run: () => setProjects(openProject(localStorage, p.id)) })),
      ...(book.fields ?? []).map((f) => ({
        id: `field:${f.id}`,
        group: "Field",
        label: f.name,
        hint: `${book.cases.filter((c) => c.fieldId === f.id).length} wells · ${projectName}`,
        run: () => go("projects", `field:${f.id}`),
      })),
      ...(book.leases ?? []).map((l) => ({
        id: `lease:${l.id}`,
        group: "Lease",
        label: l.name,
        hint: [`${book.cases.filter((c) => c.leaseId === l.id).length} wells`, (book.fields ?? []).find((f) => f.id === l.fieldId)?.name].filter(Boolean).join(" · "),
        run: () => go("projects", `lease:${l.id}`),
      })),
    ];
    const standard = (["sec", "prms", "ni51"] as const).map((m) => ({
      id: `std:${m}`,
      group: "Do",
      label: `Report under ${m === "sec" ? "the SEC" : m === "prms" ? "SPE-PRMS" : "NI 51-101"}`,
      hint: "Reporting standard",
      run: () => setStandard(m),
    }));
    const actions: PaletteItem[] = [
      { id: "do:help", group: "Do", label: "Help on this screen", hint: "How to use it (F1)", run: () => help.show("help") },
      { id: "do:request", group: "Do", label: "Send a request or idea", hint: "Ask for a feature, a change, report a problem or ask a question", run: () => help.show("send") },
      { id: "do:myrequests", group: "Do", label: "My requests", hint: "Where each request stands, and our reply", run: () => help.show("mine") },
      { id: "do:project", group: "Do", label: "New project", hint: "All projects", run: onHome },
      { id: "go:home", group: "Go to", label: "All projects", hint: "Every project, to open or start one", run: onHome },
      { id: "do:field", group: "Do", label: "Add a field or lease", hint: "Fields, leases and wells", run: () => go("projects") },
      {
        id: "do:addwell",
        group: "Do",
        label: "Add a well by hand",
        hint: "A new location, opened to edit",
        run: () => {
          const w = newWell(book, `NEW WELL ${book.cases.length + 1}`);
          setBook((b) => ({ ...b, cases: [...b.cases, w] }));
          openCase(w.id);
        },
      },
      { id: "do:booking", group: "Do", label: "Save and lock a booking", hint: "Banks and bookings", run: () => go("bank", "roll") },
      { id: "do:package", group: "Do", label: "Download the full report package (Excel)", hint: "Reports", run: () => go("reports") },
      { id: "do:backup", group: "Do", label: "Download a backup of the book", hint: "Everything, to restore later", run: () => download(`aisopach-book-${book.settings.asOf}.json`, backupJson(book), "application/json") },
      { id: "do:deck", group: "Do", label: "Paste a futures strip as a price deck", hint: "Prices and differentials", run: () => go("decks") },
      { id: "do:nymex", group: "Do", label: "Pull today's NYMEX strip (WTI and Henry Hub)", hint: "Prices and differentials", run: () => go("decks") },
      { id: "do:area", group: "Do", label: "Set differentials for a basin or area", hint: "Prices and differentials", run: () => go("decks") },
      { id: "do:large", group: "Do", label: large ? "Normal text size" : "Larger text", hint: "Display", run: () => setLarge((x) => !x) },
      { id: "do:demo", group: "Do", label: "Load the demo book", hint: "Replaces the book; the change is in History", run: loadDemo },
      ...standard,
    ];
    const admin: PaletteItem[] = isAdmin ? ADMIN_NAV.map(([k, label, hint]) => ({ id: `go:${k}`, group: "Go to", label, hint, run: () => go(k) })) : [];
    return [...screens, ...views, ...actions, ...admin, ...org, ...wells];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, large, projects, isAdmin]);

  const navItem = ([k, label, hint]: [Tab, string, string]) => (
    <li key={k}>
      <button
        type="button"
        className={tab === k ? "on" : ""}
        aria-current={tab === k ? "page" : undefined}
        title={hint}
        onClick={() => go(k)}
      >
        <span>{label}</span>
        {k === "cases" && book.cases.length ? <span className="count">{book.cases.length}</span> : null}
        {k === "checks" && toFix ? <span className="count warn">{toFix}</span> : null}
        <small>{hint}</small>
      </button>
    </li>
  );

  return (
    <div className={`shell${large ? " large" : ""}`}>
      <Palette open={finding} onClose={() => setFinding(false)} items={findItems} />
      <HelpPanel
        open={help.open}
        view={help.view}
        setView={help.setView}
        onClose={help.close}
        session={session}
        screen={tab}
        screenLabel={LABEL[tab]}
        onGo={(k) => go(k as Tab)}
      />
      <a className="skip" href="#content">
        Skip to the page
      </a>
      <header className="top">
        <button type="button" className="brand" title="All projects" onClick={onHome} style={{ background: "none", border: 0, cursor: "pointer", padding: 0 }}>
          <img src="/mark.svg" alt="" width={28} height={28} />
          <span className="word">
            <b>AI</b>sopach
          </span>
          <span className="product">Forecast</span>
        </button>
        <button type="button" className="link" onClick={onHome} title="See every project">
          All projects
        </button>
        <label className="projectpick" title="The project open now. Each project has its own fields, leases, wells, prices and reports.">
          <span className="sr">Project</span>
          <select
            value={projectId}
            onChange={(e) => (e.target.value === "+" ? onHome() : setProjects(openProject(localStorage, e.target.value)))}
          >
            {projects.list.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            <option value="+">New project…</option>
          </select>
        </label>
        <span className="where" aria-hidden="true">
          {LABEL[tab]}
        </span>
        <button type="button" className="findbtn" onClick={() => setFinding(true)} title="Find a well, a screen or an action (Ctrl+K)">
          <span aria-hidden="true">⌕</span>
          <span className="findtext">Find a well, screen or action</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="topright">
          <span className="modelabel" title="Which rules this project's reserves are reported under (each project has its own)">
            Reporting standard
          </span>
          <fieldset className="mode" aria-label="Reporting standard">
            {(["sec", "prms", "ni51"] as const).map((m) => {
              const on = (book.settings.ni51 ? "ni51" : book.settings.mode) === m;
              return (
                <label
                  key={m}
                  className={on ? "on" : ""}
                  title={
                    m === "sec"
                      ? "SEC: US public-company rules. Reserves only; resources are not reported."
                      : m === "prms"
                        ? "SPE-PRMS: the industry standard. Reserves, contingent and prospective resources."
                        : "NI 51-101: Canadian securities rules. COGEH reserves categories, Form 51-101F1 tables."
                  }
                >
                  <input type="radio" name="mode" checked={on} onChange={() => setStandard(m)} />
                  {m === "sec" ? "SEC" : m === "prms" ? "SPE-PRMS" : "NI 51-101"}
                </label>
              );
            })}
          </fieldset>
          <HelpButton onClick={() => help.show()} />
          <button
            type="button"
            className="lookbtn"
            title={look === "classic" ? "Switch to the dark look" : "Switch to the classic light look"}
            onClick={() => setLook((x) => (x === "classic" ? "dark" : "classic"))}
          >
            {look === "classic" ? "Dark" : "Classic"}
          </button>
          <button
            type="button"
            className={`textsize${large ? " on" : ""}`}
            aria-pressed={large}
            title="Larger text"
            onClick={() => setLarge((x) => !x)}
          >
            A<span aria-hidden="true">+</span>
            <span className="sr">Larger text</span>
          </button>
        </div>
      </header>

      <div className="body">
        <nav className="side" aria-label="Sections">
          {NAV.map((g) => (
            <div key={g.group} className="navgroup">
              <p className="navhead">{g.group}</p>
              <ul>{g.items.map(navItem)}</ul>
            </div>
          ))}
          <div className="navgroup foot-nav">
            <ul>{footNav.map(navItem)}</ul>
          </div>
        </nav>
        <div className="main">
      <main className="page" id="content" tabIndex={-1}>
        {tab === "dashboard" && (
          <DashboardScreen
            book={book}
            dashboard={ev.dashboard}
            onOpen={openCase}
            onDemo={loadDemo}
            onImport={() => go("import")}
            onGo={(k) => go(k as Tab)}
            setBook={setBook}
            issues={issues}
            onStep={(t) => go(t.tab as Tab, t.sub)}
          />
        )}
        {tab === "import" && (
          <Import
            book={book}
            setBook={setBook}
            onDemo={() => {
              loadDemo();
              setTab("dashboard");
            }}
            server={
              session
                ? {
                    upload: (f) => intake(session, f),
                    proposeMapping: (rows) => proposeMapping(session, rows),
                    proposeExtraction: (key) => proposeExtraction(session, key),
                  }
                : undefined
            }
          />
        )}
        {tab === "cases" && (
          <Cases book={book} setBook={setBook} runs={ev.runs} open={open} setOpen={setOpen} />
        )}
        {tab === "reports" && <ReportsScreen book={book} setBook={setBook} runs={ev.runs} onOpen={openCase} />}
        {tab === "projects" && (
          <ProjectsScreen
            key={sub ?? "projects"}
            book={book}
            setBook={setBook}
            runs={ev.runs}
            projects={projects}
            onOpen={openCase}
            onHome={onHome}
            focus={sub}
          />
        )}
        {tab === "groups" && <GroupsScreen book={book} runs={ev.runs} onOpen={openCase} />}
        {tab === "scenarios" && <ScenariosScreen book={book} set={caseSet} setSet={setCaseSet} />}
        {tab === "risk" && <RiskScreen book={book} set={caseSet} setSet={setCaseSet} />}
        {tab === "typecurves" && <TypeCurvesScreen book={book} setBook={setBook} runs={ev.runs} />}
        {tab === "deal" && <DealScreen book={book} runs={ev.runs} onOpen={openCase} />}
        {tab === "canada" && <CanadaScreen book={book} setBook={setBook} runs={ev.runs} onOpen={openCase} />}
        {tab === "bank" && (
          <BankScreen key={sub ?? "bank"} book={book} setBook={setBook} runs={ev.runs} onOpen={openCase} who={who} initialView={sub} />
        )}
        {tab === "glossary" && <GlossaryScreen />}
        {tab === "history" && <HistoryScreen book={book} who={who} setWho={setWho} onOpen={openCase} />}
        {tab === "checks" && <ChecksScreen book={book} setBook={setBook} issues={issues} onOpen={openCase} />}
        {tab === "decks" && <DecksScreen book={book} setBook={setBook} />}
        {tab === "settings" && (
          <SettingsScreen
            book={book}
            setBook={setBook}
            projectName={projectName}
            onRename={(n) => setProjects(renameProject(localStorage, projectId, n))}
            personal={{ who, setWho, large, setLarge, look, setLook }}
          />
        )}
        {tab === "account" && session && <Account session={session} onSignOut={onSignOut} />}
        {tab === "requests" && session && isAdmin && <FeedbackAdmin session={session} />}
      </main>
      <footer className="foot">
        <span className="cell">{book.cases.length} wells</span>
        <span className="cell">Effective {book.settings.asOf}</span>
        <span className="cell">{book.settings.ni51 ? "NI 51-101" : book.settings.mode === "sec" ? "SEC" : "SPE-PRMS"}</span>
        <span className="cell">
          {(book.settings.priceDecks ?? []).find((d) => d.id === book.settings.deckId)?.name ?? "Flat prices"}
        </span>
        {toFix ? <span className="cell warn">{toFix} to check</span> : null}
        <span className="cell grow">
          Evaluator's analysis, computed by the AIsopach engine. Not a reserves report until signed by a qualified
          reserves evaluator.
        </span>
      </footer>
        </div>
      </div>
    </div>
  );
}
