// The NYMEX strip, pulled automatically. The free source is the U.S. Energy Information Administration's
// open-data API (api.eia.gov, v2): official NYMEX settlement prices for the first four contracts of WTI crude
// (RCLC1-4) and Henry Hub natural gas (RNGC1-4), free with a key from eia.gov/opendata. Past the fourth month
// the deck carries on at the deck's escalation, flat by default. A full 5-10 year strip needs CME Group data
// under a CME licence (DataMine, or a licensed vendor such as Databento); the source is pluggable so that can
// be added without touching the rest. Areas then put each well's differentials on top.
import { addMonths } from "./engine/engine.ts";
import type { DeckPoint, PriceDeck } from "./decks.ts";

export const EIA_BASE = "https://api.eia.gov/v2";
export const OIL_SERIES = ["RCLC1", "RCLC2", "RCLC3", "RCLC4"];
export const GAS_SERIES = ["RNGC1", "RNGC2", "RNGC3", "RNGC4"];

/** The two EIA requests: the latest few weeks of daily settlements for the four contracts. */
export function eiaUrls(apiKey: string): { oil: string; gas: string } {
  const q = (series: string[]) =>
    [
      `api_key=${encodeURIComponent(apiKey)}`,
      "frequency=daily",
      "data[0]=value",
      ...series.map((s) => `facets[series][]=${s}`),
      "sort[0][column]=period",
      "sort[0][direction]=desc",
      "length=80",
    ].join("&");
  return { oil: `${EIA_BASE}/petroleum/pri/fut/data/?${q(OIL_SERIES)}`, gas: `${EIA_BASE}/natural-gas/pri/fut/data/?${q(GAS_SERIES)}` };
}

export interface Settle {
  /** Trade date, YYYY-MM-DD. */
  date: string;
  /** Contract 1 to 4 prices. */
  prices: number[];
}

/** The latest trade date that has all four contracts, from an EIA v2 response. */
export function parseEia(json: unknown, series: string[]): Settle {
  const err = (json as { error?: string })?.error;
  if (err) throw new Error(`EIA: ${err}`);
  const rows = (json as { response?: { data?: { period?: string; series?: string; value?: string | number | null }[] } })?.response?.data;
  if (!Array.isArray(rows) || !rows.length) throw new Error("EIA returned no prices.");
  const byDate = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const v = Number(r.value);
    if (!r.period || !r.series || !Number.isFinite(v)) continue;
    const m = byDate.get(r.period) ?? new Map<string, number>();
    m.set(r.series, v);
    byDate.set(r.period, m);
  }
  const date = [...byDate.keys()].sort().reverse().find((d) => series.every((s) => byDate.get(d)?.has(s)));
  if (!date) throw new Error("EIA has no day with all four contracts settled.");
  const day = byDate.get(date) as Map<string, number>;
  return { date, prices: series.map((s) => day.get(s) as number) };
}

/**
 * The delivery month of contract 1 on a trade date. Henry Hub's front month is the next calendar month until
 * it expires three business days before month end; WTI's front month rolls around the 20th of the month before
 * delivery. Approximate by the day of the month, which is right except in the expiry week.
 */
export function frontMonth(tradeDate: string, kind: "oil" | "gas"): string {
  const ym = tradeDate.slice(0, 7);
  const day = Number(tradeDate.slice(8, 10));
  const rolled = kind === "oil" ? day > 20 : day > 26;
  return addMonths(ym, rolled ? 2 : 1);
}

/** A price deck from the two settlements: four monthly points each, carried on at the escalation given. */
export function stripDeck(oil: Settle, gas: Settle, made: string, esc = 0): PriceDeck {
  const oil1 = frontMonth(oil.date, "oil");
  const gas1 = frontMonth(gas.date, "gas");
  const months = [...new Set([0, 1, 2, 3].flatMap((i) => [addMonths(oil1, i), addMonths(gas1, i)]))].sort();
  // Each month's price is that month's contract, or the nearest contract before it (or after, at the front).
  const at = (first: string, p: number[], m: string) => {
    let i = 0;
    while (i < 3 && addMonths(first, i + 1) <= m) i++;
    return p[i] as number;
  };
  const points: DeckPoint[] = months.map((m) => ({ period: m, wti: at(oil1, oil.prices, m), hh: at(gas1, gas.prices, m) }));
  return {
    id: `nymex-${oil.date}`,
    name: `NYMEX settle ${oil.date}`,
    created: made,
    points,
    oilEscPct: esc,
    gasEscPct: esc,
    capWti: null,
    capHh: null,
    notes: `EIA (NYMEX settlements), WTI ${oil.date}, Henry Hub ${gas.date}; first four contracts, then ${esc ? `${esc * 100}% a year` : "flat"}`,
  };
}

/** Pulls today's strip from EIA in the browser. */
export async function pullEiaStrip(apiKey: string, made: string, esc = 0, f: typeof fetch = fetch): Promise<PriceDeck> {
  const u = eiaUrls(apiKey);
  const get = async (url: string) => {
    let r: Response;
    try {
      r = await f(url);
    } catch {
      throw new Error("Could not reach EIA from this browser. Check the connection, or paste the strip instead.");
    }
    const j = (await r.json().catch(() => null)) as unknown;
    if (!r.ok) throw new Error((j as { error?: string })?.error ? `EIA: ${(j as { error: string }).error}` : `EIA answered ${r.status}.`);
    return j;
  };
  const [oj, gj] = await Promise.all([get(u.oil), get(u.gas)]);
  return stripDeck(parseEia(oj, OIL_SERIES), parseEia(gj, GAS_SERIES), made, esc);
}
