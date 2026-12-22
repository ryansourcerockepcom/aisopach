// Ledgerock's mark and the way in to it.

import { PRODUCT } from "./ui.tsx";

/** Ledger lines on stepped ledges of rock, the top one bright. */
export function LedgerockMark({ size = 22 }: { size?: number }) {
  return (
    <svg className="pzmark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="lrg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#dcc2ff" />
          <stop offset="1" stopColor="#8a46e8" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="8" fill="#14101c" stroke="url(#lrg)" strokeWidth="2" />
      <path d="M6 9h11v4.5H6z" fill="url(#lrg)" />
      <path d="M6 15h15v4H6z" fill="#7d5cae" />
      <path d="M6 20.5h20V25H6z" fill="#4a3a68" />
      <path d="M20 9.5h6M24 15.5h2" stroke="#dcc2ff" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
export function LedgerockButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="pzbtn lrbtn" onClick={onClick} title={`${PRODUCT}: cap table, transfer desk, distributions, votes and messages to your holders`}>
      <LedgerockMark size={20} />
      <span className="pzbtn-word">{PRODUCT}</span>
      <span className="pzbtn-tag">Cap table</span>
    </button>
  );
}
