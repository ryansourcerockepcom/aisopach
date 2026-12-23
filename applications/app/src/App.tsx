import { fxAt, hurdleFails, hurdlesFor, pressed } from "./prefs.ts";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { withAudit } from "./audit.ts";
import type { ReportingMode } from "./engine/classification.ts";
import { LIVE, intake, me, proposeExtraction, proposeMapping } from "./live/api.ts";
import { Session } from "./live/auth.ts";
import { Cloud, remoteFor, whoAmI } from "./live/cloud.ts";
import { CloudChip } from "./screens/CloudChip.tsx";
import { Account } from "./screens/Account.tsx";
import { ApproveBot } from "./screens/Bots.tsx";
import { askedIn } from "./live/bots.ts";
import { Admin } from "./screens/Admin.tsx";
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
import { WellMapScreen } from "./screens/WellMap.tsx";
import { LicenceNotice, LockedScreen } from "./screens/LicenceNotice.tsx";
import { daysTo, forgetLicence, gateNow, onGate } from "./exportgate.ts";
import { ReportsScreen } from "./screens/Reports.tsx";
import { ExportScreen } from "./screens/Export.tsx";
import { VersionsScreen } from "./screens/Versions.tsx";
import { ScenarioSetsScreen } from "./screens/ScenarioSets.tsx";
import { MassEditScreen } from "./screens/MassEdit.tsx";
import { TeamScreen } from "./screens/Team.tsx";
import { CapitalScreen } from "./screens/Capital.tsx";
import { ReviewScreen } from "./screens/Review.tsx";
import { SECTION_LABEL, SECTIONS, useLabel, versionFor } from "./qualifiers.ts";
import { isCommercial } from "./caselist.ts";
import { UNIT_SHORT, unitStatus } from "./units.ts";
import { usd as usdText } from "./format.ts";
import { CanadaScreen } from "./screens/Canada.tsx";
import { RiskScreen } from "./screens/Risk.tsx";
import { ScenariosScreen } from "./screens/Scenarios.tsx";
import { checkBook } from "./checks.ts";
import { ChecksScreen } from "./screens/Checks.tsx";
import { HistoryScreen } from "./screens/History.tsx";
import { Palette, type PaletteItem } from "./screens/Palette.tsx";
import { backupJson } from "./reports.ts";
import { download } from "./exportgate.ts";
import { newWell } from "./wells.ts";
import { DecksScreen } from "./screens/Decks.tsx";
import { SettingsScreen } from "./screens/Settings.tsx";
import { SignIn } from "./screens/SignIn.tsx";
import { TypeCurvesScreen } from "./screens/TypeCurves.tsx";
import { syncChildren } from "./prospects.ts";
import { bindProjectSetups } from "./graphs.ts";
import { activeScenario, scenarioBook, scenarioSummary } from "./scenarios.ts";
import { type Book, type CaseRun, demoBook, emptyBook, evaluate, withDefaults } from "./workbench.ts";
import { syncOrg } from "./org.ts";
import { projectLook } from "./projecticons.ts";
import { createProject, loadIndex, openProject, type ProjectIndex, readBook, renameProject, setProjectLook, writeBook } from "./projects.ts";
import { ProjectBadge } from "./screens/ProjectIcon.tsx";
import { AssetsScreen, type Target } from "./screens/Assets.tsx";
import { PortfolioScreen } from "./screens/Portfolio.tsx";
import { NewProjectScreen } from "./screens/NewProject.tsx";
import { moveWells } from "./org.ts";
import { PayZoneButton, PayZoneScreen } from "./screens/PayZone.tsx";
import { HolderSite, isHolderPath } from "./screens/corestake/HolderPage.tsx";
import { CorestakeScreen } from "./screens/corestake/Corestake.tsx";
import { CorestakeButton } from "./screens/corestake/Mark.tsx";
import { saveSummary, summarize } from "./portfolio.ts";
import { everywhere } from "./everywhere.ts";
import { PROVED } from "./engine/engine.ts";
import { DEFAULT_DISPLAY } from "./format.ts";
import { HelpPanel, type HelpView } from "./screens/HelpPanel.tsx";
import { FeedbackAdmin } from "./screens/FeedbackAdmin.tsx";
import { PrintDisclaimer } from "./screens/Disclaimer.tsx";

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
  | "assets"
  | "map"
  | "groups"
  | "scenarios"
  | "risk"
  | "typecurves"
  | "reports"
  | "export"
  | "versions"
  | "scensets"
  | "review"
  | "capital"
  | "table"
  | "team"
  | "decks"
  | "checks"
  | "history"
  | "canada"
  | "deal"
  | "bank"
  | "glossary"
  | "settings"
  | "account"
  | "requests"
  | "admin";

/**
 * The sections in the order the work goes: the project and its assets, then forecasting, then understanding the
 * value, then delivering it. Each with one line on what it is for. Canada shows only in Canadian projects.
 */
