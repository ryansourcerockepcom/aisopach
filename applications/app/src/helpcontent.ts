// In-app help: for each screen, what it is for and how to do the job on it, plus common questions. The Help panel
// (screens/HelpPanel.tsx) opens on the screen in hand; its search runs over every guide, every question and every
// word in the glossary.

export interface Guide {
  /** The screen's key (App.tsx's Tab), or "portfolio" / "new-project" outside a project. */
  key: string;
  title: string;
  /** One sentence: what this screen is for. */
  what: string;
  /** How to do the main job here, in order. */
  steps: string[];
  tips?: string[];
}

export interface Faq {
  q: string;
  a: string;
}

export const GUIDES: Guide[] = [
  {
    key: "modules",
    title: "Your modules",
    what: "Every part of AIsopach on your one account: the modules you have, and the ones you can add.",
    steps: [
      "Press Open on a module to go into it. If you have only one, signing in takes you straight there.",
      "Press Add on another to see its plans. It opens on this same account once the payment is confirmed.",
      "Press the AIsopach logo at the top left to come back here from Forecast or Corestake.",
    ],
  },
  {
    key: "corestake",
    title: "Corestake",
    what: "Who owns a company and its oil and gas interests, and everything done with that record: transfers, requests, payments, votes, documents and data rooms.",
    steps: [
      "Add a company, or bring in a spreadsheet of its holders. Add as many companies as you need, and as many cap tables in each as you want to look at.",
      "Under Setup, add its classes of stock or units. Under Securities, issue, grant, convert and cancel. Everything goes on the ledger, and a mistake is voided, never erased.",
      "Under Oil and gas interests, add each well, unit or lease and set out its owners: working interest, royalty, override, net profits and reversionary, before payout and after.",
      "Give holders a login from their record under Holders. They sign in with their email and a code, see what they own, and send requests with their papers.",
      "Work what they send under Requests: give it to an agent, tick the checks, make the change, and close it. All requests, on the companies list, is one queue across every company.",
      "Store corporate records under Documents and share them with holders. Build a Keystone data room from them for a buyer, a lender or an investor.",
    ],
    tips: ["Under Resolutions and filings, type what the company decided in one box. It is written up, sent to each person to sign, filed by type and date, and followed by a list of what to do next with the papers filled in.", "Every report can be run for any past date and saved as PDF, Excel or CSV.", "Agents sign in with their own account. Invite them under Agents, on the companies list."],
  },
  {
    key: "portfolio",
    title: "Portfolio",
    what: "Every project at once: what the whole portfolio is worth, each project's settings side by side, and the biggest fields across all of them.",
    steps: [
      "Click a project to go into it, or a field to open that field.",
      "Compare settings across projects, and copy a setting from one project to others in one go.",
      "Build a new project with the New project button.",
      "Moving from another program: download Blank workbook, fill its sheets from that program's reports and exports (wells, production, forecasts, interests, prices, costs), then bring it in with From a project workbook. It becomes a new project.",
      "Write any project out with Workbook out (Excel) or as CSV, in the same layout, to check it or edit it in a spreadsheet and bring it back.",
    ],
    tips: ["A workbook with errors brings nothing in: the list says the sheet, line and column of each one. The Read me and Columns sheets in the workbook say what every column means.", "Signed in, every project is saved to your account on the server a moment after each change (the Saved button at the top shows it), so it opens on any computer. A backup from Reports is still a good idea before big changes."],
  },
  {
    key: "new-project",
    title: "New project",
    what: "Build a project on one page: its name and settings, its fields and leases, and where its wells go.",
    steps: [
      "Name the project and choose its settings, or start from another project's.",
      "Type or paste the list of fields and leases.",
      "Choose where the wells go, then create it. Everything can be changed later.",
    ],
  },
  {
    key: "dashboard",
    title: "Home",
    what: "What the project is worth, its fields, and the next step of the job you are doing.",
    steps: [
      "Pick the job you are working on under What are you working on? (year-end, bank, a deal, new wells).",
      "Follow the next step it shows: the button goes straight to the right screen.",
      "Click a well in Top cases to open its forecast.",
    ],
    tips: ["No wells yet? Add data, or fill an empty project with the demo wells to look around."],
  },
  {
    key: "import",
    title: "Add data",
    what: "Bring in production, well headers, reports or exports from other software.",
    steps: [
      "Drag every file onto the drop area at once: Excel, CSV, PDF, Word, ARIES exports or case tables.",
      "Check how each file was read. If the columns were not recognised, match them by hand (or ask the AI to propose a match, when it is on).",
      "Add what was read to the book. Every change is recorded in History.",
    ],
    tips: ["Files up to 50 MB. Split or zip a larger one."],
  },
  {
    key: "cases",
    title: "Wells",
    what: "Every well in the project, with its forecast, costs and interest.",
    steps: [
      "Click a well to open it: its production graph, decline fit, costs, interest and category.",
      "Change the graph between semi-log, log-log and Cartesian with the graph template picker.",
      "Tick several wells to edit the same fields on all of them at once.",
      "Use the well list beside the open well, or the previous and next buttons, to move through them.",
      "Open 'Changes over time' to step costs, market terms and prices by date, set capital escalation and a net profits interest.",
    ],
    tips: [
      "Add a well by hand from Find anything (Ctrl+K): type \"add a well\".",
      "Interests can change at payout, on a date, once the investment earns a set return, or after a set volume. Gas and NGL can carry their own NRI.",
    ],
  },
  {
    key: "assets",
    title: "Fields and wells",
    what: "The project's fields, leases and wells as a tree, with a dashboard for whatever you pick.",
    steps: [
      "Pick the project, a field or a lease in the tree to see its value, production and wells.",
      "Drag wells onto a field or a lease to move them, or a lease onto a field. Or tick wells and use Move to.",
      "Click a well to open its forecast.",
    ],
  },
  {
    key: "map",
    title: "Map",
    what: "Every well with coordinates on a map: the surface location as a dot and the lateral to the bottom hole as a line.",
    steps: [
      "Give wells their coordinates on the Well facts tab, in any system: State Plane NAD27 or NAD83, UTM, lat/long on any datum, Canadian systems, or a pasted definition.",
      "Or set many at once in Edit as a table: add the Coordinate system, Surface X and Surface Y columns (or Latitude and Longitude) and paste from Excel.",
      "Colour the wells by category, field, operator or formation, and click a well to open it.",
      "Export the wells for Google Earth (KML), GIS (GeoJSON) or a spreadsheet (CSV).",
    ],
    tips: [
      "Changing a well's coordinate system converts its numbers so the well stays put. If the numbers were typed in the other system all along, pick \"keep the numbers\" first.",
      "NAD27 is moved to WGS84 with the standard three-parameter shift, good to a few metres.",
    ],
  },
  {
    key: "checks",
    title: "Checks",
    what: "What to fix in the data before the numbers go out.",
    steps: [
      "Work down the list: errors first, then warnings.",
      "Each item says what is wrong and opens the well or setting to fix it.",
      "The count in the menu goes to zero when nothing is left to fix.",
    ],
  },
  {
    key: "decks",
    title: "Prices",
    what: "The price decks the book runs on, the NYMEX strip, and differentials and gas terms by area.",
    steps: [
      "Choose which deck the book runs on, or add a deck.",
      "Paste prices or a futures strip straight from a spreadsheet.",
      "Set differentials, shrink, processing and NGL terms for each basin or area.",
      "Compare the book's value on every deck side by side.",
    ],
    tips: ["The NYMEX pull uses the free EIA service and needs your own EIA key, kept in this browser."],
  },
  {
    key: "typecurves",
    title: "Type curves",
    what: "Build a type curve from wells you already have and apply it to locations not yet drilled.",
    steps: [
      "Pick the analog wells: by area, formation or by hand.",
      "Review the curve. Normalise to lateral length if the wells differ.",
      "Check the spread of outcomes on the probit plot.",
      "Save the type curve and apply it, risked, to the wells not yet drilled.",
    ],
  },
  {
    key: "groups",
    title: "Where the value is",
    what: "Totals by county, operator, lease or any field, down to the well.",
    steps: ["Choose what to group by.", "Click a group to open it, and a well to open the well."],
  },
  {
    key: "scenarios",
    title: "What if",
    what: "The book under different prices, costs and timing, side by side.",
    steps: [
      "Pick the reserves class to run (1P, 2P, 3P or a resource class).",
      "Add a scenario and change prices, costs or timing.",
      "Compare value and volumes against the base case.",
    ],
  },
  {
    key: "risk",
    title: "Risk",
    what: "What moves the value most (tornado), and the range of outcomes (Monte Carlo).",
    steps: [
      "Read the tornado: the longest bar is the input that matters most.",
      "Set ranges for prices, volumes and costs, then run Monte Carlo.",
      "Read P90, P50 and P10 off the result.",
    ],
  },
  {
    key: "reports",
    title: "Reports",
    what: "Print, export to Excel, ARIES or a case table, or build your own report.",
    steps: [
      "Pick a ready-made report to print or download.",
      "Export to other software, or download a full backup of the book.",
      "Build your own report: choose the columns, grouping and totals, then save it.",
    ],
  },
  {
    key: "review",
    title: "Review forecasts",
    what: "Walk through the wells one at a time and check every forecast before the numbers go out.",
    steps: [
      "Look at the graph and the fit: decline, b-factor, r², flow regime and EUR.",
      "Press A if it is right, F to flag it with a note, R to refit it automatically.",
      "Press S or D to try a stretched exponential (SEDM) or Duong fit; open the well to adjust by hand.",
      "Arrows move between wells. Reviews are kept per effective date, so next year starts fresh.",
    ],
  },
  {
    key: "table",
    title: "Edit as a table",
    what: "Every well's inputs in one grid, and lookup tables that set inputs by county, formation, operator and more.",
    steps: [
      "Pick the columns you want and filter the wells.",
      "Type in a cell, or paste a block from Excel into a cell: it fills right and down from there.",
      "Change a whole column at once: set it, add to it, multiply it, or change it by a percentage. Month columns move by months.",
      "Changed cells are marked. Save when ready, or discard. Undo last save puts the wells back.",
      "Lookup tables: each row matches wells on its key columns (* is anything, lists and Wolf* prefixes work) and sets its inputs. See every change before applying.",
    ],
    tips: ["Paste a lookup straight from Excel: a header row of key columns (County, Formation) and inputs (Fixed LOE per month), then the rows."],
  },
  {
    key: "capital",
    title: "Capital plan",
    what: "Schedule the rigs that drill your undeveloped wells, and rank every project to see which ones your capital pays for.",
    steps: [
      "Set the rigs, the first spud date, rig days a well, and days from spud to first production.",
      "Put the wells in drilling order with the arrows; leave out any you are not drilling.",
      "Apply the dates: each well gets its first production month, and its capital moves to its spud month.",
      "Add workovers, recompletions or refracs on a well's Projects tab. They show here, ranked, funded until the capital runs out.",
    ],
    tips: ["A project's value is the well with it less the well without it, so added life past the economic limit counts."],
  },
  {
    key: "versions",
    title: "Versions",
    what: "Keep more than one set of inputs on a well, such as last year's forecast or an upside, and choose which one the project runs.",
    steps: [
      "Make a version: empty, or a copy of every well's inputs as they run today.",
      "Open a well and pick the version in its Editing bar. Changes go into that version; the base stays.",
      "A version holds only the sections you changed in it: forecast, interest, costs, or prices and market.",
      "Choose what the project runs on, section by section, with a fallback order. Wells without that version use the base.",
    ],
    tips: ["Copy every well's inputs into a version before year-end updates, so last year's case can be run again any time."],
  },
  {
    key: "export",
    title: "Export",
    what: "Build any report the way you want it, then get it as PDF, Excel, CSV or a ZIP of everything.",
    steps: [
      "Pick the report: standard or detailed cash flow, one-liner, one-liner with each well's cash flow, monthly, or summary only.",
      "Pick the wells: all, a saved report group, a filter, or ticked by hand. Tick 'leave out' flags per well.",
      "Pick categories, price decks (side by side, summed or the difference), years, monthly years and fiscal year start.",
      "Choose totals: every well, subtotals by up to three fields, or totals only, and how to rank wells.",
      "Choose columns (product, gross/WI/net, cumulative) and the one-liner columns and PV rates.",
      "Set the look: page size, title, watermark, logo, $ or M$ or MM$, decimals, and which sections to print.",
      "Preview, then download. Save the setup as a format, or save the run to open again later.",
    ],
  },
  {
    key: "deal",
    title: "Value a deal",
    what: "What to pay for wells, minerals or royalties.",
    steps: [
      "Choose the package of wells or interests.",
      "Set the target return to see the price to bid.",
      "Read the data room summary and the cash flow or owner statement forecast.",
    ],
  },
  {
    key: "bank",
    title: "Banks and bookings",
    what: "Borrowing base, saved bookings, what changed since last year (rollforward), and the lookback.",
    steps: [
      "Set the bank's terms: price deck, discount rate, risking by category and advance rate.",
      "Read the borrowing base.",
      "Save and lock a booking at year-end, so next year's rollforward and lookback compare against it.",
    ],
  },
  {
    key: "canada",
    title: "Canada (NI 51-101)",
    what: "Crown royalties for Alberta, B.C. and Saskatchewan, Canadian tax and the Form 51-101F1 tables.",
    steps: [
      "Set the reporting standard to NI 51-101 in Project settings.",
      "Check prices, escalation, exchange rate and tax pools.",
      "Review the Crown royalty for each well and download the F1 tables.",
    ],
  },
  {
    key: "history",
    title: "History",
    what: "Every change to the book: who, what, from and to, and when.",
    steps: ["Set your name so changes are recorded under it.", "Search the changes, or pick one well, to narrow the list.", "Click a well to open it."],
  },
  {
    key: "glossary",
    title: "Words explained",
    what: "Plain meanings of every industry term used in the app.",
    steps: ["Anywhere in the app, a word with a dotted underline shows its meaning when you point at it."],
  },
  {
    key: "settings",
    title: "Project settings",
    what: "This project's standard, jurisdiction, effective date, prices, units and currency.",
    steps: [
      "Work through each section and tick it once checked. A change un-ticks the section.",
      "Personal choices (your name, text size, Workstation, Classic or Dark look) are under Just for you and apply to every project.",
    ],
  },
  {
    key: "account",
    title: "Account",
    what: "Your modules and their licences, your AI credits, how you sign in, and the bots you connected.",
    steps: [
      "New here? Every module is free for the first 14 days. After that a module is locked until you buy a licence for it.",
      "Add a module, or renew one. Each has its own licence on the same account, and one ending leaves the others as they are. PayZone comes with Forecast.",
      "Once a module's licence ends, importing, exporting, printing and backups stop there, and you have 30 days to renew. After that the module is locked. When every module is locked, the account and its data can be deleted.",
      "Top up AI credit for the AI features, when they are on.",
      "Under Connected bots, connect your own bot (Grok, Claude) so it can run reserves and reports on your projects, or disconnect one.",
    ],
  },
];

