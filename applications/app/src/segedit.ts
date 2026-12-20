// Editing a forecast made of segments, as PHDWin does on its graph: drag a segment's start or end, change its
// length, split it at the walk point, add or remove one, force it exponential, and Lock Segs (each segment's end
// rate kept equal to the next one's start). Pure: a SegmentedStream in, a new one out. Segment times are months
// from the forecast start; the last segment runs to the end of the forecast.
import { type ArpsParams, rateInSegment, type Segment, type SegmentedStream, segmentRate } from "./engine/engine.ts";
import { fromStart, solveDi } from "./curveedit.ts";

/** Where the last segment's end handle sits when it has no length of its own (months past its start). */
export const OPEN_END = 120;

export interface Bound {
  start: number;
  /** Months; null for the open-ended last segment. */
  months: number | null;
}
export function bounds(s: SegmentedStream): Bound[] {
  let t = 0;
  return s.segments.map((seg, i) => {
    const last = i === s.segments.length - 1;
    const own = seg.months ?? (seg.kind === "table" && seg.rates?.length ? seg.rates.length : null);
    const months = last ? null : Math.max(0, own ?? 0);
    const b = { start: t, months };
    t += months ?? 0;
    return b;
  });
}
/** The month the segment's end handle sits at, from the forecast start. */
export const endAt = (s: SegmentedStream, i: number) => {
  const b = bounds(s)[i];
  return b ? b.start + (b.months ?? (s.segments[i]?.months ?? OPEN_END)) : 0;
};
/** Which segment holds month t. */
export function segmentAt(s: SegmentedStream, t: number): number {
  const bs = bounds(s);
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i]!;
    if (b.months == null || t < b.start + b.months) return i;
  }
  return bs.length - 1;
}
/** The rate a segment starts at: its own, or the end of the one before (carried). */
export function startRate(s: SegmentedStream, i: number): number {
  const b = bounds(s)[i];
  return b ? segmentRate(s, b.start) : 0;
}
export function endRate(s: SegmentedStream, i: number): number {
  const seg = s.segments[i];
  if (!seg) return 0;
  const len = bounds(s)[i]?.months ?? seg.months ?? OPEN_END;
  return rateInSegment(seg, startRate(s, i), Math.max(0, len - 1e-9));
}
const arpsOfSeg = (seg: Segment, qi: number): ArpsParams => ({ qi, di: seg.di ?? 0.3, b: seg.b ?? 0.8, dmin: seg.dmin ?? 0.06, form: seg.form });
const put = (s: SegmentedStream, i: number, seg: Segment): SegmentedStream => ({ ...s, segments: s.segments.map((x, j) => (j === i ? seg : x)) });
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** A segment changed so it ends at rate q (its start and length kept). */
function withEnd(s: SegmentedStream, i: number, q: number): Segment {
  const seg = s.segments[i]!;
  const qi = startRate(s, i);
  const len = bounds(s)[i]?.months ?? seg.months ?? OPEN_END;
  switch (seg.kind) {
    case "flat":
      return { ...seg, qi: q };
    case "ramp":
      return { ...seg, qEnd: q };
    case "linear":
      return { ...seg, slope: len > 0 ? (q - qi) / len : seg.slope };
    case "arps": {
      const p = solveDi({ ...arpsOfSeg(seg, qi), form: undefined }, len, q);
      return { ...seg, di: r4(p.di), form: seg.form === "exponential" || seg.form === "harmonic" ? seg.form : undefined };
    }
    default:
      return seg;
  }
}

/** Move a segment's start to rate q. With Lock Segs the segment before is bent to end there and this one carries on. */
export function setStart(s: SegmentedStream, i: number, q: number, lockSegs: boolean): SegmentedStream {
  if (!(q > 0) || !s.segments[i]) return s;
  if (lockSegs && i > 0) {
    const prev = withEnd(s, i - 1, q);
    const cur = { ...s.segments[i]! };
    delete cur.qi;
    return put(put(s, i - 1, prev), i, cur);
  }
  return put(s, i, { ...s.segments[i]!, qi: q });
}

/** Move a segment's end to rate q. With Lock Segs the next segment starts there (it carries the rate on). */
export function setEnd(s: SegmentedStream, i: number, q: number, lockSegs: boolean): SegmentedStream {
  if (!(q > 0) || !s.segments[i]) return s;
  let out = put(s, i, withEnd(s, i, q));
  const next = out.segments[i + 1];
  if (lockSegs && next && next.qi != null) {
    const n = { ...next };
    delete n.qi;
    out = put(out, i + 1, n);
  }
  return out;
}

/** Change how long a segment runs (its end moves; the next segment starts later or sooner). The last segment's length
 * only moves its end handle. */
export function setLength(s: SegmentedStream, i: number, months: number): SegmentedStream {
  const seg = s.segments[i];
  if (!seg) return s;
  return put(s, i, { ...seg, months: Math.max(1, Math.round(months)) });
}

