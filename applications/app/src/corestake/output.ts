// Reports, statements, letters and certificates as files: PDF, Excel and CSV. Every one carries the disclosures.

import { DISCLAIMER_BRIEF, DISCLAIMER_PARAS, DISCLAIMER_TITLE, disclaimerCsvLines } from "../disclaimers.ts";
import { type Orientation, pageBox, type PageSize, PdfDoc, type RGB, textWidth } from "../pdf.ts";
import { type XCell, xlsx, type XSheet } from "../xlsx.ts";
import { exercisable, interest, outstanding, replay, type Security, verify, vestedOf } from "./ledger.ts";
import { capTable } from "./ledger.ts";
import { longDate } from "./dates.ts";
import type { Holder, Ledgerbook, Message } from "./model.ts";
import { type Context, fill, values } from "./messages.ts";
import { type Ask, className, nameOf, REPORTS, runReport, SEC_KIND, secLabel, show, type Table, totalRow } from "./reports.ts";

export const VIOLET: RGB = [0.44, 0.25, 0.74];
const INK: RGB = [0.1, 0.1, 0.14];
const SOFT: RGB = [0.42, 0.42, 0.48];
const RULE: RGB = [0.8, 0.79, 0.85];
const BAND: RGB = [0.965, 0.955, 0.985];

/** Text cut into lines that fit. Words longer than a line are broken. */
export function wrap(s: string, width: number, size: number, bold = false): string[] {
  const out: string[] = [];
  for (const para of s.split("\n")) {
    let line = /^\s*/.exec(para)![0];
    let empty = true;
    for (let word of para.trim().split(/\s+/)) {
      const next = empty ? line + word : `${line} ${word}`;
      if (textWidth(next, size, bold) <= width) {
        line = next;
        empty = false;
        continue;
      }
      if (!empty) out.push(line);
      while (textWidth(word, size, bold) > width && word.length > 1) {
        let n = word.length - 1;
        while (n > 1 && textWidth(word.slice(0, n), size, bold) > width) n--;
        out.push(word.slice(0, n));
        word = word.slice(n);
      }
      line = word;
      empty = false;
    }
    out.push(line);
  }
  return out;
}
const isNumber = (k: string) => k === "int" || k === "money" || k === "price" || k === "pct" || k === "decimal";