export const FAQ: Faq[] = [
  {
    q: "How do I bring a project over from another program?",
    a: "Use the AIsopach project workbook. On Portfolio, download Blank workbook and fill its sheets from the other program's ordinary reports and exports: the well list (Wells), monthly production (Production), decline parameters (Forecast), ownership and reversions, prices, costs and taxes. Only Project and Wells are needed; the rest are optional. Declines can be nominal or effective and rates per day or per month (say which in the row). Then pick the file with From a project workbook: it becomes a new project, or, if anything is wrong, it lists each problem by sheet, line and column and brings nothing in.",
  },
  {
    q: "Where is my work saved?",
    a: "On the server, in your account: each project is saved a moment after every change and comes down to any computer you sign in on. The Saved button at the top says whether everything has reached the server; if the connection drops, changes wait in this browser and go up when it is back. A backup from Reports (or Find anything: \"backup\") is still a file of your own.",
  },
  {
    q: "How do I find a well or a screen fast?",
    a: "Press Ctrl+K (⌘K on a Mac) or / and type a few letters of a well, a screen or an action.",
  },
  {
    q: "How do I switch between SEC, SPE-PRMS and NI 51-101?",
    a: "In Project settings (or click the standard, currency and date chip at the top). Each project keeps its own.",
  },
  {
    q: "Can I undo a change?",
    a: "History lists every change with its old and new value. Restore a backup to go back further.",
  },
  {
    q: "The text is too small.",
    a: "Open View at the top right and choose Larger text.",
  },
  {
    q: "Can I ask for a feature or report a problem?",
    a: "Yes: open Help and choose Send a request. We read every one, and you can see where yours stands under My requests.",
  },
];

