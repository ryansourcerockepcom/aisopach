// The jobs people open the app to do, each as its steps in order, with whether each step is done for the
// current effective date. A step the app can see (production up to date, checks clean, booking locked) ticks
// itself; a step only the person can judge (forecasts reviewed, report sent) they tick. Home shows the next
// step of the job in hand with one button that goes straight to it.
import type { Issue } from "./checks.ts";
import type { Book } from "./workbench.ts";

export type Job = "yearend" | "bank" | "deal" | "drill";
export const JOBS: [Job, string, string][] = [
  ["yearend", "Year-end reserves", "Update, check, book and report the year's reserves"],
  ["bank", "Bank redetermination", "Borrowing base, lookback and the lender's package"],
  ["deal", "Value an acquisition", "From the seller's data to a bid"],
  ["drill", "Plan new wells", "Type curves, locations, capital and the range of outcomes"],
];

/** Where a step's button goes: a screen, and for Banks which view. */
export interface Target {
  tab: string;
  sub?: string;
}
export interface Step {
  key: string;
  title: string;
  /** What to do, or what the app sees. */
  detail: string;
  /** True or false when the app can tell; null when the person ticks it. */
  auto: boolean | null;
  done: boolean;
  go: Target;
  button: string;
}

const monthsBetween = (a: string, b: string) => {
  const [ay, am] = a.split("-").map(Number) as [number, number];
  const [by, bm] = b.split("-").map(Number) as [number, number];
  return (by - ay) * 12 + (bm - am);
};

export const progressKey = (job: Job, step: string, asOf: string) => `${job}:${step}:${asOf}`;

