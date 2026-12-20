// Forms that float in their own window (PHDWin's floating forms). The window shows part of this page's own React
// tree through a portal, so what is typed there changes the project at once, as it would on the page; nothing is
// copied back and forth. The page's styles and look come along.
import { type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";

function copyStyles(from: Document, to: Document) {
  for (const n of Array.from(from.querySelectorAll('link[rel="stylesheet"], style'))) to.head.appendChild(n.cloneNode(true));
  const root = from.documentElement;
  for (const k of Object.keys(root.dataset)) to.documentElement.dataset[k] = root.dataset[k];
  to.documentElement.className = root.className;
  to.body.className = from.body.className;
}

/** Shows `children` in a window of its own while mounted; `onClose` runs when the person closes that window. */
export function PopOut({
  title,
  name,
  onClose,
  keep,
  children,
}: {
  title: string;
  name: string;
  onClose: () => void;
  /** Asked when this unmounts: true leaves the window open for the next one of the same name (the next case). */
  keep?: () => boolean;
  children: ReactNode;
}) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const w = window.open("", `aisopach-${name}`, "popup,width=900,height=760");
    if (!w) {
      onClose();
      return;
    }
    w.document.title = title;
    w.document.head.innerHTML = "";
    w.document.body.innerHTML = "";
    copyStyles(document, w.document);
    const div = w.document.createElement("div");
    div.className = "popout";
    w.document.body.appendChild(div);
    setHost(div);
    // The look can change while the window is open.
    const mo = new MutationObserver(() => {
      for (const k of Object.keys(document.documentElement.dataset)) w.document.documentElement.dataset[k] = document.documentElement.dataset[k];
      for (const k of Object.keys(w.document.documentElement.dataset)) if (!(k in document.documentElement.dataset)) delete w.document.documentElement.dataset[k];
    });
    mo.observe(document.documentElement, { attributes: true });
    const closed = () => onClose();
    w.addEventListener("pagehide", closed);
    const bye = () => w.close();
    window.addEventListener("pagehide", bye);
    return () => {
      mo.disconnect();
      w.removeEventListener("pagehide", closed);
      window.removeEventListener("pagehide", bye);
      if (!keep?.()) w.close();
      setHost(null);
    };
    // The window is opened once for the life of this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (host) host.ownerDocument.title = title;
  }, [host, title]);
  return host ? createPortal(children, host) : null;
}
