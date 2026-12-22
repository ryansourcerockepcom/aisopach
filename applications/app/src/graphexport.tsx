// Save or copy any on-screen graph: SVG, PNG (2x), or onto the clipboard as a picture.
// The app's charts take their colours from CSS, so each element's computed style is
// copied onto the clone; the saved file then looks the same anywhere it is opened.
import { type ReactNode, useRef, useState } from "react";
import { download, mayExport } from "./exportgate.ts";
import { keyOf, pressed } from "./prefs.ts";

const PROPS = [
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-dasharray",
  "stroke-opacity",
  "opacity",
  "font-family",
  "font-size",
  "font-weight",
  "text-anchor",
  "dominant-baseline",
  "visibility",
  "display",
];

export function standaloneSvg(svg: SVGSVGElement): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const src = [svg, ...Array.from(svg.querySelectorAll("*"))];
  const dst = [clone, ...Array.from(clone.querySelectorAll("*"))];
  src.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const out = dst[i] as SVGElement;
    out.removeAttribute("class");
    out.setAttribute("style", PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(";"));
  });
  const box = svg.getBoundingClientRect();
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(Math.round(box.width)));
  clone.setAttribute("height", String(Math.round(box.height)));
  const bg = getComputedStyle(svg.closest(".panel") ?? document.body).backgroundColor || "#fff";
  const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  rect.setAttribute("width", "100%");
  rect.setAttribute("height", "100%");
  rect.setAttribute("fill", bg);
  clone.insertBefore(rect, clone.firstChild);
  return new XMLSerializer().serializeToString(clone);
}

export function svgToPng(svgText: string, width: number, height: number, scale = 2): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) return reject(new Error("No canvas"));
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not make the picture"))), "image/png");
    };
    img.onerror = () => reject(new Error("Could not draw the graph"));
    img.src = url;
  });
}

/** Print one graph on its own page, with its name as the title (Print Graph). */
export function printSvg(svgText: string, title: string) {
  const f = document.createElement("iframe");
  f.style.position = "fixed";
  f.style.width = "0";
  f.style.height = "0";
  f.style.border = "0";
  f.setAttribute("aria-hidden", "true");
  document.body.appendChild(f);
  const esc = title.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  f.srcdoc = `<!doctype html><html><head><title>${esc}</title><style>@page{size:landscape;margin:12mm}body{margin:0;font:14px system-ui}h1{font-size:16px;margin:0 0 8px}svg{width:100%;height:auto}</style></head><body><h1>${esc}</h1>${svgText}</body></html>`;
  f.onload = () => {
    f.contentWindow?.focus();
    f.contentWindow?.print();
    setTimeout(() => f.remove(), 60_000);
  };
}

/** Wraps a graph with Save PNG / Save SVG / Copy buttons. */
export function GraphSaver({ name, children }: { name: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState("");
  const file = name.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "graph";
  const svg = () => {
    const el = ref.current?.querySelector<SVGSVGElement>(".plot svg") ?? ref.current?.querySelector("svg");
    if (!el) throw new Error("No graph to save");
    const box = el.getBoundingClientRect();
    return { text: standaloneSvg(el), w: box.width, h: box.height };
  };
  const act = async (kind: "png" | "svg" | "copy" | "print") => {
    if (!mayExport()) return;
    try {
      const g = svg();
      if (kind === "print") return printSvg(g.text, name);
      if (kind === "svg") return void download(`${file}.svg`, g.text, "image/svg+xml");
      const png = await svgToPng(g.text, g.w, g.h);
      if (kind === "png") return void download(`${file}.png`, new Uint8Array(await png.arrayBuffer()), "image/png");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      setNote("Copied. Paste it into Word, PowerPoint or an email.");
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div
      className="graphsaver"
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest("input,select,textarea")) return;
        if (pressed(e, "graph.print")) {
          e.preventDefault();
          void act("print");
        }
      }}
    >
      <div ref={ref}>{children}</div>
      <div className="row graphsaver-bar">
        <button type="button" className="link" onClick={() => act("png")}>
          Save picture (PNG)
        </button>
        <button type="button" className="link" onClick={() => act("svg")}>
          Save SVG
        </button>
        <button type="button" className="link" onClick={() => act("copy")}>
          Copy picture
        </button>
        <button type="button" className="link" onClick={() => act("print")} title={`Print the graph (${keyOf("graph.print")})`}>
          Print
        </button>
        {note && <span className="muted small">{note}</span>}
      </div>
    </div>
  );
}
