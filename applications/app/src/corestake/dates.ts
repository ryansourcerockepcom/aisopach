// Calendar dates as YYYY-MM-DD text, counted in UTC so a time zone can never move one.

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const day = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Today where the person is. */
export function today(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
export const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(ms(s)) && day(ms(s)) === s;
export const addDays = (d: string, n: number) => day(ms(d) + n * DAY);
export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / DAY);

/** The same day `n` months on, or the last day of that month when it is shorter. */
export function addMonths(d: string, n: number): string {
  const [y, m, dd] = d.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0));
  return day(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(dd, last.getUTCDate())));
}
/** Whole months from `a` to `b` (0 when b is earlier): a month counts once its day has come. */
export function monthsBetween(a: string, b: string): number {
  if (b < a) return 0;
  const [y1, m1] = a.split("-").map(Number) as [number, number];
  const [y2, m2] = b.split("-").map(Number) as [number, number];
  let n = (y2 - y1) * 12 + (m2 - m1);
  while (n > 0 && addMonths(a, n) > b) n--;
  return n;
}

const nth = (y: number, m: number, weekday: number, n: number) => {
  const first = new Date(Date.UTC(y, m, 1)).getUTCDay();
  return Date.UTC(y, m, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
};
const cache = new Map<number, Set<string>>();
/** US federal holidays, on the day they are observed. */
export function holidays(y: number): Set<string> {
  const hit = cache.get(y);
  if (hit) return hit;
  const out = new Set<string>();
  const fixed = (yy: number, m: number, d: number) => {
    const t = Date.UTC(yy, m, d);
    const w = new Date(t).getUTCDay();
    out.add(day(w === 6 ? t - DAY : w === 0 ? t + DAY : t));
  };
  fixed(y, 0, 1);
  fixed(y + 1, 0, 1); // observed on December 31 when it falls on a Saturday
  fixed(y, 5, 19);
  fixed(y, 6, 4);
  fixed(y, 10, 11);
  fixed(y, 11, 25);
  out.add(day(nth(y, 0, 1, 3)));
  out.add(day(nth(y, 1, 1, 3)));
  const mayLast = nth(y, 4, 1, 5);
  out.add(day(new Date(mayLast).getUTCMonth() === 4 ? mayLast : nth(y, 4, 1, 4)));
  out.add(day(nth(y, 8, 1, 1)));
  out.add(day(nth(y, 9, 1, 2)));
  out.add(day(nth(y, 10, 4, 4)));
  const own = new Set([...out].filter((d) => d.startsWith(`${y}-`)));
  cache.set(y, own);
  return own;
}
export function isBusinessDay(d: string): boolean {
  const w = new Date(ms(d)).getUTCDay();
  return w !== 0 && w !== 6 && !holidays(Number(d.slice(0, 4))).has(d);
}
/** The `n`th business day after `d`. */
export function addBusinessDays(d: string, n: number): string {
  let out = d;
  for (let left = n; left > 0; ) {
    out = addDays(out, 1);
    if (isBusinessDay(out)) left--;
  }
  return out;
}
/** Business days after `a`, up to and including `b`. */
export function businessDaysBetween(a: string, b: string): number {
  let n = 0;
  for (let d = addDays(a, 1); d <= b; d = addDays(d, 1)) if (isBusinessDay(d)) n++;
  return n;
}

/** December 22, 2026 */
export const longDate = (d: string) =>
  isDate(d) ? new Date(ms(d)).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" }) : d;
