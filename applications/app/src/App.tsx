import { useEffect, useMemo, useState } from "react";
import type { ReportingMode } from "./engine/classification.ts";
import { Cases } from "./screens/Cases.tsx";
import { DashboardScreen } from "./screens/Dashboard.tsx";
import { Import } from "./screens/Import.tsx";
import { SettingsScreen } from "./screens/Settings.tsx";
import { type Book, demoBook, emptyBook, evaluate } from "./workbench.ts";

const STORE = "aisopach-forecast/book/v1";
const thisMonth = () => new Date().toISOString().slice(0, 7);

function load(): Book {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) return JSON.parse(raw) as Book;
  } catch {
    // a damaged store starts a fresh book
  }
  return emptyBook(thisMonth());
}

type Tab = "dashboard" | "import" | "cases" | "settings";
const TABS: [Tab, string][] = [
  ["dashboard", "Dashboard"],
  ["import", "Import"],
  ["cases", "Cases"],
  ["settings", "Settings"],
];

export function App() {
  const [book, setBook] = useState<Book>(load);
  const [tab, setTab] = useState<Tab>(() => (load().cases.length ? "dashboard" : "import"));
  const [open, setOpen] = useState<string | null>(null);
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
            onDemo={() => setBook(demoBook(thisMonth()))}
            onImport={() => setTab("import")}
          />
        )}
        {tab === "import" && (
          <Import
            book={book}
            setBook={setBook}
            onDemo={() => {
              setBook(demoBook(thisMonth()));
              setTab("dashboard");
            }}
          />
        )}
        {tab === "cases" && (
          <Cases book={book} setBook={setBook} runs={ev.runs} open={open} setOpen={setOpen} />
        )}
        {tab === "settings" && <SettingsScreen book={book} setBook={setBook} />}
      </main>
      <footer className="foot">
        Evaluator's analysis, computed by the AIsopach engine. Not a reserves report until signed by a qualified
        reserves evaluator.
      </footer>
    </div>
  );
}
