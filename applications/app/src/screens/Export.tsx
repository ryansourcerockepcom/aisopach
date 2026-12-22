// The Export window: every report through one set of choices, in the order a reserves engineer makes them.
// 1 report, 2 wells and scenarios, 3 years, 4 totals, 5 columns, 6 look, 7 output, 8 saved runs.
// The numbers come from exportsuite.ts; the PDF from pdfreport.ts.

import { Fragment, useMemo, useState } from "react";
import { deckPoints } from "../decks.ts";
import { addMonths, RESOURCE_CATEGORY_LABEL, type ResourceCategory } from "../engine/engine.ts";
import {
  applyPreset,
  BASIS_LABEL,
  type Basis,
  type Block,
  buildExport,
  columnId,
  defaultSpec,
  exportCsv,
  type ExportResult,
  exportSheets,
  type ExportSpec,
  FLAG_LABEL,
  formatFile,
  type GraphSeries,
  graphSvg,
  hasOneLine,
  isPeriodic,
  normaliseSpec,
  oneLineColumns,
  parseColumn,
  readFormatFile,
  type ReportFlags,
  REPORT_KINDS,
  runFromSaved,
  saveRun,
  SCENARIO_MODE_LABEL,
  type ScenarioMode,
  scaledHeader,
  scaledText,
  STREAMS,
  type Summarize,
  SUMMARIZE_LABEL,
  type WellPick,
} from "../exportsuite.ts";
import { getDisplay } from "../format.ts";
import { Answer } from "../help.tsx";
import { GROUP_FIELDS, type GroupField } from "../operators.ts";
import { exportPdf, type PdfExtras } from "../pdfreport.ts";
import { jpegSize, PAGE_LABEL, type PageSize } from "../pdf.ts";
import { assumptions, reportedCategories } from "../reports.ts";
import { type Book, type CaseRun, declineSeries, newId, runOne } from "../workbench.ts";
import { xlsx, zip } from "../xlsx.ts";
import { download, mayExport } from "../exportgate.ts";
import { SECTIONS } from "../qualifiers.ts";
import { Disclaimer } from "./Disclaimer.tsx";

const VERSION_PREFIX = "version:";

type Props = {
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  runs: Map<string, CaseRun>;
  onOpen: (id: string) => void;
};

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const slug = (s: string) => s.replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "export";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const today = () => new Date().toISOString().slice(0, 10);

/** The browser's logo (PNG, JPEG or SVG data URL) redrawn as a JPEG the PDF can carry. */
async function logoJpeg(dataUrl: string | null | undefined): Promise<PdfExtras["logo"]> {
  if (!dataUrl) return null;
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const k = Math.min(1, 600 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 300) * k));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 100) * k));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", 0.9);
    const bytes = Uint8Array.from(atob(url.split(",")[1]!), (ch) => ch.charCodeAt(0));
    const size = jpegSize(bytes);
    return size ? { bytes, ...size } : null;
  } catch {
    return null;
  }
}

function unitsLine(spec: ExportSpec): string {
  const d = getDisplay();
  const vol = d.units === "metric" ? "m³ and e³m³" : "bbl and mcf";
  const scale = spec.moneyScale === 1 ? "" : spec.moneyScale === 1000 ? " thousands" : " millions";
  return `${spec.volumeScale === 1000 ? "Thousands of " : ""}${vol} · ${d.currency}${scale}`;
}

const SERIES: [keyof ReturnType<typeof declineSeries>["history"][number], string, string][] = [
  ["oil", "Oil", "#1a8c33"],
  ["gas", "Gas", "#cc2626"],
  ["water", "Water", "#2659cc"],
];
function graphOf(book: Book, runs: Map<string, CaseRun>, id: string): GraphSeries[] {
  const c = book.cases.find((x) => x.id === id);
  if (!c) return [];
  const s = declineSeries(c, runs.get(id));
  return SERIES.map(([k, label, color]) => ({
    label,
    color,
    history: s.history.map((p) => ({ month: p.month, rate: p[k] as number })),
    forecast: s.forecast.map((p) => ({ month: p.month, rate: p[k] as number })),
  })).filter((g) => g.history.some((p) => p.rate > 0) || g.forecast.some((p) => p.rate > 0));
}

