// A small PDF writer with no dependencies: pages of text, lines and filled boxes in the built-in Helvetica fonts,
// a rotated watermark, JPEG images, page numbers and bookmarks (the document map a reader shows beside the pages).
// Coordinates are in points from the top-left corner of the page, the way a layout is planned; the writer flips
// them to PDF's bottom-left origin.

export type PageSize = "letter" | "legal" | "a4" | "tabloid";
export type Orientation = "portrait" | "landscape";
export const PAGE_POINTS: Record<PageSize, [number, number]> = {
  letter: [612, 792],
  legal: [612, 1008],
  a4: [595.28, 841.89],
  tabloid: [792, 1224],
};
export const PAGE_LABEL: Record<PageSize, string> = { letter: "Letter", legal: "Legal", a4: "A4", tabloid: "Tabloid (11 × 17)" };

export function pageBox(size: PageSize, o: Orientation): [number, number] {
  const [w, h] = PAGE_POINTS[size];
  return o === "landscape" ? [h, w] : [w, h];
}

/** Helvetica advance widths (1/1000 em) for ASCII 32-126, from the Adobe core font metrics. */
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833,
  556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
/** Helvetica-Bold advance widths for ASCII 32-126. */
const HELVB = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889,
  611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

/** Characters outside ASCII that WinAnsiEncoding prints, with their byte. */
const WIN_ANSI: Record<string, number> = {
  "€": 0x80, "‚": 0x82, "„": 0x84, "…": 0x85, "•": 0x95, "–": 0x96, "—": 0x97, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94,
  "™": 0x99, "£": 0xa3, "¥": 0xa5, "©": 0xa9, "®": 0xae, "°": 0xb0, "±": 0xb1, "²": 0xb2, "³": 0xb3, "µ": 0xb5, "·": 0xb7,
  "¼": 0xbc, "½": 0xbd, "¾": 0xbe, "×": 0xd7, "÷": 0xf7, "é": 0xe9, "è": 0xe8, "ê": 0xea, "à": 0xe0, "ç": 0xe7, "ô": 0xf4,
  "ü": 0xfc, "ö": 0xf6, "ä": 0xe4, "ñ": 0xf1, "É": 0xc9, "\u00a0": 0x20, "\u2009": 0x20,
};
const WIDE: Record<number, number> = { 0x80: 556, 0x85: 1000, 0x95: 350, 0x96: 556, 0x97: 1000, 0xd7: 584, 0xb0: 400 };

/** The bytes Helvetica prints for a string; anything it cannot print becomes "?". */
export function encode(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c >= 32 && c <= 126) out.push(c);
    else if (WIN_ANSI[ch] != null) out.push(WIN_ANSI[ch]!);
    else if (c >= 0xa0 && c <= 0xff) out.push(c);
    else if (ch === "\t") out.push(32);
    else out.push(63);
  }
  return out;
}

/** Width of a string in points. */
export function textWidth(s: string, size: number, bold = false): number {
  const t = bold ? HELVB : HELV;
  let w = 0;
  for (const b of encode(s)) w += b >= 32 && b <= 126 ? t[b - 32]! : (WIDE[b] ?? 556);
  return (w * size) / 1000;
}

/** Cut a string to fit a width, ending in "…". */
export function fitText(s: string, width: number, size: number, bold = false): string {
  if (textWidth(s, size, bold) <= width) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (textWidth(s.slice(0, mid) + "…", size, bold) <= width) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? s.slice(0, lo) + "…" : "";
}

const pdfString = (s: string) =>
  "(" +
  encode(s)
    .map((b) => (b === 40 || b === 41 || b === 92 ? "\\" + String.fromCharCode(b) : b < 32 || b > 126 ? "\\" + b.toString(8).padStart(3, "0") : String.fromCharCode(b)))
    .join("") +
  ")";
const num = (n: number) => (Math.round(n * 100) / 100).toString();

export type RGB = [number, number, number];
export interface TextOpts {
  size?: number;
  bold?: boolean;
  color?: RGB;
  align?: "left" | "right" | "center";
}
export interface JpegImage {
  bytes: Uint8Array;
  width: number;
  height: number;
}

interface Page {
  w: number;
  h: number;
  ops: string[];
  images: Set<number>;
}
interface Mark {
  title: string;
  page: number;
  y: number;
  level: number;
}

export class PdfDoc {
  private pages: Page[] = [];
  private marks: Mark[] = [];
  private images: JpegImage[] = [];
  readonly title: string;
  readonly author: string;
  constructor(title = "", author = "") {
    this.title = title;
    this.author = author;
  }

