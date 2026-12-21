# AIsopach Forecast: build plan

A web resource-evaluation tool. A user signs in at aisopach.com, buys a licence, drops in
whatever they have (Excel, CSV, PDF, Word, ARIES and other reserves files) and gets decline-curve forecasts,
economics, and reserves and resources in every category, with a dashboard, reported under SEC or SPE-PRMS at
the flip of a switch. Claude reads the messy inputs and explains results; the deterministic engine computes
every number. Decisions and open questions: [DECISIONS.md](DECISIONS.md).

## What came over from Fifth Meridian

Only the reserves workbench's engine. None of the investor, offering, governance or fund code.

| Fifth Meridian | Here | |
|---|---|---|
| `services/lambdas/reserves/src/engine/` + `fixtures/` | `services/lambdas/engine/` | Pure Rust crate; 100 tests including the golden figures, unchanged and green |
| `applications/app/src/synthetic/reserves/{engine,analysis,parse,seeds,severance}.ts` | `applications/app/src/engine/` | The TypeScript twin and spec; its 86 tests green |

What the engine already does: Arps exponential, hyperbolic and harmonic and segmented declines; rate-cum and
WOR trend fits; auto, manual and type-curve forecasts; PDP, PDNP, PUD, probable and possible with risking;
price decks with differentials and escalation; realised pricing; LOE statistics; ownership with reversion;
severance and income tax; PV at any rate; reports with custom metrics; tornado sensitivities; the SEC
twelve-month deck; type curves; capital projects and budgets; Monte Carlo; rollforward; ARIES and case table
export; CSV import with column auto-detection and vendor hints.

## Layout

```
index.html, assets/, CNAME ...   the marketing page (GitHub Pages publishes only these)
applications/app/                React + Vite SPA (phase 2), engine twin in src/engine/
services/lambdas/                Rust workspace
  engine/                        forecasting, economics, classification, dashboard (pure)
  intake/                        "drop everything": file sniffing, spreadsheets, Word, archives (pure)
  book/                          a saved project evaluated in Rust, held to the app's numbers (pure)
  mcp/                           the MCP server people's own bots connect to: search and execute
  common/ authorizer/ ...        phase 3, copied from Fifth Meridian
deploy/                          phase 3, idempotent Bash, run only on Ryan's go
docs/forecast/                   this plan and the decision log
```

## Phases

1. **Engine and intake** (this PR). Engine lifted with its tests. New: the full SPE-PRMS tree (contingent
   1C/2C/3C and prospective 1U/2U/3U, risked by chance of development and discovery); SEC and PRMS reporting
   modes (SEC: reserves only, probable and possible optional, the five-year PUD rule, price and cost basis
   checks); the dashboard aggregate; intake of XLSX, XLSM, XLSB, XLS, ODS, Word (text and tables), CSV, TSV,
   ZIP bundles, with PDFs and images routed to Claude and ARIES and other native databases recognised. CI for both.
2. **The app.** React + Vite in the AIsopach brand: drop zone, mapping review, cases, forecast fitting,
   economics, reports, the SEC/PRMS switch and the dashboard, running the TypeScript twin in the browser.
3. **Platform.** Fifth Meridian's `common`, `authorizer` and shared Authentication module; tables, API,
   certificate, CDN, DNS and CodeBuild as deploy scripts under the `ais-` prefix. Stripe Checkout for the
   licence (model configurable until Ryan settles pricing) and the AI credit ledger. Scripts are written, not
   run, until Ryan names the resources and gives the go.
4. **Claude.** The `assist` Lambda calls the Claude API: column mapping when the detector is unsure, PDF and
   Word extraction with page citations and a confirm-before-apply screen, an engineer's review of each
   forecast, and chat over the user's own cases. Every call is metered to the tenant's credit balance.
5. **Operators** (PR 4). Scenarios side by side (your case, bank downside, prices ±30%, costs +20%, volumes
   −15%, new wells a year late), risk (tornado and Monte Carlo, P90/P50/P10 with drivers, in a web worker),
   type curves from analog wells (P10/P50/P90, saved with the book, applied to undeveloped cases), grouping by
   up to three fields with drill-down to the well, metric units and multiple currencies, plain-words help on
   every term. Every number comes from the engine functions already ported.
6. **Mineral and production buyers** (PR 5). Mineral, royalty and ORRI interests (cost-free, with or without
   post-production deductions, net acres, lease end); "Value a deal": bid at a target return, the return an
   offer earns, PV at several rates, value per flowing barrel, per producing barrel and per net acre, the
   cash-flow multiple and payback; a data-room summary (production profile, top wells) and an owner
   statement-style forecast. Read-only share links need the API and come with the sharing work.
