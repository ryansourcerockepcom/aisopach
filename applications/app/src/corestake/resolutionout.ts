// A resolution or paper as a file: PDF, with the signatures and a page that says how each was given, and Word for
// copying into a state's or a bank's own form.

import { DISCLAIMER_BRIEF, DISCLAIMER_TITLE, DISCLAIMER_PARAS } from "../disclaimers.ts";
import { pageBox, PdfDoc, type RGB } from "../pdf.ts";
import { zip } from "../xlsx.ts";
import { longDate } from "./dates.ts";
import type { Ledgerbook, Resolution, Signer } from "./model.ts";
import { VIOLET, wrap } from "./output.ts";
import { document } from "./resolutions.ts";
import { sha256 } from "./sha256.ts";

const INK: RGB = [0.1, 0.1, 0.14];
const SOFT: RGB = [0.42, 0.42, 0.48];
const BLUE: RGB = [0.1, 0.16, 0.5];
const LEGAL = "Drafted from the company's own entries. Not legal advice: have counsel check it before relying on it or filing it.";
/** "2026-12-23 15:04 UTC" */
export const stamp = (at: string) => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
export const HOW: Record<NonNullable<Signer["signed"]>["how"], string> = { link: "through the private link emailed to them", person: "in person, on the company's screen", paper: "on paper, and the signed page was stored" };
export const HEADING: Record<Signer["as"], (words: { directors: string; holders: string }) => string> = { director: (w) => w.directors, holder: (w) => w.holders, officer: () => "Signed" };