  get pageCount() {
    return this.pages.length;
  }
  get current(): number {
    return this.pages.length - 1;
  }
  size(page = this.current): [number, number] {
    const p = this.pages[page]!;
    return [p.w, p.h];
  }

  addPage(w: number, h: number): number {
    this.pages.push({ w, h, ops: [], images: new Set() });
    return this.pages.length - 1;
  }

  private page(i?: number) {
    const p = this.pages[i ?? this.current];
    if (!p) throw new Error("Add a page first.");
    return p;
  }

  text(x: number, y: number, s: string, o: TextOpts = {}, page?: number) {
    if (!s) return;
    const p = this.page(page);
    const size = o.size ?? 9;
    const w = o.align && o.align !== "left" ? textWidth(s, size, o.bold) : 0;
    const x0 = o.align === "right" ? x - w : o.align === "center" ? x - w / 2 : x;
    const [r, g, b] = o.color ?? [0, 0, 0];
    p.ops.push(`BT /${o.bold ? "F2" : "F1"} ${num(size)} Tf ${num(r)} ${num(g)} ${num(b)} rg ${num(x0)} ${num(p.h - y)} Td ${pdfString(s)} Tj ET`);
  }

  line(x1: number, y1: number, x2: number, y2: number, width = 0.5, color: RGB = [0, 0, 0], dash?: number[], page?: number) {
    const p = this.page(page);
    const d = dash?.length ? `[${dash.map(num).join(" ")}] 0 d ` : "[] 0 d ";
    p.ops.push(`${d}${num(width)} w ${color.map(num).join(" ")} RG ${num(x1)} ${num(p.h - y1)} m ${num(x2)} ${num(p.h - y2)} l S`);
  }

  /** A connected line through points (a curve on a graph). */
  polyline(pts: [number, number][], width = 1, color: RGB = [0, 0, 0], dash?: number[], page?: number) {
    if (pts.length < 2) return;
    const p = this.page(page);
    const d = dash?.length ? `[${dash.map(num).join(" ")}] 0 d ` : "[] 0 d ";
    const path = pts.map(([x, y], i) => `${num(x)} ${num(p.h - y)} ${i ? "l" : "m"}`).join(" ");
    p.ops.push(`${d}${num(width)} w 1 J 1 j ${color.map(num).join(" ")} RG ${path} S`);
  }

  /** Small filled squares at points (history on a graph). */
  dots(pts: [number, number][], r = 1.2, color: RGB = [0, 0, 0], page?: number) {
    if (!pts.length) return;
    const p = this.page(page);
    p.ops.push(`${color.map(num).join(" ")} rg ` + pts.map(([x, y]) => `${num(x - r)} ${num(p.h - y - r)} ${num(2 * r)} ${num(2 * r)} re`).join(" ") + " f");
  }

  rect(x: number, y: number, w: number, h: number, fill: RGB | null, stroke: RGB | null = null, width = 0.5, page?: number) {
    const p = this.page(page);
    const box = `${num(x)} ${num(p.h - y - h)} ${num(w)} ${num(h)} re`;
    if (fill && stroke) p.ops.push(`${fill.map(num).join(" ")} rg ${stroke.map(num).join(" ")} RG ${num(width)} w ${box} B`);
    else if (fill) p.ops.push(`${fill.map(num).join(" ")} rg ${box} f`);
    else if (stroke) p.ops.push(`[] 0 d ${stroke.map(num).join(" ")} RG ${num(width)} w ${box} S`);
  }

  /** Large pale text across the middle of the page, at 45 degrees. */
  watermark(s: string, page?: number) {
    if (!s.trim()) return;
    const p = this.page(page);
    const size = Math.min(96, (Math.hypot(p.w, p.h) * 0.75) / Math.max(1, textWidth(s, 1, true)));
    const w = textWidth(s, size, true);
    const a = Math.PI / 4;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    const cx = p.w / 2 - (c * w) / 2 + (sn * size) / 3;
    const cy = p.h / 2 - (sn * w) / 2 - (c * size) / 3;
    p.ops.unshift(`q 0.88 0.88 0.88 rg BT /F2 ${num(size)} Tf ${num(c)} ${num(sn)} ${num(-sn)} ${num(c)} ${num(cx)} ${num(cy)} Tm ${pdfString(s)} Tj ET Q`);
  }

  addImage(img: JpegImage): number {
    this.images.push(img);
    return this.images.length - 1;
  }