7. **Banks** (PR 6). Borrowing base on the lender's flat deck, discount rate, risk factors by category and
   advance rate, with the checks a lender makes (PDP share, next year's cash flow, reserve life); saved
   bookings; the reserves rollforward from a booking to now (the engine's reconcile, by class and well by well);
   the lookback of a booking's forecast against the production that came in. Read-only lender access needs the
   API and comes with the sharing work.
8. **Design pass** (PR 7). Navigation grouped by the job (your book, understand it, deals and lenders) with a
   line on what each section is for; the home page answers first and offers the common next steps; plain names
   (Wells, What if, New wells, Where the value is); readable figures; percentages instead of fractions; advanced
   market inputs folded away; wells that need attention listed first; a glossary; larger text; keyboard skip link
   and focus rings; a narrow-screen layout.
9. **Reports** (PR 8). A Reports section: reserves summary with 1P/2P/3P totals, one line per well, cash flow by
   year and month (book, category or well), standardized measure, assumptions and printable forecast pages; a
   report builder (rows by well or any field, any columns, own formulas, period, filters, saved with the book);
   print to PDF, Excel with live totals (dependency-free writer), CSV; ARIES and case table exports; book backup and
   restore; company name and logo on reports.
10. **Full per-well editing** (PR 8). Oil, gas and water each fitted, set by hand, multi-segment or a ratio to
   oil (GOR, WOR) with trends; forced decline shape and fit window; NGL yield trend; interest changes at payout
   or a date; overhead, plugging and salvage, economic limit, per-well market terms, state severance incentives,
   income tax per well; cash flow table; editable history; well facts (formation, lateral, location); adding,
   copying and bulk-editing wells.
11. **Type curve builder** (PR 8). Analogs by any field and vintage, lateral-length normalisation, probit plot
   of analog EURs (SPEE Monograph 5), curves by hand, edit/copy/delete saved curves, apply with a risk factor and
   scaled to each location's lateral.
12. **Canada** (PR 8). NI 51-101 as a third reporting standard (COGEH categories, reserves only); Alberta MRF
   Crown royalty (C* allowance, price-sensitive rates, maturity adjustment) on every Canadian well; B.C.'s 2027
   framework on Alberta's curves until B.C. publishes its own; a Saskatchewan model with placeholder parameters;
   Canadian corporate tax with CEE/CDE/COGPE/Class 41 pools; the Form 51-101F1 tables under forecast and
   constant prices, in C$ and metric. The Crown royalty is charged inside the engine with the severance
   taxes (app `src/engine/crown.ts`, Rust twin `services/lambdas/engine/src/crown.rs`), so the economic
   limit, scenarios, the tornado, Monte Carlo, groups, reports and the borrowing base all see it.
13. **Price decks** (PR 8). Named decks kept with the book: flat, escalated, pasted futures strips or a
   consultant's annual deck (any period format), with escalation and caps past the last price. One deck is
   active for the book, any well can use its own, and the book is valued on every deck side by side. Under the
   SEC the book keeps the flat average prices; the borrowing base keeps the lender's flat deck.
14. **Checks** (PR 8). A data-quality review of the whole book on every change: interests (NRI over WI,
   ranges, burdens), production (duplicates, negatives, gaps, spikes, stale data), categories against the data
   (shut-in PDP, undeveloped with history, PUD without capital, the SEC five-year rule), forecasts (b over 2,
   no terminal decline, a start far from the last production) and economics. Mechanical fixes are one click.
15. **History and locked bookings** (PR 8). Every change to the book is recorded (who, what, from, to, when),
   repeated edits merged, kept in the book and its backup, searchable and downloadable. A booking can be
   locked: it keeps a full copy of the book as booked and can no longer be renamed or deleted.
16. **Workflow and navigation** (PR 8). Home asks what you are working on (year-end reserves, bank
   redetermination, valuing an acquisition, planning new wells) and shows that job's steps in order, ticking
   what the app can see and letting you tick the rest, with one button straight to each step. Find anything
   (Ctrl+K, or /) jumps to any screen, well or common action. Wells step previous/next through the filtered
   list ([ and ], Esc back). The sidebar is grouped by job.
17. **Behind-pipe zones** (PR 8). "Add a behind-pipe zone" on a producing well makes a zone case (PDNP by
   default) linked to the zone above. It opens the month after the zone above reaches its economic limit, plus
   a delay, or on a date; the recompletion is paid when the zone above stops; the well is plugged once, after
   its last zone. Zones chain (zone 3 waits for zone 2). Starts follow the base case in every screen
   (`zones.ts`, zoneReady); a scenario that shortens the zone above keeps the base-case start.
18. **Gas terms and differentials by area** (PR 8). Market terms gain gas shrink (fuel, flare, processing),
   a processing fee per wellhead mcf, percent of proceeds and NGL transport and fractionation, in the TS engine
   and the Rust twin. Areas (`MarketArea` in workbench.ts) match wells by basin, state, county, formation or
   operator and override any market term; first match wins; a well can pick an area or none.
19. **NYMEX strip pull** (PR 8). "Pull today's strip" on Prices and differentials reads WTI (RCLC1-4) and
   Henry Hub (RNGC1-4) settlements from the EIA open-data API (free key, kept in the browser), maps contracts
   to delivery months and escalates past month 4 (`strip.ts`). A full 5-10 year strip needs CME data under
   licence (DataMine or a vendor) through a backend Lambda: waiting on Messer's choice of feed and names.
20. **Later.** Native ARIES and other database readers, an MCP server so customers can point their own
   Claude at their forecasts, team seats, public API.

## Risks

- PDF extraction is probabilistic; nothing extracted reaches the engine until the user confirms it.
- Native .mdb/.phz reading is the one piece Fifth Meridian never had; until it ships, the vendors' own CSV
  and Excel exports go through intake.
- A public product needs Ryan's and counsel's wording on what the output is and is not (Fifth Meridian
  labelled it company analysis, not a reserve estimate, unless a licensed evaluator signs it).
