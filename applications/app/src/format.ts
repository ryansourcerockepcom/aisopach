const n0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const n1 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** 1,234,567 BOE -> "1,234.6 MBOE"; small numbers stay whole. */
export function boe(v: number): string {
  if (Math.abs(v) >= 1e6) return `${n1.format(v / 1e6)} MMBOE`;
  if (Math.abs(v) >= 1e3) return `${n1.format(v / 1e3)} MBOE`;
  return `${n0.format(v)} BOE`;
}
export function usd(v: number): string {
  const s = v < 0 ? "-" : "";
  const a = Math.abs(v);
  if (a >= 1e9) return `${s}$${n1.format(a / 1e9)}B`;
  if (a >= 1e6) return `${s}$${n1.format(a / 1e6)}MM`;
  if (a >= 1e3) return `${s}$${n1.format(a / 1e3)}K`;
  return `${s}$${n0.format(a)}`;
}
export const int = (v: number) => n0.format(v);
export const pct = (v: number) => `${n1.format(v * 100)}%`;
export function kpi(v: number, unit: string): string {
  return unit === "boe" ? boe(v) : unit === "usd" ? usd(v) : int(v);
}