  image(id: number, x: number, y: number, w: number, h: number, page?: number) {
    const p = this.page(page);
    p.images.add(id);
    p.ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(p.h - y - h)} cm /Im${id} Do Q`);
  }

  /** A bookmark in the reader's document map, pointing at a place on a page. */
  bookmark(title: string, level = 0, y = 0, page = this.current) {
    this.marks.push({ title, page, y, level: Math.max(0, Math.min(2, level)) });
  }

  build(): Uint8Array {
    const objs: (string | Uint8Array)[] = [];
    const add = (o: string | Uint8Array) => objs.push(o) && objs.length;
    const catalog = add("");
    const pagesObj = add("");
    const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    const imgObjs = this.images.map((im) => {
      const head = `<< /Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>\nstream\n`;
      return add(concat([ascii(head), im.bytes, ascii("\nendstream")]));
    });
    const pageIds: number[] = [];
    for (const p of this.pages) {
      const content = p.ops.join("\n");
      const cid = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
      const xo = p.images.size ? ` /XObject << ${[...p.images].map((i) => `/Im${i} ${imgObjs[i]} 0 R`).join(" ")} >>` : "";
      pageIds.push(
        add(
          `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${num(p.w)} ${num(p.h)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${xo} >> /Contents ${cid} 0 R >>`,
        ),
      );
    }
    objs[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

    let outlines = "";
    if (this.marks.length) {
      // Bookmarks nest by level: each mark's parent is the nearest earlier mark one level up.
      const root = add("");
      const ids = this.marks.map(() => add(""));
      const parent: number[] = [];
      const kids = new Map<number, number[]>();
      const stack: number[] = [];
      this.marks.forEach((m, i) => {
        while (stack.length > m.level) stack.pop();
        const par = stack.length ? stack[stack.length - 1]! : -1;
        parent[i] = par;
        kids.set(par, [...(kids.get(par) ?? []), i]);
        stack.push(i);
      });
      const count = (i: number): number => (kids.get(i) ?? []).reduce((a, k) => a + 1 + count(k), 0);
      this.marks.forEach((m, i) => {
        const sib = kids.get(parent[i]!)!;
        const at = sib.indexOf(i);
        const p = this.pages[m.page]!;
        const parts = [
          `/Title ${pdfString(m.title)}`,
          `/Parent ${parent[i]! < 0 ? root : ids[parent[i]!]} 0 R`,
          `/Dest [${pageIds[m.page]} 0 R /XYZ 0 ${num(p.h - m.y)} 0]`,
        ];
        if (at > 0) parts.push(`/Prev ${ids[sib[at - 1]!]} 0 R`);
        if (at < sib.length - 1) parts.push(`/Next ${ids[sib[at + 1]!]} 0 R`);
        const ch = kids.get(i);
        if (ch?.length) parts.push(`/First ${ids[ch[0]!]} 0 R /Last ${ids[ch[ch.length - 1]!]} 0 R /Count ${-count(i)}`);
        objs[ids[i]! - 1] = `<< ${parts.join(" ")} >>`;
      });
      const top = kids.get(-1)!;
      objs[root - 1] = `<< /Type /Outlines /First ${ids[top[0]!]} 0 R /Last ${ids[top[top.length - 1]!]} 0 R /Count ${count(-1)} >>`;
      outlines = ` /Outlines ${root} 0 R /PageMode /UseOutlines`;
    }
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R${outlines} >>`;
    const info = add(`<< /Title ${pdfString(this.title)} /Author ${pdfString(this.author)} /Producer (AIsopach Forecast) >>`);

    const chunks: Uint8Array[] = [ascii("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")];
    let offset = chunks[0]!.length;
    const xref: number[] = [];
    objs.forEach((o, i) => {
      xref.push(offset);
      const body = typeof o === "string" ? ascii(o) : o;
      const c = concat([ascii(`${i + 1} 0 obj\n`), body, ascii("\nendobj\n")]);
      chunks.push(c);
      offset += c.length;
    });
    const xrefAt = offset;
    const table = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${xref.map((x) => `${String(x).padStart(10, "0")} 00000 n \n`).join("")}`;
    chunks.push(ascii(`${table}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`));
    return concat(chunks);
  }
}

/** Latin-1 bytes of a string (PDF structure is ASCII; text was already escaped to bytes). */
function ascii(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}
function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Width and height of a baseline JPEG, read from its SOF marker; null if it is not a JPEG. */
export function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1]!;
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (m >= 0xc0 && m <= 0xc3) return { height: (b[i + 5]! << 8) | b[i + 6]!, width: (b[i + 7]! << 8) | b[i + 8]! };
    i += 2 + len;
  }
  return null;
}