/** Split the segment holding month t into two that draw the same curve: the second carries on from the split. */
export function splitAt(s: SegmentedStream, t: number): SegmentedStream {
  const i = segmentAt(s, t);
  const seg = s.segments[i]!;
  const b = bounds(s)[i]!;
  const local = Math.round(t - b.start);
  const total = b.months;
  if (local < 1 || (total != null && local >= total)) return s;
  const first: Segment = { ...seg, months: local };
  let second: Segment = { ...seg };
  delete second.qi;
  if (total != null) second.months = total - local;
  else delete second.months;
  const qi = startRate(s, i);
  switch (seg.kind) {
    case "arps": {
      const p = fromStart(arpsOfSeg(seg, qi), local);
      second = { ...second, di: p.di };
      break;
    }
    case "sedm":
    case "duong":
      second = { ...second, t0: (seg.t0 ?? 0) + local };
      break;
    case "table":
      first.rates = (seg.rates ?? []).slice(0, local);
      second.rates = (seg.rates ?? []).slice(local);
      break;
    case "ramp": {
      const len = seg.months ?? 1;
      if (total != null) second.months = total - local;
      first.qEnd = rateInSegment(seg, qi, local);
      second = { ...second, months: Math.max(1, len - local) };
      break;
    }
    default:
      break;
  }
  return { ...s, segments: [...s.segments.slice(0, i), first, second, ...s.segments.slice(i + 1)] };
}

export type NewKind = "arps" | "exponential" | "flat" | "linear" | "ramp";
export const NEW_KIND_LABEL: Record<NewKind, string> = {
  arps: "Hyperbolic (Arps)",
  exponential: "Exponential",
  flat: "Flat",
  linear: "Linear",
  ramp: "Ramp",
};
/** Add a segment after segment i, carrying on from where it ends. If i was the last, it now runs three years. */
export function addAfter(s: SegmentedStream, i: number, kind: NewKind = "exponential"): SegmentedStream {
  const cur = s.segments[i];
  if (!cur) return s;
  const last = i === s.segments.length - 1;
  const segs = [...s.segments];
  if (last && cur.months == null) segs[i] = { ...cur, months: 36 };
  const dmin = cur.dmin ?? 0.06;
  const add: Segment =
    kind === "flat"
      ? { kind: "flat" }
      : kind === "linear"
        ? { kind: "linear", slope: 0, months: last ? undefined : 12 }
        : kind === "ramp"
          ? { kind: "ramp", months: 12, qEnd: endRate(s, i) }
          : kind === "exponential"
            ? { kind: "arps", di: dmin, b: 0, dmin, form: "exponential" }
            : { kind: "arps", di: Math.max(dmin * 3, 0.3), b: 0.8, dmin };
  if (!last && add.months == null && kind !== "flat") add.months = 12;
  if (!last && kind === "flat") add.months = 12;
  // A segment put in the middle takes its time from the one after it, so the rest keep their dates.
  const next = segs[i + 1];
  if (next && add.months && next.months != null && next.months > add.months) segs[i + 1] = { ...next, months: next.months - add.months };
  segs.splice(i + 1, 0, add);
  return { ...s, segments: segs };
}
export function removeAt(s: SegmentedStream, i: number): SegmentedStream {
  if (s.segments.length <= 1 || !s.segments[i]) return s;
  const segs = s.segments.filter((_, j) => j !== i);
  // The segment after takes over the removed one's time.
  const gone = s.segments[i]!;
  if (i < segs.length && segs[i]!.months != null && gone.months != null && i < segs.length - 1) segs[i] = { ...segs[i]!, months: segs[i]!.months! + gone.months };
  if (i === 0 && segs[0] && segs[0].qi == null) segs[0] = { ...segs[0], qi: startRate(s, 0) };
  return { ...s, segments: segs };
}
export function forceExponential(s: SegmentedStream, i: number): SegmentedStream {
  const seg = s.segments[i];
  if (!seg || seg.kind !== "arps") return s;
  return put(s, i, { ...seg, b: 0, form: "exponential" });
}
/** Raise or lower a segment's start by a share (Up/Down on the graph: 5%, or 3% with Ctrl). */
export const nudgeStart = (s: SegmentedStream, i: number, share: number, lockSegs: boolean) => setStart(s, i, startRate(s, i) * (1 + share), lockSegs);
/** Raise or lower a segment's end by a share (Left/Right). */
export const nudgeEnd = (s: SegmentedStream, i: number, share: number, lockSegs: boolean) => setEnd(s, i, endRate(s, i) * (1 + share), lockSegs);

/** The forecast's rates month by month from the forecast start, as the engine draws them (before interest and the limit). */
export function ratesOf(s: SegmentedStream, months: number): number[] {
  return Array.from({ length: months }, (_, j) => (s.endMonths != null && j >= s.endMonths ? 0 : segmentRate({ ...s, endMonths: null }, j + 0.5)));
}