/** The guide for a screen; the Home guide when a screen has none. */
export function guideFor(key: string): Guide {
  return GUIDES.find((g) => g.key === key) ?? (GUIDES.find((g) => g.key === "dashboard") as Guide);
}

export interface HelpHit {
  kind: "guide" | "faq" | "term";
  title: string;
  text: string;
  /** For a guide: the screen to open. */
  key?: string;
}

/** Every word typed must appear in the hit; titles that contain the words come first. */
export function searchHelp(q: string, glossary: Record<string, string>, max = 20): HelpHit[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all: HelpHit[] = [
    ...GUIDES.map((g) => ({
      kind: "guide" as const,
      title: g.title,
      text: [g.what, ...g.steps, ...(g.tips ?? [])].join(" "),
      key: g.key,
    })),
    ...FAQ.map((f) => ({ kind: "faq" as const, title: f.q, text: f.a })),
    ...Object.entries(glossary).map(([k, v]) => ({ kind: "term" as const, title: k, text: v })),
  ];
  const has = (h: HelpHit) => {
    const hay = `${h.title} ${h.text}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  const hits = all.filter(has);
  const inTitle = (h: HelpHit) => words.every((w) => h.title.toLowerCase().includes(w));
  return [...hits.filter(inTitle), ...hits.filter((h) => !inTitle(h))].slice(0, max);
}

/** The kinds of request someone can send, with what each is for. */
export const KINDS: [kind: "idea" | "change" | "problem" | "question", label: string, hint: string][] = [
  ["idea", "An idea", "Something new the app should do"],
  ["change", "A change", "Something that's there, done differently"],
  ["problem", "A problem", "Something that's wrong or broken"],
  ["question", "A question", "Ask us anything"],
];

export const STATUS_LABEL: Record<string, string> = {
  new: "Received",
  planned: "Planned",
  "in-progress": "Being built",
  live: "Live",
  declined: "Not planned",
};
