import { useEffect, useMemo, useState } from "react";
import type { ReportingMode } from "./engine/classification.ts";
import { LIVE, intake, proposeExtraction, proposeMapping } from "./live/api.ts";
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
import { GroupsScreen } from "./screens/Groups.tsx";
import { RiskScreen } from "./screens/Risk.tsx";
import { ScenariosScreen } from "./screens/Scenarios.tsx";
import { SettingsScreen } from "./screens/Settings.tsx";
import { SignIn } from "./screens/SignIn.tsx";
import { TypeCurvesScreen } from "./screens/TypeCurves.tsx";
import { type Book, demoBook, emptyBook, evaluate, withDefaults } from "./workbench.ts";

const STORE = "aisopach-forecast/book/v1";
const thisMonth = () => new Date().toISOString().slice(0, 7);

function load(): Book {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) return withDefaults(JSON.parse(raw) as Book);
  } catch {
    // a damaged store starts a fresh book
  }
  return emptyBook(thisMonth());
}

type Tab =
  | "dashboard"
  | "import"
  | "cases"
  | "groups"
  | "scenarios"
  | "risk"
  | "typecurves"
  | "deal"
  | "bank"
  | "settings"
  | "account";
const TABS: [Tab, string][] = [
  ["dashboard", "Dashboard"],
  ["import", "Import"],
  ["cases", "Cases"],
  ["groups", "Groups"],
  ["scenarios", "Scenarios"],
  ["risk", "Risk"],
  ["typecurves", "Type curves"],
  ["deal", "Value a deal"],
  ["bank", "Banks"],
  ["settings", "Settings"],
  ...(LIVE ? ([["account", "Account"]] as [Tab, string][]) : []),
];

/** With an API (VITE_API_BASE) the app asks for sign-in first; without one it runs on its own, as the demo does. */
export function App() {
  const [session] = useState(() => (LIVE ? new Session() : null));
  const [state, setState] = useState<"checking" | "out" | "in">(LIVE ? "checking" : "in");
  useEffect(() => {
    if (session) void session.restore().then((ok) => setState(ok ? "in" : "out"));
  }, [session]);
  if (session && state === "checking") return <div className="signin muted">Loading…</div>;
  if (session && state === "out") return <SignIn session={session} onSignedIn={() => setState("in")} />;
  return <Workbench session={session} onSignOut={() => void session?.signOut().then(() => setState("out"))} />;
}

function Workbench({ session, onSignOut }: { session: Session | null; onSignOut: () => void }) {
  const [book, setBook] = useState<Book>(load);
  const [tab, setTab] = useState<Tab>(() =>
    new URLSearchParams(location.search).has("checkout") ? "account" : load().cases.length ? "dashboard" : "import",
  );
  const [open, setOpen] = useState<string | null>(null);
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
    localStorage.setItem(STORE, JSON.stringify(book));
  }, [book]);
  const ev = useMemo(() => evaluate(book), [book]);
  const setMode = (mode: ReportingMode) => setBook((b) => ({ ...b, settings: { ...b.settings, mode } }));
  const openCase = (id: string) => {
    setOpen(id);
    setTab("cases");
  };

  return (
    <div className="shell">
      <header className="top">
        <div className="brand">
          <img src="/mark.svg" alt="" width={28} height={28} />
          <span className="word">
            <b>AI</b>sopach
          </span>
          <span className="product">Forecast</span>
        </div>
        <nav className="tabs" aria-label="Sections">
          {TABS.map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={tab === k ? "on" : ""}
              aria-current={tab === k ? "page" : undefined}
              onClick={() => {
                setTab(k);
                if (k !== "cases") setOpen(null);
              }}
            >
              {label}
              {k === "cases" && book.cases.length ? <span className="count">{book.cases.length}</span> : null}
            </button>
          ))}
        </nav>
        <fieldset className="mode" aria-label="Reporting standard">
          {(["sec", "prms"] as const).map((m) => (
            <label key={m} className={book.settings.mode === m ? "on" : ""}>
              <input
                type="radio"
                name="mode"
                checked={book.settings.mode === m}
                onChange={() => setMode(m)}
              />
              {m === "sec" ? "SEC" : "SPE-PRMS"}
            </label>
          ))}
        </fieldset>
      </header>

      <main className="page">
        {tab === "dashboard" && (
          <DashboardScreen
            book={book}
            dashboard={ev.dashboard}
            onOpen={openCase}
            onDemo={loadDemo}
            onImport={() => setTab("import")}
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
        {tab === "groups" && <GroupsScreen book={book} runs={ev.runs} onOpen={openCase} />}
        {tab === "scenarios" && <ScenariosScreen book={book} set={caseSet} setSet={setCaseSet} />}
        {tab === "risk" && <RiskScreen book={book} set={caseSet} setSet={setCaseSet} />}
        {tab === "typecurves" && <TypeCurvesScreen book={book} setBook={setBook} />}
        {tab === "deal" && <DealScreen book={book} runs={ev.runs} onOpen={openCase} />}
        {tab === "bank" && <BankScreen book={book} setBook={setBook} runs={ev.runs} onOpen={openCase} />}
        {tab === "settings" && <SettingsScreen book={book} setBook={setBook} />}
        {tab === "account" && session && <Account session={session} onSignOut={onSignOut} />}
      </main>
      <footer className="foot">
        Evaluator's analysis, computed by the AIsopach engine. Not a reserves report until signed by a qualified
        reserves evaluator.
      </footer>
    </div>
  );
}
