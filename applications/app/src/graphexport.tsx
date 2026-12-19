// Save or copy any on-screen graph: SVG, PNG (2x), or onto the clipboard as a picture.
// The app's charts take their colours from CSS, so each element's computed style is
// copied onto the clone; the saved file then looks the same anywhere it is opened.
import { type ReactNode, useRef, useState } from "react";
import { download } from "./screens/Reports.tsx";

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
  const act = async (kind: "png" | "svg" | "copy") => {
    try {
      const g = svg();
      if (kind === "svg") return download(`${file}.svg`, g.text, "image/svg+xml");
      const png = await svgToPng(g.text, g.w, g.h);
      if (kind === "png") return download(`${file}.png`, new Uint8Array(await png.arrayBuffer()), "image/png");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      setNote("Copied. Paste it into Word, PowerPoint or an email.");
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="graphsaver">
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
        {note && <span className="muted small">{note}</span>}
      </div>
    </div>
  );
}
