import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

// Scrolling the page over a focused number box must not change the number (browsers step it on the wheel).
// Taking the focus off first lets the page scroll and leaves the value alone.
document.addEventListener(
  "wheel",
  (e) => {
    const t = e.target;
    if (t instanceof HTMLInputElement && t.type === "number" && document.activeElement === t) t.blur();
  },
  { passive: true, capture: true },
);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