export function ExportScreen({ book, setBook, runs, onOpen }: Props) {
  const d = getDisplay();
  const formats = book.exportFormats ?? [];
  const groups = book.reportGroups ?? [];
  const saved = book.exportRuns ?? [];
  const decks = book.settings.mode === "sec" ? [] : (book.settings.priceDecks ?? []);
  const [spec, setSpecRaw] = useState<ExportSpec>(() => normaliseSpec(formats[0] ?? defaultSpec("standard")));
  const [viewing, setViewing] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (patch: Partial<ExportSpec>) => {
    setViewing(null);
    setSpecRaw((s) => normaliseSpec({ ...s, ...patch }));
  };
  const cats = reportedCategories(book);
  const versionNames = [...new Set([...(book.settings.qualifiers?.names ?? []), ...book.cases.flatMap((c) => Object.keys(c.versions ?? {}))])];

  // One set of runs per scenario: the book as it runs now, or one of its price decks.
  const scenarioRuns = useMemo(() => {
    const start = addMonths(book.settings.asOf, 1);
    return spec.scenarios.map((id) => {
      if (!id) return { name: "As the book runs now", runs };
      // A version of the inputs (qualifiers.ts): every section on it, falling back to the base.
      if (id.startsWith(VERSION_PREFIX)) {
        const q = id.slice(VERSION_PREFIX.length);
        const settings = { ...book.settings, qualifiers: { names: [q], use: Object.fromEntries(SECTIONS.map((s) => [s, [q]])) } };
        const m = new Map<string, CaseRun>();
        for (const c of book.cases) m.set(c.id, runOne(c, settings));
        return { name: `Version ${q}`, runs: m };
      }
      const deck = decks.find((x) => x.id === id);
      if (!deck) return { name: "As the book runs now", runs };
      const pts = deckPoints(deck, start);
      const m = new Map<string, CaseRun>();
      for (const c of book.cases) m.set(c.id, runOne(c, book.settings, { deck: pts }));
      return { name: deck.name, runs: m };
    });
  }, [book, runs, spec.scenarios, decks]);

  const live = useMemo(() => buildExport(book, scenarioRuns, spec, cats), [book, scenarioRuns, spec, cats]);
  const savedRun = viewing ? saved.find((s) => s.id === viewing) : null;
  const result: ExportResult = savedRun ? runFromSaved(savedRun) : live;
  const baseRuns = scenarioRuns[0]!.runs;

  const fileBase = `${slug(book.brand?.company || "aisopach")}-${slug(result.spec.name || result.spec.report)}-${book.settings.asOf}`;
  const extras = async (r: ExportResult): Promise<PdfExtras> => ({
    company: book.brand?.company ?? "",
    logo: r.spec.layout.logo ? await logoJpeg(book.brand?.logo) : null,
    assumptions: assumptions(book).rows.map((x) => [String(x.label ?? ""), String(x.v ?? "")] as [string, string]),
    basis: `${book.settings.ni51 ? "NI 51-101" : book.settings.mode === "sec" ? "SEC" : "SPE-PRMS"} · ${r.scenarioNames.join(", ")}`,
    graphs: r.spec.sections.graph ? new Map(r.wells.map((c) => [c.id, graphOf(book, baseRuns, c.id)])) : undefined,
    notes: new Map(book.cases.map((c) => [c.id, c.notes ?? ""])),
    facts: new Map(
      book.cases.map((c) => [
        c.id,
        [c.api, c.lease, c.field, c.operator, `${c.category}: ${RESOURCE_CATEGORY_LABEL[c.category]}`, `WI ${+(c.wi * 100).toFixed(4)}%, NRI ${+(c.nri * 100).toFixed(4)}%`]
          .filter(Boolean)
          .join(" · "),
      ]),
    ),
    generated: today(),
    units: unitsLine(r.spec),
  });
  const preamble = (r: ExportResult) =>
    [book.brand?.company ? `Prepared by ${book.brand.company}` : "", r.spec.layout.title, `Effective ${book.settings.asOf} · ${unitsLine(r.spec)}`].filter(Boolean);

  const act = async (what: string, f: () => unknown) => {
    if (!mayExport()) return;
    setBusy(what);
    setMsg(null);
    try {
      await f();
    } catch (e) {
      setMsg(`Could not make the ${what}: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };
  const pdf = () => act("PDF", async () => download(`${fileBase}.pdf`, exportPdf(result, d, await extras(result)), "application/pdf"));
  const excel = () => act("Excel file", () => download(`${fileBase}.xlsx`, xlsx(exportSheets(result, d, preamble(result))), XLSX_MIME));
  const csv = () => act("CSV file", () => download(`${fileBase}.csv`, exportCsv(result, d), "text/csv"));
  const all = () =>
    act("ZIP file", async () => {
      const enc = new TextEncoder();
      const files: [string, Uint8Array][] = [
        [`${fileBase}.pdf`, exportPdf(result, d, await extras(result))],
        [`${fileBase}.xlsx`, xlsx(exportSheets(result, d, preamble(result)))],
        [`${fileBase}.csv`, enc.encode(exportCsv(result, d))],
        ["export-format.json", enc.encode(formatFile(result.spec))],
      ];
      if (!savedRun)
        for (const c of result.wells) files.push([`graphs/${slug(c.name)}.svg`, enc.encode(graphSvg(c.name, graphOf(book, baseRuns, c.id)))]);
      download(`${fileBase}.zip`, zip(files), "application/zip");
    });

  // Formats.
  const saveFormat = () => {
    const name = window.prompt("Name this format", spec.name || "My export")?.trim();
    if (!name) return;
    const existing = formats.find((f) => f.name.toLowerCase() === name.toLowerCase());
    const next = { ...spec, name, id: existing?.id ?? newId() };
    setBook((b) => ({ ...b, exportFormats: [...(b.exportFormats ?? []).filter((f) => f.id !== next.id), next] }));
    setSpecRaw(next);
    setMsg(`Saved the format "${name}".`);
  };
  const loadFile = (f: File) => {
    const r = new FileReader();
    r.onload = () => {
      try {
        const s = readFormatFile(String(r.result));
        setSpecRaw(s);
        setViewing(null);
        setMsg(`Loaded "${s.name}" from the file. Save it to keep it with this project.`);
      } catch (e) {
        setMsg((e as Error).message);
      }
    };
    r.readAsText(f);
  };

  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Export</p>
          <h1>Export any report, your way</h1>
          <p className="muted">
            Pick the report, the wells, the years, the totals, the columns and the look, then download a PDF, Excel, CSV or all of
            them in one ZIP. Save the choices as a format to use again or share with a colleague.
          </p>
        </div>
        <div className="row">
          <button type="button" className="primary" onClick={pdf} disabled={!!busy || !result.blocks.length}>
            {busy === "PDF" ? "Making the PDF…" : "Download PDF"}
          </button>
          <button type="button" onClick={excel} disabled={!!busy || !result.blocks.length}>
            Excel
          </button>
          <button type="button" onClick={csv} disabled={!!busy || !result.blocks.length}>
            CSV
          </button>
          <button type="button" onClick={all} disabled={!!busy || !result.blocks.length}>
            {busy === "ZIP file" ? "Zipping…" : "Everything (ZIP)"}
          </button>
        </div>
      </section>
      <Disclaimer what="Every PDF, Excel, CSV and graph you download" />
      {msg && <p className="panel muted">{msg}</p>}
      {savedRun && (
        <p className="panel warn">
          Showing the saved run "{savedRun.name}" from {savedRun.created}, with its numbers as they were.{" "}
          <button type="button" className="link" onClick={() => setViewing(null)}>
            Back to the live numbers
          </button>
        </p>
      )}

      <section className="panel">
        <div className="row">
          <label className="field inline grow">
            <span>Format</span>
            <select
              value={formats.some((f) => f.id === spec.id) ? spec.id : ""}
              onChange={(e) => {
                const f = formats.find((x) => x.id === e.target.value);
                setViewing(null);
                setSpecRaw(normaliseSpec(f ?? defaultSpec(spec.report)));
              }}
            >
              <option value="">Unsaved choices</option>
              {formats.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({REPORT_KINDS.find((k) => k.id === f.report)?.label})
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={saveFormat}>
            Save format
          </button>
          {formats.some((f) => f.id === spec.id) && (
            <button
              type="button"
              className="link"
              onClick={() => {
                setBook((b) => ({ ...b, exportFormats: (b.exportFormats ?? []).filter((f) => f.id !== spec.id) }));
                setSpecRaw({ ...spec, id: "" });
              }}
            >
              Delete format
            </button>
          )}
          <button type="button" onClick={() => download(`${slug(spec.name)}.aisopach-format.json`, formatFile(spec), "application/json")}>
            Save format to a file
          </button>
          <label className="button">
            Load a format file
            <input
              type="file"
              accept=".json,application/json"
              className="sr"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) loadFile(f);
              }}
            />
          </label>
        </div>
      </section>

      <Step n={1} title="Report">
        <div className="cards">
          {REPORT_KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              className={`card${spec.report === k.id ? " on" : ""}`}
              aria-pressed={spec.report === k.id}
              onClick={() => {
                setViewing(null);
                setSpecRaw((s) => normaliseSpec(applyPreset(s, k.id)));
              }}
            >
              <b>{k.label}</b>
              <small>{k.what}</small>
            </button>
          ))}
        </div>
      </Step>

      <Step n={2} title="Wells, categories and scenarios">
        <WellsStep book={book} setBook={setBook} spec={spec} set={set} cats={cats} />
        <div className="row">
          <fieldset className="field">
            <legend>Price decks and versions to compare (up to four)</legend>
            {[
              { id: "", name: "As the book runs now" },
              ...decks,
              ...versionNames.map((n) => ({ id: `${VERSION_PREFIX}${n}`, name: `Version: ${n}` })),
            ].map((x) => (
              <label key={x.id} className="check">
                <input
                  type="checkbox"
                  checked={spec.scenarios.includes(x.id)}
                  onChange={(e) => {
                    const next = e.target.checked ? [...spec.scenarios, x.id] : spec.scenarios.filter((s) => s !== x.id);
                    set({ scenarios: next.length ? next.slice(0, 4) : [""] });
                  }}
                />{" "}
                {x.name}
              </label>
            ))}
            {!decks.length && <small className="muted">Add price decks on the Prices screen to compare them here.</small>}
          </fieldset>
          {spec.scenarios.length > 1 && (
            <label className="field inline">
              <span>Show scenarios</span>
              <select value={spec.scenarioMode} onChange={(e) => set({ scenarioMode: e.target.value as ScenarioMode })}>
                {(Object.keys(SCENARIO_MODE_LABEL) as ScenarioMode[]).map((k) => (
                  <option key={k} value={k}>
                    {SCENARIO_MODE_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </Step>

      {isPeriodic(spec.report) && (
        <Step n={3} title="Years">
          <div className="row">
            <label className="field inline">
              <span>Years to show</span>
              <input type="number" min={1} max={60} value={spec.years} onChange={(e) => set({ years: +e.target.value })} />
            </label>
            <label className="field inline">
              <span>Of those, shown {spec.quarterly ? "by quarter" : "by month"}</span>
              <input type="number" min={0} max={spec.years} value={spec.monthlyYears} onChange={(e) => set({ monthlyYears: +e.target.value })} />
            </label>
            <label className="check">
              <input type="checkbox" checked={spec.quarterly} onChange={(e) => set({ quarterly: e.target.checked })} /> Quarters instead of months
            </label>
            <label className="field inline">
              <span>Year starts in</span>
              <select value={spec.fiscalStart} onChange={(e) => set({ fiscalStart: +e.target.value })}>
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                    {i === 0 ? " (calendar year)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={spec.remaining} onChange={(e) => set({ remaining: e.target.checked })} /> A "Remaining" line for the life after
            </label>
          </div>
        </Step>
      )}

      <Step n={4} title="Totals and order">
        <div className="row">
          <label className="field inline">
            <span>Print</span>
            <select value={spec.summarize} onChange={(e) => set({ summarize: e.target.value as Summarize })}>
              {(Object.keys(SUMMARIZE_LABEL) as Summarize[]).map((k) => (
                <option key={k} value={k}>
                  {SUMMARIZE_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          {[0, 1, 2].map((i) => (
            <label key={i} className="field inline">
              <span>{i === 0 ? "Subtotal by" : "then by"}</span>
              <select
                value={spec.subtotalBy[i] ?? ""}
                disabled={i > spec.subtotalBy.length}
                onChange={(e) => {
                  const next = [...spec.subtotalBy];
                  if (e.target.value) next[i] = e.target.value as GroupField;
                  else next.splice(i);
                  set({ subtotalBy: next.filter(Boolean) });
                }}
              >
                <option value="">{i === 0 ? "No subtotals" : "Nothing more"}</option>
                {GROUP_FIELDS.map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className="field inline">
            <span>Rank wells by</span>
            <select value={spec.sort.col} onChange={(e) => set({ sort: { ...spec.sort, col: e.target.value } })}>
              {oneLineColumns(spec.pvRates).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={spec.sort.desc} onChange={(e) => set({ sort: { ...spec.sort, desc: e.target.checked } })} /> Highest first
          </label>
        </div>
      </Step>

      <Step n={5} title="Columns">
        {isPeriodic(spec.report) && <PeriodicColumns spec={spec} set={set} />}
        {hasOneLine(spec.report) && <OneLineColumnsEdit spec={spec} set={set} />}
        <div className="row">
          <label className="field inline">
            <span>PV rates (%)</span>
            <input
              defaultValue={spec.pvRates.map((r) => +(r * 100).toFixed(2)).join(", ")}
              key={spec.pvRates.join()}
              onBlur={(e) => {
                const rates = e.target.value
                  .split(/[,\s]+/)
                  .map((x) => parseFloat(x) / 100)
                  .filter((x) => Number.isFinite(x));
                if (rates.length) set({ pvRates: rates });
              }}
            />
          </label>
          {isPeriodic(spec.report) && (
            <label className="field inline">
              <span>Discounted column at (%)</span>
              <input type="number" min={0} max={100} step={0.5} value={+(spec.discountRate * 100).toFixed(2)} onChange={(e) => set({ discountRate: +e.target.value / 100 })} />
            </label>
          )}
        </div>
      </Step>

      <Step n={6} title="Look">
        <div className="row">
          <label className="field inline">
            <span>Money in</span>
            <select value={spec.moneyScale} onChange={(e) => set({ moneyScale: +e.target.value as ExportSpec["moneyScale"] })}>
              <option value={1}>{d.currency}</option>
              <option value={1000}>Thousands (M {d.currency})</option>
              <option value={1000000}>Millions (MM {d.currency})</option>
            </select>
          </label>
          <label className="field inline">
            <span>Volumes in</span>
            <select value={spec.volumeScale} onChange={(e) => set({ volumeScale: +e.target.value as ExportSpec["volumeScale"] })}>
              <option value={1}>Units</option>
              <option value={1000}>Thousands</option>
            </select>
          </label>
          <label className="field inline">
            <span>Decimals</span>
            <input type="number" min={0} max={4} value={spec.decimals} onChange={(e) => set({ decimals: +e.target.value })} />
          </label>
          <label className="field inline">
            <span>Paper</span>
            <select value={spec.layout.size} onChange={(e) => set({ layout: { ...spec.layout, size: e.target.value as PageSize } })}>
              {(Object.keys(PAGE_LABEL) as PageSize[]).map((k) => (
                <option key={k} value={k}>
                  {PAGE_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="field inline">
            <span>Orientation</span>
            <select value={spec.layout.orientation} onChange={(e) => set({ layout: { ...spec.layout, orientation: e.target.value as "portrait" | "landscape" } })}>
              <option value="landscape">Landscape</option>
              <option value="portrait">Portrait</option>
            </select>
          </label>
        </div>
        <div className="row">
          <label className="field inline grow">
            <span>Title block</span>
            <input value={spec.layout.title} placeholder={book.brand?.company || "Your company"} onChange={(e) => set({ layout: { ...spec.layout, title: e.target.value } })} />
          </label>
          <label className="field inline grow">
            <span>Second line</span>
            <input value={spec.layout.subtitle} placeholder="Year-end reserves, as of …" onChange={(e) => set({ layout: { ...spec.layout, subtitle: e.target.value } })} />
          </label>
          <label className="field inline">
            <span>Watermark</span>
            <input value={spec.layout.watermark} placeholder="DRAFT, CONFIDENTIAL…" onChange={(e) => set({ layout: { ...spec.layout, watermark: e.target.value } })} />
          </label>
        </div>
        <div className="row">
          {(
            [
              ["pageNumbers", "Page numbers"],
              ["contents", "Contents on the cover"],
              ["logo", "Company logo"],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="check">
              <input type="checkbox" checked={spec.layout[k]} onChange={(e) => set({ layout: { ...spec.layout, [k]: e.target.checked } })} /> {label}
            </label>
          ))}
          {(
            [
              ["cover", "Cover page"],
              ["assumptions", "Assumptions"],
              ["pvProfile", "PV profile"],
              ["capital", "Capital schedule"],
              ["graph", "Forecast graph"],
              ["notes", "Well notes"],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="check">
              <input type="checkbox" checked={spec.sections[k]} onChange={(e) => set({ sections: { ...spec.sections, [k]: e.target.checked } })} /> {label}
            </label>
          ))}
        </div>
        {!book.brand?.logo && spec.layout.logo && <p className="muted small">Add a logo on the Reports screen to print it on every page.</p>}
      </Step>

      <Step n={7} title="Output">
        <div className="row">
          <label className="field inline">
            <span>Excel layout</span>
            <select value={spec.excel} onChange={(e) => set({ excel: e.target.value as ExportSpec["excel"] })}>
              <option value="perBlock">A sheet per well and total</option>
              <option value="oneSheet">One long sheet (for pivot tables)</option>
            </select>
          </label>
          <button type="button" className="primary" onClick={pdf} disabled={!!busy || !result.blocks.length}>
            PDF
          </button>
          <button type="button" onClick={excel} disabled={!!busy || !result.blocks.length}>
            Excel
          </button>
          <button type="button" onClick={csv} disabled={!!busy || !result.blocks.length}>
            CSV
          </button>
          <button type="button" onClick={all} disabled={!!busy || !result.blocks.length}>
            Everything (ZIP)
          </button>
        </div>
        <p className="muted small">
          The PDF has bookmarks for every well and total, so a reader can jump straight to one. The ZIP adds each well's graph as
          an SVG picture and this format as a file.
        </p>
      </Step>

      <Step n={8} title="Saved runs">
        <div className="row">
          <button
            type="button"
            disabled={!!savedRun || !result.blocks.length}
            onClick={() => {
              const name = window.prompt("Name this run", `${spec.name} ${book.settings.asOf}`)?.trim();
              if (!name) return;
              const run = saveRun(live, name, new Date().toISOString().slice(0, 16).replace("T", " "), book.brand?.company ?? "", newId());
              setBook((b) => ({ ...b, exportRuns: [...(b.exportRuns ?? []), run] }));
              setMsg(`Saved the run "${name}". It keeps today's numbers even when the wells change.`);
            }}
          >
            Save this run
          </button>
          <small className="muted">A saved run keeps its numbers, so the year-end report opens the same next year.</small>
        </div>
        {saved.length > 0 && (
          <table className="grid">
            <thead>
              <tr>
                <th>Run</th>
                <th>Saved</th>
                <th>Report</th>
                <th>Wells</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {saved.map((s) => (
                <tr key={s.id} className={viewing === s.id ? "sel" : ""}>
                  <td>{s.name}</td>
                  <td>{s.created}</td>
                  <td>{REPORT_KINDS.find((k) => k.id === s.result.spec.report)?.label}</td>
                  <td className="num">{s.result.wellNames.length}</td>
                  <td>
                    <button type="button" className="link" onClick={() => setViewing(s.id)}>
                      Open
                    </button>{" "}
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        if (viewing === s.id) setViewing(null);
                        setBook((b) => ({ ...b, exportRuns: (b.exportRuns ?? []).filter((x) => x.id !== s.id) }));
                      }}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Step>

      <Preview r={result} onOpen={onOpen} groups={groups.length} />
    </>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <details className="panel" open={n <= 2}>
      <summary>
        <b>
          {n}. {title}
        </b>
      </summary>
      {children}
    </details>
  );
}

function WellsStep({ book, setBook, spec, set, cats }: { book: Book; setBook: Props["setBook"]; spec: ExportSpec; set: (p: Partial<ExportSpec>) => void; cats: ResourceCategory[] }) {
  const [q, setQ] = useState("");
  const groups = book.reportGroups ?? [];
  const ticked = new Set(spec.wells.ids ?? []);
  const list = book.cases.filter((c) => !q.trim() || `${c.name} ${c.api} ${c.lease} ${c.field ?? ""} ${c.operator}`.toLowerCase().includes(q.trim().toLowerCase()));
  const pick = (p: WellPick) => set({ wells: { ...spec.wells, pick: p } });
  const flag = (id: string, k: keyof ReportFlags, v: boolean) =>
    setBook((b) => ({ ...b, cases: b.cases.map((c) => (c.id === id ? { ...c, report: { ...(c.report ?? {}), [k]: v } } : c)) }));
  return (
    <>
      <div className="row">
        {(
          [
            ["all", "Every well"],
            ["group", "A report group"],
            ["ticked", "The wells ticked below"],
            ["filter", "Wells matching text"],
          ] as [WellPick, string][]
        ).map(([k, label]) => (
          <label key={k} className="check">
            <input type="radio" name="wellpick" checked={spec.wells.pick === k} onChange={() => pick(k)} /> {label}
          </label>
        ))}
      </div>
      {spec.wells.pick === "group" && (
        <div className="row">
          <label className="field inline">
            <span>Group</span>
            <select value={spec.wells.groupId ?? ""} onChange={(e) => set({ wells: { ...spec.wells, groupId: e.target.value } })}>
              <option value="">Choose…</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} ({g.ids.length})
                </option>
              ))}
            </select>
          </label>
          {!groups.length && <small className="muted">Tick wells below and save them as a group.</small>}
          {spec.wells.groupId && (
            <button
              type="button"
              className="link"
              onClick={() => {
                setBook((b) => ({ ...b, reportGroups: (b.reportGroups ?? []).filter((g) => g.id !== spec.wells.groupId) }));
                set({ wells: { ...spec.wells, groupId: null } });
              }}
            >
              Delete this group
            </button>
          )}
        </div>
      )}
      {spec.wells.pick === "filter" && (
        <label className="field inline">
          <span>Text</span>
          <input value={spec.wells.filter ?? ""} placeholder="lease, field, operator, county…" onChange={(e) => set({ wells: { ...spec.wells, filter: e.target.value } })} />
        </label>
      )}
      <fieldset className="field checkrow">
        <legend>Categories</legend>
        {cats.map((k) => (
          <label key={k} className="check">
            <input
              type="checkbox"
              checked={!spec.cats || spec.cats.includes(k)}
              onChange={(e) => {
                const now = spec.cats ?? cats;
                const next = e.target.checked ? [...now, k] : now.filter((x) => x !== k);
                set({ cats: next.length === cats.length ? null : next });
              }}
            />{" "}
            {k}
          </label>
        ))}
      </fieldset>
      <details>
        <summary>Pick wells, save a report group, and set how each well shows ({book.cases.length} wells)</summary>
        <div className="row">
          <label className="field inline grow">
            <span>Find</span>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="name, API, lease, field, operator" />
          </label>
          <button type="button" onClick={() => set({ wells: { ...spec.wells, ids: [...new Set([...(spec.wells.ids ?? []), ...list.map((c) => c.id)])] } })}>
            Tick all shown
          </button>
          <button type="button" onClick={() => set({ wells: { ...spec.wells, ids: [] } })}>
            Clear ticks
          </button>
          <button
            type="button"
            disabled={!ticked.size}
            onClick={() => {
              const name = window.prompt("Name the report group", "My group")?.trim();
              if (!name) return;
              const id = newId();
              setBook((b) => ({ ...b, reportGroups: [...(b.reportGroups ?? []), { id, name, ids: [...ticked] }] }));
              set({ wells: { ...spec.wells, pick: "group", groupId: id } });
            }}
          >
            Save ticked as a report group
          </button>
        </div>
        <div className="scroll tall">
          <table className="grid">
            <thead>
              <tr>
                <th>Tick</th>
                <th>Well</th>
                <th>Category</th>
                {(Object.keys(FLAG_LABEL) as (keyof ReportFlags)[]).map((k) => (
                  <th key={k}>{FLAG_LABEL[k]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Tick ${c.name}`}
                      checked={ticked.has(c.id)}
                      onChange={(e) =>
                        set({ wells: { ...spec.wells, ids: e.target.checked ? [...ticked, c.id] : [...ticked].filter((x) => x !== c.id) } })
                      }
                    />
                  </td>
                  <td>{c.name}</td>
                  <td>{c.category}</td>
                  {(Object.keys(FLAG_LABEL) as (keyof ReportFlags)[]).map((k) => (
                    <td key={k}>
                      <input type="checkbox" aria-label={`${FLAG_LABEL[k]}: ${c.name}`} checked={!!c.report?.[k]} onChange={(e) => flag(c.id, k, e.target.checked)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

function ColumnList({ items, label, onChange }: { items: string[]; label: (id: string) => string; onChange: (next: string[]) => void }) {
  const move = (i: number, by: number) => {
    const next = [...items];
    const [x] = next.splice(i, 1);
    next.splice(Math.max(0, Math.min(next.length, i + by)), 0, x!);
    onChange(next);
  };
  return (
    <ol className="collist">
      {items.map((id, i) => (
        <li key={id}>
          <span>{label(id)}</span>{" "}
          <button type="button" className="link" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
            ↑
          </button>
          <button type="button" className="link" disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
            ↓
          </button>
          <button type="button" className="link" onClick={() => onChange(items.filter((x) => x !== id))} aria-label="Remove">
            ✕
          </button>
        </li>
      ))}
    </ol>
  );
}

function PeriodicColumns({ spec, set }: { spec: ExportSpec; set: (p: Partial<ExportSpec>) => void }) {
  const [stream, setStream] = useState(STREAMS[0]!.id);
  const s = STREAMS.find((x) => x.id === stream)!;
  const [basis, setBasis] = useState<Basis>("net");
  const [running, setRunning] = useState(false);
  const b = s.bases.includes(basis) ? basis : s.bases[0]!;
  const groups = [...new Set(STREAMS.map((x) => x.group))];
  return (
    <>
      <h3>Cash-flow table columns</h3>
      <ColumnList items={spec.columns} label={(id) => parseColumn(id, spec.discountRate)?.label ?? id} onChange={(columns) => set({ columns })} />
      <div className="row">
        <label className="field inline">
          <span>Add</span>
          <select value={stream} onChange={(e) => setStream(e.target.value)}>
            {groups.map((g) => (
              <optgroup key={g} label={g}>
                {STREAMS.filter((x) => x.group === g).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {s.bases.length > 1 && (
          <label className="field inline">
            <span>Basis</span>
            <select value={b} onChange={(e) => setBasis(e.target.value as Basis)}>
              {s.bases.map((x) => (
                <option key={x} value={x}>
                  {BASIS_LABEL[x]}
                </option>
              ))}
            </select>
          </label>
        )}
        {s.agg === "sum" && (
          <label className="check">
            <input type="checkbox" checked={running} onChange={(e) => setRunning(e.target.checked)} /> Running total
          </label>
        )}
        <button
          type="button"
          onClick={() => {
            const id = columnId(s.id, b, running && s.agg === "sum");
            if (!spec.columns.includes(id)) set({ columns: [...spec.columns, id] });
          }}
        >
          Add column
        </button>
      </div>
    </>
  );
}

function OneLineColumnsEdit({ spec, set }: { spec: ExportSpec; set: (p: Partial<ExportSpec>) => void }) {
  const all = oneLineColumns(spec.pvRates);
  const [add, setAdd] = useState(all[0]!.id);
  const groups = [...new Set(all.map((c) => c.group))];
  return (
    <>
      <h3>One-liner columns</h3>
      <ColumnList items={spec.oneline} label={(id) => all.find((c) => c.id === id)?.label ?? `${id} (not available)`} onChange={(oneline) => set({ oneline })} />
      <div className="row">
        <label className="field inline">
          <span>Add</span>
          <select value={add} onChange={(e) => setAdd(e.target.value)}>
            {groups.map((g) => (
              <optgroup key={g} label={g}>
                {all
                  .filter((c) => c.group === g)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => !spec.oneline.includes(add) && set({ oneline: [...spec.oneline, add] })}>
          Add column
        </button>
      </div>
    </>
  );
}

/** What the export will hold, on screen: the one-liner (click a well to open its cash flow) or each block's table. */
function Preview({ r, onOpen, groups }: { r: ExportResult; onOpen: (id: string) => void; groups: number }) {
  const d = getDisplay();
  const [open, setOpen] = useState<number | null>(null);
  const [limit, setLimit] = useState(40);
  const [pick, setPick] = useState(0);
  const multi = r.scenarioNames.length > 1;
  const title = (b: Block) => `${b.title}${multi ? ` · ${b.scenario}` : ""}`;
  const table = (b: Block) => (
    <div className="scroll">
      <table className="grid report-table">
        <thead>
          <tr>
            <th>Period</th>
            {r.cols.map((c) => (
              <th key={c.id} className="num">
                {scaledHeader(c.label, c.stream.kind, d, r.spec)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...r.periods, { key: "T", label: "Total" }].map((p) => (
            <tr key={p.key} className={p.key === "T" ? "sub-total" : ""}>
              <td>{p.label}</td>
              {r.cols.map((c) => (
                <td key={c.id} className="num">
                  {scaledText(c.stream.kind, b.table[p.key]?.[c.id], d, r.spec)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <section className="panel">
      <h2>Preview</h2>
      <Answer>
        {r.wells.length} well{r.wells.length === 1 ? "" : "s"}, {r.blocks.length} line{r.blocks.length === 1 ? "" : "s"} or page{r.blocks.length === 1 ? "" : "s"}
        {multi ? `, ${r.scenarioNames.length} scenarios` : ""}
        {groups ? `, ${groups} report group${groups === 1 ? "" : "s"} saved` : ""}.
      </Answer>
      {r.warnings.map((w) => (
        <p key={w} className="warn small">
          {w}
        </p>
      ))}
      {!r.blocks.length && <p className="muted">No wells match these choices.</p>}
      {hasOneLine(r.spec.report) && r.blocks.length > 0 && (
        <div className="scroll">
          <table className="grid report-table">
            <thead>
              <tr>
                <th>Well or total</th>
                {r.line.map((c) => (
                  <th key={c.id} className={c.kind === "text" ? "" : "num"}>
                    {scaledHeader(c.label, c.kind, d, r.spec)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.blocks.slice(0, limit).map((b, i) => (
                <Fragment key={i}>
                  <tr className={b.kind === "well" ? "" : "sub-total"}>
                    <td style={{ paddingLeft: `${0.4 + b.level * 0.9}rem` }}>
                      {r.spec.report === "combo" ? (
                        <button type="button" className="link" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                          {open === i ? "▾" : "▸"} {title(b)}
                        </button>
                      ) : b.kind === "well" && b.ids[0] ? (
                        <button type="button" className="link" onClick={() => onOpen(b.ids[0]!)}>
                          {title(b)}
                        </button>
                      ) : (
                        title(b)
                      )}
                    </td>
                    {r.line.map((c) => (
                      <td key={c.id} className={c.kind === "text" ? "" : "num"}>
                        {scaledText(c.kind, b.line[c.id] as number | string, d, r.spec)}
                      </td>
                    ))}
                  </tr>
                  {open === i && (
                    <tr>
                      <td colSpan={r.line.length + 1}>{table(b)}</td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {r.blocks.length > limit && (
            <button type="button" onClick={() => setLimit(r.blocks.length)}>
              Show all {r.blocks.length} lines
            </button>
          )}
        </div>
      )}
      {isPeriodic(r.spec.report) && r.spec.report !== "combo" && r.blocks.length > 0 && (
        <>
          <label className="field inline">
            <span>Page</span>
            <select value={Math.min(pick, r.blocks.length - 1)} onChange={(e) => setPick(+e.target.value)}>
              {r.blocks.map((b, i) => (
                <option key={i} value={i}>
                  {title(b)}
                </option>
              ))}
            </select>
          </label>
          {table(r.blocks[Math.min(pick, r.blocks.length - 1)]!)}
        </>
      )}
    </section>
  );
}