export function steps(job: Job, book: Book, issues: Issue[]): Step[] {
  const s = book.settings;
  const ticked = (k: string) => !!book.progress?.[progressKey(job, k, s.asOf)];
  const latest = book.cases.flatMap((c) => c.history.map((h) => h.month.slice(0, 7))).sort().pop() ?? null;
  const lag = latest ? monthsBetween(latest, s.asOf) : null;
  const blocking = issues.filter((i) => i.severity !== "info");
  const errors = issues.filter((i) => i.severity === "error").length;
  const bookingNow = (book.bookings ?? []).find((b) => b.asOf === s.asOf);
  const prior = (book.bookings ?? []).some((b) => b.asOf < s.asOf);
  const undeveloped = book.cases.filter((c) => !c.history.some((h) => h.oil + h.gas > 0) && c.category !== "PDP");

  const mk = (key: string, title: string, detail: string, auto: boolean | null, go: Target, button: string): Step => ({
    key,
    title,
    detail,
    auto,
    done: auto ?? ticked(key),
    go,
    button,
  });
  const data = mk(
    "data",
    "Bring production up to date",
    !book.cases.length
      ? "No wells yet. Drop in production, a reserve report, an ARIES export or a case table."
      : latest == null
        ? "No production history in the book."
        : lag != null && lag <= 3
          ? `Production runs to ${latest}, close to the effective date ${s.asOf}.`
          : `Production stops at ${latest}, ${lag} months before the effective date ${s.asOf}. Add the latest months.`,
    !!book.cases.length && lag != null && lag >= 0 && lag <= 3,
    { tab: "import" },
    "Add data",
  );
  const checks = mk(
    "checks",
    "Fix what the checks found",
    blocking.length ? `${errors} to fix and ${blocking.length - errors} to check.` : "Nothing to fix.",
    !!book.cases.length && !blocking.length,
    { tab: "checks" },
    "Open checks",
  );
  const prices =
    s.mode === "sec"
      ? mk(
          "prices",
          "Set the SEC prices and effective date",
          s.secPrices ? "Prices are marked as the SEC twelve-month average." : "Enter the twelve-month first-day-of-month averages and mark them as such.",
          s.secPrices,
          { tab: "settings" },
          "Open settings",
        )
      : mk(
          "prices",
          "Choose the price deck",
          s.deckId ? `The book runs on "${s.priceDecks?.find((d) => d.id === s.deckId)?.name ?? "a deck"}".` : "The book runs on flat prices. Pick a deck, or tick this if flat is right.",
          s.deckId ? true : null,
          { tab: "decks" },
          "Open price decks",
        );
  const review = mk("review", "Review the forecasts of the biggest wells", "Start with the wells worth the most; tick this when you are happy with them.", null, { tab: "cases" }, "Open wells");

  if (job === "yearend")
    return [
      data,
      prices,
      checks,
      review,
      mk(
        "roll",
        "See what changed since last year",
        prior ? "The reserves rollforward from the last booking, well by well." : "No earlier booking to compare with. Tick this for a first booking.",
        null,
        { tab: "bank", sub: "roll" },
        "Open the rollforward",
      ),
      mk(
        "lock",
        "Save and lock the booking",
        bookingNow ? (bookingNow.locked ? `"${bookingNow.name}" is locked.` : `"${bookingNow.name}" is saved but not locked.`) : `No booking saved for ${s.asOf} yet.`,
        !!bookingNow?.locked,
        { tab: "bank", sub: "roll" },
        "Save a booking",
      ),
      mk("report", "Print the reserves report", "The full package in one Excel workbook, or any report to PDF.", null, { tab: "reports" }, "Open reports"),
    ];
  if (job === "bank")
    return [
      data,
      checks,
      mk(
        "terms",
        "Enter the lender's deck and terms",
        book.bank ? `$${book.bank.wti} oil, $${book.bank.hh} gas, PV${Math.round(book.bank.rate * 100)}, ${Math.round(book.bank.advance * 100)}% advance.` : "The default terms are placeholders; enter your lender's.",
        !!book.bank,
        { tab: "bank", sub: "base" },
        "Open borrowing base",
      ),
      mk("lookback", "Check last year's forecast against what came in", prior ? "The lookback, well by well." : "No earlier booking to look back on.", null, { tab: "bank", sub: "lookback" }, "Open the lookback"),
      mk("report", "Send the borrowing base package", "Print the borrowing base and the reserves report for the lender.", null, { tab: "reports" }, "Open reports"),
    ];
  if (job === "deal")
    return [
      mk("data", "Load the seller's data", book.cases.length ? `${book.cases.length} wells in the book.` : "Drop in the data room: production, the seller's report, ARIES exports or case tables.", book.cases.length > 0, { tab: "import" }, "Add data"),
      checks,
      mk(
        "decks",
        "Set your price decks",
        (s.priceDecks ?? []).length ? `${(s.priceDecks ?? []).length} decks to compare.` : "Add the strip and your own deck so the bid is tested on both.",
        (s.priceDecks ?? []).length > 0,
        { tab: "decks" },
        "Open price decks",
      ),
      review,
      mk("value", "Value the deal", "Bid at your target return, by interest type.", null, { tab: "deal" }, "Value a deal"),
      mk("stress", "Stress the bid", "Lower prices, higher costs, delays, and the range from Monte Carlo.", null, { tab: "risk" }, "Open risk"),
      mk("report", "Write it up", "Reports and the data room summary for the investment committee.", null, { tab: "reports" }, "Open reports"),
    ];
  return [
    mk("curve", "Build a type curve from your wells", (book.typeCurves ?? []).length ? `${(book.typeCurves ?? []).length} saved type curves.` : "Filter analogs, normalise to lateral length, save P10/P50/P90.", (book.typeCurves ?? []).length > 0, { tab: "typecurves" }, "Open new wells"),
    mk("locations", "Add the locations", undeveloped.length ? `${undeveloped.length} undeveloped locations in the book.` : "Add wells by hand or apply the type curve to new locations.", undeveloped.length > 0, { tab: "cases" }, "Open wells"),
    mk(
      "capital",
      "Give every location its capital and timing",
      issues.some((i) => i.code === "undeveloped_no_capex") ? "Some locations have no capital." : "Every location has capital.",
      undeveloped.length > 0 && !issues.some((i) => i.code === "undeveloped_no_capex"),
      { tab: "checks" },
      "Open checks",
    ),
    mk("whatif", "Test the program", "Prices, costs and timing side by side, then the range of outcomes.", null, { tab: "scenarios" }, "Open what if"),
    mk("report", "Report the program", "Cash flow by year and the one-line-per-well summary.", null, { tab: "reports" }, "Open reports"),
  ];
}

/** The first step not yet done, or null when the job is finished. */
export const nextStep = (list: Step[]): Step | null => list.find((s) => !s.done) ?? null;

export function tick(book: Book, job: Job, step: string, done: boolean): Book {
  const k = progressKey(job, step, book.settings.asOf);
  const progress = { ...(book.progress ?? {}) };
  if (done) progress[k] = true;
  else delete progress[k];
  return { ...book, progress };
}
