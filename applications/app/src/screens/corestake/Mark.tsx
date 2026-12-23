// Corestake's mark and the way in to it.

import { PRODUCT } from "./ui.tsx";

/** A core sample, its layers of rock ending in the point of a stake. */
export function CorestakeMark({ size = 22 }: { size?: number }) {
  return (
    <svg className="pzmark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="lrg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#dcc2ff" />
          <stop offset="1" stopColor="#8a46e8" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="8" fill="#14101c" stroke="url(#lrg)" strokeWidth="2" />
      <path d="M11 6.5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1V10H11z" fill="url(#lrg)" />
      <path d="M11 11.3h10v3.4H11z" fill="#7d5cae" />
      <path d="M11 16h10v3.4H11z" fill="#b57bff" />
      <path d="M11 20.7h10L16 27z" fill="#dcc2ff" />
    </svg>
  );
}
export function CorestakeButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="pzbtn lrbtn" onClick={onClick} title={`${PRODUCT}: cap table, transfer desk, distributions, votes and messages to your holders`}>
      <CorestakeMark size={20} />
      <span className="pzbtn-word">{PRODUCT}</span>
      <span className="pzbtn-tag">Cap table</span>
    </button>
  );
}