export interface PdfOptions {
  size?: PageSize;
  orientation?: Orientation;
  title?: string;
  watermark?: string;
  /** A front page with a list of what is inside. */
  cover?: boolean;
}
export function tablesPdf(book: Ledgerbook, tables: Table[], on: string, o: PdfOptions = {}): Uint8Array {
  const title = o.title ?? tables[0]?.title ?? "Report";
  const doc = new PdfDoc(title, book.company.name);
  const M = 36;
  const S = 7.5;
  const LH = 9.5;
  const starts: number[] = [];
  const [cw, ch] = pageBox(o.size ?? "letter", o.orientation ?? "landscape");
  if (o.cover) {
    doc.addPage(cw, ch);
    doc.rect(0, 0, cw, 9, VIOLET);
    doc.text(M, 80, book.company.name, { size: 13, color: SOFT });
    doc.text(M, 108, title, { size: 24, bold: true, color: INK });
    doc.text(M, 128, longDate(on), { size: 11, color: SOFT });
  }
  for (const t of tables) {
    const total = totalRow(t);
    const body = t.rows.map((r) => r.map((v, i) => show(v, t.cols[i]!.kind)));
    const foot = total?.map((v, i) => show(v, t.cols[i]!.kind));
    // As wide as the widest word needs, up to a limit; long text gets what is left.
    const want = t.cols.map((c, i) => {
      const widest = Math.max(textWidth(c.head, S, true) * (c.head.length > 14 ? 0.6 : 1), ...body.map((r) => textWidth(r[i] ?? "", S)), textWidth(foot?.[i] ?? "", S, true)) + 9;
      return Math.min(widest, c.kind === "long" ? 260 : isNumber(c.kind) || c.kind === "date" ? 110 : 150);
    });
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    const needs = sum(want);
    const size: PageSize = o.size ?? (needs > 1050 ? "tabloid" : needs > 760 ? "legal" : "letter");
    const [W, H] = pageBox(size, o.orientation ?? (needs < 540 ? "portrait" : "landscape"));
    const avail = W - 2 * M;
    const flex = t.cols.map((c) => !isNumber(c.kind) && c.kind !== "date");
    let widths = want;
    if (needs > avail) {
      const fixed = sum(want.filter((_, i) => !flex[i]));
      const soft = needs - fixed;
      const k = Math.max(0.35, (avail - fixed) / Math.max(1, soft));
      widths = want.map((w, i) => (flex[i] ? w * k : w));
      const over = avail / sum(widths);
      if (over < 1) widths = widths.map((w) => w * over);
    } else widths = want.map((w) => w * Math.min(1.6, avail / needs));
    const xs = widths.map((_, i) => M + sum(widths.slice(0, i)));
    const heads = t.cols.map((c, i) => wrap(c.head, widths[i]! - 6, S, true));
    const hh = Math.max(...heads.map((h) => h.length)) * LH + 5;
    let y = 0;
    let first = true;
    const cell = (s: string[], i: number, y0: number, bold = false, color = INK) =>
      s.forEach((l, k) => (isNumber(t.cols[i]!.kind) ? doc.text(xs[i]! + widths[i]! - 4, y0 + k * LH, l, { size: S, bold, color, align: "right" }) : doc.text(xs[i]! + 3, y0 + k * LH, l, { size: S, bold, color })));
    const page = () => {
      doc.addPage(W, H);
      if (o.watermark) doc.watermark(o.watermark);
      doc.rect(0, 0, W, 5, VIOLET);
      doc.text(M, 32, t.title + (first ? "" : " (continued)"), { size: 14, bold: true, color: INK });
      doc.text(M, 46, t.sub, { size: 8.5, color: SOFT });
      if (first) {
        doc.bookmark(t.title);
        starts.push(doc.pageCount);
      }
      first = false;
      y = 60;
      doc.rect(M, y, sum(widths), hh, BAND);
      heads.forEach((h, i) => cell(h, i, y + LH, true, VIOLET));
      y += hh;
      doc.line(M, y, M + sum(widths), y, 0.8, VIOLET);
      y += 2;
    };
    page();
    const bottom = H - 46;
    if (!body.length) doc.text(M + 3, y + 14, "Nothing to show for this date.", { size: 9, color: SOFT });
    const put = (r: string[], bold = false) => {
      // A cell never runs past a page of its own.
      const ls = r.map((s, i) => wrap(s, widths[i]! - 6, S, bold).slice(0, 40));
      const h = Math.max(...ls.map((l) => l.length)) * LH + 3;
      if (y + h > bottom) page();
      if (bold) doc.line(M, y, M + sum(widths), y, 0.8, INK);
      ls.forEach((l, i) => cell(l, i, y + LH - 1, bold));
      y += h;
      if (!bold) doc.line(M, y, M + sum(widths), y, 0.3, RULE);
    };
    for (const r of body) put(r);
    if (foot) put(foot, true);
    y += 10;
    for (const n of t.notes) {
      const ls = wrap(n, avail, 7.5);
      if (y + ls.length * LH > bottom) page();
      for (const l of ls) {
        doc.text(M, (y += LH), l, { size: 7.5, color: SOFT });
      }
      y += 2;
    }
  }
  if (o.cover) {
    let y = 170;
    let x = M;
    tables.forEach((t, i) => {
      if (y > ch - 60) {
        y = 170;
        x += (cw - 2 * M) / 2;
      }
      doc.text(x, y, t.title, { size: 9.5, color: INK }, 0);
      doc.text(x + (cw - 2 * M) / 2 - 24, y, String(starts[i]), { size: 9.5, color: SOFT, align: "right" }, 0);
      y += 14;
    });
  }
  notice(doc);
  feet(doc, `${book.company.name} · made ${on}`);
  return doc.build();
}
/** The full notice on a last page. */
function notice(doc: PdfDoc) {
  const [W, H] = pageBox("letter", "portrait");
  doc.addPage(W, H);
  doc.rect(0, 0, W, 5, VIOLET);
  doc.text(48, 60, DISCLAIMER_TITLE, { size: 13, bold: true, color: INK });
  let y = 80;
  for (const p of DISCLAIMER_PARAS) {
    for (const l of wrap(p, W - 96, 9)) doc.text(48, (y += 12.5), l, { size: 9, color: INK });
    y += 8;
  }
  doc.bookmark("Important notice");
}
function feet(doc: PdfDoc, left: string) {
  for (let i = 0; i < doc.pageCount; i++) {
    const [w, h] = doc.size(i);
    doc.text(36, h - 26, DISCLAIMER_BRIEF, { size: 6, color: SOFT }, i);
    doc.text(36, h - 16, left, { size: 6.5, color: SOFT }, i);
    doc.text(w - 36, h - 16, `Page ${i + 1} of ${doc.pageCount}`, { size: 6.5, color: SOFT, align: "right" }, i);
  }
}