const NAV: { group: string; items: [Tab, string, string][] }[] = [
  {
    group: "Project",
    items: [
      ["dashboard", "Home", "What the project is worth, its fields, and the next step of the job in hand"],
      ["assets", "Fields and wells", "The project's fields, leases and wells as a tree, each with its own dashboard; drag wells to move them"],
      ["map", "Map", "Every well with coordinates on a map, with its lateral; export to Google Earth or GIS"],
      ["import", "Add data", "Drop in production, reports or exports from other software"],
      ["table", "Edit as a table", "Every well's inputs in one grid: type, paste from Excel, change a column, or set them by lookup tables"],
      ["checks", "Checks", "What to fix in the data before the numbers go out"],
    ],
  },
  {
    group: "Forecast",
    items: [
      ["decks", "Prices", "Price decks, the NYMEX strip, and differentials and gas terms by area"],
      ["typecurves", "Type curves", "Build a type curve from your wells and apply it to new locations"],
      ["review", "Review forecasts", "Walk through the wells one at a time: mark each forecast right, refit it, or flag it"],
      ["versions", "Versions", "Keep more than one set of inputs on a well (qualifiers) and choose which the project runs"],
      ["scensets", "Scenarios", "Named sets of dates, discounting, prices, versions and cases; run several side by side"],
    ],
  },
  {
    group: "Analyse",
    items: [
      ["groups", "Where the value is", "Totals by county, operator, lease or any field, down to the well"],
      ["scenarios", "What if", "The book under different prices, costs and timing, side by side"],
      ["risk", "Risk", "What moves the value most, and the range of outcomes"],
      ["capital", "Capital plan", "Drilling schedule, and which workovers, recompletions and new wells the capital pays for"],
    ],
  },
  {
    group: "Deliver",
    items: [
      ["reports", "Reports", "Print, export to Excel, ARIES or a case table, or build your own"],
      ["export", "Export", "Pick the wells, years, totals, columns and layout, then get PDF, Excel, CSV or a ZIP"],
      ["deal", "Value a deal", "What to pay for wells, minerals or royalties"],
      ["bank", "Banks and bookings", "Borrowing base, bookings, what changed since last year, the lookback"],
      ["canada", "Canada (NI 51-101)", "Crown royalties, Canadian tax and the Form 51-101F1 tables"],
    ],
  },
];
const FOOT_NAV: [Tab, string, string][] = [
  ["settings", "Project settings", "This project's standard, jurisdiction, effective date, prices, units and currency"],
  ...(LIVE ? ([["team", "Team", "Share this project with your team, save versions, invite people"]] as [Tab, string, string][]) : []),
  ["history", "History", "Every change to the book: who, what, from and to, and when"],
];
/** Under the view menu at the top right, and in Find anything. */
const MENU_NAV: [Tab, string, string][] = [
  ["glossary", "Words explained", "Plain meanings of every industry term used here"],
  ...(LIVE ? ([["account", "Account", "Your licence and AI credits"]] as [Tab, string, string][]) : []),
];
/** Shown to admins only; the server checks again on every admin call. */
const ADMIN_NAV: [Tab, string, string][] = [
  ["admin", "Admin", "Prices, promo codes for free months, and subscribers"],
  ["requests", "Requests (admin)", "Ideas, changes, problems and questions users sent from Help"],
];
// Opened from a well or from "Edit them together", not from the menu: the tree holds the list of wells.
const HIDDEN: [Tab, string, string][] = [["cases", "Wells", "Every well: its forecast, costs and interest"]];
const LABEL = Object.fromEntries([...NAV.flatMap((g) => g.items), ...FOOT_NAV, ...MENU_NAV, ...HIDDEN, ...ADMIN_NAV].map(([k, l]) => [k, l])) as Record<
  Tab,
  string
>;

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

