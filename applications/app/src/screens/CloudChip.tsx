// Says whether this person's work is saved on the server: "Saved", "Saving…", or what went wrong (it keeps trying).
import { useEffect, useState } from "react";
import type { Cloud, CloudState } from "../live/cloud.ts";

const ago = (at: number) => {
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
};

export function CloudChip({ cloud }: { cloud: Cloud }) {
  const [s, setS] = useState<CloudState>(cloud.now);
  const [, tick] = useState(0);
  useEffect(() => cloud.watch(setS), [cloud]);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const label =
    s.kind === "saved" ? "Saved" : s.kind === "saving" ? "Saving…" : s.kind === "offline" ? "Not saved: offline" : "Not saved";
  const title =
    s.kind === "saved"
      ? `Every project is saved to your account on the server${s.at ? ` (last save ${ago(s.at)})` : ""}. Sign in anywhere to open them.`
      : s.kind === "saving"
        ? "Saving your latest changes to your account on the server."
        : `${s.message} Your changes are kept in this browser and will be saved as soon as the server can be reached. Click to try now.`;
  return (
    <button
      type="button"
      className={`cloudchip ${s.kind}`}
      title={title}
      aria-live="polite"
      onClick={() => void cloud.saveNow()}
    >
      <span className="dot" aria-hidden="true" />
      {label}
    </button>
  );
}
