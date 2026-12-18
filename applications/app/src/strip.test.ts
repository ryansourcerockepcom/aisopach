import assert from "node:assert/strict";
import { test } from "node:test";
import { deckPoints } from "./decks.ts";
import { eiaUrls, frontMonth, GAS_SERIES, OIL_SERIES, parseEia, pullEiaStrip } from "./strip.ts";

const rows = (series: string[], dates: string[], base: number) =>
  dates.flatMap((d, k) => series.map((s, i) => ({ period: d, series: s, value: String(base + i - k * 0.1) })));
const oilJson = { response: { data: rows(OIL_SERIES, ["2026-12-17", "2026-12-16"], 68) } };
const gasJson = { response: { data: [...rows(GAS_SERIES, ["2026-12-16"], 3.5), { period: "2026-12-17", series: "RNGC1", value: "3.9" }] } };

test("the EIA request asks for the four contracts, newest first, with the key", () => {
  const u = eiaUrls("k e y");
  assert.ok(u.oil.startsWith("https://api.eia.gov/v2/petroleum/pri/fut/data/?api_key=k%20e%20y"));
  assert.ok(OIL_SERIES.every((s) => u.oil.includes(`facets[series][]=${s}`)));
  assert.ok(GAS_SERIES.every((s) => u.gas.includes(`facets[series][]=${s}`)));
});

test("the latest day with all four contracts is used", () => {
  const o = parseEia(oilJson, OIL_SERIES);
  assert.equal(o.date, "2026-12-17");
  assert.deepEqual(o.prices, [68, 69, 70, 71]);
  // Gas has only contract 1 on the 17th, so the 16th is used.
  assert.equal(parseEia(gasJson, GAS_SERIES).date, "2026-12-16");
  assert.throws(() => parseEia({ error: "invalid api_key" }, OIL_SERIES), /invalid api_key/);
});

test("front months roll near expiry", () => {
  assert.equal(frontMonth("2026-12-10", "oil"), "2027-01");
  assert.equal(frontMonth("2026-12-22", "oil"), "2027-02");
  assert.equal(frontMonth("2026-12-22", "gas"), "2027-01");
  assert.equal(frontMonth("2026-12-29", "gas"), "2027-02");
});

test("the pulled strip becomes a deck: four months each, then flat or escalated", async () => {
  const fake = (async (url: string) => ({ ok: true, status: 200, json: async () => (url.includes("petroleum") ? oilJson : gasJson) })) as unknown as typeof fetch;
  const d = await pullEiaStrip("key", "2026-12-18", 0.02, fake);
  const pts = deckPoints(d, "2027-01", 24);
  assert.equal(pts[0]?.wti, 68); // 17 Dec trade (before the 20th): WTI contract 1 is January
  assert.equal(pts.find((p) => p.month === "2027-02")?.wti, 69);
  assert.equal(pts.find((p) => p.month === "2027-01")?.hh, 3.5);
  assert.ok((pts[23]?.wti ?? 0) > 71);
  const bad = (async () => ({ ok: false, status: 403, json: async () => ({ error: "API_KEY_INVALID" }) })) as unknown as typeof fetch;
  await assert.rejects(pullEiaStrip("x", "2026-12-18", 0, bad), /API_KEY_INVALID/);
});