export function resolutionPdf(book: Ledgerbook, r: Resolution): Uint8Array {
  const [W, H] = pageBox("letter", "portrait");
  const M = 72;
  const doc = new PdfDoc(r.title, book.company.name);
  const text = document(book, r);
  let y = 0;
  const page = () => {
    doc.addPage(W, H);
    if (r.status === "draft") doc.watermark("DRAFT");
    if (r.status === "cancelled") doc.watermark("CANCELLED");
    y = M;
  };
  const room = (n: number) => { if (y + n > H - 72) page(); };
  page();
  for (const para of text.split(/\n{2,}/)) {
    const h1 = para.startsWith("# ");
    const h2 = para.startsWith("## ");
    const size = h1 ? 13 : 10.5;
    const ls = wrap(para.replace(/^#+ /, ""), W - 2 * M, size, h1 || h2);
    if (h2) { y += 6; room(size * 1.4 * (ls.length + 3)); }
    for (const l of ls) {
      room(size * 1.4);
      doc.text(h1 ? W / 2 : M, (y += size * 1.4), l, { size, bold: h1 || h2, color: INK, align: h1 ? "center" : "left" });
    }
    y += h1 ? 4 : h2 ? 3 : 8;
  }
  y += 14;
  for (const s of r.signers) {
    room(84);
    const g = s.signed;
    if (g?.mark.length) for (const k of g.mark) { const pts: [number, number][] = []; for (let i = 0; i + 1 < k.length; i += 2) pts.push([M + (k[i]! / 1000) * 190, y + 2 + (k[i + 1]! / 1000) * 44]); doc.polyline(pts, 1.1, BLUE); }
    else if (g?.how === "paper") doc.text(M, y + 40, "Signed on paper: see the stored page", { size: 9, color: SOFT });
    else if (g) doc.text(M, y + 40, `/s/ ${g.name}`, { size: 15, color: BLUE });
    y += 48;
    doc.line(M, y, M + 250, y, 0.7, INK);
    doc.line(W - M - 130, y, W - M, y, 0.7, INK);
    if (g) doc.text(W - M - 130, y - 5, longDate(g.at.slice(0, 10)), { size: 10, color: INK });
    doc.text(M, y + 12, [s.name, s.title].filter(Boolean).join(", "), { size: 9.5, color: INK });
    doc.text(W - M - 130, y + 12, "Date", { size: 9, color: SOFT });
    if (s.as === "holder" && s.votes) doc.text(M, y + 23, `${s.votes.toLocaleString("en-US", { maximumFractionDigits: 6 })} votes`, { size: 8.5, color: SOFT });
    y += 32;
  }
  if (r.signers.some((s) => s.signed)) {
    page();
    doc.bookmark("Record of signing");
    const put = (l: string, size = 9.5, bold = false, color = INK) => wrap(l, W - 2 * M, size, bold).forEach((x) => { room(size * 1.4); doc.text(M, (y += size * 1.4), x, { size, bold, color }); });
    put("Record of signing", 15, true, VIOLET);
    y += 6;
    put(`${r.no}  ${r.title}`, 10.5, true);
    put(`${book.company.name}. Effective ${longDate(r.date)}.${r.adopted ? ` Complete on ${longDate(r.adopted)}.` : ""}`);
    y += 8;
    for (const s of r.signers) {
      put([s.name, s.title].filter(Boolean).join(", "), 9.5, true);
      if (s.signed) put(`Signed ${stamp(s.signed.at)} as "${s.signed.name}", ${HOW[s.signed.how]}${s.signed.how === "link" ? ` (${s.signed.by})` : `, recorded by ${s.signed.by}`}. Agreed to sign electronically: ${s.signed.how === "paper" ? "not needed" : "yes"}.`);
      else put(s.declined ? `Declined ${stamp(s.declined.at)}${s.declined.why ? `: ${s.declined.why}` : ""}` : "Has not signed.", 9.5, false, SOFT);
      y += 5;
    }
    y += 6;
    put("Seal of the wording every signature was given on (SHA-256):", 9, true);
    put(r.hash || sha256(text), 8.5);
    put("Anyone can check it: the seal of the same words always comes out the same, and changes if one letter does.", 8.5, false, SOFT);
    y += 16;
    room(200);
    put(DISCLAIMER_TITLE, 9, true);
    for (const p of [LEGAL, ...DISCLAIMER_PARAS]) { put(p, 7, false, SOFT); y += 2; }
  }
  for (let i = 0; i < doc.pageCount; i++) {
    doc.text(M, H - 38, `${r.no}  ${book.company.name}`, { size: 7.5, color: SOFT }, i);
    doc.text(W - M, H - 38, `Page ${i + 1} of ${doc.pageCount}`, { size: 7.5, color: SOFT, align: "right" }, i);
    doc.text(M, H - 28, r.status === "adopted" ? DISCLAIMER_BRIEF : LEGAL, { size: 6, color: SOFT }, i);
  }
  return doc.build();
}

const esc = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A plain Word file: same words, signature lines at the end. */
export function resolutionDocx(book: Ledgerbook, r: Resolution): Uint8Array {
  const run = (t: string, o = "") => t.split("\n").map((l, i) => `<w:r>${o ? `<w:rPr>${o}</w:rPr>` : ""}${i ? "<w:br/>" : ""}<w:t xml:space="preserve">${esc(l)}</w:t></w:r>`).join("");
  const p = (t: string, props = "", o = "") => `<w:p><w:pPr>${props}<w:spacing w:after="160"/>${/center/.test(o) ? '<w:jc w:val="center"/>' : ""}</w:pPr>${run(t, o.replace("center", ""))}</w:p>`;
  const body = document(book, r).split(/\n{2,}/).map((x) => (x.startsWith("# ") ? p(x.slice(2), "<w:keepNext/>", 'center<w:b/><w:sz w:val="26"/>') : x.startsWith("## ") ? p(x.slice(3), "<w:keepNext/>", "<w:b/>") : p(x)));
  const signs = r.signers.flatMap((s) => [p("\n______________________________        Date: ______________", "<w:keepNext/>"), p([s.name, s.title].filter(Boolean).join(", "))]);
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${[...body, ...signs, p(`${LEGAL} ${DISCLAIMER_BRIEF}`, "", '<w:color w:val="777777"/><w:sz w:val="14"/>')].join("")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const enc = new TextEncoder();
  return zip([
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ["word/document.xml", xml],
  ].map(([n, s]) => [n!, enc.encode(s)] as [string, Uint8Array]));
}
