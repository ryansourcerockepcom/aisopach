// Lays an export (exportsuite.ts) out on PDF pages: a cover with contents, the assumptions, the one-liner, then a
// page per well or total with its cash-flow table, and optionally its graph, PV profile, capital and notes.
// Tables too wide for the page split into bands that repeat the first column, the way PHDWin's wide reports do.

import { monthIndex } from "./engine/engine.ts";
import { type Block, type ExportResult, type GraphSeries, hasOneLine, isPeriodic, REPORT_KINDS, scaledHeader, scaledText } from "./exportsuite.ts";
import type { Display } from "./format.ts";
import { DISCLAIMER_BRIEF, DISCLAIMER_PARAS, DISCLAIMER_SHORT, DISCLAIMER_TITLE } from "./disclaimers.ts";
import { fitText, type JpegImage, pageBox, PdfDoc, type RGB, textWidth } from "./pdf.ts";
import type { Kind } from "./reports.ts";

export interface PdfExtras {
  company: string;
  /** The company logo as a JPEG, printed at the top left of every page. */
  logo?: JpegImage | null;
  /** Prices, taxes and costs behind the numbers, as label and value. */
  assumptions?: [string, string][];
  /** One line on the basis: standard, effective date, deck. */
  basis?: string;
  /** Graph series for each well, by id. */
  graphs?: Map<string, GraphSeries[]>;
  /** The evaluator's notes for each well, by id. */
  notes?: Map<string, string>;
  /** Extra facts printed under a well's name (API, lease, category, interest). */
  facts?: Map<string, string>;
  generated: string;
  units: string;
}

const M = 36;
const GREY: RGB = [0.45, 0.45, 0.45];
const BAND: RGB = [0.93, 0.95, 0.97];
const SUB: RGB = [0.88, 0.91, 0.95];
const COLORS: Record<string, RGB> = { Oil: [0.1, 0.55, 0.2], Gas: [0.8, 0.15, 0.15], Water: [0.15, 0.35, 0.8] };

interface TCol {
  head: string;
  kind: Kind;
  get: (rowIndex: number) => string;
  width: number;
  align: "left" | "right";
}
interface TRow {
  style: "body" | "sub" | "grand" | "head";
  indent: number;
}