/** A cell for a spreadsheet's CSV: text a spreadsheet would run as a formula is made plain. */
const csvCell = (v: string | number | null) => {
  if (v == null) return "";
  if (typeof v === "number") return String(v);
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const headOf = (t: Table) => t.cols.map((c) => ((c.kind === "pct" || c.kind === "decimal") && !/%/.test(c.head) ? `${c.head}, %` : c.kind === "money" ? `${c.head}, $` : c.head));
export function tableCsv(t: Table): string {
  return `${[[t.title], [t.sub], [], headOf(t), ...t.rows].map((r) => r.map(csvCell).join(",")).join("\n")}\n\n${disclaimerCsvLines()}\n`;
}
export function tableSheet(t: Table): XSheet {
  const sumCols = t.rows.length > 1 ? t.cols.flatMap((c, i) => (c.sum ? [i] : [])) : [];
  return {
    name: t.title,
    preamble: [t.title, t.sub, ...t.notes],
    header: headOf(t),
    rows: t.rows as XCell[][],
    ...(sumCols.length ? { sumCols } : {}),
    widths: t.cols.map((c, i) => Math.min(c.kind === "long" ? 60 : 34, Math.max(11, c.head.length + 2, ...t.rows.slice(0, 200).map((r) => String(r[i] ?? "").length + 1)))),
  };
}
export const tablesXlsx = (ts: Table[]) => xlsx(ts.map(tableSheet));

/** Everything on record in one workbook: every report, for keeping outside the software or handing to a new agent. */
export function recordPackage(book: Ledgerbook, ask: Ask): Uint8Array {
  const first = book.entries.map((e) => e.date).sort()[0] ?? ask.asOf;
  const all = { ...ask, from: first < ask.from ? first : ask.from };
  return tablesXlsx(REPORTS.map((r) => runReport(r, book, all)));
}
export const BOARD = ["cap", "holders", "stack", "loans", "covenants", "doi", "payout", "top", "change", "raised", "options", "vesting", "plan", "notes", "declared", "results", "transfers", "record", "r701", "control"];
export const boardPack = (book: Ledgerbook, ask: Ask) =>
  tablesPdf(book, REPORTS.filter((r) => BOARD.includes(r.id)).map((r) => runReport(r, book, ask)), ask.asOf, { title: "Board ownership pack", cover: true });

// ---------- paper for holders ----------

const LETTER = pageBox("letter", "portrait");
function letterhead(doc: PdfDoc, book: Ledgerbook) {
  const c = book.company;
  doc.addPage(LETTER[0], LETTER[1]);
  doc.rect(0, 0, LETTER[0], 6, VIOLET);
  doc.text(60, 50, c.name, { size: 15, bold: true, color: INK });
  const a = c.address;
  doc.text(60, 64, [a.street, a.city, [a.state, a.zip].filter(Boolean).join(" "), c.contactPhone, c.contactEmail].filter(Boolean).join("  ·  "), { size: 8, color: SOFT });
  doc.line(60, 74, LETTER[0] - 60, 74, 0.6, RULE);
}
function addressee(doc: PdfDoc, h: Holder, on: string): number {
  doc.text(60, 100, longDate(on), { size: 10, color: INK });
  // Sits in the window of a standard envelope.
  const a = h.address;
  let y = 128;
  for (const l of [h.name, a.street, [a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", "), a.country && a.country !== "US" ? a.country : ""].filter(Boolean)) {
    doc.text(60, y, l, { size: 10, color: INK });
    y += 13;
  }
  return Math.max(y, 176) + 16;
}

export interface Line {
  no: string;
  what: string;
  qty: number;
  issued: string;
  detail: string;
}
/** What a holder has on a date, a line a position: the statement, and the holder's own page. */
export function statementLines(book: Ledgerbook, holderId: string, on: string): Line[] {
  const n = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 6 });
  const usd = (x: number) => `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
  const detail = (s: Security) => {
    if (s.kind === "safe" || s.kind === "note") return [s.cap ? `Cap ${usd(s.cap)}` : "No cap", s.discount ? `${s.discount}% discount` : "", s.rate ? `${s.rate}% interest, ${usd(interest(s, on))} to date` : "", s.matures ? `matures ${s.matures}` : ""].filter(Boolean).join(", ");
    const v = s.vesting ? `${n(Math.min(s.issuedQty, vestedOf(s, on)))} of ${n(s.issuedQty)} vested` : "";
    if (s.kind !== "stock") return [s.price ? `Strike ${usd(s.price)}` : "", v, s.kind === "option" ? `${n(exercisable(s, on))} can be exercised` : "", s.expires ? `expires ${s.expires}` : ""].filter(Boolean).join(", ");
    return [s.form === "cert" ? "Certificate" : "Book entry", v, s.legends.length ? "restricted" : "", s.stopped ? "stop in place" : ""].filter(Boolean).join(", ");
  };
  return outstanding(replay(book, on)).filter((s) => s.holderId === holderId).map((s) => ({ no: s.no, what: secLabel(book, s) || SEC_KIND[s.kind], qty: s.qty, issued: s.issued, detail: detail(s) }));
}
function statementPage(doc: PdfDoc, book: Ledgerbook, h: Holder, on: string) {
  letterhead(doc, book);
  let y = addressee(doc, h, on);
  doc.text(60, y, "Statement of holdings", { size: 16, bold: true, color: VIOLET });
  y += 14;
  doc.text(60, y, `As of ${longDate(on)}`, { size: 9.5, color: SOFT });
  y += 22;
  const X = [60, 118, 250, 322, 382];
  const head = () => {
    ["Number", "Security", "", "Issued", "Details"].forEach((t, i) => t && doc.text(X[i]!, y, t, { size: 8, bold: true, color: SOFT }));
    doc.text(X[3]! - 10, y, "Quantity", { size: 8, bold: true, color: SOFT, align: "right" });
    y += 5;
    doc.line(60, y, LETTER[0] - 60, y, 0.8, VIOLET);
    y += 13;
  };
  head();
  const lines = statementLines(book, h.id, on);
  if (!lines.length) doc.text(60, y, "Nothing held at this date.", { size: 9.5, color: INK });
  for (const l of lines) {
    const what = wrap(l.what, X[2]! - X[1]! - 4, 9);
    const det = wrap(l.detail, LETTER[0] - 60 - X[4]!, 8.5);
    const tall = Math.max(what.length, det.length) * 11 + 5;
    if (y + tall > LETTER[1] - 150) {
      letterhead(doc, book);
      y = 100;
      head();
    }
    doc.text(X[0]!, y, l.no, { size: 9, color: INK });
    what.forEach((w, i) => doc.text(X[1]!, y + i * 11, w, { size: 9, color: INK }));
    doc.text(X[3]! - 10, y, l.qty.toLocaleString("en-US", { maximumFractionDigits: 6 }), { size: 9, bold: true, color: INK, align: "right" });
    doc.text(X[3]!, y, l.issued, { size: 8.5, color: INK });
    det.forEach((w, i) => doc.text(X[4]!, y + i * 11, w, { size: 8.5, color: SOFT }));
    y += tall;
  }
  const cap = capTable(book, replay(book, on));
  const r = cap.rows.find((x) => x.holderId === h.id);
  if (r && cap.full) {
    y += 6;
    doc.text(60, y, `You own ${((100 * r.full) / cap.full).toFixed(3)}% of the company counting every share, option and plan reserve${cap.votes && r.votes ? `, with ${((100 * r.votes) / cap.votes).toFixed(3)}% of the votes` : ""}.`, { size: 9.5, color: INK });
  }
  y = Math.max(y + 24, LETTER[1] - 128);
  for (const l of wrap("This statement is a record of the holder's rights as of the date shown. It gives the holder no rights by itself, and it is neither a negotiable instrument nor a security. Tell the company promptly if anything here is wrong.", LETTER[0] - 120, 8)) doc.text(60, (y += 10), l, { size: 8, color: SOFT });
  doc.bookmark(h.name);
}
export function statementsPdf(book: Ledgerbook, holderIds: string[], on: string): Uint8Array {
  const doc = new PdfDoc("Statements of holdings", book.company.name);
  for (const id of holderIds) {
    const h = book.holders.find((x) => x.id === id);
    if (h) statementPage(doc, book, h, on);
  }
  feet(doc, book.company.name);
  return doc.build();
}

/** A letter to each holder, one after the other, ready to print and post. */
export function lettersPdf(book: Ledgerbook, m: Pick<Message, "subject" | "body" | "statement">, holderIds: string[], c: Context): Uint8Array {
  const doc = new PdfDoc(fill(m.subject, { company: book.company.name }).replace(/[{}]/g, ""), book.company.name);
  for (const id of holderIds) {
    const h = book.holders.find((x) => x.id === id);
    if (!h) continue;
    const v = values(book, h, c);
    letterhead(doc, book);
    doc.bookmark(h.name);
    let y = addressee(doc, h, c.on);
    for (const l of wrap(fill(m.subject, v), LETTER[0] - 120, 11.5, true)) {
      doc.text(60, y, l, { size: 11.5, bold: true, color: INK });
      y += 15;
    }
    y += 8;
    for (const l of wrap(fill(m.body, v), LETTER[0] - 120, 10)) {
      if (y > LETTER[1] - 62) {
        letterhead(doc, book);
        y = 100;
      }
      doc.text(60, y, l, { size: 10, color: INK });
      y += 13.5;
    }
    if (/\bpage\b/.test(m.body)) doc.text(60, LETTER[1] - 46, "If you do not use the online page, write, call or email us at the details above and we will do it for you.", { size: 8.5, color: SOFT });
    if (m.statement) statementPage(doc, book, h, c.on);
  }
  feet(doc, book.company.name);
  return doc.build();
}

export function certificatePdf(book: Ledgerbook, secId: string, on: string): Uint8Array | null {
  const s = replay(book, on).secs.get(secId);
  const c = s && book.classes.find((x) => x.id === s.classId);
  if (!s || !c) return null;
  const [W, H] = pageBox("letter", "landscape");
  const doc = new PdfDoc(`Certificate ${s.no}`, book.company.name);
  doc.addPage(W, H);
  for (const [i, w] of [[22, 2.4], [28, 0.6], [33, 0.6]] as const) doc.rect(i, i, W - 2 * i, H - 2 * i - 12, null, VIOLET, w);
  // A fine woven band across the top, in place of an engraved border.
  for (let k = 0; k < 5; k++) doc.polyline(Array.from({ length: 121 }, (_, i): [number, number] => [44 + (i * (W - 88)) / 120, 56 + 7 * Math.sin(i / 3 + (k * Math.PI * 2) / 5)]), 0.35, VIOLET);
  if (s.closed) doc.watermark("CANCELLED");
  const units = c.kind === "units" || c.kind === "profits";
  doc.text(56, 92, `Number ${s.no}`, { size: 12, bold: true, color: INK });
  doc.text(W - 56, 92, `${s.issuedQty.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${units ? "units" : "shares"}`, { size: 12, bold: true, color: INK, align: "right" });
  doc.text(W / 2, 128, book.company.name, { size: 25, bold: true, color: INK, align: "center" });
  doc.text(W / 2, 145, [book.company.type, book.company.state && `organized in ${book.company.state}`].filter(Boolean).join(", "), { size: 10, color: SOFT, align: "center" });
  doc.text(W / 2, 178, "This certifies that", { size: 11, color: INK, align: "center" });
  wrap(nameOf(book, s.holderId), W - 160, 19, true).slice(0, 2).forEach((l, i) => doc.text(W / 2, 204 + i * 22, l, { size: 19, bold: true, color: VIOLET, align: "center" }));
  let y = 250;
  const par = c.par > 0 && !units ? `, par value $${c.par} each` : "";
  for (const l of wrap(`is the registered holder of ${s.issuedQty.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${units ? "units" : "fully paid and non-assessable shares"} of ${className(book, s.classId)}${par}, transferable only on the books of the company by the holder in person or by a duly authorized attorney, on surrender of this certificate properly endorsed.`, W - 150, 11.5)) {
    doc.text(W / 2, y, l, { size: 11.5, color: INK, align: "center" });
    y += 16;
  }
  doc.text(W / 2, y + 8, `Issued ${longDate(s.issued)}`, { size: 11, color: INK, align: "center" });
  y += 30;
  for (const id of s.legends) {
    for (const l of wrap(book.legends.find((x) => x.id === id)?.text ?? id, W - 140, 7.2)) doc.text(70, (y += 9), l, { size: 7.2, color: INK });
    y += 5;
  }
  if (book.classes.length > 1) for (const l of wrap("The company will furnish without charge, to each holder who asks, the powers, designations, preferences and relative rights of each class, and the qualifications, limits or restrictions of them.", W - 140, 7.2)) doc.text(70, (y += 9), l, { size: 7.2, color: INK });
  for (const [x, who] of [[80, "Authorized officer"], [W - 280, "Authorized officer"]] as const) {
    doc.line(x, H - 78, x + 200, H - 78, 0.7, INK);
    doc.text(x, H - 66, who, { size: 8, color: SOFT });
  }
  // Below the frame, so the certificate itself stays clean.
  doc.text(36, H - 20, `${DISCLAIMER_BRIEF} A draft until signed by the company's authorized officers.`, { size: 5.8, color: SOFT });
  return doc.build();
}

/** The seal of the ledger as it stands, to keep with a package and compare later. */
export const fingerprint = (book: Ledgerbook) => ({ entries: book.entries.length, head: book.entries.at(-1)?.hash ?? "", ok: verify(book.entries).ok });