/** The person's account (licence, AI credit, passkeys, sign out), on every screen once signed in. */
function AccountButton({ onClick, current }: { onClick: () => void; current?: boolean }) {
  const { trialEnds } = useSyncExternalStore(onGate, gateNow);
  const left = trialEnds ? daysTo(trialEnds) : 0;
  return (
    <button
      type="button"
      className="helpbtn"
      aria-current={current ? "page" : undefined}
      onClick={onClick}
      title="Your licence, AI credit, passkeys and sign out"
    >
      Account
      {trialEnds && <span className="trialdays">Trial: {left ? `${left} day${left === 1 ? "" : "s"} left` : "last day"}</span>}
    </button>
  );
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
// The look picked since the workstation look arrived. Before it, everyone was stored as "classic" by default, so
// only a stored "dark" (a real choice) carries over from the old key.
const LOOK_CHOSEN = "aisopach-forecast/look-chosen";
export type Look = "workstation" | "classic" | "ocean" | "dark";
const LOOKS: [Look, string][] = [
  ["workstation", "Workstation look"],
  ["classic", "Classic look"],
  ["ocean", "Ocean look"],
  ["dark", "Dark look"],
];
function readLook(): Look {
  const v = localStorage.getItem(LOOK_CHOSEN);
  if (v === "workstation" || v === "classic" || v === "ocean" || v === "dark") return v;
  return localStorage.getItem(LOOK) === "dark" ? "dark" : "workstation";
}
/** The workstation look is the classic one with a charcoal ribbon and its own panes on top (data-skin). */
function applyLook(look: Look) {
  document.documentElement.dataset.look = look === "dark" ? "dark" : "classic";
  if (look === "workstation" || look === "ocean") document.documentElement.dataset.skin = look;
  else delete document.documentElement.dataset.skin;
}
// Before any project opens (the portfolio and the project builder wear the same look).
applyLook(readLook());
const WHO = "aisopach-forecast/who";

/** With an API (VITE_API_BASE) the app asks for sign-in first; without one it runs on its own, as the demo does. */
export function App() {
  // A company's holder opened the link in their email. They have no account, so this comes before sign-in.
  return isHolderPath(location) ? <HolderSite /> : <SignedIn />;
}
function SignedIn() {
  const [session] = useState(() => (LIVE ? new Session() : null));
  const [state, setState] = useState<"checking" | "out" | "loading" | "in">(LIVE ? "checking" : "in");
  // Signed in, the person's projects are kept on the server: they come down before the app opens, and every change
  // goes up a moment after it is made (live/cloud.ts).
  const [cloud, setCloud] = useState<Cloud | null>(null);
  // A bot sent the person here to approve it: that comes first, once they are signed in.
  const [toAccount, setToAccount] = useState(0);
  const [ask, setAsk] = useState(() => (LIVE ? askedIn(location.search) : null));
  useEffect(() => {
    if (session) void session.restore().then((ok) => setState(ok ? "loading" : "out"));
  }, [session]);
  useEffect(() => {
    if (!session || state !== "loading" || ask) return;
    const c = new Cloud(localStorage, remoteFor(session));
    let done = false;
    const open = () => {
      if (done) return;
      done = true;
      setCloud(c);
      setState("in");
    };
    // A slow or unreachable server does not keep anyone out: the app opens on this browser's copy and keeps trying.
    const t = setTimeout(open, 20_000);
    // The licence is asked for alongside, so a locked account never shows its projects first.
    void Promise.allSettled([me(session), whoAmI(session).then((user) => c.start(user))])
      .finally(() => {
        clearTimeout(t);
        open();
      });
    return () => clearTimeout(t);
  }, [session, state, ask]);
  const locked = useSyncExternalStore(onGate, gateNow).state === "locked";
  useEffect(() => {
    if (state === "out") forgetLicence();
  }, [state]);
  const signOut = () => {
    cloud?.close();
    setCloud(null);
    setToAccount(0);
    void session?.signOut().then(() => setState("out"));
  };
  // Locked: syncing stops with it. Once they buy, the projects come down again as at sign-in.
  const wasLocked = useRef(false);
  useEffect(() => {
    if (locked) cloud?.close();
    else if (wasLocked.current && state === "in") {
      setCloud(null);
      setState("loading");
    }
    wasLocked.current = locked;
  }, [locked, cloud, state]);
  if (session && state === "checking") return <div className="signin muted">Loading…</div>;
  if (session && ask && state !== "out")
    return (
      <ApproveBot
        session={session}
        request={ask}
        onClose={() => {
          const u = new URL(location.href);
          u.searchParams.delete("oauthRequest");
          history.replaceState(history.state, "", u);
          setAsk(null);
        }}
      />
    );
  if (session && state === "loading") return <div className="signin muted">Loading your projects…</div>;
  if (session && state === "out") return <SignIn session={session} onSignedIn={() => setState("loading")} />;
  return (
    <>
      {session && locked ? (
        <LockedScreen session={session} onSignOut={signOut} />
      ) : (
        <Projects session={session} cloud={cloud} toAccount={toAccount} onSignOut={signOut} />
      )}
      {session && <LicenceNotice session={session} onAccount={() => setToAccount((n) => n + 1)} />}
    </>
  );
}

/** Where a project opens: a screen (else the one it was last on), a field or lease in the tree, a well, or Add data into a field. */
type Entry = { tab?: Tab; sub?: string; open?: string; importInto?: Target | null };
const LAST_TAB = (id: string) => `aisopach-forecast/project/${id}/tab`;

/** Each project is its own book; switching project opens the workbench afresh on that book. */
function Projects({
  session,
  cloud,
  toAccount,
  onSignOut,
}: {
  session: Session | null;
  cloud: Cloud | null;
  /** Goes up each time the licence notice sends the person to their account page. */
  toAccount: number;
  onSignOut: () => void;
}) {
  const [projects, setProjects] = useState<ProjectIndex>(() => loadIndex(localStorage));
  // When the server's copy replaces a project here (saved from another computer), the list and an open project reload.
  const [rev, setRev] = useState(0);
  useEffect(() => {
    if (!cloud) return;
    cloud.onReplaced = (r) => {
      const ix = loadIndex(localStorage);
      setProjects((now) => {
        if (r.replaced.includes(now.active)) setRev((n) => n + 1);
        return { ...ix, active: ix.list.some((p) => p.id === now.active) ? now.active : ix.active };
      });
    };
    return () => {
      cloud.onReplaced = () => {};
    };
  }, [cloud]);
  // The app opens on the portfolio (back from a payment, it goes straight to the account page).
  // app.aisopach.com/payzone (or ?payzone) opens PayZone itself, and /corestake opens Corestake.
  const [page, setPage] = useState<"portfolio" | "new" | "project" | "payzone" | "corestake" | "account">(() =>
    new URLSearchParams(location.search).has("checkout")
      ? "account"
      : location.pathname.startsWith("/payzone") || new URLSearchParams(location.search).has("payzone")
        ? "payzone"
        : location.pathname.startsWith("/corestake")
          ? "corestake"
          : "portfolio",
  );
  useEffect(() => {
    if (!toAccount) return;
    setProjects(loadIndex(localStorage));
    setPage("account");
    window.scrollTo(0, 0);
  }, [toAccount]);
  // Someone whose plan is PayZone alone lives in PayZone (and their account page); everyone else has both.
  const [pzOnly, setPzOnly] = useState(false);
  useEffect(() => {
    if (!session) return;
    void me(session)
      .then((m) => setPzOnly(!!m.products && m.products.payzone && !m.products.reserves))
      .catch(() => {});
  }, [session]);
  useEffect(() => {
    if (pzOnly && page !== "payzone" && page !== "account") setPage("payzone");
  }, [pzOnly, page]);
  // PayZone and Corestake are their own places; Back returns to where they were opened from.
  const [pzFrom, setPzFrom] = useState<"portfolio" | "project">("portfolio");
  const toPayZone = (from: "portfolio" | "project") => {
    setPzFrom(from);
    setPage("payzone");
    window.scrollTo(0, 0);
  };
  const toCorestake = (from: "portfolio" | "project") => {
    setPzFrom(from);
    setPage("corestake");
    window.scrollTo(0, 0);
  };
  // Where a project opens: its fields and wells (on a field when one was picked), or Add data into a field.
  const [entry, setEntry] = useState<Entry>({});
  const who = localStorage.getItem(WHO) || "You";
  // Find anything works on the portfolio too: any project, field, lease or well, in one box (Ctrl+K or "/").
  const [finding, setFinding] = useState(false);
  const help = useHelp();
  useEffect(() => {
    if (page === "project") return;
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
  }, [page]);
  const findAll = useMemo(
    () =>
      page === "project"
        ? []
        : [
            { id: "do:new", group: "Do", label: "Build a new project", hint: "Name, settings, fields and wells on one page", run: () => setPage("new") },
            { id: "do:payzone", group: "Do", label: "Open PayZone", hint: "Drop a data room, get an AI bid evaluation", run: () => toPayZone("portfolio") },
            { id: "do:corestake", group: "Do", label: "Open Corestake", hint: "Cap table, transfers, distributions, votes and messages to holders", run: () => toCorestake("portfolio") },
            ...everywhere(localStorage, projects, null, (id, to) => {
              setProjects(openProject(localStorage, id));
              setEntry(to as Entry);
              setPage("project");
            }),
          ],
    [page, projects],
  );
  if (page === "payzone") {
    setDisplay(DEFAULT_DISPLAY);
    return (
      <div className="shell pzshell">
        <main className="page" id="content" tabIndex={-1}>
          <PayZoneScreen
            session={session}
            onBack={pzOnly ? undefined : () => setPage(pzFrom)}
            onAccount={
              session
                ? () => {
                    setPage("account");
                    window.scrollTo(0, 0);
                  }
                : undefined
            }
          />
          <PrintDisclaimer />
        </main>
      </div>
    );
  }
  if (page === "corestake") {
    setDisplay(DEFAULT_DISPLAY);
    return (
      <div className="shell lrshell">
        <main className="page" id="content" tabIndex={-1}>
          <CorestakeScreen
            session={session}
            onBack={() => setPage(pzFrom)}
            onAccount={
              session
                ? () => {
                    setPage("account");
                    window.scrollTo(0, 0);
                  }
                : undefined
            }
          />
          <PrintDisclaimer />
        </main>
      </div>
    );
  }
  if (page !== "project") {
    // The portfolio totals in US dollars and BOE, as the engine runs.
    setDisplay(DEFAULT_DISPLAY);
    return (
      <div className="shell">
        <Palette open={finding} onClose={() => setFinding(false)} items={findAll} />
        <HelpPanel
          open={help.open}
          view={help.view}
          setView={help.setView}
          onClose={help.close}
          session={session}
          screen={page === "new" ? "new-project" : "portfolio"}
          screenLabel={page === "new" ? "New project" : page === "account" ? "Account" : "Portfolio"}
        />
        <header className="top">
          <div className="brand">
            <img src="/mark.svg" alt="" width={28} height={28} />
            <span className="word">
              <b>AI</b>sopach
            </span>
            <span className="product">Forecast</span>
          </div>
          <nav className="crumbs" aria-label="Where you are">
            {page === "new" || page === "account" ? (
              <>
                <button type="button" className="link" onClick={() => setPage("portfolio")}>
                  Portfolio
                </button>
                <span className="sep" aria-hidden="true">
                  ›
                </span>
                <b>{page === "new" ? "New project" : "Account"}</b>
              </>
            ) : (
              <b>Portfolio</b>
            )}
          </nav>
          <button type="button" className="findbtn" onClick={() => setFinding(true)} title="Find a project, field, lease or well (Ctrl+K)">
            <span aria-hidden="true">⌕</span>
            <span className="findtext">Find a project, field or well</span>
            <kbd>Ctrl K</kbd>
          </button>
          <div className="topright">
            <PayZoneButton onClick={() => toPayZone("portfolio")} />
            <CorestakeButton onClick={() => toCorestake("portfolio")} />
            {cloud && <CloudChip cloud={cloud} />}
            <HelpButton onClick={() => help.show()} />
            {session && (
              <AccountButton
                current={page === "account"}
                onClick={() => {
                  setPage("account");
                  window.scrollTo(0, 0);
                }}
              />
            )}
          </div>
        </header>
        <div className="main">
          <main className="page" id="content" tabIndex={-1}>
            {page === "account" && session ? (
              <Account
                session={session}
                onSignOut={onSignOut}
                // The admin panel lives inside a project's screens: it opens on the project last in hand.
                onAdmin={() => {
                  setEntry({ tab: "admin" });
                  setPage("project");
                  window.scrollTo(0, 0);
                }}
              />
            ) : page === "portfolio" || page === "account" ? (
              <PortfolioScreen
                projects={projects}
                setProjects={setProjects}
                who={who}
                onNew={() => {
                  setPage("new");
                  window.scrollTo(0, 0);
                }}
                onOpen={(id, focus) => {
                  setProjects(openProject(localStorage, id));
                  // A project opens where it was left (Home the first time); a field opens in the tree.
                  setEntry(focus ? { tab: "assets", sub: focus } : {});
                  setPage("project");
                  window.scrollTo(0, 0);
                }}
              />
            ) : (
              <NewProjectScreen
                projects={projects}
                onCancel={() => setPage("portfolio")}
                onCreated={(ix, importInto) => {
                  setProjects(ix);
                  setEntry(importInto === undefined ? { tab: "assets" } : { tab: "import", importInto });
                  setPage("project");
                  window.scrollTo(0, 0);
                }}
              />
            )}
            <PrintDisclaimer />
          </main>
        </div>
      </div>
    );
  }
  return (
    <Workbench
      key={`${projects.active}:${rev}`}
      cloud={cloud}
      entry={entry}
      onHome={() => {
        setProjects(loadIndex(localStorage));
        setEntry({});
        setPage("portfolio");
      }}
      onNew={() => setPage("new")}
      onPayZone={() => toPayZone("project")}
      onCorestake={() => toCorestake("project")}
      session={session}
      onSignOut={onSignOut}
      projects={projects}
      setProjects={(ix, to) => {
        setEntry(to ?? {});
        setProjects(ix);
      }}
    />
  );
}

function Workbench({
  entry,
  onHome,
  onNew,
  onPayZone,
  onCorestake,
  session,
  cloud,
  onSignOut,
  projects,
  setProjects,
}: {
  entry: Entry;
  onHome: () => void;
  onNew: () => void;
  onPayZone: () => void;
  onCorestake: () => void;
  session: Session | null;
  cloud: Cloud | null;
  onSignOut: () => void;
  projects: ProjectIndex;
  /** Opens another project, landing as `to` says. */
  setProjects: (ix: ProjectIndex, to?: Entry) => void;
}) {
  const projectId = projects.active;
  const projectName = projects.list.find((p) => p.id === projectId)?.name ?? "Project";
  const badge = projectLook(projects.list.find((p) => p.id === projectId) ?? { id: projectId });
  const [book, setRaw] = useState<Book>(() => load(projectId));
  // Who is making changes, for the change history; set on the History screen, kept in this browser.
  const [who, setWho] = useState(() => localStorage.getItem(WHO) || "You");
  useEffect(() => {
    localStorage.setItem(WHO, who);
  }, [who]);
  // Every change to the book goes through here, so the change history records it.
  const setBook = useCallback(
    // Wells stay linked to their fields and leases by name (org.ts), whatever screen made the change.
    (f: Book | ((b: Book) => Book)) => setRaw((b) => withAudit(b, syncChildren(syncOrg(typeof f === "function" ? f(b) : f)), who)),
    [who],
  );
  const [tab, setTab] = useState<Tab>(() => {
    // An empty project (no wells, no fields) opens on Add data, unless sent elsewhere.
    if (!book.cases.length && !book.fields?.length) return entry.tab && entry.tab !== "assets" ? entry.tab : "import";
    const last = localStorage.getItem(LAST_TAB(projectId)) as Tab | null;
    return entry.tab ?? (last && last in LABEL ? last : "dashboard");
  });
  // Each project reopens on the screen it was left on.
  useEffect(() => {
    if (tab !== "account" && tab !== "cases") localStorage.setItem(LAST_TAB(projectId), tab);
  }, [tab, projectId]);
  const [open, setOpen] = useState<string | null>(entry.open ?? null);
  // Switching project keeps the screen in hand, so the same view can be compared project to project.
  const switchTo = (id: string) => setProjects(openProject(localStorage, id), { tab: tab === "cases" || tab === "account" ? "assets" : tab });
  const [large, setLarge] = useState(() => localStorage.getItem(LARGE) === "1");
  useEffect(() => {
    localStorage.setItem(LARGE, large ? "1" : "0");
  }, [large]);
  // Workstation (charcoal ribbon, grey panes, four graphs to a well) is the default; classic and dark stay.
  const [look, setLook] = useState<Look>(readLook);
  useEffect(() => {
    localStorage.setItem(LOOK_CHOSEN, look);
    applyLook(look);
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
  // With exchange rates over time and "follow" on, the rate is the one in effect at the effective date.
  const fxNow = book.settings.fxFollow && book.settings.display.currency !== "USD" ? fxAt(book.settings.fxTable, book.settings.asOf) : null;
  setDisplay(fxNow ? { ...book.settings.display, perUsd: fxNow } : book.settings.display);
  useEffect(() => {
    writeBook(localStorage, projectId, book);
  }, [book, projectId]);
  // The scenario in use sets the dates, discounting, deck and versions the whole project runs on (scenarios.ts).
  const ev = useMemo(() => evaluate(scenarioBook(book, activeScenario(book), false)), [book]);
  const issues = useMemo(() => checkBook(book, ev.runs), [book, ev]);
  const toFix = issues.filter((i) => i.severity !== "info").length;
  // Each field's proved PV10, for Home.
  const fieldFigures = useMemo(() => {
    const m = new Map<string | null, { id: string | null; name: string; wells: number; pv1p: number }>();
    for (const c of book.cases) {
      const id = c.fieldId ?? null;
      const f = m.get(id) ?? { id, name: c.field || "", wells: 0, pv1p: 0 };
      f.wells++;
      if ((PROVED as string[]).includes(c.category)) f.pv1p += ev.runs.get(c.id)?.econ?.pv["10"] ?? 0;
      m.set(id, f);
    }
    return (book.fields?.length ? [...m.values()] : []).sort((a, b) => b.pv1p - a.pv1p);
  }, [book, ev]);
  // The portfolio's figures for this project, kept up to date while it is open.
  useEffect(() => {
    const t = setTimeout(() => saveSummary(localStorage, projectId, summarize(book, ev.runs, ev.dashboard, toFix)), 400);
    return () => clearTimeout(t);
  }, [book, ev, toFix, projectId]);
  // NI 51-101 reports COGEH categories, which follow PRMS; the engine runs in PRMS mode with reserves only reported.
  const setStandard = (m: ReportingMode | "ni51") =>
    setBook((b) => ({ ...b, settings: { ...b.settings, mode: m === "sec" ? "sec" : "prms", ni51: m === "ni51" } }));
  // A well opened from the tree keeps its field or lease: previous and next step through it, back returns to it.
  const [scope, setScope] = useState<{ ids: string[]; label: string; sub: string } | undefined>(undefined);
  const openCase = (id: string, from?: { ids: string[]; label: string; sub: string }) => {
    setOpen(id);
    setScope(from);
    setTab("cases");
  };

  // A sub-view (Banks: borrowing base, rollforward or lookback) that a workflow step or search opens.
  const [sub, setSub] = useState<string | undefined>(entry.sub);
  // Where wells from Add data go (a field or lease picked in the tree or the project builder); null: as named in the files.
  const [importInto, setImportInto] = useState<Target | null>(entry.importInto ?? null);
  // Wells ticked in the tree for "Edit them together", ticked again on the well list.
  const [together, setTogether] = useState<string[] | undefined>(undefined);
  const go = (k: Tab, view?: string) => {
    setTab(k);
    setSub(view);
    setTogether(undefined);
    setScope(undefined);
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
    const screens = [...NAV.flatMap((g) => g.items.map((i) => [g.group, ...i] as const)), ...[...FOOT_NAV, ...MENU_NAV].map((i) => ["More", ...i] as const)].map(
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
      // Other projects, their fields, leases and wells: any well in the portfolio is one search away.
      ...everywhere(localStorage, projects, projectId, (id, to) => setProjects(openProject(localStorage, id), to as Entry)),
      ...(book.fields ?? []).map((f) => ({
        id: `field:${f.id}`,
        group: "Field",
        label: f.name,
        hint: `${book.cases.filter((c) => c.fieldId === f.id).length} wells · ${projectName}`,
        run: () => go("assets", `field:${f.id}`),
      })),
      ...(book.leases ?? []).map((l) => ({
        id: `lease:${l.id}`,
        group: "Lease",
        label: l.name,
        hint: [`${book.cases.filter((c) => c.leaseId === l.id).length} wells`, (book.fields ?? []).find((f) => f.id === l.fieldId)?.name].filter(Boolean).join(" · "),
        run: () => go("assets", `lease:${l.id}`),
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
      { id: "do:project", group: "Do", label: "Build a new project", hint: "Name, settings, fields and wells on one page", run: onNew },
      { id: "do:payzone", group: "Do", label: "Open PayZone", hint: "Drop a data room, get an AI bid evaluation", run: onPayZone },
      { id: "do:corestake", group: "Do", label: "Open Corestake", hint: "Cap table, transfers, distributions, votes and messages to holders", run: onCorestake },
      { id: "go:home", group: "Go to", label: "Portfolio", hint: "Every project: what each is worth, settings side by side", run: onHome },
      { id: "do:field", group: "Do", label: "Add a field or lease", hint: "Fields and wells", run: () => go("assets") },
      { id: "go:wells", group: "Go to", label: "Well list", hint: "Every well in one table, to edit many at once", run: () => go("cases") },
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
      { id: "do:export", group: "Do", label: "Export reports: PDF, Excel, CSV or ZIP, your way", hint: "Export", run: () => go("export") },
      { id: "do:backup", group: "Do", label: "Download a backup of the book", hint: "Everything, to restore later", run: () => download(`aisopach-book-${book.settings.asOf}.json`, backupJson(book), "application/json") },
      { id: "do:deck", group: "Do", label: "Paste a futures strip as a price deck", hint: "Prices and differentials", run: () => go("decks") },
      { id: "do:nymex", group: "Do", label: "Pull today's NYMEX strip (WTI and Henry Hub)", hint: "Prices and differentials", run: () => go("decks") },
      { id: "do:area", group: "Do", label: "Set differentials for a basin or area", hint: "Prices and differentials", run: () => go("decks") },
      { id: "do:large", group: "Do", label: large ? "Normal text size" : "Larger text", hint: "Display", run: () => setLarge((x) => !x) },
      { id: "do:demo", group: "Do", label: "Fill this project with the demo wells", hint: "Replaces everything in this project; undo it from History", run: loadDemo },
      ...standard,
    ];
    const admin: PaletteItem[] = isAdmin
      ? [
          ...ADMIN_NAV.map(([k, label, hint]) => ({ id: `go:${k}`, group: "Go to", label, hint, run: () => go(k) })),
          { id: "do:promo", group: "Do", label: "Make a promo code (free months)", hint: "Admin", run: () => go("admin") },
        ]
      : [];
    return [...screens, ...views, ...actions, ...admin, ...org, ...wells];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, large, projects, isAdmin]);

  // Canada's screen shows in a Canadian project (NI 51-101, Canadian dollars or a Canadian jurisdiction), or while open.
  const canadian =
    !!book.settings.ni51 || book.settings.display.currency === "CAD" || /^(ca|canada)$/i.test(book.settings.jurisdiction?.country ?? "") || tab === "canada";
  const navItem = ([k, label, hint]: [Tab, string, string]) => (
    <li key={k}>
      <button
        type="button"
        className={tab === k || (k === "assets" && tab === "cases") ? "on" : ""}
        aria-current={tab === k ? "page" : undefined}
        title={hint}
        onClick={() => go(k)}
      >
        <span>{label}</span>
        {k === "assets" && book.cases.length ? <span className="count">{book.cases.length}</span> : null}
        {k === "checks" && toFix ? <span className="count warn">{toFix}</span> : null}
        <small>{hint}</small>
      </button>
    </li>
  );

  // Graph setups kept with the project show beside each person's own (graphs.ts).
  useEffect(() => {
    bindProjectSetups(book.settings.graphSetups, (list) => setBook((b: Book) => ({ ...b, settings: { ...b.settings, graphSetups: list.length ? list : null } })));
  }, [book.settings.graphSetups, setBook]);

  // Project shortcuts (Project settings > Keyboard shortcuts): new case, import, scenarios, reports, versions.
  const keyGo = useRef({ go, openCase, book, setBook });
  keyGo.current = { go, openCase, book, setBook };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (typing) return;
      const k = keyGo.current;
      const hit = (a: Parameters<typeof pressed>[1]) => pressed(e, a);
      if (hit("app.newCase")) {
        e.preventDefault();
        const w = newWell(k.book, `NEW WELL ${k.book.cases.length + 1}`);
        k.setBook((b: Book) => ({ ...b, cases: [...b.cases, w] }));
        k.openCase(w.id);
      } else if (hit("app.import")) {
        e.preventDefault();
        k.go("import");
      } else if (hit("app.scenarios")) {
        e.preventDefault();
        k.go("scensets");
      } else if (hit("app.reports")) {
        e.preventDefault();
        k.go("reports");
      } else if (hit("app.versions")) {
        e.preventDefault();
        k.go("versions");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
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
        <div className="brand">
          <img src="/mark.svg" alt="" width={28} height={28} />
          <span className="word">
            <b>AI</b>sopach
          </span>
          <span className="product">Forecast</span>
        </div>
        <nav className="crumbs" aria-label="Where you are">
          <button type="button" className="link" onClick={onHome} title="Every project: what each is worth, settings side by side">
            Portfolio
          </button>
          <span className="sep" aria-hidden="true">
            ›
          </span>
          <button type="button" className="badgehit" title="Change this project's icon and colour in Project settings" onClick={() => go("settings")}>
            <ProjectBadge look={badge} size={22} />
            <span className="sr">Project icon</span>
          </button>
          <label className="projectpick" title="The project open now. Each project has its own fields, leases, wells, prices and reports.">
            <span className="sr">Project</span>
            <select value={projectId} onChange={(e) => (e.target.value === "+" ? onNew() : switchTo(e.target.value))}>
              {projects.list.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value="+">Build a new project…</option>
            </select>
          </label>
          <span className="sep" aria-hidden="true">
            ›
          </span>
          <b className="where">{LABEL[tab]}</b>
        </nav>
        <button type="button" className="findbtn" onClick={() => setFinding(true)} title="Find a well, a screen or an action (Ctrl+K)">
          <span aria-hidden="true">⌕</span>
          <span className="findtext">Find a well, screen or action</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="topright">
          <PayZoneButton onClick={onPayZone} />
          <CorestakeButton onClick={onCorestake} />
          {cloud && <CloudChip cloud={cloud} />}
          <HelpButton onClick={() => help.show()} />
          {session && <AccountButton current={tab === "account"} onClick={() => go("account")} />}
          <button
            type="button"
            className="setchip"
            title="This project's reporting standard, currency and effective date. Change them in Project settings."
            onClick={() => go("settings")}
          >
            {book.settings.ni51 ? "NI 51-101" : book.settings.mode === "sec" ? "SEC" : "SPE-PRMS"} · {book.settings.display.currency} · {book.settings.asOf}
          </button>
          <details className="viewmenu">
            <summary title="Look, text size, words explained and your account">
              View <span aria-hidden="true">▾</span>
            </summary>
            <div className="viewlist" role="menu">
              {LOOKS.map(([k, label]) => (
                <button key={k} type="button" role="menuitemradio" aria-checked={look === k} onClick={() => setLook(k)}>
                  {look === k ? "✓ " : ""}
                  {label}
                </button>
              ))}
              <button type="button" role="menuitemcheckbox" aria-checked={large} onClick={() => setLarge((x) => !x)}>
                {large ? "Normal text size" : "Larger text"}
              </button>
              {MENU_NAV.map(([k, label, hint]) => (
                <button key={k} type="button" role="menuitem" title={hint} onClick={(e) => {
                  (e.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open");
                  go(k);
                }}>
                  {label}
                </button>
              ))}
            </div>
          </details>
        </div>
      </header>

      <div className="body">
        <nav className="side" aria-label="Sections">
          {NAV.map((g) => (
            <div key={g.group} className="navgroup">
              <p className="navhead">{g.group}</p>
              <ul>{g.items.filter(([k]) => k !== "canada" || canadian).map(navItem)}</ul>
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
            setBook={setBook}
            issues={issues}
            onStep={(t) => go((t.tab === "cases" ? "assets" : t.tab) as Tab, t.sub)}
            fields={fieldFigures}
            onField={(id) => go("assets", id ? `field:${id}` : "field:")}
            onFields={() => go("assets")}
          />
        )}
        {tab === "import" && (book.fields?.length || book.leases?.length) ? (
          <div className="intobar row">
            <label className="field inline">
              <span>Put the new wells in</span>
              <select
                value={importInto ? ("leaseId" in importInto ? `l:${importInto.leaseId}` : `f:${importInto.fieldId ?? ""}`) : ""}
                onChange={(e) => {
                  const v = e.target.value;
                  setImportInto(!v ? null : v.startsWith("l:") ? { leaseId: v.slice(2) } : { fieldId: v.slice(2) });
                }}
              >
                <option value="">The field and lease named in the files</option>
                {[...(book.fields ?? [])].sort((a, b) => a.name.localeCompare(b.name)).flatMap((f) => [
                  <option key={f.id} value={`f:${f.id}`}>
                    {f.name}
                  </option>,
                  ...(book.leases ?? [])
                    .filter((l) => l.fieldId === f.id)
                    .map((l) => (
                      <option key={l.id} value={`l:${l.id}`}>
                        {f.name} › {l.name}
                      </option>
                    )),
                ])}
                {(book.leases ?? [])
                  .filter((l) => !l.fieldId)
                  .map((l) => (
                    <option key={l.id} value={`l:${l.id}`}>
                      {l.name} (lease, no field)
                    </option>
                  ))}
              </select>
            </label>
            <span className="muted small">Wells already in the project keep their place; only new wells go here.</span>
          </div>
        ) : null}
        {tab === "import" && (
          <Import
            book={book}
            setBook={(next) =>
              setBook((b) => {
                if (!importInto) return next;
                // New wells from this import go to the field or lease picked above.
                const before = new Set(b.cases.map((c) => c.id));
                const added = next.cases.filter((c) => !before.has(c.id)).map((c) => c.id);
                return added.length ? moveWells(next, added, importInto) : next;
              })
            }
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
          <Cases key={together?.join(",") ?? "all"} book={book} setBook={setBook} runs={ev.runs} open={open} setOpen={setOpen} startPicked={together}
            scope={scope}
            onBack={
              scope
                ? () => {
                    go("assets", scope.sub || undefined);
                  }
                : undefined
            }
          />
        )}
        {tab === "reports" && <ReportsScreen book={book} setBook={setBook} runs={ev.runs} onOpen={openCase} />}
        {tab === "export" && <ExportScreen book={book} setBook={setBook} runs={ev.runs} onOpen={openCase} />}
        {tab === "versions" && <VersionsScreen book={book} setBook={setBook} />}
        {tab === "scensets" && <ScenarioSetsScreen book={book} setBook={setBook} onOpen={openCase} />}
        {tab === "map" && <WellMapScreen book={book} title={projectName} onOpen={openCase} onTable={() => go("table")} />}
        {tab === "table" && <MassEditScreen book={book} setBook={setBook} onOpen={openCase} />}
        {tab === "capital" && <CapitalScreen book={book} setBook={setBook} onOpen={openCase} />}
        {tab === "review" && <ReviewScreen book={book} setBook={setBook} runs={ev.runs} onOpen={openCase} />}
        {tab === "assets" && (
          <AssetsScreen
            key={sub ?? "assets"}
            book={book}
            setBook={setBook}
            runs={ev.runs}
            issues={issues}
            projects={projects}
            projectName={projectName}
            focus={sub}
            onOpenWell={openCase}
            onOpenProject={(id) => setProjects(openProject(localStorage, id), { tab: "assets" })}
            onJump={(id, to) => setProjects(openProject(localStorage, id), to as Entry)}
            onEditTogether={(ids) => {
              setOpen(null);
              setTab("cases");
              setTogether(ids);
              window.scrollTo(0, 0);
            }}
            onImportInto={(to) => {
              setImportInto(to);
              go("import");
            }}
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
        {tab === "team" && session && (
          <TeamScreen
            session={session}
            book={book}
            setBook={setBook}
            projectName={projectName}
            onOpenCopy={(b, name) => setProjects(createProject(localStorage, name, b))}
          />
        )}
        {tab === "history" && <HistoryScreen book={book} who={who} setWho={setWho} onOpen={openCase} />}
        {tab === "checks" && <ChecksScreen book={book} setBook={setBook} issues={issues} onOpen={openCase} />}
        {tab === "decks" && <DecksScreen book={book} setBook={setBook} />}
        {tab === "settings" && (
          <SettingsScreen
            book={book}
            setBook={setBook}
            projectName={projectName}
            onRename={(n) => setProjects(renameProject(localStorage, projectId, n))}
            look={badge}
            onLook={(l) => setProjects(setProjectLook(localStorage, projectId, l))}
            personal={{ who, setWho, large, setLarge, look, setLook }}
          />
        )}
        {tab === "account" && session && (
          <Account session={session} onSignOut={onSignOut} onAdmin={isAdmin ? () => go("admin") : undefined} />
        )}
        {tab === "admin" && session && isAdmin && <Admin session={session} />}
        {tab === "requests" && session && isAdmin && <FeedbackAdmin session={session} />}
        <PrintDisclaimer />
      </main>
      <footer className="foot">
        {tab === "cases" && open && caseFoot(book, open, ev.runs)}
        <button type="button" className="cell link" title={scenarioSummary(book, activeScenario(book))} onClick={() => go("scensets")}>
          Scenario: {activeScenario(book).name}
        </button>
        <span className="cell">{book.cases.length} wells</span>
        <span className="cell">Effective {book.settings.asOf}</span>
        <span className="cell">{book.settings.ni51 ? "NI 51-101" : book.settings.mode === "sec" ? "SEC" : "SPE-PRMS"}</span>
        <span className="cell">
          {(book.settings.priceDecks ?? []).find((d) => d.id === book.settings.deckId)?.name ?? "Flat prices"}
        </span>
        {Object.values(book.settings.qualifiers?.use ?? {}).some((l) => l?.length) ? (
          <button type="button" className="cell link" title={useLabel(book.settings.qualifiers)} onClick={() => go("versions")}>
            Versions in use
          </button>
        ) : null}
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

/** The status bar for the active case: name, type, discounted value, Commercial or not, economic limit, life,
 * and the version (qualifier) each section runs on. It recalculates as inputs change, before anything is saved. */
function caseFoot(book: Book, id: string, runs: Map<string, CaseRun>) {
  const c = book.cases.find((x) => x.id === id);
  if (!c) return null;
  const r = runs.get(id);
  const e = r?.econ;
  const kind = c.unit ? UNIT_SHORT[c.unit.type] : c.zone ? "Behind-pipe zone" : c.history.length ? "Producing" : "Undeveloped";
  const unres = c.unit ? unitStatus(book, c) : "compiled";
  const used = SECTIONS.map((s) => [s, versionFor(c, s, book.settings.qualifiers)] as const).filter(([, v]) => !!v);
  return (
    <>
      <span className="cell strong" title="Active case">{c.name}</span>
      <span className="cell">{kind}</span>
      {unres !== "compiled" && <span className="cell warn">Unresolved</span>}
      {c.unit?.type === "sumPlot" ? (
        <span className="cell" title="A sum plot adds its members up for the graph only; it is not counted in any total">Graph only, not in totals</span>
      ) : e ? (
        <>
          <span className="cell" title="Discounted at 10%">PV10 {usdText(e.pv["10"] ?? 0)}</span>
          <span className={`cell ${isCommercial(r) ? "ok" : "warn"}`}>{isCommercial(r) ? "Commercial" : "Non-economic"}</span>
          <span className="cell" title="Economic limit: the last month the case produces">ECL {e.lastMonth ?? "none"}</span>
          <span className="cell">Life {(e.lifeMonths / 12).toFixed(1)} yr</span>
          {hurdleFails(r, hurdlesFor(c, book.settings)).length > 0 && (
            <span className="cell warn" title="Project hurdles (Project settings)">Below hurdle: {hurdleFails(r, hurdlesFor(c, book.settings)).join(", ")}</span>
          )}
        </>
      ) : c.unit ? (
        <span className="cell">Members run as a group</span>
      ) : (
        <span className="cell warn">{r?.error ?? "Not run"}</span>
      )}
      {used.length ? <span className="cell" title="Versions this case runs on">{used.map(([s, v]) => `${SECTION_LABEL[s]}: ${v}`).join(" · ")}</span> : null}
    </>
  );
}