class Writer {
  doc: PdfDoc;
  w: number;
  h: number;
  y = 0;
  pages: number[] = [];
  private r: ExportResult;
  private x: PdfExtras;
  constructor(r: ExportResult, x: PdfExtras) {
    this.r = r;
    this.x = x;
    const [w, h] = pageBox(r.spec.layout.size, r.spec.layout.orientation);
    this.w = w;
    this.h = h;
    this.doc = new PdfDoc(r.spec.layout.title || REPORT_KINDS.find((k) => k.id === r.spec.report)!.label, x.company);
  }
  get bottom() {
    return this.h - M - 18;
  }
  newPage(): number {
    const p = this.doc.addPage(this.w, this.h);
    this.pages.push(p);
    const s = this.r.spec.layout;
    let left = M;
    if (s.logo && this.x.logo) {
      const lh = 26;
      const lw = Math.min(110, (this.x.logo.width / this.x.logo.height) * lh);
      const id = this.logoId ?? (this.logoId = this.doc.addImage(this.x.logo));
      this.doc.image(id, M, M - 6, lw, lh);
      left = M + lw + 10;
    }
    const title = s.title || this.x.company || "Reserves and economics";
    this.doc.text(left, M + 4, fitText(title, this.w - left - M - 180, 12, true), { size: 12, bold: true });
    const sub = s.subtitle || REPORT_KINDS.find((k) => k.id === this.r.spec.report)!.label;
    this.doc.text(left, M + 17, fitText(sub, this.w - left - M - 180, 8), { size: 8, color: GREY });
    this.doc.text(this.w - M, M + 4, `Effective ${this.r.asOf}`, { size: 8, align: "right" });
    this.doc.text(this.w - M, M + 15, this.x.units, { size: 7, align: "right", color: GREY });
    this.doc.line(M, M + 24, this.w - M, M + 24, 0.75);
    if (s.watermark) this.doc.watermark(s.watermark);
    this.y = M + 38;
    return p;
  }
  private logoId: number | null = null;
  need(h: number) {
    if (this.y + h > this.bottom) this.newPage();
  }
  heading(s: string, size = 11) {
    this.need(size + 14);
    this.doc.text(M, this.y + size, fitText(s, this.w - 2 * M, size, true), { size, bold: true });
    this.y += size + 8;
  }
  para(s: string, size = 8, color: RGB = [0, 0, 0]) {
    const words = s.split(/\s+/);
    let line = "";
    const flush = () => {
      if (!line) return;
      this.need(size + 4);
      this.doc.text(M, this.y + size, line, { size, color });
      this.y += size + 3;
      line = "";
    };
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (textWidth(next, size) > this.w - 2 * M) {
        flush();
        line = w;
      } else line = next;
    }
    flush();
    this.y += 3;
  }

  /** A table: columns sized to their contents, split into bands across the page, the header repeated on each page. */
  table(cols: TCol[], rows: TRow[], size = 7) {
    if (!rows.length) return;
    const avail = this.w - 2 * M;
    const first = cols[0]!;
    const rest = cols.slice(1);
    const bands: TCol[][] = [];
    let cur: TCol[] = [];
    let used = first.width;
    for (const c of rest) {
      if (cur.length && used + c.width > avail) {
        bands.push(cur);
        cur = [];
        used = first.width;
      }
      cur.push(c);
      used += c.width;
    }
    bands.push(cur);
    const lh = size + 3.5;
    for (const band of bands) {
      const all = [first, ...band];
      const spare = Math.max(0, avail - all.reduce((a, c) => a + c.width, 0));
      const widths = all.map((c, i) => c.width + (i === 0 ? 0 : spare / Math.max(1, band.length)));
      const lines = all.map((c, i) => wrapHead(c.head, widths[i]! - 4, size));
      const headH = Math.max(...lines.map((l) => l.length)) * (size + 1) + 5;
      const header = () => {
        this.need(headH + lh * 2);
        this.doc.rect(M, this.y, avail, headH, BAND);
        let x = M;
        all.forEach((c, i) => {
          const ls = lines[i]!;
          ls.forEach((l, j) => {
            const ty = this.y + headH - 3 - (ls.length - 1 - j) * (size + 1);
            this.doc.text(c.align === "right" ? x + widths[i]! - 2 : x + 2, ty, l, { size, bold: true, align: c.align });
          });
          x += widths[i]!;
        });
        this.y += headH + 2;
      };
      header();
      rows.forEach((row, ri) => {
        if (this.y + lh > this.bottom) {
          this.newPage();
          header();
        }
        const bold = row.style !== "body";
        if (row.style === "sub") this.doc.rect(M, this.y - 1, avail, lh, SUB);
        if (row.style === "grand") {
          this.doc.line(M, this.y - 1, M + avail, this.y - 1, 0.75);
          this.doc.line(M, this.y + lh, M + avail, this.y + lh, 0.75);
        }
        let x = M;
        all.forEach((c, i) => {
          const pad = i === 0 ? 2 + row.indent * 8 : 2;
          const s = fitText(c.get(ri), widths[i]! - pad - 2, size, bold);
          this.doc.text(c.align === "right" ? x + widths[i]! - 2 : x + pad, this.y + size, s, { size, bold, align: c.align });
          x += widths[i]!;
        });
        this.y += lh;
      });
      this.y += 8;
    }
  }

  footers() {
    const n = this.pages.length;
    this.pages.forEach((p, i) => {
      if (this.r.spec.layout.pageNumbers) this.doc.text(this.w - M, this.h - M + 6, `Page ${i + 1} of ${n}`, { size: 7, align: "right", color: GREY }, p);
      this.doc.text(M, this.h - M - 4, fitText(DISCLAIMER_BRIEF, this.w - 2 * M, 6), { size: 6, color: GREY }, p);
      this.doc.text(M, this.h - M + 6, `${this.x.company ? `${this.x.company} · ` : ""}Prepared with AIsopach Forecast · ${this.x.generated}`, { size: 7, color: GREY }, p);
    });
  }
}

function wrapHead(s: string, width: number, size: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const w of s.split(" ")) {
    const next = line ? `${line} ${w}` : w;
    if (line && textWidth(next, size, true) > width) {
      out.push(line);
      line = w;
    } else line = next;
  }
  if (line) out.push(line);
  return out.slice(0, 4).map((l) => fitText(l, width, size, true));
}

