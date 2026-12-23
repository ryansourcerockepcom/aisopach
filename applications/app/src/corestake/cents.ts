// Rounding money.

export const cents = (n: number) => Math.round((n + Number.EPSILON * Math.sign(n)) * 100) / 100;

/** Rounds to cents so that the parts still add up to the whole: the cents left over go to the largest fractions. */
export function toTheCent(xs: number[]): number[] {
  const c = xs.map((x) => Math.floor(x * 100 + 1e-6));
  const over = Math.round(xs.reduce((a, b) => a + b, 0) * 100) - c.reduce((a, b) => a + b, 0);
  const next = xs.map((x, i) => [x * 100 - c[i]!, i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of next.slice(0, Math.max(0, over))) c[i]!++;
  return c.map((x) => x / 100);
}