function colWidth(head: string, values: string[], size: number, min = 34): number {
  const longestWord = Math.max(...head.split(" ").map((w) => textWidth(w, size, true)));
  const v = Math.max(0, ...values.map((s) => textWidth(s, size)));
  return Math.max(min, Math.ceil(Math.max(longestWord, v) + 8));
}

/** A semi-log rate-time graph drawn in PDF lines. */
function drawGraph(doc: PdfDoc, x: number, y: number, w: number, h: number, series: GraphSeries[]) {
  const pts = series.flatMap((s) => [...s.history, ...s.forecast]).filter((p) => p.rate > 0);
  doc.rect(x, y, w, h, null, [0.2, 0.2, 0.2], 0.6);
  if (!pts.length) {
    doc.text(x + w / 2, y + h / 2, "No production to plot", { size: 8, align: "center", color: GREY });
    return;
  }
  const months = pts.map((p) => p.month).sort();
  const m0 = months[0]!;
  const span = Math.max(1, monthIndex(m0, months[months.length - 1]!));
  const lo = Math.floor(Math.log10(Math.min(...pts.map((p) => p.rate))));
  let hi = Math.ceil(Math.log10(Math.max(...pts.map((p) => p.rate))));
  if (hi === lo) hi++;
  const X = (m: string) => x + (monthIndex(m0, m) / span) * w;
  const Y = (v: number) => y + (1 - (Math.log10(v) - lo) / (hi - lo)) * h;
  for (let e = lo; e <= hi; e++) {
    const yy = Y(10 ** e);
    doc.line(x, yy, x + w, yy, 0.3, [0.8, 0.8, 0.8]);
    doc.text(x - 3, yy + 2.5, (10 ** e).toLocaleString("en-US"), { size: 6, align: "right" });
  }
  const y0 = +m0.slice(0, 4);
  const y1 = +months[months.length - 1]!.slice(0, 4);
  const step = Math.max(1, Math.ceil((y1 - y0) / 12));
  for (let yr = y0 + 1; yr <= y1; yr += step) {
    const xx = X(`${yr}-01`);
    doc.line(xx, y, xx, y + h, 0.3, [0.88, 0.88, 0.88]);
    doc.text(xx, y + h + 8, String(yr), { size: 6, align: "center" });
  }
  series.forEach((s, i) => {
    const c = COLORS[s.label] ?? [0.3, 0.3, 0.3];
    doc.dots(s.history.filter((p) => p.rate > 0).map((p) => [X(p.month), Y(p.rate)]), 0.9, c);
    doc.polyline(s.forecast.filter((p) => p.rate > 0).map((p) => [X(p.month), Y(p.rate)]), 1.2, c);
    doc.rect(x + 8 + i * 60, y + 6, 6, 6, c);
    doc.text(x + 17 + i * 60, y + 11.5, s.label, { size: 7 });
  });
}

/** The whole export as a PDF file. */
export function exportPdf(r: ExportResult, d: Display, x: PdfExtras): Uint8Array {
  const wr = new Writer(r, x);
  const spec = r.spec;
  const multi = r.scenarioNames.length > 1;
  const kindLabel = REPORT_KINDS.find((k) => k.id === spec.report)!.label;
  const contents: { title: string; page: number }[] = [];
  const mark = (title: string, level: number) => {
    wr.doc.bookmark(title, level, wr.y - 12);
    if (level <= 1) contents.push({ title: `${"   ".repeat(level)}${title}`, page: wr.pages.length });
  };

  // Cover.
  let coverPage = -1;
  if (spec.sections.cover) {
    coverPage = wr.newPage();
    wr.doc.bookmark("Cover", 0, 0);
    wr.y += 30;
    wr.doc.text(M, wr.y, spec.layout.title || x.company || "Reserves and economics", { size: 22, bold: true });
    wr.y += 24;
    wr.doc.text(M, wr.y, kindLabel, { size: 13, color: GREY });
    wr.y += 26;
    const facts: [string, string][] = [
      ["Effective date", r.asOf],
      ["Wells", String(r.wells.length)],
      ["Scenarios", r.scenarioNames.join(", ")],
      ["Years shown", `${spec.years}${spec.monthlyYears ? `, the first ${spec.monthlyYears} ${spec.quarterly ? "by quarter" : "by month"}` : ""}${spec.remaining ? ", then the remaining life" : ""}`],
      ["Units", x.units],
      ["Prepared", x.generated],
    ];
    if (x.basis) facts.splice(1, 0, ["Basis", x.basis]);
    for (const [k, v] of facts) {
      wr.doc.text(M, wr.y, k, { size: 9, bold: true });
      wr.doc.text(M + 110, wr.y, fitText(v, wr.w - 2 * M - 110, 9), { size: 9 });
      wr.y += 14;
    }
    for (const w of r.warnings) {
      wr.y += 4;
      wr.para(w, 8, [0.6, 0.2, 0.1]);
    }
    wr.y += 6;
    wr.para(DISCLAIMER_SHORT, 8, [0.6, 0.2, 0.1]);
    wr.y += 10;
  }
  const contentsY = wr.y;

  // Assumptions.
  if (spec.sections.assumptions && x.assumptions?.length) {
    wr.newPage();
    mark("Assumptions", 0);
    wr.heading("Assumptions");
    const a = x.assumptions;
    wr.table(
      [
        { head: "Item", kind: "text", width: 200, align: "left", get: (i) => a[i]![0] },
        { head: "Value", kind: "text", width: Math.min(wr.w - 2 * M - 200, 360), align: "left", get: (i) => a[i]![1] },
      ],
      a.map(() => ({ style: "body", indent: 0 })),
      8,
    );
  }

  // One-liner.
  if (hasOneLine(spec.report)) {
    wr.newPage();
    mark(spec.report === "summary" ? "Reserves summary" : "One-liner", 0);
    wr.heading(spec.report === "summary" ? "Reserves summary" : "One line per well");
    const bl = r.blocks;
    const size = 7;
    const titleText = (b: Block) => `${b.title}${multi ? ` · ${b.scenario}` : ""}`;
    const cols: TCol[] = [
      { head: "Well or total", kind: "text", align: "left", width: 0, get: (i) => titleText(bl[i]!) },
      ...r.line.map((c) => {
        const head = scaledHeader(c.label, c.kind, d, spec);
        const get = (i: number) => scaledText(c.kind, bl[i]!.line[c.id] as number | string, d, spec);
        return { head, kind: c.kind, align: (c.kind === "text" ? "left" : "right") as "left" | "right", width: 0, get };
      }),
    ];
    cols[0]!.width = Math.min(180, colWidth("Well or total", bl.map((b) => titleText(b)), size, 80) + 16);
    for (const c of cols.slice(1)) c.width = Math.min(120, colWidth(c.head, bl.map((_, i) => c.get(i)), size));
    wr.table(
      cols,
      bl.map((b) => ({ style: b.kind === "well" ? "body" : b.kind === "grand" ? "grand" : "sub", indent: b.level })),
      size,
    );
  }

  // Cash-flow pages.
  if (isPeriodic(spec.report)) {
    const size = 7;
    let lastPath = "";
    for (const b of r.blocks) {
      wr.newPage();
      const title = `${b.title}${multi ? ` · ${b.scenario}` : ""}`;
      // Bookmarks follow the subtotal tree: a group's wells sit under it.
      const path = b.path.join(" › ");
      if (b.kind === "well" && path && path !== lastPath) {
        mark(path, 0);
        lastPath = path;
      }
      mark(title, b.kind === "well" && path ? 1 : 0);
      wr.heading(title, 12);
      const fact = b.kind === "well" ? x.facts?.get(b.ids[0]!) : `${b.ids.length} well${b.ids.length === 1 ? "" : "s"}`;
      if (fact) wr.para(fact, 8, GREY);
      if (spec.sections.graph && b.kind === "well") {
        const g = x.graphs?.get(b.ids[0]!);
        if (g) {
          const gh = Math.min(200, (wr.h - 2 * M) * 0.32);
          wr.need(gh + 20);
          drawGraph(wr.doc, M + 30, wr.y, wr.w - 2 * M - 30, gh, g);
          wr.y += gh + 18;
        }
      }
      const periods = [...r.periods.map((p) => ({ key: p.key, label: p.label })), { key: "T", label: "Total" }];
      const cols: TCol[] = [
        { head: "Period", kind: "text", align: "left", width: 54, get: (i) => periods[i]!.label },
        ...r.cols.map((c) => {
          const head = scaledHeader(c.label, c.stream.kind, d, spec);
          const get = (i: number) => scaledText(c.stream.kind, b.table[periods[i]!.key]?.[c.id], d, spec);
          return { head, kind: c.stream.kind, align: "right" as const, width: 0, get };
        }),
      ];
      for (const c of cols.slice(1)) c.width = colWidth(c.head, periods.map((_, i) => c.get(i)), size, 38);
      wr.table(
        cols,
        periods.map((p) => ({ style: p.key === "T" ? "grand" : "body", indent: 0 })),
        size,
      );
      if (spec.sections.pvProfile && b.pvProfile.length) {
        const pv = b.pvProfile;
        wr.need(40);
        wr.doc.text(M, wr.y + 8, "Present worth profile", { size: 8, bold: true });
        wr.y += 12;
        wr.table(
          [
            { head: "Rate", kind: "text", align: "left", width: 54, get: () => scaledHeader("PV", "money", d, spec) },
            ...pv.map((p) => ({
              head: `${+(p.rate * 100).toFixed(2)}%`,
              kind: "money" as Kind,
              align: "right" as const,
              width: Math.max(44, textWidth(scaledText("money", p.pv, d, spec), size) + 10),
              get: () => scaledText("money", p.pv, d, spec),
            })),
          ],
          [{ style: "body", indent: 0 }],
          size,
        );
      }
      if (spec.sections.capital && b.capital.length) {
        const cap = b.capital;
        wr.need(30);
        wr.doc.text(M, wr.y + 8, "Capital schedule (company share)", { size: 8, bold: true });
        wr.y += 12;
        wr.table(
          [
            { head: "Month", kind: "text", align: "left", width: 54, get: (i) => cap[i]!.month },
            { head: scaledHeader("Amount", "money", d, spec), kind: "money", align: "right", width: 80, get: (i) => scaledText("money", cap[i]!.usd, d, spec) },
            { head: "What", kind: "text", align: "left", width: 220, get: (i) => cap[i]!.note },
          ],
          cap.map(() => ({ style: "body", indent: 0 })),
          size,
        );
      }
      if (spec.sections.notes && b.kind === "well") {
        const n = x.notes?.get(b.ids[0]!);
        if (n?.trim()) {
          wr.need(24);
          wr.doc.text(M, wr.y + 8, "Notes", { size: 8, bold: true });
          wr.y += 12;
          wr.para(n, 8);
        }
      }
    }
  }

  if (!wr.pages.length) {
    wr.newPage();
    wr.para("Nothing to report: no wells matched the choices.");
  }
  // The full notice, always on its own last page.
  wr.newPage();
  mark("Important notice", 0);
  wr.heading(DISCLAIMER_TITLE);
  for (const p of DISCLAIMER_PARAS) wr.para(p, 9);

  // Contents on the cover, now that page numbers are known.
  if (coverPage >= 0 && spec.layout.contents && contents.length) {
    let y = contentsY;
    wr.doc.text(M, y, "Contents", { size: 11, bold: true }, coverPage);
    y += 14;
    const room = Math.floor((wr.h - M - 30 - y) / 11);
    const shown = contents.length > room ? contents.slice(0, Math.max(0, room - 1)) : contents;
    for (const c of shown) {
      wr.doc.text(M, y, fitText(c.title, wr.w - 2 * M - 60, 8), { size: 8 }, coverPage);
      wr.doc.text(wr.w - M, y, String(c.page), { size: 8, align: "right" }, coverPage);
      wr.doc.line(M, y + 2.5, wr.w - M, y + 2.5, 0.2, [0.85, 0.85, 0.85], [1, 2], coverPage);
      y += 11;
    }
    if (shown.length < contents.length)
      wr.doc.text(M, y, `…and ${contents.length - shown.length} more: use the bookmarks beside the pages.`, { size: 8, color: GREY }, coverPage);
  }
  wr.footers();
  return wr.doc.build();
}

